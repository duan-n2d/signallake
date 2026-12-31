# SignalLake · static retail demo

Eight hash routes share one read-only synthetic snapshot, `c35f3c161710d231989d`, as of 2026-06-30. Of 80 observed buyers, 64 completed the 30-day window and 28 repeated (43.75%). June has no eligible buyers, so its rate is N/A. Completed orders total 5,333 fictional units.

Ask AI replays the supplied question and abstains on others. The recorded answer rounds to 43.8%. Inspect the exact fraction in the evidence or Metric Explorer. Agent Studio only highlights saved steps. Lakehouse layers are conceptual. Table schemas, quality checks, lineage and offline feature boundaries come from the export. There is no live query, model inference, training or write path.

## Verify locally

From the UI root in PowerShell, use the installed Node.js, Python, Playwright and Chrome. No package installs or keys are needed.

```powershell
$artifact = 'D:/Project/signallake-20261231/data/artifacts/demo.json'
python -B -X utf8 browser_smoke.py $artifact
```

The test exports into a disposable directory under this root and serves only the four static files on loopback. It reconciles metrics against customers, cohorts and daily rows, verifies export rejection cases and visits every route in Chrome at 1440×850 and 390×850. It checks additional widths, hash navigation, filters, answers, replay, evidence, overflow and browser errors. Requests outside the four local files are blocked and fail the test.

## Preview locally

The exporter accepts only the reviewed schema-v1 artifact with SHA-256 `30B3CA63E1A034DD51DB57C78303D14F82F6C4D16A176C3BA5FA23B4B3879AA6`. Even reformatting changes the digest. It also checks synthetic scope, metric consistency and trace action `none`. The old `ui-test-fixture.json` is an incomplete negative test. The destination must be new.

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
