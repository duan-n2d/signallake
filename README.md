# SignalLake

SignalLake V2 is a local retail Analytics Workbench. Ask a bounded question in English or Vietnamese and inspect the exact dates, calculation and source rows behind the result. The warehouse and static site use synthetic events only. There is no live model, API, user SQL or paid service.

**V3 · [Campaign journey](docs/OPERATIONS.md)** adds one separate simulation at `#operations`.
Trace fictional VND ad spend through CRM, calls, ZNS/ZBS, staff handoffs and mature repeat
purchases. Compare campaigns and inspect one lead's evidence. The eight V2 routes and their
reviewed artifact retain their original units and definitions.

## Run

The default build needs Python 3.11+ only. Interactive CLI queries, tests and static export also use local Node.js 18+ with no npm packages. The exported browser app is self-contained.

```sh
python -m signallake
python -m signallake --database data/local/demo.sqlite
python -m signallake --question "total purchase lastweek"
python -m signallake --question "Tỷ lệ mua lại 30 ngày tháng 6"
python -m unittest discover -s tests -v
node --test ui/query.test.cjs ui/operations.test.cjs
node operations/build.cjs
node ui/export.mjs data/artifacts/demo.json data/local-site
```

The default command builds an in-memory SQLite warehouse and writes `data/artifacts/demo.json`. As of **2026-06-30**, 64 of 80 observed buyers were eligible and 28 of those 64 repeated (43.75%). Completed orders totaled 5,333 fictional units.

Use `--database` to retain the seven SQLite tables. Use `--as-of YYYY-MM-DD` with a separate `--output` to explore another inclusive cutoff without overwriting the sample.

`--question` prints a trace and writes a modified artifact only with an explicit `--output`. The CLI passes verified data and the question as JSON to the same local engine as **Ask AI**. The [workbench guide](ui/README.md) covers the static preview, supported language, filters, and Chrome smoke test.

The last two commands print the operations report and export the static app to a **new**
directory, respectively. Open `index.html#operations` in the exported app. The export always
builds V3 from the local generator. For an earlier operations report, run
`node operations/build.cjs 2026-05-04T09:15` (ICT). This leaves both exports untouched.

## Architecture (implemented)

```mermaid
flowchart LR
 A[Synthetic order events] --> B[Validate schema and identities]
 B --> C[Bronze keeps all deliveries]
 B --> D[Silver keeps distinct events as of cutoff]
 D --> E[Gold customers and cohorts]
 D --> F[Gold daily revenue]
 D --> G[Day-7 features]
 E --> L[Day-30 labels]
 E --> H[Semantic metrics v1]
 F --> H
 H --> I[Read-only metric lookup]
 I --> J[Deterministic evidence trace]
 H --> K[Static JSON export]
 J --> K
 K --> M[Analytics Workbench]
```

The denominator counts buyers with 30 full days of follow-up from their first **observed** completed order. The numerator counts those with another distinct completed order on days 1–30. Cancelled orders never qualify. Same-day purchases do not count as repeats because the source only records dates. An empty denominator gives a null rate. Amounts are stored as integer cents.

The snapshot ID binds the cutoff, distinct visible events and metric definition. Duplicate deliveries and future events can change Bronze and audit counts without changing that ID or the metrics. Only synthetic as-of summaries and audit metadata reach the JSON.

## Deliverables and limits
- A SQLite savepoint covers table drops, creation, loads and export construction. The CLI replaces the JSON file atomically in a separate step.
- Day-7 features include days 0–7. Day-30 labels live in a separate table and require a complete window.
- The build reconciles buyer labels, cohort totals, orders, revenue and the published ratio. Agent Studio retains the original recorded trace. The workbench computes new results from exported rows and abstains on unsupported questions or incompatible filters.
- The demo uses no DuckLake, Kafka, Spark, MCP transport, LLM or ML training.

See [roadmap and free-tier gates](docs/ROADMAP.md), [artifact contract](docs/ARTIFACT.md).
