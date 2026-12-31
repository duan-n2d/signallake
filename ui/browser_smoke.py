"""Exercise a disposable export in installed Chrome, with no remote requests."""
import functools
import hashlib
import http.server
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent
APPROVED = {
    "30b3ca63e1a034dd51db57c78303d14f82f6c4d16a176c3ba5fa23b4b3879aa6",
    "e560d3293f576a91a100bd711afa9ad7c02b5dd5a17406ed496a18933faa9fa0",
}
FILES = {"index.html", "style.css", "app.js", "query.js", "data.js", "operations.js", "operations-data.js"}
ROUTES = {
    "overview": "Overview", "ask": "Analytics Workbench", "customers": "Customer 360",
    "operations": "Campaign journey",
    "metrics": "Metric Explorer", "lakehouse": "Lakehouse Explorer",
    "intelligence": "Intelligence Lab", "agents": "Agent Studio", "health": "Data Health",
}


def check_data(artifact):
    raw = artifact.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    assert sha in APPROVED, "Expected the reviewed demo.json"
    d = json.loads(raw)
    assert d["snapshot"] == {"id": "c35f3c161710d231989d", "as_of": "2026-06-30",
                             "synthetic": True, "currency": "fictional units"}
    metrics = {m["id"]: m for m in d["metrics"]}
    rate = metrics["ru1_conversion_rate_30d"]
    assert (rate["numerator"], rate["denominator"], rate["value"]) == (28, 64, 0.4375)
    people = d["customers"]
    assert len({r["customer_id"] for r in people}) == len(people) == metrics["observed_customers"]["value"] == 80
    assert sum(r["matured"] for r in people) == 64
    assert sum(r["repeat_30d"] == 1 for r in people) == 28
    assert all((r["repeat_30d"] is None) == (r["matured"] == 0) for r in people)
    for cohort in d["cohorts"]:
        rows = [r for r in people if r["first_order_date"].startswith(cohort["cohort_month"])]
        n = sum(r["matured"] for r in rows)
        k = sum(r["repeat_30d"] == 1 for r in rows)
        assert (cohort["observed"], cohort["eligible"], cohort["repeaters"]) == (len(rows), n, k)
        assert cohort["rate"] == (k / n if n else None)
    daily = d["revenue_daily"]
    assert len(daily) == 87
    assert sum(r["order_count"] for r in daily) == sum(r["orders"] for r in people) == 124
    assert sum(r["revenue"] for r in daily) == sum(r["total_revenue"] for r in people) == 5333
    assert metrics["observed_revenue"]["value"] == 5333
    assert d["trace"]["evidence"] == [{"metric_id": rate["id"], "snapshot_id": d["snapshot"]["id"],
                                      "value": 0.4375}]
    assert d["trace"]["action"] == "none"
    print(f"PASS SHA-256 {sha} · 80 observed · 28/64 = 43.75% · 5,333 fictional units", flush=True)
    return d


def check_export(artifact, tmp, data):
    out = tmp / "site"
    cmd = ["node", ROOT / "export.mjs"]
    subprocess.run([*cmd, artifact, out], check=True)
    assert {p.name for p in out.iterdir()} == FILES
    for file in FILES - {"data.js", "operations-data.js"}:
        assert (out / file).read_bytes() == (ROOT / file).read_bytes(), file
    script = (out / "data.js").read_text(encoding="utf-8")
    assert script.startswith("window.SIGNALLAKE_DEMO = ") and "<" not in script
    assert json.loads(script.split(" = ", 1)[1].rstrip(";\n")) == data
    ops = (out / "operations-data.js").read_text(encoding="utf-8")
    assert ops.startswith("window.SIGNALLAKE_OPERATIONS = ") and "<" not in ops
    generated = json.loads(subprocess.check_output(["node", ROOT.parent / "operations/build.cjs"]))
    assert json.loads(ops.split(" = ", 1)[1].rstrip(";\n")) == generated
    assert generated["snapshot"]["synthetic"] and generated["snapshot"]["action"] == "none"
    assert generated["snapshot"]["currency"] == "VND" and "R06" not in ops
    alternate = tmp / "other-eol.json"
    raw = artifact.read_bytes()
    alternate.write_bytes(raw.replace(b"\r\n", b"\n") if b"\r\n" in raw else raw.replace(b"\n", b"\r\n"))
    other = tmp / "other-site"
    subprocess.run([*cmd, alternate, other], check=True, capture_output=True)
    for file in FILES:
        assert (out / file).read_bytes() == (other / file).read_bytes()
    assert subprocess.run([*cmd, artifact, out], capture_output=True).returncode != 0
    rejected = tmp / "rejected"
    changed = tmp / "changed.json"
    changed.write_text(json.dumps({**data, "extra": "</script><script>throw 1</script>"}), encoding="utf-8")
    reformatted = tmp / "reformatted.json"
    reformatted.write_text(json.dumps(data), encoding="utf-8")
    for bad in (ROOT / "ui-test-fixture.json", changed, reformatted):
        result = subprocess.run([*cmd, bad, rejected], capture_output=True)
        assert result.returncode != 0 and b"Unapproved artifact" in result.stderr
        assert not rejected.exists()
    print("PASS exact seven-file export, refused overwrite, incomplete fixture and extra payload", flush=True)
    return out


class Static(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def serve(out):
    handler = functools.partial(Static, directory=str(out))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def launch(p):
    return p.chromium.launch(
        channel="chrome", headless=True,
        args=["--disable-background-networking", "--no-proxy-server",
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    )


def open_page(browser, origin, width):
    mobile = width <= 820
    context = browser.new_context(viewport={"width": width, "height": 850}, has_touch=mobile,
                                  is_mobile=mobile, service_workers="block")
    errors, urls = [], []
    allowed = {origin + "/" + name for name in (FILES - {"index.html"}) | {""}}

    def guard(route):
        req = route.request
        url = req.url.split("#")[0]
        urls.append(url)
        if req.method != "GET" or url not in allowed:
            errors.append("Blocked request: " + url)
            route.abort()
        else:
            route.continue_()

    context.route("**/*", guard)
    context.on("requestfailed", lambda req: errors.append("Failed request: " + req.url))
    context.on("response", lambda res: errors.append(str(res.status) + " " + res.url) if not res.ok else None)
    page = context.new_page()
    page.set_default_timeout(5000)
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("websocket", lambda ws: errors.append("WebSocket: " + ws.url))
    response = page.goto(origin + "/#overview")
    assert response is not None and response.status == 200
    assert set(urls) == allowed and not errors, (urls, errors)
    return page, errors, urls


def check_width(page):
    overflow = page.evaluate("""() => [...document.querySelectorAll(
        'html, .rail, .card, .grid, .table-scroll, .controls, input, textarea, .bucket-plot, .analysis, .primary, .bucket-plot strong'
    )].filter(e => e.scrollWidth > e.clientWidth + 1)
      .map(e => [e.tagName, e.className, e.scrollWidth, e.clientWidth])""")
    assert not overflow, (page.url, page.viewport_size, overflow)


def navigate(page, route):
    menu = page.locator("#menu-button")
    link = page.locator(f'[data-view="{route}"]')
    if menu.is_visible():
        menu.tap()
        check_width(page)
        link.tap()
    else:
        link.click()


def check_workbench(page, d):
    view = page.locator("#view")
    question = page.get_by_role("textbox", name="Question")
    run = page.get_by_role("button", name="Run query")
    guide = page.get_by_role("button", name="Supported queries")
    history = page.get_by_role("button", name="History", exact=True)
    rows = page.get_by_role("table", name="Source rows").locator("tbody tr")
    chart = view.get_by_role("img")
    answer = view.locator(".answer")
    stats = view.locator("dd")
    status = view.get_by_role("status")
    dates = view.locator(".interpretation")
    expect(question).to_have_value("total purchase lastweek")
    expect(question).to_have_accessible_description("Deterministic snapshot queries · No live AI")
    expect(answer).to_have_text("1")
    expect(dates).to_contain_text("Jun 22 – 28, 2026")
    expect(dates).to_contain_text("Previous week · Mon–Sun")
    expect(view.locator(".math")).to_have_text("Σ order_count = 1")
    expect(stats).to_have_text(["30 u", "30 u"])
    expect(view.locator(".evidence")).to_contain_text("revenue_daily")
    expect(rows).to_have_count(1)
    expect(rows.locator("td")).to_have_text(["2026-06-24", "1", "30"])
    expect(view.locator(".bucket-plot strong")).to_have_text(["0", "0", "1", "0", "0", "0", "0"])
    expect(chart).to_have_attribute("aria-label", re.compile("Jun 24, 2026 · 1"))
    expect(status).to_contain_text("1 completed order · 30 fictional units")
    assert "connect-src 'none'" in page.locator('meta[http-equiv=Content-Security-Policy]').get_attribute("content")

    # Native controls, keyboard disclosure, selection, submission and stale-answer removal.
    guide.press("Enter")
    expect(guide).to_have_attribute("aria-expanded", "true")
    expect(view.locator(".guide")).to_contain_text("Daily totals have no buyer fields")
    check_width(page)
    guide.press("Escape")
    expect(guide).to_be_focused()
    expect(guide).to_have_attribute("aria-expanded", "false")
    guide.press("Tab")
    expect(history).to_be_focused()
    history.press("Tab")
    expect(question).to_be_focused()
    question.fill("Doanh thu 7 ngày qua")
    expect(answer).to_have_count(0)
    expect(rows).to_have_count(0)
    question.press("Tab")
    expect(run).to_be_focused()
    run.press("Space")
    expect(question).to_be_focused()
    expect(dates).to_contain_text("Jun 24 – 30, 2026")
    expect(dates).to_contain_text("Trailing 7 days")
    expect(answer).to_have_text("30 u")
    expect(view.locator(".bucket-plot strong")).to_have_text(["30", "0", "0", "0", "0", "0", "0"])

    def submit(text):
        question.fill(text)
        question.press("Enter")
        check_width(page)

    submit(d["trace"]["question"])
    expect(answer).to_have_text("43.75%")
    expect(view.locator(".math")).to_have_text("28 repeaters ÷ 64 eligible = 43.75%")
    expect(stats).to_have_text(["80", "64", "28"])
    expect(rows).to_have_count(80)
    expect(view.locator(".bucket-plot strong")).to_have_text(["50%", "50%", "50%", "25%", "N/A"])
    expect(view.locator(".source-snapshot")).to_have_text(d["snapshot"]["id"])
    expect(view.get_by_role("region", name="Scroll evidence rows")).to_have_attribute("tabindex", "0")
    submit("Tỷ lệ mua lại trong 30 ngày tháng 6")
    expect(answer).to_have_text("N/A")
    expect(stats).to_have_text(["16", "0", "0"])
    expect(view.locator(".math")).to_have_text("0 repeaters ÷ 0 eligible = N/A")
    expect(view).to_contain_text("No eligible buyers. The rate is undefined.")
    expect(rows).to_have_count(16)
    expect(rows.get_by_text("Pending", exact=True)).to_have_count(16)
    submit("observed repeat rate")
    expect(answer).to_have_text("50%")
    expect(view.locator(".math")).to_have_text("40 with 2+ orders ÷ 80 observed = 50%")
    expect(rows.first.locator("td").last).to_have_text("3")
    submit("VN web repeat rate")
    expect(dates).to_contain_text("Country · VN")
    expect(dates).to_contain_text("Channel · web")
    expect(answer).to_have_text("66.67%")
    expect(stats).to_have_text(["15", "12", "8"])
    expect(rows).to_have_count(15)
    expect(rows.first.locator("td")).to_have_text(["SYN-02-000", "2026-02-01", "web", "VN", "under_50", "1", "1"])
    submit("June AOV")
    expect(view.locator(".math")).to_have_text("1027 u ÷ 23 orders ≈ 44.65 u")
    expect(rows).to_have_count(16)
    submit("orders today")
    expect(answer).to_have_text("0")
    expect(stats).to_have_text(["0 u", "N/A"])
    expect(view).to_contain_text("No matching rows")
    submit("revenue from 2026-06-15 to 2026-06-21")
    expect(answer).to_have_text("110 u")
    expect(rows.locator("td:first-child")).to_have_text(["2026-06-16", "2026-06-17", "2026-06-21"])
    submit("How many first observed orders in June?")
    expect(answer).to_have_text("16")
    expect(rows).to_have_count(16)
    expect(view.locator(".bucket-plot strong")).to_have_text(["12", "4", "0", "0", "0"])
    submit("total first observed order value in June")
    expect(answer).to_have_text("765 u")
    expect(view.locator(".math")).to_have_text("Σ first_order_value = 765 u")
    expect(rows.first.locator("td").last).to_have_text("30")
    submit("Doanh thu từ tháng 5")
    expect(answer).to_have_text("2,054 u")
    expect(view.locator(".bucket-plot strong")).to_have_text(["1,027", "1,027"])
    submit("orders for web buyers")
    expect(answer).to_have_text("47")
    for text, reason in [
        ("orders for web buyers first observed in June", "Clarify the question"),
        ("revenue for web customers first observed in June", "Clarify the question"),
        ("How many orders, web buyers?", "Clarify the question"),
        ("How many orders and web buyers?", "Clarify the question"),
        ("buyers with 2+ orders during May", "Different data grains"),
        ("Khách hàng có ít nhất 2 đơn trong tháng 5", "Different data grains"),
        ("unsupported", "Unsupported question"),
        ("sales", "Clarify the question"),
        ("orders 2026-07", "Outside snapshot coverage"),
        ("web orders last week", "Different data grains"),
        ("SELECT * FROM customers", "Unsupported question"),
    ]:
        submit(text)
        expect(view.locator(".abstention")).to_contain_text(reason)
        expect(view.locator(".report, .evidence")).to_have_count(0)
        expect(answer).to_have_count(0)
        expect(chart).to_have_count(0)
        expect(rows).to_have_count(0)
        expect(status).to_contain_text(reason)

    hostile = '<img src=x onerror="window.attacked=1"><script>alert(1)</script>'
    question.fill(hostile)
    run.click()
    expect(status).to_contain_text("Unsupported question")
    history.press("Space")
    recent = view.locator(".recent")
    expect(recent).to_be_visible()
    assert history.evaluate("""button => {
        const targets = button.ariaControlsElements;
        return targets.length === 1 && targets[0] === document.querySelector('#view .recent')
            && document.querySelectorAll('[id="' + button.getAttribute('aria-controls') + '"]').length === 1;
    }""")
    expect(recent.get_by_role("button")).to_have_count(7)  # six queries and Clear
    expect(recent.get_by_role("button").first).to_have_text(hostile)
    expect(view.locator("img,script")).to_have_count(0)
    assert page.evaluate("window.attacked === undefined")
    check_width(page)
    recent.get_by_role("button").first.press("Enter")
    expect(question).to_be_focused()
    expect(question).to_have_value(hostile)
    expect(history).to_have_attribute("aria-expanded", "false")
    view.get_by_role("button", name="June cohort repeat rate").click()
    expect(answer).to_have_text("N/A")
    history.click()
    recent.get_by_role("button", name="Clear history").click()
    expect(history).to_be_focused()
    history.click()
    expect(recent).to_contain_text("No recent queries")
    history.press("Escape")
    guide.click()
    view.get_by_role("button", name="May cohort web repeat rate").click()
    expect(answer).to_have_text("33.33%")
    expect(rows).to_have_count(6)
    expect(guide).to_have_attribute("aria-expanded", "false")


def check_assignment_delay(page):
    # Re-render the same route with point-in-time builds. The exported data stays untouched.
    reports = json.loads(subprocess.check_output(["node", "-e", """
        const {generate} = require('./operations/fixture.cjs');
        const {build} = require('./operations/build.cjs');
        const rows = generate();
        rows.assignments.find(a => a.id === 'H02').known = '2026-05-04T09:30';
        console.log(JSON.stringify(['09:26', '09:30'].map(t => build(rows, '2026-05-04T' + t))));
    """], cwd=ROOT.parent))
    replace = """report => {
        window.SIGNALLAKE_OPERATIONS = report;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    }"""
    saved = page.evaluate("window.SIGNALLAKE_OPERATIONS")
    view = page.locator("#view")
    try:
        page.evaluate(replace, reports[0])
        expect(view.get_by_role("status")).to_contain_text("Metrics are withheld")
        expect(view.locator("textarea, button, progress, table, .results, .ops-answer, .ops-history")).to_have_count(0)
        expect(view).not_to_contain_text("VND")
        page.evaluate(replace, reports[1])
        expect(view.locator(".ops-history")).to_contain_text("25 min · missed")
        expect(view.locator(".ops-history")).to_contain_text("Arrived 05-04 · 09:30")
        expect(view.locator(".ops-history .attempt")).to_contain_text("E02 / East / Flex")
        check_width(page)
    finally:
        page.evaluate(replace, saved)


def check_operations(page):
    view = page.locator("#view")
    expect(page.locator("#as-of")).to_have_attribute("datetime", "2026-06-30T23:59+07:00")
    expect(page.locator("#source-id")).to_have_text(re.compile("^ops-[0-9a-f]{16}$"))
    expect(view.locator(".ops-bar strong")).to_have_text(["60,000", "20,000", "140,000", "170,000"])
    expect(view.locator(".ops-bar.lower b")).to_have_text(["B", "A"])
    expect(view.locator(".ops-funnel strong")).to_have_text(["3", "2", "2", "2", "1"])
    history = view.locator(".ops-history")
    for label in ["M01 · Campaign A · AD2", "09:00", "09:12", "09:25", "25 min · missed",
                  "E02 / East / Flex", "SKU-2", "V10", "RU3+"]:
        expect(history).to_contain_text(label)
    view.get_by_text("Ask about both campaigns", exact=False).click()
    question = view.get_by_role("textbox", name="Operations question")
    answer = view.get_by_role("status")
    question.fill("Tổng chi phí mỗi khách mua lại?")
    question.press("Enter")
    expect(answer).to_contain_text("140,000 ÷ 1 = 140,000 VND")
    expect(answer).to_contain_text("L03")
    for text, reason in [
        ("Tổng chi phí mời khách mua lại", "Choose one question"),
        ("Tong chi phi moi khach mua lai", "Choose one question"),
        ("Ad CPL".ljust(120) + " for E01", "120"),
        ("Chi phí quảng cáo mỗi lead".ljust(120) + " cho E01", "120"),
    ]:
        question.fill(text)
        expect(question).to_have_value(text)
        expect(answer).to_be_empty()
        question.press("Enter")
        expect(answer).to_contain_text(reason)
        expect(answer).not_to_contain_text("VND")
        expect(view.locator(".ops-answer strong, progress, table, .ops-funnel, .ops-history, .ops-buttons")).to_have_count(0)
        expect(view).not_to_contain_text("Reconciliation across campaigns")
        check_width(page)
        view.get_by_role("button", name="Ad CPL", exact=True).click()
        expect(answer).to_contain_text("20,000 VND")
        expect(view.locator(".ops-bar")).to_have_count(4)
    question.fill("Ad CPL E01")
    expect(answer).to_be_empty()
    question.press("Enter")
    expect(answer).to_contain_text("Choose one question")
    view.get_by_role("button", name="First attempt SLA").click()
    expect(answer).to_contain_text("L01 25 min · missed")
    view.get_by_role("button", name="Campaign B").click()
    expect(view.locator(".ops-funnel strong")).to_have_text(["5", "4", "2", "1", "1"])
    view.get_by_text("Inspect ad spend", exact=False).click()
    expect(view.get_by_role("table", name="Ad spend in VND").locator("tbody tr")).to_have_count(3)
    expect(view.get_by_role("table", name="Form to CRM links")).to_contain_text("No link")
    expect(view.get_by_role("table", name="Logged outreach in VND")).to_contain_text("70,000")
    view.get_by_role("button", name="L04 · Pending NU").click()
    expect(history).to_contain_text("ZNS · failed")
    handler = view.get_by_role("combobox")
    handler.select_option(label="E01 / West / PM")
    expect(history).to_contain_text("L05 · Nonbuyer · SLA overdue")
    expect(history).to_contain_text("ZBS · replied")
    expect(history).to_contain_text("Arrived 05-07")
    expect(view.get_by_role("button", name="L04 · Pending NU")).to_have_count(0)
    expect(view.locator(".ops-bar strong").last).to_have_text("170,000")
    check_width(page)
    handler.select_option(label="Unassigned")
    expect(history).to_contain_text("L06 · Nonbuyer · SLA unassigned")
    expect(view).to_contain_text("Excluded from campaign metrics")
    check_width(page)
    check_assignment_delay(page)


def check_view(page, route, d):
    view = page.locator("#view")
    expect(page.locator("[aria-current=page]")).to_have_attribute("data-view", route)
    expect(page.locator("#snapshot")).to_have_text("Synthetic · Read-only")
    if route == "operations":
        check_operations(page)
        return
    expect(page.locator("#as-of")).to_have_attribute("datetime", d["snapshot"]["as_of"])
    expect(page.locator("#source-id")).to_have_text(d["snapshot"]["id"])
    check_width(page)
    if route == "overview":
        expect(view.locator(".value")).to_have_text(["43.75%", "5,333", "80"])
        expect(view).to_contain_text("28 of 64 matured buyers")
        expect(view.locator("tbody tr").last.locator("td")).to_have_text(["Jun 2026", "0", "0", "N/A"])
        heights = view.locator(".plot rect").evaluate_all("bars => bars.map(b => Number(b.getAttribute('height')))")
        assert heights == [row["revenue"] for row in d["revenue_daily"]]
        slider = page.get_by_role("slider")
        slider.press("Home")
        expect(slider).to_have_attribute("aria-valuetext", "Feb 1, 2026, 70 fictional units, 2 orders")
        slider.press("End")
        expect(slider).to_have_attribute("aria-valuetext", "Jun 24, 2026, 30 fictional units, 1 order")
    elif route == "ask":
        check_workbench(page, d)
    elif route == "customers":
        rows = view.locator("tbody tr")
        expect(rows).to_have_count(80)
        expect(view.get_by_text("Pending", exact=True)).to_have_count(16)
        search = page.get_by_role("searchbox")
        search.fill("syn-06-015")
        expect(rows).to_have_count(1)
        expect(rows.locator("td").last).to_have_text("Pending")
        search.fill("web")
        expect(rows).to_have_count(30)
        search.fill("nonexistent-text")
        expect(rows).to_have_count(0)
        expect(view).to_contain_text("0 matching rows")
    elif route == "metrics":
        rows = view.locator("tbody tr")
        for i, values in enumerate([["43.75%", "28", "64", "fraction"],
                                    ["5,333 u", "N/A", "N/A", "units"], ["80", "N/A", "N/A", "count"]]):
            expect(rows.nth(i).locator("td:not(:first-child)")).to_have_text(values)
        expect(view).to_contain_text(d["metric_definition"]["description"])
        expect(view).to_contain_text("excluded (date-only grain)")
        expect(view.locator(".chips code")).to_have_text(d["metric_definition"]["dimensions"])
    elif route == "lakehouse":
        tables = view.locator("details")
        expect(tables).to_have_count(7)
        for i, table in enumerate(d["tables"]):
            summary = tables.nth(i).locator("summary")
            expect(summary).to_contain_text(table["name"])
            expect(summary).to_contain_text(f'{table["rows"]} rows')
            summary.click()
            expect(tables.nth(i).locator(".chips code")).to_have_text(table["columns"])
    elif route == "intelligence":
        expect(view.locator("dd")).to_have_text([d["features"][k] for k in ("grain", "label_boundary", "state")])
        expect(view).to_contain_text("feature_day7 · 80 rows")
        expect(view).to_contain_text("label_day30 · 64 rows")
        expect(view.locator("tbody tr").last.locator("td")).to_have_text(["Jun 2026", "16", "0", "0", "N/A"])
    elif route == "agents":
        start = page.get_by_role("button", name="Replay evidence")
        expect(view.locator(".step h3")).to_have_text([s["tool"] for s in d["trace"]["steps"]])
        expect(view.locator(".step p")).to_have_text([s["output"] for s in d["trace"]["steps"]])
        start.click()
        expect(view.locator(".step.active")).to_have_count(1)
        page.get_by_role("button", name="Stop replay").click()
        page.wait_for_timeout(950)  # Past the next scheduled step.
        expect(view.locator(".trace")).to_have_text("Replay stopped")
        expect(view.locator(".step.active")).to_have_count(0)
        start.click()
        expect(view.locator(".step.done")).to_have_count(4, timeout=7000)
        expect(view.locator(".trace")).to_contain_text("no action")
        start.click()  # Navigating away must also stop replay.
    elif route == "health":
        expect(view).to_contain_text("Verdict: pass")
        for i, check in enumerate(d["quality"]["checks"]):
            expect(view.locator(".checks tbody tr").nth(i).locator("td")).to_have_text(
                [check["name"], "pass", str(check["count"])])
    if route in ("lakehouse", "health"):
        lineage = view.locator(".lineage tbody tr")
        expect(lineage).to_have_count(7)
        for i, edge in enumerate(d["quality"]["lineage"]):
            expect(lineage.nth(i).locator("td")).to_have_text([edge["source"], edge["target"], edge["contract"]])
    check_width(page)


def smoke(browser, origin, width, data):
    page, errors, urls = open_page(browser, origin, width)
    for route in ROUTES:
        if route == "ask":
            # Same-document goto can return None. Wait for the rendered route.
            page.goto(origin + "/#ask")
        elif route != "overview":
            navigate(page, route)
        expect(page).to_have_url(origin + "/#" + route)
        expect(page.locator("#heading")).to_have_text(ROUTES[route])
        # Also exercise narrow phones and both sides of the rail breakpoint.
        for extra_width in ((820, 821, 1071) if width == 1440 else (320,)):
            page.set_viewport_size({"width": extra_width, "height": 850})
            check_width(page)
        page.set_viewport_size({"width": width, "height": 850})
        check_view(page, route, data)
        assert not errors, (width, route, errors)
    page.go_back()
    expect(page.locator("#heading")).to_have_text("Agent Studio")
    expect(page.locator(".trace")).to_contain_text("Ready")
    page.get_by_role("link", name="Inspect exact evidence").click()
    expect(page.locator("#heading")).to_be_focused()
    expect(page.get_by_role("textbox", name="Question")).to_have_value(data["trace"]["question"])
    expect(page.locator(".answer")).to_have_text("43.75%")
    expect(page.locator(".source-title")).to_contain_text("ru1_conversion_rate_30d · v1")
    expect(page.locator(".buyer-rows tbody tr")).to_have_count(80)
    check_width(page)
    page.context.close()
    assert not errors and len(urls) == len(FILES), (urls, errors)
    print(f"PASS {width}x850 · 8 retail routes + campaign journey · EN/VI, math, keyboard, XSS, evidence, abstention, "
          "filter, denominators, schemas, stop/replay, history · 0 console/page errors · 0 horizontal overflow · "
          "7 local requests only", flush=True)


def main():
    if len(sys.argv) != 2 or not __debug__:
        raise SystemExit("Usage: python -B browser_smoke.py <demo.json> (assertions required)")
    artifact = Path(sys.argv[1]).resolve()
    data = check_data(artifact)
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".smoke-") as tmp:
        os.environ.update(TMP=tmp, TEMP=tmp, TMPDIR=tmp)
        out = check_export(artifact, Path(tmp), data)
        with serve(out) as origin, sync_playwright() as p:
            browser = launch(p)
            try:
                print(f"Chrome {browser.version} · extra layout widths 320, 820, 821, 1071", flush=True)
                for width in (1440, 390):
                    smoke(browser, origin, width, data)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
