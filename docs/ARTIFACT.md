# Artifact contract v1

Run `python -m signallake` to generate the synthetic UTF-8 JSON sample.

| Field | Contents |
|---|---|
| `schema_version` | 1 |
| `snapshot` | id, as_of, synthetic, currency |
| `metric_definition` | Versioned repeat purchase definition, dimensions and rules |
| `metrics[]` | id, label, version, value, unit, numerator, denominator. Non-ratio metrics use null for both counts. |
| `cohorts[]` | cohort_month, eligible, repeaters, rate, observed |
| `revenue_daily[]` | date, revenue in fictional units, order_count |
| `customers[]` | customer_id, first_order_date, channel, country, first_order_value, first_order_value_band, orders, total_revenue, matured, repeat_30d (null for immature buyers) |
| `quality` | status, checks (name, status, count), lineage (source, target, contract) |
| `tables[]` | name, rows, columns |
| `features` | grain, label_boundary, state |
| `trace` | question, status, steps, answer, evidence (metric_id, snapshot_id, value), action always `none` |

Rates are fractions in [0, 1]. When no buyer is eligible, both counts are 0 and the rate is `null`, including in verified evidence. Render it as undefined. A failed verification yields `abstained` with an empty evidence list.

The V2 workbench reads this same artifact. The default build continues to record the v1 trace for Agent Studio. Interactive `--question` traces extend each evidence entry with the resolved plan, exact rows, totals, ratio components where applicable and a display formula. Only an explicit `--output` writes a queried artifact. The static exporter accepts the reviewed default build only.

`snapshot.id` fingerprints the inclusive `as_of` date, distinct visible events sorted by event ID and the metric definition. Raw duplicate deliveries and future events stay in local Bronze. Its row count and the duplicate and future audit counts can differ for the same ID. Compare the full JSON when checking artifact reproducibility.
