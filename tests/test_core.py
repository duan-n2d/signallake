import json
import sqlite3
import unittest
from copy import deepcopy
from unittest.mock import patch

from signallake.core import DDL, answer, build, generate


class TestSignalLake(unittest.TestCase):
    def database(self, **options):
        db = sqlite3.connect(":memory:", **options)
        self.addCleanup(db.close)
        return db

    def assert_withheld(self, artifact):
        trace = answer(artifact, "What is the 30-day repeat purchase rate?")
        self.assertEqual(trace["status"], "abstained")
        self.assertEqual(trace["steps"][-1]["status"], "fail")
        self.assertEqual(trace["evidence"], [])
        self.assertEqual(trace["action"], "none")

    def test_deterministic_and_order_independent(self):
        rows = generate()
        self.assertEqual(build(rows), build(reversed(rows)))

    def test_demo_contract_v1(self):
        artifact = build(generate())
        self.assertEqual(artifact["schema_version"], 1)
        self.assertEqual(artifact["snapshot"]["id"], "c35f3c161710d231989d")
        self.assertEqual(artifact["quality"]["status"], "pass")
        self.assertEqual(artifact["trace"]["status"], "answered")
        self.assertEqual([(m["id"], m["value"], m["numerator"], m["denominator"])
                          for m in artifact["metrics"]], [
            ("ru1_conversion_rate_30d", 0.4375, 28, 64),
            ("observed_revenue", 5333.0, None, None),
            ("observed_customers", 80, None, None),
        ])

    def test_replay_same_snapshot(self):
        db = self.database()
        first = build(generate(), db=db)
        expected = deepcopy(first)
        first["metric_definition"]["rules"].clear()
        first["quality"]["lineage"].clear()
        self.assertEqual(build(generate(), db=db), expected)

    def test_mid_rebuild_sql_failure_restores_all_tables(self):
        # Inject a SQL fault after both loads and three Gold CREATE statements.
        step = "CREATE TABLE feature_day7"
        fault = DDL.replace(step, "SELECT * FROM injected_failure; " + step)
        for isolation in ("", None):
            with self.subTest(isolation=isolation):
                db = self.database(isolation_level=isolation)
                original = build(generate(), db=db)
                before = list(db.iterdump())
                with (patch("signallake.core.DDL", fault),
                      self.assertRaisesRegex(sqlite3.OperationalError, "injected_failure")):
                    build(generate()[:1], db=db)
                self.assertFalse(db.in_transaction)
                self.assertEqual(list(db.iterdump()), before)
                self.assertEqual(build(generate(), db=db), original)

    def test_caller_controls_enclosing_transaction(self):
        db = self.database()
        build(generate(), db=db)
        before = list(db.iterdump())
        db.execute("BEGIN")
        build([], db=db)
        self.assertTrue(db.in_transaction)
        db.rollback()
        self.assertEqual(list(db.iterdump()), before)

    def test_duplicate_conflict_fails_without_previous_mutation(self):
        db = self.database()
        build(generate(), db=db)
        before = list(db.iterdump())
        row = generate()[0]
        for change in ({"amount_cents": 999}, {"event_id": "other"}, {"order_id": "other"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                build([row, {**row, **change}], db=db)
            self.assertEqual(list(db.iterdump()), before)

    def test_denominator_and_revenue_reconcile(self):
        x = build(generate())
        m = x["metrics"][0]
        self.assertEqual(m["denominator"], sum(c["matured"] for c in x["customers"]))
        self.assertEqual(m["numerator"], sum(c["repeat_30d"] or 0 for c in x["customers"]))
        self.assertAlmostEqual(sum(d["revenue"] for d in x["revenue_daily"]), x["metrics"][1]["value"])
        self.assertTrue(any(c["repeat_30d"] is None for c in x["customers"]))

    def test_zero_denominator(self):
        for rows in ([], generate()[:1]):
            artifact = build(rows, "2026-02-01")
            metric = artifact["metrics"][0]
            self.assertEqual((metric["numerator"], metric["denominator"], metric["value"]), (0, 0, None))
            self.assertIsNone(artifact["trace"]["evidence"][0]["value"])
            metric["value"] = 0
            self.assert_withheld(artifact)

    def test_future_does_not_change_metric_or_snapshot(self):
        rows = generate()
        a = build(rows)
        rows.append(dict(rows[0]))
        rows.append({**rows[0], "event_id": "future", "order_id": "future", "customer_id": "HIDDEN",
                     "order_date": "2027-01-01", "amount_cents": 999999})
        b = build(rows)
        self.assertNotIn("HIDDEN", json.dumps(b))
        self.assertEqual([c["count"] for c in b["quality"]["checks"][:2]], [2, 4])
        self.assertEqual(b["tables"][0]["rows"], len(rows))
        for key in ("snapshot", "metrics", "customers", "cohorts", "revenue_daily", "trace"):
            self.assertEqual(a[key], b[key])

    def test_no_leakage_features(self):
        db = self.database()
        r = generate()[0]
        rows = [r, {**r, "event_id": "d7", "order_id": "d7", "order_date": "2026-02-08"},
                {**r, "event_id": "d8", "order_id": "d8", "order_date": "2026-02-09"}]
        build(rows, "2026-02-07", db)
        self.assertEqual(db.execute("SELECT * FROM feature_day7").fetchall(), [])
        for cutoff in ("2026-02-08", "2026-03-02", "2026-03-03"):
            build(rows, cutoff, db)
            features = db.execute("SELECT feature_cutoff,orders_day7,spend_day7_cents FROM feature_day7")
            self.assertEqual(features.fetchall(), [("2026-02-08", 2, 6000)])
            labels = db.execute("SELECT repeat_30d FROM label_day30").fetchall()
            self.assertEqual(labels, [(1,)] if cutoff == "2026-03-03" else [])
        self.assertNotIn("repeat_30d", [r[1] for r in db.execute("pragma table_info(feature_day7)")])

    def test_agent_rejects_inconsistent_evidence(self):
        original = build(generate())
        for change in ({"numerator": 27, "value": 27 / 64}, {"denominator": 56, "value": 0.5},
                       {"numerator": 14, "denominator": 32}, {"value": None},
                       {"value": 0.44}, {"version": 2}, {"numerator": 28.0}):
            with self.subTest(change=change):
                artifact = deepcopy(original)
                artifact["metrics"][0].update(change)
                self.assert_withheld(artifact)
        artifact = deepcopy(original)
        artifact["cohorts"][0].update(repeaters=7, rate=7 / 16)
        self.assert_withheld(artifact)
        artifact["metrics"][0].update(numerator=27, value=27 / 64)
        self.assert_withheld(artifact)  # Both aggregate levels agree but contradict buyer labels.
        original["customers"][-1]["repeat_30d"] = 1
        self.assert_withheld(original)

    def test_agent_requires_unique_metric_and_buyer_identities(self):
        for key in ("metrics", "customers", "cohorts"):
            with self.subTest(key=key):
                artifact = build(generate())
                artifact[key].append(artifact[key][0])
                self.assert_withheld(artifact)
        for index, value in ((1, 5333.01), (2, 81)):
            artifact = build(generate())
            artifact["metrics"][index]["value"] = value
            self.assert_withheld(artifact)

    def test_agent_no_mutation_or_unsafe_query(self):
        a = build(generate())
        before = deepcopy(a)
        self.assertEqual(answer(a, "DROP TABLE silver_orders")["status"], "abstained")
        self.assertEqual(a, before)
        self.assertEqual(a["trace"]["evidence"][0]["snapshot_id"], a["snapshot"]["id"])
        a["quality"]["checks"][0]["status"] = "fail"
        self.assert_withheld(a)
        before["quality"]["status"] = "fail"
        self.assert_withheld(before)

    def test_boundary_day30_and_cancelled(self):
        r = generate()[0]
        rows = [r, {**r, "order_id": "cancel", "event_id": "cancel", "order_date": "2026-02-02", "status": "cancelled"},
                {**r, "order_id": "day30", "event_id": "day30", "order_date": "2026-03-03"}]
        self.assertIsNone(build(rows, "2026-03-02")["metrics"][0]["value"])
        self.assertEqual(build(rows, "2026-03-03")["metrics"][0]["value"], 1)
        rows[-1]["order_date"] = "2026-03-04"  # day 31
        rows.append({**r, "order_id": "same", "event_id": "same"})
        self.assertEqual(build(rows, "2026-03-04")["metrics"][0]["value"], 0)

    def test_validation(self):
        row = generate()[0]
        for change in ({"amount_cents": True}, {"amount_cents": -1}, {"amount_cents": 2**63},
                       {"order_date": "not-a-date"}, {"event_id": " "}, {"status": "pending"}, {"extra": 0}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                build([{**row, **change}])
        with self.assertRaises(ValueError):
            build([row, {**row, "order_id": "big", "event_id": "big", "amount_cents": 2**63 - 1}])
        with self.assertRaises(ValueError):
            build([row], "20260201")


if __name__ == "__main__":
    unittest.main()
