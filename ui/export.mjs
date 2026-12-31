import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import operations from '../operations/build.cjs';

const source = path.dirname(fileURLToPath(import.meta.url));
// Only these reviewed bytes may leave the input directory. A synthetic flag
// on its own cannot establish that arbitrary nested fields are safe to ship.
const approved = new Set([
  '30b3ca63e1a034dd51db57c78303d14f82f6c4d16a176c3ba5fa23b4b3879aa6', // Windows CRLF
  'e560d3293f576a91a100bd711afa9ad7c02b5dd5a17406ed496a18933faa9fa0', // Git LF
]);

function validate(data) {
  function check(ok, field) {
    if (!ok) throw new Error('Invalid synthetic snapshot: ' + field);
  }
  const hasText = x => typeof x === 'string' && x.trim().length > 0;
  const count = x => Number.isSafeInteger(x) && x >= 0;
  const rows = (list, test) => Array.isArray(list) && list.length > 0 && list.every(test);
  const { snapshot, metrics, metric_definition: definition, trace, quality, features } = data;
  check(data.schema_version === 1 && snapshot?.synthetic === true && hasText(snapshot.id)
    && hasText(snapshot.as_of) && snapshot.currency === 'fictional units', 'snapshot');
  check(rows(metrics, m => hasText(m.id) && hasText(m.label) && count(m.version)
    && ['fraction', 'units', 'count'].includes(m.unit) && Number.isFinite(m.value)), 'metrics');
  const rate = metrics.find(m => m.id === 'ru1_conversion_rate_30d');
  check(rate && rate.id === definition?.id && rate.version === definition.version
    && rate.unit === 'fraction' && definition.unit === rate.unit && hasText(definition.description)
    && rows(definition.dimensions, hasText) && definition.rules?.require_complete_window === true
    && definition.rules.zero_denominator === null, 'metric definition');

  check(rows(data.customers, c => /^SYN-\d{2}-\d{3}$/.test(c.customer_id)
    && hasText(c.first_order_date) && hasText(c.channel) && hasText(c.country)
    && hasText(c.first_order_value_band) && count(c.orders) && Number.isFinite(c.first_order_value)
    && Number.isFinite(c.total_revenue) && (c.matured === 1
      ? [0, 1].includes(c.repeat_30d) : c.matured === 0 && c.repeat_30d === null)), 'customers');
  check(rows(data.cohorts, c => hasText(c.cohort_month) && count(c.observed) && count(c.eligible)
    && count(c.repeaters) && c.repeaters <= c.eligible && c.eligible <= c.observed
    && c.rate === (c.eligible ? c.repeaters / c.eligible : null)), 'cohorts');
  check(rows(data.revenue_daily, r => hasText(r.date) && r.date <= snapshot.as_of
    && count(r.order_count) && Number.isFinite(r.revenue) && r.revenue >= 0), 'daily revenue');
  const sum = (list, field) => list.reduce((total, row) => total + row[field], 0);
  check(rate.denominator === sum(data.customers, 'matured') && rate.denominator === sum(data.cohorts, 'eligible')
    && rate.numerator === data.customers.filter(c => c.repeat_30d === 1).length
    && rate.numerator === sum(data.cohorts, 'repeaters') && rate.value === rate.numerator / rate.denominator
    && data.customers.length === metrics.find(m => m.id === 'observed_customers')?.value
    && sum(data.revenue_daily, 'revenue') === metrics.find(m => m.id === 'observed_revenue')?.value
    && sum(data.revenue_daily, 'revenue') === sum(data.customers, 'total_revenue')
    && sum(data.revenue_daily, 'order_count') === sum(data.customers, 'orders'), 'metric reconciliation');

  check(rows(data.tables, t => hasText(t.name) && count(t.rows) && rows(t.columns, hasText)), 'tables');
  check(hasText(features?.grain) && hasText(features.label_boundary) && hasText(features.state), 'features');
  check(quality?.status === 'pass' && rows(quality.checks, c => hasText(c.name)
    && c.status === 'pass' && count(c.count)) && rows(quality.lineage, l =>
    hasText(l.source) && hasText(l.target) && hasText(l.contract)), 'quality and lineage');
  check(trace?.action === 'none' && trace.status === 'answered' && hasText(trace.question)
    && hasText(trace.answer) && rows(trace.steps, s => hasText(s.tool) && s.status === 'pass'
      && hasText(s.output)) && rows(trace.evidence, e => e.snapshot_id === snapshot.id
      && e.metric_id === rate.id && e.value === rate.value), 'read-only trace');
}

const [artifact, out] = process.argv.slice(2);
if (!artifact || !out) throw new Error('Usage: node export.mjs <demo.json> <new-output-dir>');
const bytes = fs.readFileSync(artifact);
if (!approved.has(createHash('sha256').update(bytes).digest('hex'))) {
  throw new Error('Unapproved artifact SHA-256. Only the reviewed synthetic demo is allowed.');
}
const data = JSON.parse(bytes);
validate(data);
// V3 has no file input. Only the local generator supplies its separate VND snapshot.
const journey = operations.build();

const dest = path.resolve(out);
fs.mkdirSync(dest); // Never merge with or overwrite an existing directory.
for (const file of ['index.html', 'style.css', 'query.js', 'operations.js', 'app.js']) {
  fs.copyFileSync(path.join(source, file), path.join(dest, file), fs.constants.COPYFILE_EXCL);
}
function writeData(file, name, report) {
  const json = JSON.stringify(report).replaceAll('<', '\\u003c');
  fs.writeFileSync(path.join(dest, file), 'window.' + name + ' = ' + json + ';\n', { flag: 'wx' });
}
writeData('data.js', 'SIGNALLAKE_DEMO', data);
writeData('operations-data.js', 'SIGNALLAKE_OPERATIONS', journey);
console.log('Static export: ' + dest);
