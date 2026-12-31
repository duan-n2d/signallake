"""Cross-check interactive answers against the warehouse and reviewed JSON."""
import json
import sqlite3
import unittest
from contextlib import closing
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from signallake.core import answer, build, generate


class TestWorkbench(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads((Path(__file__).resolve().parents[1] / "data/artifacts/demo.json")
                              .read_text(encoding="utf-8"))

    def evidence(self, text):
        trace = answer(self.data, text)
        self.assertEqual(trace["status"], "answered", trace)
        self.assertEqual(trace["action"], "none")
        result, = trace["evidence"]
        self.assertEqual(result["snapshot_id"], self.data["snapshot"]["id"])
        return result

    def test_warehouse_and_reviewed_snapshot_agree(self):
        with closing(sqlite3.connect(":memory:")) as db:
            self.assertEqual(build(generate(), db=db), self.data)
            for question in ("total purchase lastweek", "Doanh thu 7 ngày qua", "AOV in June", "orders"):
                with self.subTest(question=question):
                    result = self.evidence(question)
                    period = result["plan"]["period"]
                    expected = db.execute("""
                        SELECT order_date, count(*), sum(amount_cents)
                        FROM silver_orders
                        WHERE status='completed' AND order_date BETWEEN ? AND ?
                        GROUP BY order_date ORDER BY order_date
                    """, (period["start"], period["end"])).fetchall()
                    self.assertEqual(result["rows"], [
                        {"date": day, "order_count": n, "revenue": cents / 100} for day, n, cents in expected
                    ])
                    orders = sum(r[1] for r in expected)
                    revenue = sum(r[2] for r in expected) / 100
                    self.assertEqual(result["totals"], {"orders": orders, "revenue": revenue, "aov": revenue / orders})

    def test_first_order_filters_and_null_ratio(self):
        result = self.evidence("Tỷ lệ mua lại 30 ngày kênh web VN")
        self.assertEqual(result["rows"], [row for row in self.data["customers"]
                                          if row["country"] == "VN" and row["channel"] == "web"])
        self.assertEqual((result["numerator"], result["denominator"], result["value"]), (8, 12, 8 / 12))
        june = self.evidence("June cohort repeat rate")
        self.assertIsNone(june["value"])
        self.assertEqual((june["totals"]["observed"], june["denominator"]), (16, 0))

    def test_unsupported_queries_and_missing_runtime_fail_closed(self):
        before = deepcopy(self.data)
        for text in ("web revenue last week", "orders July", "orders; SELECT * FROM silver_orders"):
            trace = answer(self.data, text)
            self.assertEqual((trace["status"], trace["action"], trace["evidence"]), ("abstained", "none", []))
        self.assertEqual(self.data, before)
        with patch("signallake.core.subprocess.run", side_effect=FileNotFoundError):
            self.assertEqual(build(generate()), self.data)
            self.assertEqual(answer(self.data, "revenue")["status"], "abstained")

    def test_inconsistent_amounts_counts_or_dates_withhold_answers(self):
        for source, field, value in (("customers", "total_revenue", 1), ("customers", "orders", 0),
                                     ("revenue_daily", "order_count", 17), ("revenue_daily", "date", "2026-02-02")):
            with self.subTest(field=field):
                broken = deepcopy(self.data)
                broken[source][0][field] = value
                trace = answer(broken, "orders")
                self.assertEqual(trace["status"], "abstained")
                self.assertEqual(trace["evidence"], [])
                self.assertEqual(trace["steps"][-1]["tool"], "verify_evidence")
