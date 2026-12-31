const { test } = require('node:test');
const assert = require('node:assert/strict');
const { query, describe, maxLength } = require('./query.js');
const data = require('../data/artifacts/demo.json');

function ask(text, anchor) {
  const result = query(data, text, anchor);
  assert.equal(result.status, 'answered', text + ' — ' + result.message);
  assert.equal(result.snapshot_id, data.snapshot.id);
  assert.equal(result.as_of, '2026-06-30');
  assert.ok(result.rows.every(r => data[result.plan.source].includes(r)));
  return result;
}

function reject(text, kind) {
  const result = query(data, text);
  assert.equal(result.status, 'abstained', text);
  if (kind) assert.equal(result.kind, kind, text);
  assert.ok(result.message);
  for (const key of ['value', 'totals', 'rows']) assert.equal(key in result, false, text);
}

function checkPeriod(text, start, end, orders, revenue, anchor) {
  const { plan, totals } = ask(text, anchor);
  assert.equal(plan.source, 'revenue_daily');
  assert.equal(plan.dateField, 'date');
  assert.deepEqual([plan.period.start, plan.period.end], [start, end], text);
  assert.deepEqual(totals, { orders, revenue, aov: orders ? revenue / orders : null });
}

test('English and Vietnamese questions resolve to the previous completed Monday–Sunday', () => {
  for (const text of ['total purchase lastweek', 'TOTAL   PURCHASES last week?',
    'How many completed orders were there last week?', 'order count previous week',
    'Tuần trước có bao nhiêu đơn hàng?', 'TỔNG SỐ ĐƠN HÀNG TUẦN TRƯỚC',
    'tong so luot mua tuan roi', 'Tổng mua hàng tuần trước', 'số đơn đã hoàn thành tuần vừa qua'.normalize('NFD')]) {
    checkPeriod(text, '2026-06-22', '2026-06-28', 1, 30);
    const result = ask(text);
    assert.equal(result.value, 1);
    assert.deepEqual(result.rows, [{ date: '2026-06-24', revenue: 30, order_count: 1 }]);
    assert.match(describe(result).summary, /1 completed order · 30 fictional units/);
  }
});

test('rolling windows include the anchor and do not use the system clock', () => {
  for (const text of ['past 7 days revenue', 'last 7d revenue', 'last seven days orders', 'rolling seven days AOV',
    'Doanh thu 7 ngày qua', 'tong don hang 7 ngay gan nhat']) {
    checkPeriod(text, '2026-06-24', '2026-06-30', 1, 30);
  }
  checkPeriod('last 30 days revenue', '2026-06-01', '2026-06-30', 23, 1027);
  checkPeriod('this week orders', '2026-06-29', '2026-06-30', 0, 0);
  checkPeriod('today orders', '2026-06-30', '2026-06-30', 0, 0);
  checkPeriod('hôm qua doanh thu', '2026-06-29', '2026-06-29', 0, 0);
  const empty = ask('AOV 2026-06-29');
  assert.deepEqual([empty.numerator, empty.denominator, empty.value, empty.rows], [0, 0, null, []]);
});

test('June 23 changes the resolver only, disambiguating two equal June 30 answers', () => {
  const anchor = '2026-06-23';
  checkPeriod('total purchase lastweek', '2026-06-15', '2026-06-21', 3, 110, anchor);
  checkPeriod('trailing 7 days orders', '2026-06-17', '2026-06-23', 2, 84, anchor);
  assert.deepEqual(ask('orders last week', anchor).rows.map(r => r.revenue), [26, 50, 34]);
  assert.deepEqual(ask('doanh thu 7 ngày qua', anchor).rows.map(r => r.revenue), [50, 34]);
  assert.equal(ask('revenue', anchor).value, 5333);
  assert.equal(ask('30-day repeat rate', anchor).denominator, 64);
  for (const date of ['2026-06-22', '2026-06-28']) {
    checkPeriod('orders previous week', '2026-06-15', '2026-06-21', 3, 110, date);
  }
  checkPeriod('orders last week', '2026-06-22', '2026-06-28', 1, 30, '2026-06-29');
});

test('inclusive ISO, named dates, months, boundary days and invalid dates', () => {
  for (const date of ['24 June 2026', 'June 24, 2026', '2026-06-24', 'ngày 24/06/2026', '24 tháng 6']) {
    checkPeriod('revenue ' + date, '2026-06-24', '2026-06-24', 1, 30);
  }
  for (const date of ['June', 'Jun 2026', '2026-06', 'tháng 06/2026', 'tháng 6 năm 2026', 'this month']) {
    checkPeriod('revenue ' + date, '2026-06-01', '2026-06-30', 23, 1027);
  }
  checkPeriod('revenue last month', '2026-05-01', '2026-05-31', 23, 1027);
  checkPeriod('orders Feb', '2026-02-01', '2026-02-28', 24, 993);
  checkPeriod('orders on 2026-02-01', '2026-02-01', '2026-02-01', 2, 70);
  checkPeriod('orders from 2026-06-16 to 2026-06-21', '2026-06-16', '2026-06-21', 3, 110);
  checkPeriod('how much revenue between 2026-06-16 and 2026-06-21?', '2026-06-16', '2026-06-21', 3, 110);
  checkPeriod('orders 2026-06-16..2026-06-21', '2026-06-16', '2026-06-21', 3, 110);
  checkPeriod('doanh thu từ 2026-06-17 đến 2026-06-24', '2026-06-17', '2026-06-24', 3, 114);
  for (const date of ['2026-02-29', 'June 31', '2026-13', '04/05/2026', '2026-03-01 to 2026-02-01']) {
    reject('orders ' + date, 'clarify');
  }
});

test('out-of-coverage periods never clip to the available slice or return zero', () => {
  for (const text of ['January orders', 'doanh thu tháng 7', 'AOV 2026-07-01', '2025-06 cohort repeat rate',
    'revenue 2026-01-31 to 2026-02-01', 'orders 2026-06-30 through 2026-07-01']) reject(text, 'coverage');
});

test('exact source math, weighted AOV and no reliance on trace or metric values', () => {
  assert.equal(ask('orders').value, 124);
  assert.equal(ask('observed_revenue').value, 5333);
  for (const text of ['AOV', 'Average order value', 'gia tri don hang trung binh', 'giá trị trung bình đơn hàng']) {
    const r = ask(text);
    assert.deepEqual([r.numerator, r.denominator, r.value], [5333, 124, 5333 / 124]);
  }
  const copy = structuredClone(data);
  delete copy.trace;
  delete copy.metrics;
  copy.revenue_daily.at(-1).revenue = 10.1;
  copy.revenue_daily.at(-1).order_count = 2;
  const before = structuredClone(copy);
  assert.deepEqual(query(copy, 'purchases lastweek').totals, { orders: 2, revenue: 10.1, aov: 5.05 });
  assert.deepEqual(copy, before);
  copy.quality.checks[0].status = 'fail';
  assert.equal(query(copy, 'revenue').status, 'abstained');
});

test('observed orders and fully followed 30-day outcomes have distinct denominators', () => {
  for (const text of [data.trace.question, 'repeat purchase rate', 'matured repeat rate',
    'Tỷ lệ mua lại trong 30 ngày?', 'ti le khach hang quay lai 30 ngay']) {
    const r = ask(text);
    assert.equal(r.metric_id, data.metric_definition.id);
    assert.deepEqual([r.numerator, r.denominator, r.value], [28, 64, 28 / 64]);
  }
  const observed = ask('observed repeat rate');
  assert.deepEqual([observed.numerator, observed.denominator, observed.value], [40, 80, 0.5]);
  for (const [text, n] of [['observed repeat buyers', 40], ['khách hàng mua lại quan sát', 40],
    ['30-day repeat count', 28], ['bao nhiêu khách hàng đã mua lại trong 30 ngày?', 28],
    ['observed customers', 80], ['số khách hàng quan sát', 80], ['eligible buyers', 64],
    ['số khách hàng đủ điều kiện', 64], ['matured buyers', 64]]) assert.equal(ask(text).value, n, text);
  reject('observed repeat rate 30 days', 'clarify');
});

test('June has zero eligible, null matured rate and pending labels, not a measured zero', () => {
  const r = ask('June cohort repeat rate');
  assert.deepEqual(r.totals, { observed: 16, eligible: 0, repeaters: 0, rate: null });
  assert.deepEqual([r.numerator, r.denominator, r.value], [0, 0, null]);
  assert.ok(r.rows.every(c => c.repeat_30d === null));
  assert.match(describe(r).caveat, /undefined/);
  assert.equal(ask('tỷ lệ mua lại 30 ngày tháng 6').value, null);
  assert.equal(ask('June 30-day repeat rate').value, null);
  assert.equal(ask('observed repeat count June cohort').value, 4);
  for (const c of data.cohorts) {
    const { totals } = ask(c.cohort_month + ' repeat rate');
    const { cohort_month, ...expected } = c;
    assert.deepEqual(totals, expected);
  }
});

test('first-order attributes intersect exactly, including a real measured zero', () => {
  const r = ask('tỷ lệ mua lại 30 ngày ở Việt Nam kênh web');
  assert.deepEqual(r.plan.filters, { country: 'VN', channel: 'web' });
  assert.deepEqual(r.rows, data.customers.filter(c => c.country === 'VN' && c.channel === 'web'));
  assert.deepEqual([r.numerator, r.denominator, r.value], [8, 12, 8 / 12]);
  const zero = ask('web VN repeat rate first order value band 50+');
  assert.deepEqual([zero.numerator, zero.denominator, zero.value], [0, 4, 0]);
  assert.equal(ask('May cohort web repeat rate').value, 2 / 6);
  assert.equal(ask('Singapore repeaters').value, 12);
  assert.deepEqual(ask('repeat rate cửa hàng SG dưới 50').rows.map(r => r.customer_id),
    ['SYN-02-001', 'SYN-03-001', 'SYN-04-001', 'SYN-05-001', 'SYN-06-001']);
  assert.equal(ask('revenue for web customers').value, 1923);
  assert.equal(ask('orders SYN-02-000').value, 3);
  assert.equal(ask('aov syn-02-000').value, 34);
  assert.equal(ask('doanh thu kênh CRM').value, 1731);
  assert.equal(ask('June cohort revenue').value, 877);
  assert.equal(ask('June revenue').value, 1027);
  reject('orders SYN-99-999', 'unavailable');
});

test('first orders use one first value per buyer, distinct from ongoing cohort totals', () => {
  for (const text of ['How many first observed orders in June?', 'June first orders', 'Số đơn hàng đầu tiên tháng 6']) {
    const result = ask(text);
    assert.equal(result.value, 16);
    assert.equal(result.plan.dateField, 'first_order_date');
    assert.deepEqual(result.rows, data.customers.filter(c => c.first_order_date.startsWith('2026-06')));
    assert.equal(describe(result).formula, 'Count distinct customer_id = 16');
  }
  for (const text of ['total first observed order value in June', 'June first order value',
    'Tổng giá trị đơn hàng đầu tiên trong tháng 6']) {
    const result = ask(text);
    assert.equal(result.value, 765);
    assert.equal(describe(result).formula, 'Σ first_order_value = 765 u');
  }
  assert.equal(ask('June cohort orders').value, 20);
  assert.equal(ask('June cohort revenue').value, 877);
});

test('buyer qualification cannot silently change the measure to first orders', () => {
  for (const text of ['orders for web buyers first observed in June',
    'revenue for web customers first observed in June', 'orders for VN first observed in June',
    'first orders for web buyers in June', 'Doanh thu của khách hàng web có đơn đầu tiên tháng 6',
    'Số đơn của khách web được quan sát lần đầu trong tháng 6']) {
    reject(text, 'clarify');
    assert.match(query(data, text).message, /cohort total.*first orders/);
  }
  assert.equal(ask('June cohort web orders').value, 8);
  assert.equal(ask('June cohort web revenue').value, 326);
  assert.equal(ask('web first observed orders in June').value, 6);
  assert.equal(ask('web first observed order value in June').value, 270);
});

test('list separators cannot turn a second measure into a buyer qualifier', () => {
  for (const text of ['How many orders, web buyers?', 'orders,web buyers', 'orders; web customers',
    'orders / web buyers', 'orders | VN buyers', 'orders + web buyers', 'Số đơn hàng, khách hàng web?']) {
    reject(text, 'clarify');
  }
  assert.equal(ask('orders for web buyers?').value, 47);
  assert.equal(ask('orders last week,').value, 1);
  assert.equal(ask('orders June 24, 2026?').value, 1);
});

test('dated multiple orders require an explicit first-order cohort', () => {
  for (const text of ['buyers with 2+ orders during May', 'customers with at least two orders in May',
    'Khách hàng có ít nhất 2 đơn trong tháng 5', 'observed repeat rate May']) reject(text, 'grain');
  assert.equal(ask('May cohort buyers with 2+ orders').value, 6);
});

test('conjoined measures cannot silently become a buyer filter', () => {
  for (const text of ['How many orders and web buyers?', 'orders and VN customers',
    'Số đơn hàng và khách hàng web']) reject(text, 'clarify');
  assert.equal(ask('orders for web buyers').value, 47);
  assert.equal(ask('đơn hàng của khách hàng web').value, 47);
});

test('from a month includes subsequent dates through the anchor', () => {
  for (const text of ['Doanh thu từ tháng 5', 'doanh thu tu thang 5 nam 2026', 'Revenue from May']) {
    checkPeriod(text, '2026-05-01', '2026-06-30', 46, 2054);
  }
  assert.equal(ask('Doanh thu tháng 5').value, 1027);
});

test('buyer attributes never slice time-filtered order totals', () => {
  for (const text of ['web orders last week', 'doanh thu tuần trước ở Việt Nam', 'orders for SYN-02-000 today',
    'June AOV SG', 'revenue 2026-06-24 store', 'last 7 days orders first order value under 50',
    'last week cohort VN purchases']) reject(text, 'grain');
  reject('customers last week', 'clarify');
  reject('repeat rate yesterday', 'clarify');
  assert.equal(ask('observed buyers cohort 2026-02-01').value, 2);
});

test('ambiguous, conflicting, unsupported or hostile input never yields a partial answer', () => {
  for (const text of ['', 'total last week', 'sales', 'mua lại', 'revenue and orders', 'repeat',
    'orders today last week', 'web store revenue', 'repeat rate SG VN', 'orders in', 'revenue country',
    'orders under 50', 'orders from 2026-06-16', 'orders 30 days', 'orders this month all time']) reject(text, 'clarify');
  for (const text of ['profit', 'how many cancelled orders', 'orders not in SG', 'revenue in Thailand',
    'revenue by country', 'forecast orders', 'top customers', 'orders last week vs this week',
    'SELECT * FROM customers', 'orders; DROP TABLE silver_orders', 'revenue <img src=x onerror=alert(1)>',
    'revenue __proto__', 'constructor', 'orders ' + 'x'.repeat(maxLength)]) reject(text);
});
