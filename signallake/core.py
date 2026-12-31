"""Deterministic, local-only semantic warehouse and illustrative agent."""
import hashlib
import json
import math
import re
import sqlite3
import subprocess
from collections import defaultdict
from contextlib import contextmanager
from copy import deepcopy
from datetime import date, timedelta
from pathlib import Path

METRIC = {
    "id": "ru1_conversion_rate_30d", "version": 1,
    "label": "30-day repeat purchase rate", "unit": "fraction",
    "description": "Fraction of first observed buyers with a second distinct completed order on days 1-30, among cohorts whose 30-day window is complete.",
    "numerator": "repeaters", "denominator": "eligible matured buyers",
    "dimensions": ["cohort_month", "channel", "country", "first_order_value_band"],
    "rules": {"observation_window_days": 30, "exclude_cancelled_orders": True, "require_complete_window": True, "zero_denominator": None, "same_day_repeat": "excluded (date-only grain)"},
}
AS_OF = "2026-06-30"
LINEAGE = [
    {"source": "synthetic_orders", "target": "bronze_orders", "contract": "immutable event identity; exact duplicates collapse in silver"},
    {"source": "bronze_orders", "target": "silver_orders", "contract": "validated completed/cancelled order event; observed as-of"},
    {"source": "silver_orders", "target": "gold_customer_360", "contract": "one row per observed completed-order buyer"},
    {"source": "gold_customer_360", "target": "gold_retention_cohort", "contract": "mature denominator; no future labels"},
    {"source": "silver_orders", "target": "gold_revenue_daily", "contract": "completed orders, integer cents before aggregation"},
    {"source": "silver_orders", "target": "feature_day7", "contract": "orders at days 0-7; labels separate at day 30"},
    {"source": "gold_retention_cohort", "target": "semantic_metrics", "contract": "versioned metric id; numerator and denominator persisted"},
]
def canonical(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
def generate():
    rows = []
    for month in (2, 3, 4, 5, 6):
        for i in range(16):
            cid = f"SYN-{month:02d}-{i:03d}"
            day = date(2026, month, 1) + timedelta(days=i % 11)
            amount = 3000 + 500 * (i % 9)
            channel = ("web", "store", "crm")[i % 3]
            country = ("VN", "SG")[i % 2]
            def order(seq, d, cents, status="completed"):
                oid = f"{cid}-{seq}"
                return dict(event_id=f"EV-{oid}", order_id=oid, customer_id=cid,
                            order_date=d.isoformat(), amount_cents=cents, status=status,
                            channel=channel, country=country)
            rows.append(order(1, day, amount))
            if i % 4 == 0 or (month <= 4 and i % 4 == 1):
                rows.append(order(2, day + timedelta(days=7 + i % 19), 2200 + i * 100))
            if i % 5 == 0:
                rows.append(order(3, day + timedelta(days=4), 1800, "cancelled"))
            if i % 7 == 0:
                rows.append(order(4, day + timedelta(days=40), 5000))
    rows.append(dict(rows[0])) # source re-delivery
    return rows

FIELDS = ("event_id", "order_id", "customer_id", "order_date", "amount_cents", "status", "channel", "country")
TABLES = ("bronze_orders", "silver_orders", "gold_customer_360", "gold_retention_cohort",
          "gold_revenue_daily", "feature_day7", "label_day30")
MAX_CENTS = 2**63 - 1  # SQLite INTEGER and sum() over nonnegative cents


def _parse_date(value):
    # SQL and the as-of filter compare ISO dates as text.
    parsed = date.fromisoformat(value) if isinstance(value, str) else None
    if parsed is None or parsed.isoformat() != value:
        raise ValueError("expected YYYY-MM-DD")
    return parsed


def validate(rows):
    by_event, by_order = {}, {}
    for r in rows:
        if not isinstance(r, dict) or r.keys() != set(FIELDS):
            raise ValueError("invalid schema")
        if any(not isinstance(r[k], str) or not r[k].strip() for k in FIELDS if k != "amount_cents"):
            raise ValueError("missing identity or dimension")
        _parse_date(r["order_date"])
        cents = r["amount_cents"]
        if type(cents) is not int or not 0 <= cents <= MAX_CENTS or r["status"] not in ("completed", "cancelled"):
            raise ValueError("invalid amount/status")
        for mapping, key in ((by_event, "event_id"), (by_order, "order_id")):
            if r[key] in mapping and mapping[r[key]] != r:
                raise ValueError("conflicting immutable identity")
            mapping[r[key]] = r
    return sorted(by_event.values(), key=lambda r: r["event_id"])

DDL = """
CREATE TABLE bronze_orders(event_id TEXT,order_id TEXT,customer_id TEXT,order_date TEXT,amount_cents INTEGER,status TEXT,channel TEXT,country TEXT);
CREATE TABLE silver_orders(event_id TEXT PRIMARY KEY,order_id TEXT UNIQUE,customer_id TEXT,order_date TEXT,amount_cents INTEGER,status TEXT,channel TEXT,country TEXT);
CREATE TABLE gold_customer_360 AS
WITH purchased AS (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY customer_id ORDER BY order_date,order_id) rn
 FROM silver_orders WHERE status='completed'
), firsts AS (SELECT * FROM purchased WHERE rn=1)
SELECT f.customer_id,f.order_date first_order_date,f.channel,f.country,f.amount_cents first_order_cents,
 count(p.order_id) orders,sum(p.amount_cents) total_revenue_cents,
 CASE WHEN date(f.order_date,'+30 days')<=:as_of THEN 1 ELSE 0 END matured,
 CASE WHEN date(f.order_date,'+30 days')<=:as_of THEN
      max(CASE WHEN p.order_date>f.order_date AND p.order_date<=date(f.order_date,'+30 days') THEN 1 ELSE 0 END) END repeat_30d,
 CASE WHEN f.amount_cents<5000 THEN 'under_50' ELSE '50_plus' END first_order_value_band
FROM firsts f JOIN purchased p USING(customer_id)
GROUP BY f.customer_id,f.order_date,f.channel,f.country,f.amount_cents;
CREATE TABLE gold_retention_cohort AS
SELECT substr(first_order_date,1,7) cohort_month,
 sum(matured) eligible,coalesce(sum(repeat_30d),0) repeaters,
 CAST(sum(repeat_30d) AS REAL)/nullif(sum(matured),0) rate,
 count(*) observed
FROM gold_customer_360 GROUP BY 1;
CREATE TABLE gold_revenue_daily AS
SELECT order_date date,sum(amount_cents) revenue_cents,count(*) order_count
FROM silver_orders WHERE status='completed' GROUP BY 1;
CREATE TABLE feature_day7 AS
SELECT g.customer_id,g.first_order_date,date(g.first_order_date,'+7 days') feature_cutoff,
 count(s.order_id) orders_day7, sum(s.amount_cents) spend_day7_cents,g.channel,g.country,g.first_order_value_band
FROM gold_customer_360 g JOIN silver_orders s ON s.customer_id=g.customer_id AND s.status='completed' AND s.order_date<=date(g.first_order_date,'+7 days')
WHERE date(g.first_order_date,'+7 days')<=:as_of GROUP BY g.customer_id;
CREATE TABLE label_day30 AS
SELECT customer_id,repeat_30d FROM gold_customer_360 WHERE matured=1;
"""
def records(db, sql, args=()):
    return [dict(r) for r in db.execute(sql, args)]


@contextmanager
def _rebuild(db):
    # SQLite's implicit transaction can start at INSERT, after the destructive DDL.
    # A savepoint also leaves any enclosing caller transaction under caller control.
    db.execute("SAVEPOINT signallake_build")
    try:
        yield
        db.execute("RELEASE signallake_build")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK TO signallake_build")
            db.execute("RELEASE signallake_build")
        raise


def build(rows, as_of=AS_OF, db=None):
    """A disposable snapshot. Validate first, then build all layers. Caller owns db."""
    _parse_date(as_of)
    rows = list(rows)
    unique = validate(rows)
    observed = [r for r in unique if r["order_date"] <= as_of]
    if sum(r["amount_cents"] for r in observed if r["status"] == "completed") > MAX_CENTS:
        raise ValueError("completed revenue exceeds SQLite integer range")
    # Only as-of-visible data enters the published snapshot fingerprint.
    snapshot_id = hashlib.sha256(canonical({"as_of": as_of, "rows": observed, "metric": METRIC}).encode()).hexdigest()[:20]
    own = db is None
    db = db or sqlite3.connect(":memory:")
    previous_factory = db.row_factory
    db.row_factory = sqlite3.Row
    try:
        with _rebuild(db):
            for table in reversed(TABLES):
                db.execute(f"DROP TABLE IF EXISTS {table}")
            statements = [s.strip() for s in DDL.split(";") if s.strip()]
            for statement in statements[:2]:
                db.execute(statement)
            ins = "INSERT INTO {} VALUES("+",".join("?" for _ in FIELDS)+")"
            db.executemany(ins.format("bronze_orders"), [tuple(r[k] for k in FIELDS) for r in rows])
            db.executemany(ins.format("silver_orders"), [tuple(r[k] for k in FIELDS) for r in observed])
            for statement in statements[2:]:
                db.execute(statement, {"as_of": as_of})
            result = export(db, as_of, snapshot_id, len(rows)-len(unique), len(unique)-len(observed))
        return result
    finally:
        db.row_factory = previous_factory
        if own:
            db.close()

def export(db, as_of, snapshot_id, duplicate_count, future_count):
    cohorts = records(db, "SELECT * FROM gold_retention_cohort ORDER BY cohort_month")
    eligible = sum(c["eligible"] for c in cohorts)
    repeats = sum(c["repeaters"] for c in cohorts)
    revenue = records(db, "SELECT date,revenue_cents/100.0 revenue,order_count FROM gold_revenue_daily ORDER BY date")
    customers = records(db, """SELECT customer_id,first_order_date,channel,country,
        first_order_cents/100.0 first_order_value,first_order_value_band,orders,
        total_revenue_cents/100.0 total_revenue,matured,repeat_30d FROM gold_customer_360 ORDER BY customer_id""")
    total_cents = db.execute("SELECT coalesce(sum(amount_cents),0) FROM silver_orders WHERE status='completed'").fetchone()[0]
    gold_cents = db.execute("SELECT coalesce(sum(revenue_cents),0) FROM gold_revenue_daily").fetchone()[0]
    checks = [
        {"name":"duplicate re-delivery removed","status":"pass","count":duplicate_count},
        {"name":"future events excluded","status":"pass","count":future_count},
        {"name":"silver unique order grain","status":"pass","count":db.execute("SELECT count(*) FROM silver_orders").fetchone()[0]},
        {"name":"revenue reconciliation (cents difference)","status":"pass" if total_cents==gold_cents else "fail","count":total_cents-gold_cents},
        {"name":"immature customers excluded from denominator","status":"pass","count":len(customers)-eligible},
    ]
    def metric(id,label,value,unit,numerator=None,denominator=None):
        return dict(id=id,label=label,version=1,value=value,unit=unit,numerator=numerator,denominator=denominator)
    artifact = {
        "schema_version":1,
        "snapshot":{"id":snapshot_id,"as_of":as_of,"synthetic":True,"currency":"fictional units"},
        "metrics":[metric(METRIC["id"],METRIC["label"],repeats/eligible if eligible else None,"fraction",repeats,eligible),
                   metric("observed_revenue","Observed completed-order revenue",total_cents/100,"units"),
                   metric("observed_customers","Observed customers",len(customers),"count")],
        "metric_definition":deepcopy(METRIC), "cohorts":cohorts,"revenue_daily":revenue,"customers":customers,
        "quality":{"status":"pass" if all(c["status"]=="pass" for c in checks) else "fail","checks":checks,"lineage":deepcopy(LINEAGE)},
        "tables":[{"name":t, "rows":db.execute(f"SELECT count(*) FROM {t}").fetchone()[0],
                   "columns":[r[1] for r in db.execute(f"PRAGMA table_info({t})")]} for t in TABLES],
        "features": {"grain":"customer at day 7", "label_boundary":"day 30, matured only", "state":"offline feature table; no fitted model"},
    }
    artifact["trace"] = _recorded_trace(artifact)
    return artifact

def query_metric(artifact, metric_id):
    matches = [m for m in artifact["metrics"] if m["id"] == metric_id]
    if len(matches) != 1:
        raise ValueError("unknown or ambiguous metric")
    return {**matches[0], "snapshot_id":artifact["snapshot"]["id"]}


def _matches_rate(numerator, denominator, value, repeats, eligible):
    if type(numerator) is not int or type(denominator) is not int:
        return False
    if (numerator, denominator) != (repeats, eligible):
        return False
    if eligible == 0:
        return value is None
    return type(value) in (int, float) and value == repeats / eligible


def _verify_totals(artifact, as_of):
    buyers = artifact["customers"]
    count = query_metric(artifact, "observed_customers")["value"]
    if type(count) is not int or count != len(buyers):
        return False
    daily = artifact["revenue_daily"]
    dates = [_parse_date(row["date"]) for row in daily]
    if dates != sorted(set(dates)) or (dates and dates[-1] > as_of):
        return False
    for rows, orders, amount in ((daily, "order_count", "revenue"), (buyers, "orders", "total_revenue")):
        if any(type(r[orders]) is not int or r[orders] < 1 or type(r[amount]) not in (int, float)
               or not math.isfinite(r[amount]) or r[amount] < 0 for r in rows):
            return False
    if sum(r["order_count"] for r in daily) != sum(r["orders"] for r in buyers):
        return False
    revenue = query_metric(artifact, "observed_revenue")["value"]
    # The JSON contains floating-point units. Allow only rounding from conversion out of cents.
    total = math.fsum(row["revenue"] for row in daily)
    return (type(revenue) in (int, float) and math.isfinite(revenue)
            and math.isclose(revenue, total, rel_tol=1e-15)
            and math.isclose(revenue, math.fsum(r["total_revenue"] for r in buyers), rel_tol=1e-15))


def _verify_repeat(artifact, metric):
    """Reconcile each cohort and the published ratio against individual buyer labels."""
    snapshot = artifact["snapshot"]
    if (artifact["schema_version"] != 1 or artifact["metric_definition"] != METRIC
            or snapshot["synthetic"] is not True or not re.fullmatch(r"[0-9a-f]{20}", snapshot["id"])
            or metric["snapshot_id"] != snapshot["id"]
            or any(metric[k] != METRIC[k] for k in ("id", "version", "unit", "label"))):
        return False

    as_of = _parse_date(snapshot["as_of"])
    if not _verify_totals(artifact, as_of):
        return False
    window = METRIC["rules"]["observation_window_days"]
    labels = defaultdict(list)
    seen = set()
    for buyer in artifact["customers"]:
        cid, label = buyer["customer_id"], buyer["repeat_30d"]
        age = (as_of - _parse_date(buyer["first_order_date"])).days
        if not isinstance(cid, str) or not cid.strip() or cid in seen or age < 0:
            return False
        seen.add(cid)
        if type(buyer["matured"]) is not int or buyer["matured"] != int(age >= window):
            return False
        if buyer["matured"]:
            if type(label) is not int or label not in (0, 1):
                return False
        elif label is not None:
            return False
        labels[buyer["first_order_date"][:7]].append(label)

    repeats = eligible = 0
    for cohort in artifact["cohorts"]:
        group = labels.pop(cohort["cohort_month"])
        n, d = group.count(1), len(group) - group.count(None)
        if cohort["observed"] != len(group):
            return False
        if not _matches_rate(cohort["repeaters"], cohort["eligible"], cohort["rate"], n, d):
            return False
        repeats += n
        eligible += d
    return not labels and _matches_rate(
        metric["numerator"], metric["denominator"], metric["value"], repeats, eligible)


def _checked_trace(artifact, question):
    trace={"question":question,"status":"abstained","steps":[],"answer":"","evidence":[],"action":"none"}
    quality = artifact.get("quality")
    passed = (isinstance(quality, dict) and quality.get("status") == "pass"
              and isinstance(quality.get("checks"), list) and quality["checks"]
              and all(isinstance(c, dict) and c.get("status") == "pass" for c in quality["checks"]))
    trace["steps"].append({"tool":"check_data_quality","status":"pass" if passed else "fail","output":"Pinned snapshot quality checked."})
    if not passed:
        trace["answer"]="Withheld: snapshot data quality failed."
        return trace, None
    try:
        m = query_metric(artifact, METRIC["id"])
        verified = _verify_repeat(artifact, m)
    except (KeyError, TypeError, ValueError, OverflowError):
        verified = False
    if not verified:
        trace["steps"].append({"tool":"verify_evidence","status":"fail","output":"Inconsistent or missing snapshot evidence."})
        trace["answer"] = "Withheld because the snapshot evidence could not be verified."
        return trace, None
    return trace, m


def _recorded_trace(artifact):
    """Keep the reviewed v1 Agent Studio recording reproducible with Python alone."""
    trace, m = _checked_trace(artifact, "What is the 30-day repeat purchase rate?")
    if m is None:
        return trace
    trace["steps"].append({"tool":"describe_metric","status":"pass","output":METRIC["description"]})
    trace["steps"].append({"tool":"query_metric","status":"pass","output":f'{m["numerator"]}/{m["denominator"]} matured buyers; snapshot {m["snapshot_id"]}'})
    trace["evidence"].append({"metric_id":m["id"],"snapshot_id":m["snapshot_id"],"value":m["value"]})
    trace["steps"].append({"tool":"verify_evidence","status":"pass","output":"Numerator and denominator agree with versioned metric."})
    trace["status"]="answered"
    trace["answer"]=(f'{m["numerator"]} of {m["denominator"]} matured synthetic buyers repeated within days 1-30 ({m["value"]:.1%}).' if m["value"] is not None else "No matured buyers; repeat-purchase rate is undefined.")+" This is descriptive, not causal. No action taken."
    return trace


def answer(artifact, question):
    """Run the workbench engine on verified data. Only JSON crosses stdin/stdout."""
    trace, metric = _checked_trace(artifact, question)
    if metric is None:
        return trace
    script = Path(__file__).resolve().parents[1] / "ui" / "query-cli.cjs"
    try:
        proc = subprocess.run(
            ["node", str(script)], input=json.dumps({"artifact": artifact, "question": question}, allow_nan=False),
            capture_output=True, encoding="utf-8", check=True, timeout=10,
        )
        result = json.loads(proc.stdout)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        trace["steps"].append({"tool": "query_snapshot", "status": "fail", "output": "Query unavailable."})
        trace["answer"] = "Could not run the local query engine. Check Node.js and the UI source files."
        return trace
    if result["status"] != "answered":
        trace["answer"] = result["message"]
        trace["steps"].append({"tool": "query_snapshot", "status": "abstained", "output": result["kind"]})
        return trace
    trace["status"] = "answered"
    trace["steps"].append({"tool": "query_snapshot", "status": "pass", "output": result["formula"]})
    plan = result["plan"]
    period = plan["period"]
    grain = "Order date" if plan["source"] == "revenue_daily" else "First order date"
    filters = ", ".join(f"{key}={value}" for key, value in plan["filters"].items())
    scope = f'{grain} {period["start"]} to {period["end"]} ({period["label"]})'
    if filters:
        scope += f", {filters}"
    trace["answer"] = f'{result["summary"]}. {scope}. As of {result["as_of"]}. {result["caveat"]}'
    trace["evidence"].append(result)
    return trace


def write_artifact(path, artifact):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix(path.suffix+".tmp")
    temp.write_text(json.dumps(artifact,indent=2,ensure_ascii=True)+"\n",encoding="utf-8")
    temp.replace(path)
