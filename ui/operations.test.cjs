'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { generate } = require('../operations/fixture.cjs');
const { build } = require('../operations/build.cjs');
const { query } = require('./operations.js');

const journey = (report, id) => report.campaigns.flatMap(c => c.leads).find(l => l.id === id);
const at = time => build(generate(), '2026-' + time);

test('frozen VND oracle reverses the ranking when logged outreach and mature repeats enter', () => {
  const r = build();
  assert.equal(r.snapshot.action, 'none');
  assert.equal(r.snapshot.currency, 'VND');
  assert.deepEqual(r.campaigns.map(c => c.campaign), ['A', 'B']);
  assert.deepEqual(r.campaigns.map(c => c.metrics), [
    { ads: 120000, outreach: 20000, crm: 2, touched: 2, unassigned: 0, nu: 2, mature: 2,
      pending: 0, nonbuyers: 0, ru1: 1, ru2: 1, ru3plus: 1, adCpl: 60000, combinedPerRepeat: 140000, repeatRate: 0.5 },
    { ads: 80000, outreach: 90000, crm: 4, touched: 3, unassigned: 1, nu: 2, mature: 1,
      pending: 1, nonbuyers: 2, ru1: 1, ru2: 0, ru3plus: 0, adCpl: 20000, combinedPerRepeat: 170000, repeatRate: 1 }
  ]);
  assert.deepEqual(r.overall, { crm: 6, orders: 10, netVnd: 1320000 });
});

test('build is deterministic across delivery order and replays at each grain, conflicts fail closed', () => {
  const input = generate();
  const original = structuredClone(input);
  const expected = build(input);
  assert.deepEqual(original, input);
  for (const rows of Object.values(input)) {
    rows.reverse();
    rows.push({ ...rows[0] });
  }
  assert.deepEqual(build(input), expected);
  input.leads[0] = Object.fromEntries(Object.entries(input.leads[0]).reverse());
  assert.deepEqual(build(input), expected);
  input.touches.at(-1).vnd++;
  assert.throws(() => build(input), /touches conflict/);
  const spend = generate();
  spend.spend.push({ ...spend.spend[0], vnd: 1, at: '2026-05-04T09:00', known: '2026-05-04T09:00' });
  assert.throws(() => build(spend), /spend conflict/);
  const extra = generate();
  extra.media[0].unrecognized = 'extra';
  assert.throws(() => build(extra), /media columns/);
});

test('T02 redelivery counts once and an array ID cannot become a second charge', () => {
  const rows = generate();
  const replays = rows.touches.filter(t => t.id === 'T02');
  assert.equal(replays.length, 2);
  const a = build(rows).campaigns[0];
  assert.equal(a.metrics.outreach, 20000);
  assert.equal(a.metrics.combinedPerRepeat, 140000);
  assert.equal(a.workload.find(w => w.employee === 'E02').calls, 1);
  replays[1].id = ['T02'];
  assert.throws(() => build(rows), /Invalid simulation: touches.id/);
});

test('a malformed delayed H02 shift fails ingestion before or after arrival', () => {
  const rows = generate();
  Object.assign(rows.assignments.find(a => a.id === 'H02'), { known: '2026-05-04T09:30', shift: [] });
  for (const cutoff of ['2026-05-04T09:26', '2026-05-04T09:30']) {
    assert.throws(() => build(rows, cutoff), /Invalid simulation: assignments.shift/);
  }
});

// Use a cutoff before every fixture row so no join, conflict or metric check can mask a schema bug.
const beforeFixture = '2026-01-01T00:00';
function rejectField(table, field, values, i = 0) {
  const rows = generate();
  for (const value of values) {
    rows[table][i][field] = value;
    assert.throws(() => build(rows, beforeFixture), /Invalid simulation:/, table + '.' + field);
  }
}

test('all nine grains require primitive, nonblank, trimmed IDs, references and dimensions', () => {
  const columns = {
    spend: 'campaign ad placement', media: 'id identity campaign ad', leads: 'id media',
    identities: 'id lead', assignments: 'id lead employee team shift', touches: 'id lead employee assignment',
    responses: 'id touch', orders: 'id identity voucher', lines: 'order sku'
  };
  const base = generate();
  for (const [table, fields] of Object.entries(columns)) {
    const i = table === 'touches' ? 1 : 0; // Use a human call with both references.
    for (const field of fields.split(' ')) {
      const id = base[table][i][field];
      const invalid = [[id], {}, true, false, 1, undefined, '', ' \t', ' ' + id, id + '\u00a0',
        id + '\u200b', 'e\u0301'];
      if (!['leads.media', 'orders.identity', 'orders.voucher'].includes(table + '.' + field)) invalid.push(null);
      rejectField(table, field, invalid, i);
    }
  }
});

test('strict enums, boolean consent, nullable references, safe counts and integer VND', () => {
  rejectField('leads', 'consent', [null, 1, 'false', [], {}]);
  for (const [table, field] of [['touches', 'channel'], ['touches', 'status'], ['responses', 'status'], ['orders', 'status']]) {
    const value = generate()[table][0][field];
    rejectField(table, field, [null, true, [value], {}, value + ' ', 'unknown']);
  }
  rejectField('touches', 'employee', ['E01']);
  rejectField('touches', 'assignment', ['H01']);
  rejectField('touches', 'status', ['sent'], 1);
  rejectField('orders', 'voucher', [null]); // O01 has a nonzero discount.
  const bad = [NaN, Infinity, -Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', true, [1], {}, null];
  for (const [table, field] of [['spend', 'vnd'], ['touches', 'vnd'], ['orders', 'discount'], ['lines', 'unitVnd']]) {
    rejectField(table, field, bad);
  }
  for (const field of ['quantity', 'line']) rejectField('lines', field, [...bad, 0]);
  rejectField('lines', 'quantity', [Number.MAX_SAFE_INTEGER]);
  const rows = generate();
  rows.spend[0].vnd = Number.MAX_SAFE_INTEGER;
  assert.throws(() => build(rows), /vnd total/);
});

test('strict civil minutes and row shapes are validated before any table is deduplicated', () => {
  const invalid = [null, true, 0, {}, ['2026-05-04T08:00'], '2026-05-04', '2026-05-04T08:00Z',
    '2026-02-29T08:00', '2026-04-31T09:00', '2026-05-04T24:00', '2026-05-04T08:60'];
  for (const t of invalid) assert.throws(() => build(generate(), t), /ICT minute/);
  for (const field of ['at', 'known']) rejectField('responses', field, invalid);
  rejectField('orders', 'known', [beforeFixture]);
  const rows = generate();
  rows.touches.at(-1).vnd++; // Visible conflict must not preempt validation of the last grain.
  rows.lines[0].sku = false;
  assert.throws(() => build(rows), /lines.sku/);
  for (const lines of [null, {}, [null], [[]], [{}]]) {
    assert.throws(() => build({ ...rows, lines }, beforeFixture), /Invalid simulation: lines/);
  }
});

test('a second call changes logged cost and workload once without duplicating acquisition or buyers', () => {
  const input = generate();
  const call = { ...input.touches[1], id: 'T10', at: '2026-05-04T09:35', known: '2026-05-04T09:35', vnd: 7000 };
  input.touches.push(call);
  const more = build(input);
  const [a, b] = more.campaigns;
  const baseline = build();
  assert.deepEqual(a.metrics, { ...baseline.campaigns[0].metrics, outreach: 27000, combinedPerRepeat: 147000 });
  assert.equal(a.workload[1].calls, 2);
  assert.deepEqual(a.leads[0].sla, baseline.campaigns[0].leads[0].sla);
  assert.deepEqual(b, baseline.campaigns[1]);
  input.touches.push({ ...call });
  assert.deepEqual(build(input), more);
});

test('first owner keeps SLA through transfer, actor keeps calls, message does not stop clock', () => {
  const r = build();
  const [a, b] = r.campaigns;
  const l = journey(r, 'L01');
  assert.deepEqual(l.sla, { status: 'missed', minutes: 25, attempt: 'T02' });
  assert.deepEqual(l.assignments.map(h => [h.at.slice(11), h.team, h.shift]),
    [['09:00', 'North', 'AM'], ['09:12', 'East', 'Flex']]);
  assert.equal(l.touches[1].assignment, 'H02');
  assert.deepEqual(a.workload.map(g => [g.employee, g.team, g.shift, g.intake, g.transfers, g.calls, g.missed]),
    [['E01', 'North', 'AM', 2, 0, 1, 1], ['E02', 'East', 'Flex', 0, 1, 1, 0]]);
  assert.deepEqual(journey(r, 'L04').sla, { status: 'met', minutes: 15, attempt: 'T08' });
  assert.equal(journey(r, 'L05').sla.status, 'overdue');
  assert.equal(b.workload.find(g => g.team === 'West').open, 1);
  assert.equal(journey(r, 'L06').sla.status, 'unassigned');
  assert.equal(journey(at('05-04T09:11'), 'L01').assignments.length, 1);
  assert.equal(journey(at('05-04T09:15'), 'L01').sla.status, 'pending');
  assert.equal(journey(at('05-04T09:16'), 'L01').sla.status, 'overdue');
});

test('non-additive channel, form and handoff counts never become CRM counts', () => {
  const [a, b] = build().campaigns;
  assert.deepEqual([a.media.length, b.media.length], [3, 5]);
  assert.equal(b.media.find(m => m.id === 'M07').identity, a.leads[0].identity);
  assert.deepEqual(b.channels.map(c => [c.channel, c.attempts, c.leads, c.vnd]),
    [['call', 3, 2, 70000], ['ZNS', 1, 1, 5000], ['ZBS', 2, 2, 15000]]);
  assert.equal(b.metrics.touched, 3);
  assert.deepEqual(a.workload.flatMap(g => g.handled), ['L01', 'L02', 'L01']);
  const input = generate();
  input.leads[0].consent = false;
  assert.throws(() => build(input), /consent/);
  const duplicate = generate();
  duplicate.identities.push({ ...duplicate.identities[0], id: 'I07' });
  assert.throws(() => build(duplicate), /identity/);
});

test('as-of uses arrival and occurrence, including late simulated responses without cost or SLA effects', () => {
  const before = at('05-07T09:59');
  const after = at('05-07T10:00');
  assert.deepEqual(journey(before, 'L05').touches[0].responses.map(r => r.status), ['delivered']);
  assert.deepEqual(journey(after, 'L05').touches[0].responses.map(r => r.status), ['delivered', 'replied']);
  assert.deepEqual(before.campaigns[1].metrics, after.campaigns[1].metrics);
  assert.equal(journey(after, 'L05').sla.status, 'overdue');
  const input = generate();
  input.responses.pop();
  assert.deepEqual(build(input), build());
  assert.equal(JSON.stringify(build()).includes('R06'), false);
  assert.equal(journey(at('07-01T08:00'), 'L01').touches[0].responses.at(-1).id, 'R06');
  assert.throws(() => at('02-30T23:59'), /ICT/);
});

test('mature on close of day 30 only, exclude cancelled, same-day and day 31, mask immature repeats', () => {
  const before = at('06-03T23:58').campaigns[0];
  assert.equal(before.leads[0].orders.length, 4);
  assert.equal(before.leads[0].repeats, null);
  assert.equal(before.metrics.repeatRate, null);
  assert.equal(before.metrics.combinedPerRepeat, null);
  assert.equal(at('05-04T08:00').campaigns[0].metrics.adCpl, null);
  assert.deepEqual(journey(at('06-03T23:59'), 'L01').repeats, ['O02', 'O03', 'O04']);
  const input = generate();
  const copy = { ...input.orders[4], id: 'O12' };
  input.orders.push(copy);
  input.lines.push({ ...input.lines.find(l => l.order === 'O05'), order: copy.id });
  assert.deepEqual(journey(build(input), 'L02').repeats, []);
  assert.equal(journey(build(input), 'L04').stage, 'Pending NU');
  input.orders = input.orders.filter(o => o.id !== 'O04');
  input.lines = input.lines.filter(l => l.order !== 'O04');
  assert.equal(journey(build(input), 'L01').stage, 'RU2');
});

test('line extensions and voucher applied once, unlinked order overall only, no inferred campaign', () => {
  const input = generate();
  const baseline = build(input);
  assert.equal(journey(baseline, 'L01').orders[0].netVnd, 180000);
  input.lines.push({ ...input.lines[0], line: 3, quantity: 2 });
  const extra = build(input);
  assert.equal(extra.overall.netVnd - baseline.overall.netVnd, 240000);
  assert.deepEqual(extra.campaigns[0].metrics, baseline.campaigns[0].metrics);
  const linked = generate();
  linked.orders.pop();
  linked.lines.pop();
  assert.deepEqual(build(linked).campaigns, baseline.campaigns);
  assert.deepEqual(build(linked).overall, { crm: 6, orders: 9, netVnd: 1200000 });
  assert.deepEqual(baseline.unlinked.map(o => o.id), ['O11']);
  const missing = generate();
  missing.leads[0].media = null; // I01 has captures from both campaigns.
  const r = build(missing);
  assert.deepEqual(r.overall, baseline.overall);
  assert.deepEqual(r.unattributed.map(l => l.id), ['L01']);
  assert.equal(r.campaigns[0].metrics.combinedPerRepeat, null);
  assert.equal(r.campaigns[0].metrics.outreach, 8000);
  assert.deepEqual(r.campaigns[1], baseline.campaigns[1]);
});

test('a late identity match cannot link orders or credit an earlier snapshot', () => {
  const input = generate();
  input.identities[0].known = '2026-05-05T08:00';
  const before = build(input, '2026-05-05T07:59');
  assert.equal(before.overall.orders, 1);
  assert.equal(before.campaigns[0].metrics.crm, 0);
  assert.equal(before.unattributed[0].identity, null);
  assert.equal(before.unlinked[0].id, 'O01');
  const after = build(input, input.identities[0].known);
  assert.equal(journey(after, 'L01').nu, 'O01');
  assert.deepEqual(after.unlinked, []);
});

test('orders before CRM creation stay overall only and late first calls cannot leak into earlier SLA', () => {
  const input = generate();
  const early = '2026-05-04T08:54';
  input.orders.push({ ...input.orders[1], id: 'O12', at: early, known: early });
  input.lines.push({ ...input.lines[0], order: 'O12', at: early, known: early });
  const report = build(input);
  assert.deepEqual(report.campaigns, build().campaigns);
  assert.equal(report.overall.orders, 11);
  assert.equal(report.unlinked[0].id, 'O12');
  const call = input.touches.find(t => t.id === 'T03');
  call.known = '2026-05-05T10:00';
  const before = journey(build(input, '2026-05-05T09:59'), 'L02');
  assert.equal(before.sla.status, 'overdue');
  assert.deepEqual(before.touches, []);
  const after = journey(build(input, call.known), 'L02');
  assert.deepEqual(after.sla, { status: 'met', minutes: 9, attempt: 'T03' });
});

test('EN/VI comparisons identify denominators and clarify unknown or mixed scopes', () => {
  const r = build();
  for (const [en, vi, values, ids] of [
    ['Ad CPL', 'Chi phí quảng cáo mỗi lead?', [60000, 20000], [['L01', 'L02'], ['L03', 'L04', 'L05', 'L06']]],
    ['Combined cost per repeat', 'Tổng chi phí mỗi khách mua lại', [140000, 170000], [['L01'], ['L03']]],
    ['30-day repeat rate', 'Tỷ lệ mua lại 30 ngày', [0.5, 1], [['L01', 'L02'], ['L03']]]
  ]) {
    const answer = query(r, en);
    assert.deepEqual(answer, query(r, vi));
    assert.equal(answer.action, 'none');
    assert.equal(answer.snapshot_id, r.snapshot.id);
    assert.deepEqual(answer.rows.map(row => row.value), values);
    assert.deepEqual(answer.rows.map(row => row.denominatorIds), ids);
    for (const row of answer.rows) assert.equal(row.value, row.numerator / row.denominator);
  }
  assert.equal(query(at('05-31T23:59'), '30-day repeat rate').rows[0].value, null);
  assert.equal(query(at('06-04T23:59'), 'Combined cost per repeat').lower, null);
  assert.equal(query(r, 'Which campaign has lower ad CPL?').lower, 'B');
  assert.equal(query(r, 'Chiến dịch nào có tổng chi phí mỗi khách mua lại thấp hơn?').lower, 'A');
  assert.deepEqual(query(r, 'SLA cuộc gọi đầu tiên'), query(r, 'first attempt sla'));
  assert.equal(query(r, 'first attempt sla').rows[0].attempts[0].minutes, 25);
  for (const text of ['cost', 'Ad CPL E01', 'Ad CPL and repeat rate', 'Gửi ZNS', 'SELECT *', '']) {
    const result = query(r, text);
    assert.equal(result.status, 'clarify');
    assert.equal(result.action, 'none');
    assert.deepEqual(result.rows, []);
  }
});

function cli(text) {
  return JSON.parse(execFileSync(process.execPath, [require.resolve('../operations/build.cjs'), '--question', text]));
}

function withheld(answer, status = 'clarify') {
  assert.equal(answer.status, status);
  assert.equal(answer.action, 'none');
  assert.deepEqual(answer.rows, []);
  for (const key of ['metric', 'lower', 'value', 'campaigns', 'evidence', 'chart']) assert.ok(!(key in answer));
}

test('Vietnamese questions preserve tone and distinguish mỗi from mời and ambiguous moi', () => {
  const r = build();
  const correct = 'Tổng chi phí mỗi khách mua lại';
  const valid = query(r, correct);
  assert.equal(valid.metric, 'combinedPerRepeat');
  assert.deepEqual(query(r, correct.toUpperCase().normalize('NFD') + '?'), valid);
  assert.deepEqual(cli(correct), valid);
  for (const text of ['Tổng chi phí mời khách mua lại', 'Tổng chi phí moi khách mua lại',
    'Tong chi phi moi khach mua lai', 'Chiến dịch nào có tổng chi phí mời khách mua lại thấp hơn?',
    'Chi phí quảng cáo mời lead']) withheld(query(r, text));
  withheld(cli('Tổng chi phí mời khách mua lại'));
});

test('the API and CLI reject the full submission before trimming or matching a valid prefix', () => {
  const r = build();
  for (const prefix of ['Ad CPL', 'Chi phí quảng cáo mỗi lead']) {
    const limit = prefix.padEnd(120);
    assert.equal(query(r, limit).metric, 'adCpl');
    for (const suffix of [' ', ' for E01', ' cho E01']) {
      const text = limit + suffix;
      const answer = query(r, text);
      withheld(answer);
      assert.match(answer.message, /120/);
      assert.deepEqual(cli(text), answer);
    }
  }
});

test('late H02 withholds the entire report until arrival, then recovers event-time ownership and SLA', () => {
  const input = generate();
  const cutoff = '2026-05-04T09:26';
  const arrival = '2026-05-04T09:30';
  input.assignments.find(a => a.id === 'H02').known = arrival;
  const pending = build(input, cutoff);
  assert.equal(pending.status, 'incomplete_parent');
  assert.equal(pending.snapshot.as_of, cutoff);
  assert.deepEqual(Object.keys(pending).sort(), ['message', 'snapshot', 'status']);
  for (const text of ['Ad CPL', 'First attempt SLA']) withheld(query(pending, text), 'incomplete_parent');
  const removed = generate();
  removed.assignments = removed.assignments.filter(a => a.id !== 'H02');
  assert.deepEqual(build(removed, cutoff), pending); // Cannot inspect the future assignment.
  const recovered = build(input, arrival);
  assert.deepEqual(recovered.campaigns.map(c => c.metrics), at('05-04T09:30').campaigns.map(c => c.metrics));
  const lead = journey(recovered, 'L01');
  assert.deepEqual(lead.sla, { status: 'missed', minutes: 25, attempt: 'T02' });
  assert.equal(lead.touches[1].assignment, 'H02');
  assert.equal(recovered.campaigns[0].workload.find(w => w.employee === 'E02').calls, 1);
  assert.equal(query(recovered, 'First attempt SLA').status, 'answered');
});

test('an unavailable assignment never masks malformed calls, visible owner mismatches or conflicts', () => {
  const input = generate();
  input.assignments[1].known = '2026-05-04T09:30';
  const cutoff = '2026-05-04T09:26';
  for (const changes of [{ status: 'invalid' }, { employee: null }, { assignment: null }, { assignment: 'H04' }]) {
    const bad = structuredClone(input);
    for (const call of bad.touches.filter(t => t.id === 'T02')) Object.assign(call, changes);
    assert.throws(() => build(bad, cutoff), /Invalid simulation: call T02/);
  }
  input.touches.find(t => t.id === 'T02').vnd++;
  assert.throws(() => build(input, cutoff), /touches conflict/);
  const wrong = generate();
  wrong.assignments[1].employee = 'E01';
  assert.throws(() => build(wrong, cutoff), /Invalid simulation: call T02/);
});
