// Finite, read-only query language shared by the static UI and local CLI.
const SignalLakeQuery = (() => {
  'use strict';

  const metrics = {
    orders: { label: 'Completed orders', id: 'order_count', family: 'orders' },
    revenue: { label: 'Completed revenue', id: 'observed_revenue', family: 'orders', unit: 'units' },
    aov: { label: 'Average order value', id: 'average_order_value', family: 'orders', unit: 'units', ratio: ['revenue', 'orders'] },
    observed: { label: 'Observed buyers', id: 'observed_customers', family: 'window' },
    eligible: { label: 'Eligible buyers', id: 'matured_buyers', family: 'window' },
    repeaters: { label: '30-day repeat buyers', id: 'repeaters_30d', family: 'window' },
    rate: { label: '30-day repeat rate', family: 'window', unit: 'fraction', ratio: ['repeaters', 'eligible'] },
    multiple: { label: 'Buyers with 2+ orders', id: 'observed_repeat_buyers', family: 'observed' },
    share: { label: 'Observed repeat rate', id: 'observed_repeat_rate', family: 'observed', unit: 'fraction', ratio: ['multiple', 'observed'] }
  };
  const maxLength = 240;
  const day = 86400000;
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const shift = (date, days) => iso(Date.parse(date) + day * days);
  const pad = n => String(n).padStart(2, '0');
  const valid = date => Number.isFinite(Date.parse(date)) && iso(Date.parse(date)) === date;

  function abstain(kind, message, plan) {
    return { status: 'abstained', kind, message, plan };
  }

  // UTC calendar arithmetic. The anchor resolves words only. It never changes
  // snapshot coverage, buyer labels or the population used for all-time totals.
  function relative(kind, anchor) {
    const weekday = (new Date(anchor).getUTCDay() + 6) % 7;
    const first = anchor.slice(0, 8) + '01';
    const previous = shift(first, -1);
    switch (kind) {
      case 'lastWeek': return [shift(anchor, -weekday - 7), shift(anchor, -weekday - 1), 'Previous week · Mon–Sun'];
      case 'thisWeek': return [shift(anchor, -weekday), anchor, 'Week to date · Mon start'];
      case 'lastMonth': return [previous.slice(0, 8) + '01', previous, 'Previous month'];
      case 'thisMonth': return [first, anchor, 'Month to date'];
      case 'yesterday': return [shift(anchor, -1), shift(anchor, -1), 'Yesterday'];
      case 'today': return [anchor, anchor, 'Today'];
      case 'seven': return [shift(anchor, -6), anchor, 'Trailing 7 days'];
      case 'thirty': return [shift(anchor, -29), anchor, 'Trailing 30 days'];
    }
  }

  const periods = [
    ['lastWeek', /^(?:(?:last|previous|prior) ?(?:completed )?week|tuan (?:truoc|vua qua|(?:vua )?roi))/],
    ['seven', /^(?:(?:last|past|trailing|rolling|previous) (?:7|seven)[ -]?(?:days|d)|(?:7|bay) ngay (?:qua|vua qua|gan nhat|gan day))/],
    ['thirty', /^(?:(?:last|past|trailing|rolling) 30[ -]?(?:days|d)|30 ngay (?:qua|vua qua|gan nhat))/],
    ['thisWeek', /^(?:this week|week to date|tuan nay)/],
    ['lastMonth', /^(?:(?:last|previous) month|thang (?:truoc|roi))/],
    ['thisMonth', /^(?:this month|month to date|thang nay)/],
    ['today', /^(?:today|hom nay)/],
    ['yesterday', /^(?:yesterday|hom qua)/]
  ];
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
    'august', 'september', 'october', 'november', 'december'];

  // Only consume complete tokens. Any unrecognized qualifier stops the query.
  function match(text, pattern) {
    const m = text.match(pattern);
    if (m && (!text[m[0].length] || text[m[0].length] === ' ')) return m;
  }

  function calendar(text, anchor) {
    const range = match(text, /^between (\d{4}-\d\d-\d\d) and (\d{4}-\d\d-\d\d)/);
    if (range) return [range[0], range[1], range[2], 'Inclusive range'];
    let m = match(text, /^(\d{4}-\d\d-\d\d)(?: (?:to|through|until|-|den|toi) (\d{4}-\d\d-\d\d))?/);
    if (m) return [m[0], m[1], m[2] || m[1], m[2] ? 'Inclusive range' : 'Calendar day'];
    for (const [kind, pattern] of periods) {
      m = match(text, pattern);
      if (m) return [m[0], ...relative(kind, anchor), kind.endsWith('Month')];
    }
    let year = anchor.slice(0, 4), month, date;
    if ((m = match(text, /^(\d{4})-(\d\d)/))) {
      year = m[1];
      month = +m[2];
    } else if ((m = match(text, /^(?:ngay )?(\d{1,2})\/(\d{1,2})\/(\d{4})/))) {
      [, date, month, year] = m;
    } else if ((m = match(text, /^(?:(?:ngay )?(\d{1,2}) )?thang (\d{1,2})(?:[ /](?:nam )?(\d{4}))?/))) {
      date = m[1];
      month = +m[2];
      year = m[3] || year;
    } else {
      m = match(text, /^(?:(\d{1,2}) )?([a-z]+)(?: (?!30(?:[ -]?days?|d)\b)(\d{1,2})(?!\d))?(?: (\d{4}))?/);
      if (!m || (m[1] && m[3])) return;
      month = months.findIndex(name => m[2] === name || m[2] === name.slice(0, 3)) + 1;
      if (!month) return;
      date = m[1] || m[3];
      year = m[4] || year;
    }
    const start = year + '-' + pad(month) + '-' + pad(date || 1);
    if (date || !valid(start)) return [m[0], start, start, 'Calendar day'];
    return [m[0], start, iso(Date.UTC(+year, +month, 0)), 'Calendar month', true];
  }

  // The lexicon consumes complete phrases from left to right. Unknown tokens
  // (including negation or unsupported breakdowns) cannot silently disappear.
  const measures = [
    ['share', /^(?:observed repeat(?: purchase| buyer| customer)? rate|t[iy] le (?:khach hang )?mua lai quan sat)/],
    ['multiple', /^(?:observed repeat(?: buyers?| customers?| count| purchase count)|observed repeaters|(?:buyers|customers) with (?:2\+|at least (?:2|two)) orders|khach(?: hang)? (?:mua lai quan sat|co (?:2\+|it nhat 2) don(?: hang)?))/],
    ['rate', /^(?:(?:matured )?(?:repeat(?: purchase| buyer| customer| order)?|repurchase|retention) rate|ru1_conversion_rate_30d|t[iy] le (?:khach(?: hang)? )?(?:mua lai|quay lai))/],
    ['repeaters', /^(?:(?:matured )?(?:repeat(?:ing)? (?:buyers?|customers?)|repeaters?|repeat (?:purchase )?count)|(?:khach(?: hang)?|nguoi) (?:da )?(?:mua lai|quay lai))/],
    ['eligible', /^(?:(?:eligible|matured?) (?:customers?|buyers?)|(?:customers?|buyers?) (?:eligible|matured?)|(?:khach(?: hang)?|nguoi mua) (?:du dieu kien|du 30 ngay|da truong thanh))/],
    ['observed', /^(?:observed_customers|(?:observed |distinct |unique )?(?:customers?|buyers?)|(?:khach(?: hang)?|nguoi mua)(?: da quan sat| quan sat)?)/],
    ['aov', /^(?:aov|(?:average|avg|mean) (?:order|purchase) (?:value|amount)|(?:gia tri|tri gia) (?:don(?: hang)? (?:trung binh|tb)|trung binh don hang))/],
    ['revenue', /^(?:observed_revenue|revenue|sales revenue|(?:purchase|order|sales) (?:amount|value)|spend|doanh thu|doanh so|(?:gia tri|tri gia|tien) (?:mua hang|don hang))/],
    ['orders', /^(?:order_count|orders?|purchases?|don(?: mua hang| hang)?|mua hang|giao dich|luot mua(?: hang)?|lan mua(?: hang)?)/]
  ];

  const dimensions = [
    ['channel', 'web', /^(?:website|web|online)/],
    ['channel', 'store', /^(?:store|in-store|cua hang)/],
    ['channel', 'crm', /^crm/],
    ['country', 'VN', /^(?:vn|viet ?nam)/],
    ['country', 'SG', /^(?:sg|singapore)/],
    ['first_order_value_band', 'under_50', /^(?:under[ _]50|duoi 50)/],
    ['first_order_value_band', '50_plus', /^(?:50_plus|50\+|50 (?:plus|tro len|or more)|at least 50)/],
    ['customer_id', null, /^syn-\d\d-\d{3}/]
  ];

  const chooseMetric = 'Choose one measure. Try “orders last week”, “revenue in June” or “30-day repeat rate”.';
  const chooseTime = 'Use one period. Try “last week” (Monday–Sunday), “last 7 days” or two ISO dates joined by “to”.';
  const chooseRepeat = 'Choose “observed repeat rate” for buyers with 2+ orders or “30-day repeat rate” for eligible buyers.';
  const unsupported = 'Use a supported measure, period and filters. Comparisons, forecasts and SQL are unavailable.';
  const phrases = [
    ['cohort', /^(?:cohort_month|cohort|first order date|nhom khach moi)/],
    ['window', /^(?:30[ -]?days?|30 ngay|30d)/],
    ['band', /^(?:first order value(?: band|(?= (?:under|50|at least)))|first_order_value_band|gia tri don dau)/],
    ['first', /^(?:first observed|first(?= (?:orders?|purchases?)\b)|dau tien)/],
    ['channel', /^(?:channel|kenh)/],
    ['country', /^(?:country|quoc gia)/],
    ['all', /^(?:all time|full snapshot)/],
    ['amount', /^how much/],
    ['count', /^(?:how many|number of|count of|count|so luong|so)/],
    ['filler', /^(?:what (?:is|was|are|were)|were there|did we (?:have|get|make)|show me|show|give me|please|the|total|completed|of|for|from|in|during|on|within|over|and)/],
    ['filler', /^(?:cho toi biet|cho toi|bao nhieu|co|la|tong|(?:da )?hoan (?:thanh|tat)|trong(?: vong)?|vao|tu|cua|tai|o|va)/]
  ];

  function parse(question, anchor) {
    if (question?.length > maxLength) return abstain('clarify', `Shorten your question to ${maxLength} characters.`);
    if (typeof question !== 'string' || !question.trim()) {
      return abstain('clarify', chooseMetric);
    }
    let text = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
      .replace(/(\d)\.\.(?=\d)/g, '$1 to ').replace(/[–—]/g, ' - ').replace(/[?.!,]+\s*$/, '').trim().replace(/\s+/g, ' ');
    // Preserve calendar punctuation ("June 24, 2026"), never erase a list boundary.
    text = text.replace(/\b(\d{1,2}), *(?=\d{4}\b)/g, '$1 ');
    if (/[,;|&，、；]|\w *\/ *(?=[a-z])|[a-z] *\+/.test(text)) return abstain('clarify', chooseMetric);
    const chooseFirst = 'Choose a cohort total (“June cohort web revenue”) or only first orders (“web first observed order value in June”).';
    const buyer = /\b(?:buyers?|customers?|khach(?: hang)?|nguoi mua)\b/.test(text);
    const firstPhrase = /\b(?:first observed|first (?:orders?|purchases?)(?! value (?:band|under|50|at least))|dau tien|lan dau|don dau)\b/.test(text);
    if (buyer && firstPhrase) return abstain('clarify', chooseFirst);
    if (/\b(?:from|to|through|and|for|in|during|on|within|over|tu|den|trong|va|cua)$/.test(text)) {
      return abstain('clarify', 'Complete the filter or date range before running the query.');
    }
    if (/\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|1[0-2])\/\d{4}\b/.test(text)) {
      return abstain('clarify', 'This date could have two meanings. Use YYYY-MM-DD.');
    }
    const flags = new Set();
    const filters = {};
    let metric, period, previous;
    while (text) {
      const when = calendar(text, anchor);
      let token, dimension;
      if (when) {
        const [, start, end, label, monthly = false] = when;
        if (period) return abstain('clarify', chooseTime);
        if (!valid(start) || !valid(end) || start > end) {
          return abstain('clarify', 'Check the calendar dates and put the earlier date first.');
        }
        const from = ['from', 'tu'].includes(previous);
        if (from && label === 'Calendar day') return abstain('clarify', chooseTime);
        period = from && monthly && start <= anchor
          ? { start, end: anchor, label: 'Through anchor date', monthly: false }
          : { start, end, label, monthly };
        token = when[0];
      } else if (metric && !flags.has('joined') && ['for', 'of', 'cua', 'dimension'].includes(previous)) {
        // A noun in "revenue for web buyers" introduces a population, not a second measure.
        token = match(text, /^(?:customers?|buyers?|khach(?: hang)?)/)?.[0];
        if (token) flags.add('population');
      }
      for (const [field, value, pattern] of dimensions) {
        if (token) break;
        token = match(text, pattern)?.[0];
        if (!token) continue;
        if (field in filters) return abstain('clarify', 'Use just one value per filter, for example “VN web”.');
        dimension = true;
        filters[field] = value || token.toUpperCase();
      }
      for (const [key, pattern] of measures) {
        if (token) break;
        token = match(text, pattern)?.[0];
        if (!token) continue;
        if (metric) return abstain('clarify', chooseMetric);
        metric = key;
        if (key === 'observed' && !/observed|quan sat/.test(token)) flags.add('genericBuyer');
      }
      for (const [key, pattern] of phrases) {
        if (token) break;
        token = match(text, pattern)?.[0];
        if (token) flags.add(key);
      }
      if (!token) {
        if (match(text, /^(?:repeat|mua lai)/)) return abstain('clarify', chooseRepeat);
        if (match(text, /^sales/)) return abstain('clarify', chooseMetric);
        if (match(text, /^(?:past week|tuan qua)/)) return abstain('clarify', chooseTime);
        return abstain('unsupported', unsupported);
      }
      if (metric && token === 'first observed') return abstain('clarify', chooseFirst);
      if (metric && ['and', 'va'].includes(token)) flags.add('joined');
      previous = dimension ? 'dimension' : token;
      text = text.slice(token.length).trimStart();
    }
    if (!metric || (flags.has('count') && metrics[metric].unit) || (flags.has('amount') && metrics[metric].unit !== 'units')) {
      return abstain('clarify', chooseMetric);
    }
    if (flags.has('population') && !Object.keys(filters).length && !flags.has('cohort')) {
      return abstain('clarify', 'Specify a buyer ID, channel, country or first-order cohort.');
    }
    if (flags.has('band') && !filters.first_order_value_band) return abstain('clarify', 'Choose a first order value band, under 50 or 50+.');
    if (filters.first_order_value_band && !flags.has('band') && metrics[metric].family === 'orders') {
      return abstain('clarify', 'Only the first order value band is available. Try “revenue first order value under 50”.');
    }
    if ((flags.has('channel') && !filters.channel) || (flags.has('country') && !filters.country)) {
      return abstain('clarify', 'Choose one channel (web, store, CRM) or country (VN, SG).');
    }
    if (period && flags.has('all')) return abstain('clarify', chooseTime);
    if (flags.has('window') && !['rate', 'repeaters', 'eligible'].includes(metric)) {
      return abstain('clarify', metrics[metric].family === 'observed' ? chooseRepeat : chooseTime);
    }
    const cohort = flags.has('cohort');
    const firstOnly = flags.has('first');
    if (firstOnly && metrics[metric].family !== 'orders') return abstain('clarify', chooseMetric);
    if (period && metrics[metric].family === 'observed' && !cohort) {
      return abstain('grain', 'Buyer totals cannot identify two orders within a period. For first-order cohorts, try “May cohort observed repeat count”.');
    }
    if (cohort && !period) return abstain('clarify', 'Specify the first-order cohort, for example “June cohort”.');
    if (period && flags.has('genericBuyer') && !cohort) {
      return abstain('clarify', 'Do you mean a first-order cohort? Try “June cohort buyers”. Active buyers by order date are unavailable.');
    }
    return { metric, period, filters, cohort, firstOnly };
  }

  // One aggregation for the answer and every chart bucket. Keep ratios
  // unrounded and sum cents before converting to fictional units.
  function summarize(plan, rows) {
    const sum = field => rows.reduce((n, row) => n + row[field], 0);
    let totals;
    if (plan.family === 'orders') {
      const daily = plan.source === 'revenue_daily';
      const orders = plan.firstOnly ? rows.length : sum(daily ? 'order_count' : 'orders');
      const amount = plan.firstOnly ? 'first_order_value' : daily ? 'revenue' : 'total_revenue';
      const revenue = rows.reduce((n, row) => n + Math.round(100 * row[amount]), 0) / 100;
      totals = { orders, revenue };
    } else if (plan.family === 'observed') {
      totals = { observed: rows.length, multiple: rows.filter(row => row.orders >= 2).length };
    } else {
      totals = {
        observed: rows.length,
        eligible: sum('matured'),
        repeaters: rows.filter(row => row.matured === 1 && row.repeat_30d === 1).length
      };
    }
    for (const [key, def] of Object.entries(metrics)) {
      if (def.family !== plan.family || !def.ratio) continue;
      const [n, d] = def.ratio;
      totals[key] = totals[d] ? totals[n] / totals[d] : null;
    }
    return totals;
  }

  function query(data, question, anchor = data.snapshot.as_of) {
    if (!valid(anchor) || data.snapshot.synthetic !== true || data.quality.status !== 'pass'
        || !data.quality.checks.length || !data.quality.checks.every(c => c.status === 'pass')) {
      return abstain('unavailable', 'The snapshot or its quality checks are unavailable.');
    }
    const parsed = parse(question, anchor);
    if (parsed.status) return parsed;
    const { metric, period, filters, cohort, firstOnly } = parsed;
    const { label, unit = 'count', id, ratio, family } = metrics[metric];
    const filtered = Object.keys(filters).length > 0;
    const daily = family === 'orders' && !filtered && !cohort && !firstOnly;
    const start = data.revenue_daily[0]?.date;
    const end = data.snapshot.as_of;
    const plan = {
      metric, unit, family, filters, anchor, firstOnly,
      label: firstOnly ? { orders: 'First observed orders', revenue: 'First order value', aov: 'Average first order value' }[metric] : label,
      source: daily ? 'revenue_daily' : 'customers',
      dateField: daily ? 'date' : 'first_order_date',
      period: period || { start, end, label: 'Full snapshot' }
    };
    if (!start || period && (period.start < start || period.end > end)) {
      return abstain('coverage', start
        ? 'The whole period must fall within ' + start + ' to ' + end + '. No partial totals are shown.'
        : 'This snapshot has no observed orders.', plan);
    }
    if (!daily && !firstOnly && period) {
      if (family === 'orders' && !(cohort && period.monthly)) {
        return abstain('grain', 'Daily totals have no buyer, country, channel or value band. Remove the filter or ask for the full snapshot. Buyer totals cannot isolate order dates.', plan);
      }
      if (!period.monthly && !cohort) {
        return abstain('clarify', 'Buyer dates refer to first orders. Specify a cohort (for example “June cohort repeat rate”). Active buyers by order date are unavailable.', plan);
      }
    }
    if (filters.customer_id && !data.customers.some(r => r.customer_id === filters.customer_id)) {
      return abstain('unavailable', 'This buyer ID is absent from the snapshot.', plan);
    }
    const rows = data[plan.source].filter(row => row[plan.dateField] >= plan.period.start
      && row[plan.dateField] <= plan.period.end
      && Object.entries(filters).every(([field, value]) => row[field] === value));
    const totals = summarize(plan, rows);
    const [numerator, denominator] = ratio ? ratio.map(key => totals[key]) : [null, null];
    return {
      status: 'answered', plan, metric_id: firstOnly ? 'first_' + metric : id || data.metric_definition.id, snapshot_id: data.snapshot.id,
      as_of: end, value: totals[metric], numerator, denominator, totals, rows
    };
  }

  const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, useGrouping: false });
  function describe({ plan, totals: t, value, rows }) {
    const { metric, unit, label } = plan;
    const daily = plan.source === 'revenue_daily';
    const spend = plan.family === 'orders';
    const orderField = daily ? 'order_count' : 'orders';
    const amountField = plan.firstOnly ? 'first_order_value' : daily ? 'revenue' : 'total_revenue';
    const scaled = unit === 'fraction' ? value * 100 : value;
    const display = value === null ? 'N/A' : decimal.format(scaled)
      + (unit === 'fraction' ? '%' : unit === 'units' ? ' u' : '');
    const op = value !== null && Math.abs(Number(decimal.format(scaled)) - scaled) > 1e-10 ? '≈' : '=';
    const formula = {
      orders: plan.firstOnly ? `Count distinct customer_id = ${t.orders}` : `Σ ${orderField} = ${t.orders}`,
      revenue: `Σ ${amountField} = ${t.revenue} u`,
      aov: `${t.revenue} u ÷ ${t.orders} orders ${op} ${display}`,
      observed: `Count distinct customer_id = ${rows.length}`,
      multiple: `Count buyers with orders ≥ 2 = ${t.multiple}`,
      share: `${t.multiple} with 2+ orders ÷ ${t.observed} observed ${op} ${display}`,
      eligible: `Σ matured = ${t.eligible}`,
      repeaters: `Σ repeat_30d = ${t.repeaters} of ${t.eligible} eligible`,
      rate: `${t.repeaters} repeaters ÷ ${t.eligible} eligible ${op} ${display}`
    }[metric];
    const summary = spend
      ? `${t.orders} ${plan.firstOnly ? 'first observed' : 'completed'} ${t.orders === 1 ? 'order' : 'orders'} · ${t.revenue} fictional units`
      : plan.family === 'observed' ? `${t.multiple} with 2+ orders · ${t.observed} observed buyers`
        : `${t.observed} observed · ${t.eligible} eligible · ${t.repeaters} repeaters`;
    let caveat = plan.firstOnly ? 'One first observed completed order per buyer. Subsequent orders are excluded.'
      : daily ? 'Only completed orders. Dates without a source row have no completed orders.'
      : spend ? 'All completed orders through the snapshot cutoff for these buyers. Dates and attributes describe their first order.'
        : plan.family === 'observed' ? 'Counts 2+ completed orders through the snapshot cutoff, including buyers with incomplete follow-up. No 30-day window applies.'
        : 'Cohorts use the first observed order. Only buyers with 30 full days qualify. A repeat requires another completed order on days 1–30.';
    if (value === null) caveat = (metric === 'rate' ? 'No eligible buyers. The rate is undefined. '
      : metric === 'share' ? 'No observed buyers. The rate is undefined. '
      : 'No completed orders. The average is undefined. ') + caveat;
    return { summary: metric === 'orders' ? summary : `${label} · ${display}. ${summary}`, formula, caveat };
  }

  return { query, summarize, describe, maxLength };
})();

if (typeof module !== 'undefined') module.exports = SignalLakeQuery;
