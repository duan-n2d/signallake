# Artifact contract v1

Generated with \`python -m signallake\`. Synthetic only. UTF-8 JSON, canonical deterministic snapshot ID based on sorted as-of-visible distinct events + metric contract.

- \`schema_version\`: 1; \`snapshot\`: id, as_of, synthetic, fictional currency.
- \`metrics[]\`: id, label, version, value (number or null), unit (fraction/count/units), numerator, denominator (null when not a ratio).
- \`cohorts[]\`: cohort_month, eligible, repeaters, rate (fraction or null), observed.
- \`revenue_daily[]\`: date, revenue in fictional units, order_count.
- \`customers[]\`: synthetic customer_id, first_order_date, channel, country, first_order_value, first_order_value_band, orders, total_revenue, matured, repeat_30d (null for immature).
- \`quality\`: status, named checks with count, lineage edges (source, target, contract).
- \`tables[]\`: local table name, count, columns; \`features\` explains the cutoff and label boundary.
- \`trace\`: question, status, tool steps, answer, evidence referencing metric ID and snapshot ID, action always none.

Zero denominator must remain null; do not render as zero percent. A rate is stored as a fraction (0–1). This static artifact is not a live model service.
