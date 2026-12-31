# SignalLake · static analytics demo

Eight hash routes share one read-only synthetic snapshot, `c35f3c161710d231989d`, as of 2026-06-30. Of 80 observed buyers, 64 completed the 30-day window and 28 repeated (43.75%). June has no eligible buyers, so its rate is N/A. Completed orders total 5,333 fictional units.

**Ask AI → Analytics Workbench** evaluates a finite language against the exported rows. Queries and the last six submitted questions stay in page memory. Clear history or reload to forget them. Enter runs a query, Tab moves through the controls and Escape closes help or history. Agent Studio separately replays the saved trace, whose 43.8% is rounded to one decimal place. There is no database connection, live AI, training or write path.

## Campaign journey · V3

Open `#operations` for a separate [synthetic VND simulation](../docs/OPERATIONS.md).
The ad CPL and mature repeat comparisons cover both campaigns. Select A or B to inspect
its funnel and open the cost evidence. The handler filter changes the available lead
histories only. Select L01 to see the clock run across a handoff or L05 for a late reply.
The simulated team and shift reflect each assignment. No message, call or staffing action
is available.

Under **Ask about both campaigns**, choose an EN/VI example or enter one supported phrase.
Examples include `Which campaign has lower ad CPL?`, `Tổng chi phí mỗi khách mua lại`,
`30-day repeat rate` and `SLA cuộc gọi đầu tiên`. Case is optional. Use Vietnamese
diacritics because `mỗi`, `mời` and `moi` can mean different things. The UI, query API and
`node operations/build.cjs --question "Ad CPL"` accept up to 120 UTF-16 code units including
spaces. Longer submissions, ambiguous wording and requests to split costs by handler prompt
clarification and withhold results. These rules are separate from the V2 Ask AI language below.

## Supported retail questions

Use one measure, at most one date period and one value per filter. Case, Vietnamese accents and final punctuation are optional. The parser rejects unrecognized terms, ambiguous dates and incompatible filters. Questions are limited to 240 characters. SQL, forecasts, product data, arbitrary groupings and comparisons are outside the language.

| Examples | Evidence and interpretation |
|---|---|
| `total purchase lastweek` · `Tổng số đơn hàng tuần trước` | Sum completed `order_count` for the previous completed Monday–Sunday. June 22–28 has one row on June 24, 1 order and 30 fictional units. |
| `Doanh thu 7 ngày qua` · `AOV June 2026` | Convert `revenue_daily.revenue` to cents before summing. AOV divides total revenue by completed orders. A zero denominator gives N/A. |
| `web revenue` · `AOV VN store` · `orders SYN-02-000` | Sum all orders and revenue through the cutoff for matching buyers. Channel and country describe the first order. Daily totals cannot be filtered by buyer attributes. |
| `May cohort revenue` · `June cohort observed buyers` | A cohort selects first observed orders. Cohort revenue includes subsequent orders through the cutoff. Plain `May revenue` uses order dates. |
| `observed repeat count` · `tỷ lệ mua lại quan sát` | Buyers with at least two completed orders divided by all observed buyers for the rate (40/80). Includes incomplete follow-up. Dates of those additional orders are unavailable. |
| `eligible buyers` · `30-day repeat count` · `Tỷ lệ mua lại 30 ngày tháng 6` | Repeat count and rate default to the versioned 30-day window. Count `repeat_30d = 1` among `matured = 1` only. June has 16 observed, 0 eligible and a null rate. |
| `May cohort web repeat rate` · `VN repeat rate first order value under 50` | Buyer filters intersect. Use VN or SG, web/store/CRM, a synthetic ID and first order value under 50 or 50+. |

Dates are inclusive UTC calendar dates. Coverage starts on the first reported date (Feb 1) and ends at the snapshot cutoff (Jun 30). A covered day without a daily row has no completed orders. Even partially out-of-coverage requests are withheld. Omit dates to select the full snapshot. Use an ISO date, `2026-06-15 to 2026-06-21`, a month, today, yesterday, this/last week or month, or the last 7 or 30 days including the cutoff. A month on a repeat measure selects a first-order cohort. For shorter buyer periods specify `cohort` explicitly. Customer totals cannot answer a daily order query.

The third argument to `query(snapshot, question, anchor)` is for resolver tests. On the **same June 30 artifact**, a June 23 anchor gives June 15–21 (3 orders, 110 units) versus June 17–23 (2 orders, 84 units). It does not rebuild the warehouse or change eligibility. Both windows return 1 order and 30 units with the default June 30 anchor.

## Verify locally

From the UI root in PowerShell, use the installed Node.js, Python, Playwright and Chrome. No package installs or keys are needed.

```powershell
$artifact = '../data/artifacts/demo.json'
node --test query.test.cjs operations.test.cjs
python -B -X utf8 browser_smoke.py $artifact
```

The test exports into a disposable directory under this root and serves only seven static files on loopback. It reconciles retail metrics against customers, cohorts and daily rows, compares the separate operations export to the generator, verifies export rejection cases and visits all nine routes in Chrome at 1440×850 and 390×850. It checks additional widths, hash navigation, filters, answers, replay, evidence, overflow and browser errors. Requests outside those local files are blocked and fail the test.

## Preview locally

The exporter pins the exact SHA-256 of the reviewed schema-v1 artifact in the Windows checkout (`30b3ca63e1a034dd51db57c78303d14f82f6c4d16a176c3ba5fa23b4b3879aa6`, CRLF) and in Git (`e560d3293f576a91a100bd711afa9ad7c02b5dd5a17406ed496a18933faa9fa0`, LF). The smoke test checks byte-identical exports for both and rejects reformatted JSON. It also checks synthetic scope, metric consistency and trace action `none`. The old `ui-test-fixture.json` is an incomplete negative test. The destination must be new.

Using the same `$artifact`, open `http://127.0.0.1:8000/` after starting this temporary preview. Stop with Ctrl+C.

```powershell
@'
import subprocess, sys, tempfile
from pathlib import Path

with tempfile.TemporaryDirectory(dir=".") as tmp:
    site = Path(tmp) / "site"
    subprocess.run(["node", "export.mjs", sys.argv[1], site], check=True)
    subprocess.run([sys.executable, "-B", "-m", "http.server", "8000",
                    "--bind", "127.0.0.1", "--directory", site])
'@ | python -B - $artifact
```
