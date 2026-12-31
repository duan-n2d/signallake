# SignalLake

**Semantic Lakehouse & Agentic Intelligence Platform** — working local-first MVP for retail analytics and evidence-bound decisions. Zero external dependencies, API calls, or paid services for this release. Synthetic retail events only; never employer/customer data.

## Run (Python 3.11+)

```sh
python -m unittest discover -s tests -v
python -m signallake
python -m signallake --database data/local/demo.sqlite
python -m signallake --question "What is the 30-day repeat purchase rate?"
```

The default command builds an in-memory SQLite warehouse and writes `data/artifacts/demo.json`. As of **2026-06-30**, 64 of 80 observed buyers were eligible and 28 of those 64 repeated (43.75%). Completed orders totaled 5,333 fictional units.

Use `--database` to retain the seven SQLite tables. Use `--as-of YYYY-MM-DD` with a separate `--output` to explore another inclusive cutoff without overwriting the sample.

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
```

The denominator counts buyers with 30 full days of follow-up from their first **observed** completed order. The numerator counts those with another distinct completed order on days 1–30. Cancelled orders never qualify. Same-day purchases do not count as repeats because the source only records dates. An empty denominator gives a null rate. Amounts are stored as integer cents.

The snapshot ID binds the cutoff, distinct visible events and metric definition. Duplicate deliveries and future events can change Bronze and audit counts without changing that ID or the metrics. Only synthetic as-of summaries and audit metadata reach the JSON.

## Deliverables and limits
- A SQLite savepoint covers table drops, creation, loads and export construction. The CLI replaces the JSON file atomically in a separate step.
- Day-7 features include days 0–7. Day-30 labels live in a separate table and require a complete window.
- The read-only agent reconciles buyer labels, cohort totals and the published ratio. It abstains on unsupported questions, failed checks or inconsistent evidence. It accepts no user SQL.
- The demo uses no DuckLake, Kafka, Spark, MCP transport, LLM or ML training.

See [roadmap and free-tier gates](docs/ROADMAP.md), [artifact contract](docs/ARTIFACT.md).
