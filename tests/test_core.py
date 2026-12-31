import unittest
import sqlite3
from copy import deepcopy
from signallake.core import build, generate, answer, AS_OF, METRIC

class TestSignalLake(unittest.TestCase):
    def test_deterministic_and_order_independent(self):
        rows=generate()
        self.assertEqual(build(rows),build(list(reversed(rows))))
    def test_replay_same_snapshot(self):
        db=sqlite3.connect(":memory:")
        first=build(generate(),db=db)
        second=build(generate(),db=db)
        self.assertEqual(first,second)
        self.assertGreater(len(first["customers"]),0)
    def test_duplicate_conflict_fails_without_previous_mutation(self):
        db=sqlite3.connect(":memory:")
        build(generate(),db=db)
        rows=generate()
        rows.append({**rows[0],"amount_cents":999})
        with self.assertRaises(ValueError): build(rows,db=db)
        self.assertGreater(db.execute("select count(*) from silver_orders").fetchone()[0],0)
    def test_denominator_and_revenue_reconcile(self):
        x=build(generate())
        m=x["metrics"][0]
        self.assertEqual(m["denominator"],sum(c["matured"] for c in x["customers"]))
        self.assertEqual(m["numerator"],sum(c["repeat_30d"] or 0 for c in x["customers"]))
        self.assertAlmostEqual(sum(d["revenue"] for d in x["revenue_daily"]),x["metrics"][1]["value"])
        self.assertTrue(any(c["repeat_30d"] is None for c in x["customers"]))
    def test_zero_denominator(self):
        x=build([],AS_OF);self.assertIsNone(x["metrics"][0]["value"])
    def test_future_does_not_change_metric_or_snapshot(self):
        rows=generate()
        a=build(rows)
        rows.append({**rows[0],"event_id":"future","order_id":"future","order_date":"2027-01-01","amount_cents":999999})
        b=build(rows)
        self.assertEqual(a["snapshot"],b["snapshot"])
        self.assertEqual(a["metrics"],b["metrics"])
        self.assertEqual(a["customers"],b["customers"])
    def test_no_leakage_features(self):
        rows=generate()
        db=sqlite3.connect(":memory:")
        build(rows,db=db)
        first=db.execute("select * from feature_day7 order by customer_id").fetchall()
        cid=rows[0]["customer_id"]
        rows.append({**rows[0],"event_id":"late","order_id":"late","customer_id":cid,"order_date":"2026-02-25","amount_cents":98765})
        build(rows,db=db)
        self.assertEqual([tuple(r) for r in first],[tuple(r) for r in db.execute("select * from feature_day7 order by customer_id")])
        self.assertNotIn("repeat_30d",[r[1] for r in db.execute("pragma table_info(feature_day7)")])
    def test_agent_no_mutation_or_unsafe_query(self):
        a=build(generate()); before=deepcopy(a)
        self.assertEqual(answer(a,"DROP TABLE silver_orders")["status"],"abstained")
        self.assertEqual(a,before)
        self.assertEqual(a["trace"]["evidence"][0]["snapshot_id"],a["snapshot"]["id"])
        a["quality"]["status"]="fail"
        self.assertEqual(answer(a,"What is the 30-day repeat purchase rate?")["status"],"abstained")
    def test_boundary_day30_and_cancelled(self):
        r=generate()[0];rows=[r,{**r,"order_id":"cancel","event_id":"cancel","order_date":"2026-02-02","status":"cancelled"},
          {**r,"order_id":"day30","event_id":"day30","order_date":"2026-03-03"}]
        a=build(rows,"2026-03-02")
        self.assertIsNone(a["metrics"][0]["value"])
        b=build(rows,"2026-03-03")
        self.assertEqual(b["metrics"][0]["value"],1)
    def test_validation(self):
        with self.assertRaises(ValueError): build([{**generate()[0],"amount_cents":True}])
        with self.assertRaises(ValueError): build([{**generate()[0],"order_date":"not-a-date"}])
if __name__=="__main__": unittest.main()
