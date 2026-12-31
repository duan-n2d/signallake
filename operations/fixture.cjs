'use strict';

// Local fixtures only. All times are civil minutes in ICT. No wall clock or external inputs.
function generate() {
  const rows = {
    spend: [], media: [], leads: [], identities: [], assignments: [], touches: [], responses: [], orders: [], lines: []
  };
  function event(table, when, fields, arrived = when) {
    const ict = t => '2026-' + t.replace(' ', 'T');
    rows[table].push({ at: ict(when), known: ict(arrived), ...fields });
  }

  for (const [day, campaign, ad, placement, vnd] of [
    ['05-04', 'A', 'AD1', 'Feed', 50000],
    ['05-04', 'A', 'AD2', 'Search', 30000],
    ['05-05', 'A', 'AD1', 'Feed', 40000],
    ['05-04', 'B', 'AD1', 'Feed', 30000],
    ['05-05', 'B', 'AD1', 'Feed', 30000],
    ['05-05', 'B', 'AD2', 'Search', 20000]
  ]) event('spend', day + ' 08:00', { campaign, ad, placement, vnd });

  for (const [n, when, campaign, ad, consent] of [
    ['01', '05-04 08:55', 'A', 'AD2', true],
    ['02', '05-05 09:30', 'A', 'AD1', false],
    ['03', '05-04 09:05', 'B', 'AD1', true],
    ['04', '05-05 13:00', 'B', 'AD2', true],
    ['05', '05-05 14:00', 'B', 'AD1', true],
    ['06', '05-05 14:30', 'B', 'AD1', false]
  ]) {
    const identity = 'I' + n;
    event('media', when, { id: 'M' + n, identity, campaign, ad });
    event('leads', when, { id: 'L' + n, media: 'M' + n, consent });
    event('identities', when, { id: identity, lead: 'L' + n });
  }
  // A second capture across campaigns and a form with no CRM record.
  event('media', '05-04 08:51', { id: 'M07', identity: 'I01', campaign: 'B', ad: 'AD1' });
  event('media', '05-04 12:30', { id: 'M08', identity: 'I08', campaign: 'A', ad: 'AD1' });

  for (const [id, when, lead, employee, team, shift] of [
    ['H01', '05-04 09:00', 'L01', 'E01', 'North', 'AM'],
    ['H02', '05-04 09:12', 'L01', 'E02', 'East', 'Flex'],
    ['H03', '05-05 09:31', 'L02', 'E01', 'North', 'AM'],
    ['H04', '05-04 09:06', 'L03', 'E02', 'East', 'Flex'],
    ['H05', '05-05 13:02', 'L04', 'E03', 'East', 'PM'],
    ['H06', '05-05 14:02', 'L05', 'E01', 'West', 'PM']
  ]) event('assignments', when, { id, lead, employee, team, shift });

  for (const [id, when, lead, channel, status, vnd, employee = null, assignment = null] of [
    ['T01', '05-04 09:02', 'L01', 'ZNS', 'sent', 2000],
    ['T02', '05-04 09:25', 'L01', 'call', 'no answer', 10000, 'E02', 'H02'],
    ['T03', '05-05 09:40', 'L02', 'call', 'connected', 8000, 'E01', 'H03'],
    ['T04', '05-04 09:14', 'L03', 'call', 'busy', 20000, 'E02', 'H04'],
    ['T05', '05-04 09:18', 'L03', 'ZBS', 'sent', 5000],
    ['T06', '05-04 09:42', 'L03', 'call', 'connected', 20000, 'E02', 'H04'],
    ['T07', '05-05 13:06', 'L04', 'ZNS', 'sent', 5000],
    ['T08', '05-05 13:17', 'L04', 'call', 'connected', 30000, 'E03', 'H05'],
    ['T09', '05-05 14:04', 'L05', 'ZBS', 'sent', 10000]
  ]) event('touches', when, { id, lead, channel, status, vnd, employee, assignment });
  rows.touches.push({ ...rows.touches[1] }); // Exact redelivery.
  event('responses', '05-04 09:03', { id: 'R01', touch: 'T01', status: 'delivered' });
  event('responses', '05-04 09:19', { id: 'R02', touch: 'T05', status: 'delivered' });
  event('responses', '05-05 13:07', { id: 'R03', touch: 'T07', status: 'failed' });
  event('responses', '05-05 14:05', { id: 'R04', touch: 'T09', status: 'delivered' });
  event('responses', '05-05 14:40', { id: 'R05', touch: 'T09', status: 'replied' }, '05-07 10:00');
  event('responses', '05-04 09:30', { id: 'R06', touch: 'T01', status: 'replied' }, '07-01 08:00');

  for (const [id, when, identity, status = 'completed'] of [
    ['O01', '05-04 12:00', 'I01'],
    ['O02', '05-08 11:00', 'I01'],
    ['O03', '05-18 10:00', 'I01'],
    ['O04', '06-03 16:00', 'I01'],
    ['O05', '05-05 12:00', 'I02'],
    ['O06', '05-07 13:00', 'I02', 'cancelled'],
    ['O07', '06-05 10:30', 'I02'], // Day 31.
    ['O08', '05-06 14:00', 'I03'],
    ['O09', '05-14 10:30', 'I03'],
    ['O10', '06-20 11:00', 'I04'],
    ['O11', '05-23 15:00', null]
  ]) {
    const bundled = id === 'O01' || id === 'O08';
    event('orders', when, { id, identity, status, voucher: bundled ? 'V10' : null, discount: bundled ? 10000 : 0 });
    event('lines', when, { order: id, line: 1, sku: 'SKU-1', quantity: 1, unitVnd: 120000 });
    if (bundled) event('lines', when, { order: id, line: 2, sku: 'SKU-2', quantity: 2, unitVnd: 35000 });
  }
  return rows;
}

module.exports = { generate };
