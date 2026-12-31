'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { generate } = require('./fixture.cjs');

const AS_OF = '2026-06-30T23:59';
const SLA = 15;
const WINDOW = 30;
const day = time => time.slice(0, 10);
const ratio = (n, d) => d ? n / d : null;
const index = rows => new Map(rows.map(row => [row.id, row]));
const money = n => Number.isSafeInteger(n) && n >= 0;
const minutes = (start, end) => (Date.parse(end + '+07:00') - Date.parse(start + '+07:00')) / 60000;

function check(valid, field) {
  if (!valid) throw new Error('Invalid simulation: ' + field);
}

function sum(rows, key) {
  const total = rows.reduce((n, r) => n + r[key], 0);
  check(money(total), key + ' total');
  return total;
}

function timestamp(t) {
  // Validate the local calendar fields independently of the host time zone.
  check(typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(t) && !t.startsWith('0000'), 'ICT minute');
  const ms = Date.parse(t + 'Z');
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 16) === t, 'ICT minute');
}

// Fixed columns also give a stable fingerprint when a delivery reorders its fields.
const byId = r => [r.id];
const text = v => typeof v === 'string' && v.length > 0 && v.trim() === v &&
  v.normalize('NFC') === v && !/[\p{Cc}\p{Cf}]/u.test(v);
const nullableText = v => v === null || text(v);
const positive = v => Number.isSafeInteger(v) && v > 0;
const oneOf = (...values) => v => values.includes(v);
const schema = {
  spend: [{ campaign: text, ad: text, placement: text, vnd: money }, r => [r.campaign, day(r.at), r.ad]],
  media: [{ id: text, identity: text, campaign: text, ad: text }, byId],
  leads: [{ id: text, media: nullableText, consent: v => typeof v === 'boolean' }, byId],
  identities: [{ id: text, lead: text }, byId],
  assignments: [{ id: text, lead: text, employee: text, team: text, shift: text }, byId],
  touches: [{ id: text, lead: text, channel: oneOf('call', 'ZNS', 'ZBS'), status: text,
    vnd: money, employee: nullableText, assignment: nullableText }, byId],
  responses: [{ id: text, touch: text, status: oneOf('delivered', 'failed', 'read', 'replied') }, byId],
  orders: [{ id: text, identity: nullableText, status: oneOf('completed', 'cancelled'),
    voucher: nullableText, discount: money }, byId],
  lines: [{ order: text, line: positive, sku: text, quantity: positive, unitVnd: money }, r => [r.order, r.line]]
};

function hasFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === fields.length && fields.every(f => Object.hasOwn(value, f));
}

// Validate the entire delivery, including late rows, before filtering or constructing any keys.
function ingest(input) {
  check(hasFields(input, Object.keys(schema)), 'tables');
  const result = {};
  for (const [table, [columns]] of Object.entries(schema)) {
    const fields = ['at', 'known', ...Object.keys(columns)];
    check(Array.isArray(input[table]), table + ' rows');
    result[table] = [];
    for (const raw of input[table]) {
      check(hasFields(raw, fields), table + ' columns');
      const row = Object.fromEntries(fields.map(f => [f, raw[f]]));
      timestamp(row.at);
      timestamp(row.known);
      check(row.at <= row.known, table + ' arrival');
      for (const [field, valid] of Object.entries(columns)) check(valid(row[field]), table + '.' + field);
      if (table === 'touches') {
        if (row.channel === 'call') {
          check(row.employee !== null && /^E\d+$/.test(row.employee) &&
            row.assignment !== null && /^H\d+$/.test(row.assignment) &&
            ['connected', 'busy', 'no answer'].includes(row.status), 'call ' + row.id);
        } else {
          check(row.employee === null && row.assignment === null && row.status === 'sent', 'message ' + row.id);
        }
      }
      if (table === 'orders') check(!row.discount || row.voucher !== null, 'orders.voucher');
      if (table === 'lines') check(money(row.quantity * row.unitVnd), 'lines.amount');
      result[table].push(row);
    }
  }
  return result;
}

function visible(input, asOf) {
  const result = {};
  for (const [table, [, key]] of Object.entries(schema)) {
    const seen = new Map();
    for (const row of input[table]) {
      if (row.at > asOf || row.known > asOf) continue;
      const id = JSON.stringify(key(row));
      check(!seen.has(id) || isDeepStrictEqual(row, seen.get(id)), table + ' conflict ' + id);
      seen.set(id, row);
    }
    result[table] = [...seen.values()].sort((a, b) =>
      a.at.localeCompare(b.at) || JSON.stringify(key(a)).localeCompare(JSON.stringify(key(b))));
  }
  return result;
}

function purchases({ orders, lines }) {
  const headers = index(orders);
  for (const item of lines) {
    const header = headers.get(item.order);
    check(header?.at === item.at && header.known === item.known, 'line ' + item.order);
  }
  return orders.map(order => {
    const items = lines.filter(item => item.order === order.id);
    const gross = items.reduce((n, item) => n + item.quantity * item.unitVnd, 0);
    const netVnd = gross - order.discount;
    check(items.length && money(gross) && money(netVnd), 'order ' + order.id);
    return { ...order, lines: items, netVnd };
  });
}

function lifecycle(orders, asOf) {
  const completed = orders.filter(o => o.status === 'completed');
  const nu = completed[0];
  if (!nu) return { stage: 'Nonbuyer', nu: null, closes: null, repeats: null };
  const lastDay = new Date(Date.parse(day(nu.at)) + WINDOW * 86400000).toISOString().slice(0, 10);
  const closes = lastDay + 'T23:59';
  if (asOf < closes) return { stage: 'Pending NU', nu: nu.id, closes, repeats: null };
  const repeats = completed.filter(o => day(o.at) > day(nu.at) && o.at <= closes).map(o => o.id);
  const stage = ['NU', 'RU1', 'RU2', 'RU3+'][Math.min(3, repeats.length)];
  return { stage, nu: nu.id, closes, repeats };
}

function firstAttempt(assignments, touches, asOf) {
  const start = assignments[0];
  if (!start) return { status: 'unassigned', minutes: null, attempt: null };
  const call = touches.find(t => t.channel === 'call');
  const elapsed = minutes(start.at, call?.at ?? asOf);
  const status = call ? (elapsed <= SLA ? 'met' : 'missed') : (elapsed <= SLA ? 'pending' : 'overdue');
  return { status, minutes: call ? elapsed : null, attempt: call?.id ?? null };
}

// The first owner carries intake and SLA. Calls and open work use event-time ownership.
function workload(leads) {
  const groups = new Map();
  for (const lead of leads) {
    lead.assignments.forEach(({ employee, team, shift, id }, i) => {
      const key = JSON.stringify([employee, team, shift]);
      if (!groups.has(key)) groups.set(key, {
        employee, team, shift, handled: [], intake: 0, transfers: 0, calls: 0,
        met: 0, missed: 0, pending: 0, overdue: 0, open: 0
      });
      const group = groups.get(key);
      if (!group.handled.includes(lead.id)) group.handled.push(lead.id);
      if (i === 0) {
        group.intake++;
        group[lead.sla.status]++;
      } else group.transfers++;
      group.calls += lead.touches.filter(t => t.assignment === id).length;
      if (i === lead.assignments.length - 1 && !lead.sla.attempt) group.open++;
    });
  }
  return [...groups.values()];
}

function campaignReport(campaign, data, journeys) {
  const spend = data.spend.filter(r => r.campaign === campaign);
  const media = data.media.filter(r => r.campaign === campaign);
  const leads = journeys.filter(r => r.campaign === campaign);
  // Never join costs to orders, lines, assignments, responses or individual forms.
  const touches = leads.flatMap(l => l.touches);
  const ads = sum(spend, 'vnd');
  const outreach = sum(touches, 'vnd');
  check(money(ads + outreach), 'combined VND');
  const buyers = leads.filter(l => l.nu);
  const mature = buyers.filter(l => l.repeats !== null);
  const atLeast = n => mature.filter(l => l.repeats.length >= n).length;
  const ru1 = atLeast(1);
  const channels = ['call', 'ZNS', 'ZBS'].map(channel => {
    const events = touches.filter(t => t.channel === channel);
    return { channel, attempts: events.length, leads: new Set(events.map(t => t.lead)).size, vnd: sum(events, 'vnd') };
  });
  return {
    campaign, spend, media, leads, channels, workload: workload(leads),
    metrics: {
      ads, outreach, crm: leads.length, touched: new Set(touches.map(t => t.lead)).size,
      unassigned: leads.filter(l => !l.assignments.length).length,
      nu: buyers.length, mature: mature.length, pending: buyers.length - mature.length,
      nonbuyers: leads.length - buyers.length, ru1, ru2: atLeast(2), ru3plus: atLeast(3),
      adCpl: ratio(ads, leads.length), combinedPerRepeat: ratio(ads + outreach, ru1),
      repeatRate: ratio(ru1, mature.length)
    }
  };
}

// A call names its parent. Never use a later delivery to guess who owned it at the cutoff.
// Check every visible event before withholding totals, so broken rows still fail validation.
function validateTouches(data, leads) {
  const assignments = index(data.assignments);
  let complete = true;
  for (const t of data.touches) {
    if (t.channel === 'call') {
      const parent = assignments.get(t.assignment);
      if (!parent) {
        complete = false;
        continue;
      }
      const owner = data.assignments.filter(a => a.lead === t.lead && a.at <= t.at).at(-1);
      check(parent === owner && parent.employee === t.employee, 'call ' + t.id);
    } else {
      check(leads.get(t.lead).consent, 'simulated message consent ' + t.id);
    }
  }
  return complete;
}

function build(input = generate(), asOf = AS_OF) {
  timestamp(asOf);
  const data = visible(ingest(input), asOf);
  const forms = index(data.media);
  const leads = index(data.leads);
  const touches = index(data.touches);
  const identities = index(data.identities);
  const matches = new Map();
  for (const match of data.identities) {
    check(leads.get(match.lead)?.at <= match.at && !matches.has(match.lead), 'CRM identity');
    matches.set(match.lead, match);
  }
  for (const row of [...data.assignments, ...data.touches]) {
    check(leads.get(row.lead)?.at <= row.at, 'lead reference ' + row.id);
  }
  for (const r of data.responses) {
    const parent = touches.get(r.touch);
    check(parent?.at <= r.at && parent.channel !== 'call', 'response ' + r.id);
  }
  const orders = purchases(data);
  const snapshot = { version: 1, as_of: asOf, zone: 'ICT', currency: 'VND', synthetic: true,
    action: 'none', windowDays: WINDOW, slaMinutes: SLA };
  const id = createHash('sha256').update(JSON.stringify({ snapshot, data })).digest('hex').slice(0, 16);
  snapshot.id = 'ops-' + id;
  if (!validateTouches(data, leads)) return {
    snapshot, status: 'incomplete_parent',
    message: 'A call references an assignment unavailable at this cutoff. Metrics are withheld until it arrives.'
  };
  const linked = o => identities.get(o.identity)?.at <= o.at;
  const journeys = data.leads.map(lead => {
    const match = matches.get(lead.id) ?? null;
    const identity = match?.id ?? null;
    const form = forms.get(lead.media);
    const campaign = form?.at <= lead.at && form.identity === identity ? form.campaign : null;
    const assignments = data.assignments.filter(a => a.lead === lead.id);
    const attempts = data.touches.filter(t => t.lead === lead.id).map(t =>
      ({ ...t, responses: data.responses.filter(r => r.touch === t.id) }));
    const history = orders.filter(o => o.identity === identity && linked(o));
    return {
      ...lead, identity, match, campaign, assignments, touches: attempts, orders: history,
      sla: firstAttempt(assignments, attempts, asOf), ...lifecycle(history, asOf)
    };
  });
  const completed = orders.filter(o => o.status === 'completed');
  const names = new Set([...data.spend, ...data.media].map(r => r.campaign));
  return {
    snapshot,
    campaigns: [...names].sort().map(name => campaignReport(name, data, journeys)),
    unattributed: journeys.filter(l => !l.campaign),
    unlinked: orders.filter(o => !linked(o)),
    overall: { crm: journeys.length, orders: completed.length, netVnd: sum(completed, 'netVnd') }
  };
}

if (require.main === module) {
  const { values, positionals } = require('node:util').parseArgs({
    options: { question: { type: 'string', multiple: true } }, allowPositionals: true
  });
  check(positionals.length <= 1 && (values.question?.length ?? 0) <= 1, 'expected one cutoff and one optional question');
  const report = build(generate(), positionals[0]);
  const output = values.question ? require('../ui/operations.js').query(report, values.question[0]) : report;
  console.log(JSON.stringify(output, null, 2));
}
module.exports = { build, AS_OF };
