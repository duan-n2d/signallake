# Roadmap and free-tier admission

The local demo uses SQLite as a warehouse surrogate and synthetic data only. DuckLake, Kafka, Spark, MCP transport, LLM inference and ML training remain outside this MVP. The demo provisions no cloud resources.

| Stage | Local evidence | Validation required before advancing |
|---|---|---|
| P0 Local infrastructure | Python, SQLite, deterministic fixture | Match local DuckDB/DuckLake results and prove any proposed hosted setup can stay at $0. |
| P1 Ingestion | Immutable event and order IDs, exact redelivery handling | Validate invoice grain, schema and restart/replay behavior for a real incremental source. |
| P2 Semantic lakehouse | Bronze, Silver, Gold and repeat metric v1 | Reconcile cents, counts and historical cutoffs on Parquet with a DuckLake catalog and dbt tests. |
| P3 Data application | Static JSON v1 | Check UI schema compatibility, null rendering, public data exclusions and file size before publication. |
| P4 MCP | Read-only local metric lookup | Exercise SDK transport, authentication, least privilege and replay protection. |
| P5 AI agent | Deterministic trace and abstention | Test local retrieval and model routing against evidence, refusal and quota requirements. |
| P6 Evaluation | Synthetic regression suite | Measure retrieval accuracy, citation support, abstention and latency on held-out questions. |
| P7 ML | Separate day-7 features and day-30 labels | Days 1–7 overlap the repeat window. For a day-7 forecast, exclude known repeaters and evaluate days 8–30 on a time split against a baseline. |
| P8 DataOps | Quality checks and injected rebuild failure recovery | Rehearse approved, bounded repair, verification and rollback. |

## Public data candidate

[UCI Online Retail II](https://archive.ics.uci.edu/dataset/502/online+retail+ii) ([DOI 10.24432/C5CG6D](https://doi.org/10.24432/C5CG6D), CC BY 4.0) contains 1,067,371 rows in a 43.5 MB XLSX workbook. Keep raw UCI data out of the repository and Pages. The demo neither downloads nor ingests it.

Before reuse, record attribution, reconcile invoice lines to orders, handle cancellations (invoice numbers beginning with `C`) and quantify missing customer IDs. Exclude direct identifiers from publication. The first purchase observed in a finite window cannot establish that a buyer is lifetime-new.

## Hosting limits to recheck

These are planning figures. Verify current terms, account eligibility and spending controls before any deployment. Keep computation offline and serve only a reviewed static export. No trials or paid plans without explicit authorization.

- [Cloudflare Pages Free](https://developers.cloudflare.com/pages/platform/limits/) allows 500 builds/month and 25 MiB per file. The raw workbook exceeds that file limit.
- [Cloudflare Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 100,000 requests/day, 10 ms CPU per invocation and 128 MB memory.
- [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) has a free allowance of 10,000 neurons/day. Some models require payment. Inference is disabled.
- [Neon Object Storage](https://neon.com/docs/storage/s3-compatibility) supports a subset of S3 with path-style addressing only. Free account provisioning remains unverified. A [DuckLake](https://ducklake.select/docs/stable/duckdb/usage/connecting) Postgres catalog with this S3 endpoint still needs end-to-end read, write and recovery tests.
