"""Exercise a disposable export in installed Chrome, with no remote requests."""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent
SHA = "30b3ca63e1a034dd51db57c78303d14f82f6c4d16a176c3ba5fa23b4b3879aa6"
FILES = {"index.html", "style.css", "app.js", "data.js"}
ROUTES = {
    "overview": "Overview", "ask": "Ask AI", "customers": "Customer 360",
    "metrics": "Metric Explorer", "lakehouse": "Lakehouse Explorer",
    "intelligence": "Intelligence Lab", "agents": "Agent Studio", "health": "Data Health",
}


def check_data(artifact):
    raw = artifact.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == SHA, "Expected the reviewed demo.json"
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
    print(f"PASS SHA-256 {SHA} · 80 observed · 28/64 = 43.75% · 5,333 fictional units", flush=True)
    return d


def check_export(artifact, tmp, data):
    out = tmp / "site"
    cmd = ["node", ROOT / "export.mjs"]
    subprocess.run([*cmd, artifact, out], check=True)
    assert {p.name for p in out.iterdir()} == FILES
    script = (out / "data.js").read_text(encoding="utf-8")
    assert script.startswith("window.SIGNALLAKE_DEMO = ") and "<" not in script
    assert json.loads(script.split(" = ", 1)[1].rstrip(";\n")) == data
    assert subprocess.run([*cmd, artifact, out], capture_output=True).returncode != 0
    rejected = tmp / "rejected"
    changed = tmp / "changed.json"
    changed.write_text(json.dumps({**data, "extra": "</script><script>throw 1</script>"}), encoding="utf-8")
    for bad in (ROOT / "ui-test-fixture.json", changed):
        result = subprocess.run([*cmd, bad, rejected], capture_output=True)
        assert result.returncode != 0 and b"Unapproved artifact" in result.stderr
        assert not rejected.exists()
    print("PASS exact four-file export, refused overwrite, incomplete fixture and extra payload", flush=True)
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
        'html, .rail, .card, .grid, .table-scroll, .controls, input'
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


def check_view(page, route, d):
    view = page.locator("#view")
    expect(page.locator("[aria-current=page]")).to_have_attribute("data-view", route)
    expect(page.locator("#snapshot")).to_have_text("Synthetic · Read-only")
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
        tr = d["trace"]
        question = page.get_by_role("textbox", name="Question")
        expect(question).to_have_value(tr["question"])
        expect(view.locator(".answer")).to_have_text(tr["answer"])
        question.fill("unsupported")
        expect(view.locator(".answer")).to_have_count(0)
        page.get_by_role("button", name="Inspect answer").click()
        expect(view).to_contain_text("Unsupported question")
        expect(view).not_to_contain_text(tr["answer"])
        expect(view).not_to_contain_text("43.75%")
        check_width(page)
        page.get_by_role("button", name="Use supplied question").click()
        question.press("Enter")
        expect(view.locator(".answer")).to_have_text(tr["answer"])
        expect(view.locator("dd")).to_have_text(["43.75%", "28 / 64", "ru1_conversion_rate_30d · v1",
                                                d["snapshot"]["id"]])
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
    page.context.close()
    assert not errors and len(urls) == 4, (urls, errors)
    print(f"PASS {width}x850 · 8 routes · exact evidence, abstention, filter, denominators, schemas, "
          "stop/replay, history · 0 console/page errors · 0 horizontal overflow · 4 local requests only", flush=True)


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
