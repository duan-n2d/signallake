(() => {
  'use strict';

  const D = window.SIGNALLAKE_DEMO;
  const view = document.querySelector('#view');
  const heading = document.querySelector('#heading');
  const snapshot = document.querySelector('#snapshot');
  const menu = document.querySelector('#menu-button');
  const links = [...document.querySelectorAll('[data-view]')];
  const numbers = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  const date = iso => dateFormat.format(new Date(iso));
  const month = iso => new Date(iso + '-01').toLocaleDateString('en-US', {
    month: 'short', year: 'numeric', timeZone: 'UTC'
  });

  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children);
    return node;
  }

  function svg(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }

  function icon(name) {
    const node = svg('svg', { class: 'icon', 'aria-hidden': true });
    node.append(svg('use', { href: '#' + name }));
    return node;
  }

  function link(to, cls, ...children) {
    const a = el('a', cls, ...children);
    a.href = '#' + to;
    return a;
  }

  const note = text => el('p', 'muted', text);
  const grid = (...children) => el('div', 'grid', ...children);
  const card = (title, ...children) => el('section', 'card', el('h2', '', title), ...children);
  const badge = (text, cls = '') => el('span', 'badge ' + cls, text);
  const metric = id => D.metrics.find(m => m.id === id);

  function fmt(value, unit) {
    if (value == null) return 'N/A';
    if (unit === 'fraction') return numbers.format(value * 100) + '%';
    if (unit === 'units') return numbers.format(value) + ' u';
    return typeof value === 'number' ? numbers.format(value) : String(value);
  }

  function table(title, rows, columns, cls = '') {
    const head = el('tr');
    for (const [label] of columns) {
      const th = el('th', '', label);
      th.scope = 'col';
      head.append(th);
    }
    const body = el('tbody');
    for (const row of rows) {
      const tr = el('tr');
      for (const [label, field, unit] of columns) {
        const cell = el('td', '', typeof field === 'function' ? field(row) : fmt(row[field], unit));
        cell.dataset.label = label;
        tr.append(cell);
      }
      body.append(tr);
    }
    const t = el('table', cls, el('thead', '', head), body);
    t.setAttribute('aria-label', title);
    return el('div', 'table-scroll', t);
  }

  function facts(pairs) {
    return el('dl', 'facts', ...pairs.map(([label, value]) =>
      el('div', '', el('dt', '', label), el('dd', '', value))));
  }

  function chips(items) {
    return el('div', 'chips', ...items.map(item => el('code', '', item)));
  }

  function rateCell(row) {
    if (row.rate === null) return el('span', 'muted', 'N/A');
    const bar = el('progress');
    bar.max = 1;
    bar.value = row.rate;
    bar.setAttribute('aria-hidden', 'true');
    return el('span', 'rate', bar, fmt(row.rate, 'fraction'));
  }

  function cohorts(full = false) {
    const columns = [['Cohort', row => month(row.cohort_month)], ['Eligible', 'eligible'],
      ['Repeaters', 'repeaters'], ['Rate', rateCell]];
    if (full) columns.splice(1, 0, ['Observed', 'observed']);
    return card('Repeat purchase cohorts',
      note('30-day rate by first order month'),
      table('Repeat purchase cohorts', D.cohorts, columns, 'cohorts'),
      el('small', 'caption', 'N/A means no buyers have completed the 30-day window.'));
  }

  function revenueChart() {
    const rows = D.revenue_daily;
    const first = Date.parse(rows[0].date);
    const end = Date.parse(D.snapshot.as_of);
    const day = 86400000;
    const days = (end - first) / day + 1;
    const ceiling = Math.ceil(Math.max(...rows.map(r => r.revenue)) / 20) * 20;
    const orders = rows.reduce((sum, r) => sum + r.order_count, 0);
    const plot = svg('svg', { viewBox: `0 0 ${days} ${ceiling}`, preserveAspectRatio: 'none', 'aria-hidden': true });
    const gradient = svg('linearGradient', { id: 'revenue-fill', x1: 0, x2: 0, y1: 0, y2: 1 });
    gradient.append(svg('stop', { offset: 0, 'stop-color': '#9eacff' }),
      svg('stop', { offset: 1, 'stop-color': '#526ed9' }));
    plot.append(gradient);
    const offsets = rows.map(row => (Date.parse(row.date) - first) / day);
    const bars = rows.map((row, i) => {
      const rect = svg('rect', { x: offsets[i] + 0.1, y: ceiling - row.revenue, width: 0.8,
        height: row.revenue, rx: 0.25, fill: 'url(#revenue-fill)' });
      plot.append(rect);
      return rect;
    });
    const axis = el('div', 'axis');
    for (let i = 4; i >= 0; i--) axis.append(el('span', '', fmt(ceiling * i / 4)));
    const periods = new Set(rows.map(row => row.date.slice(0, 7)));
    const months = el('div', 'months', ...Array.from(periods, p => el('span', '', month(p).slice(0, 3))));
    const area = el('div', 'plot', axis, plot, months);
    const info = el('div', 'chart-detail');
    area.title = 'Point, tap or use the arrow keys to inspect reported dates';
    area.tabIndex = 0;
    area.setAttribute('role', 'slider');
    area.setAttribute('aria-label', 'Daily revenue in fictional units by reported date');
    area.setAttribute('aria-valuemin', 1);
    area.setAttribute('aria-valuemax', rows.length);
    let selected;
    function select(i) {
      i = Math.max(0, Math.min(rows.length - 1, i));
      if (selected === i) return;
      bars[selected]?.classList.remove('selected');
      selected = i;
      bars[i].classList.add('selected');
      const row = rows[i];
      const count = row.order_count + (row.order_count === 1 ? ' order' : ' orders');
      info.replaceChildren(el('span', '', date(row.date)), el('strong', '', fmt(row.revenue, 'units')),
        el('span', '', count));
      area.setAttribute('aria-valuenow', i + 1);
      area.setAttribute('aria-valuetext', `${date(row.date)}, ${row.revenue} fictional units, ${count}`);
    }
    function point(event) {
      const box = plot.getBoundingClientRect();
      const target = (event.clientX - box.left) / box.width * days - 0.5;
      const distance = x => Math.abs(x - target);
      select(offsets.reduce((best, x, i) => distance(x) < distance(offsets[best]) ? i : best, 0));
    }
    area.addEventListener('pointerdown', point);
    area.addEventListener('pointermove', point);
    area.addEventListener('keydown', event => {
      const keys = { ArrowLeft: selected - 1, ArrowDown: selected - 1,
        ArrowRight: selected + 1, ArrowUp: selected + 1, Home: 0, End: rows.length - 1 };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      select(keys[event.key]);
    });
    select(rows.length - 1);
    return card('Daily revenue', badge(orders + ' orders', 'corner'),
      note(`Fictional units (u) · ${rows.length} reported dates`), area, info);
  }

  function overview() {
    const rate = metric(D.metric_definition.id);
    const customers = metric('observed_customers');
    const revenue = metric('observed_revenue');
    function stat(route, symbol, label, value, detail) {
      return link(route, 'card stat', el('div', 'label', el('span', 'tile', icon(symbol)), label),
        el('strong', 'value', value), el('span', 'detail', detail), icon('arrow'));
    }
    function shortcut(route, symbol, title, description) {
      return link(route, 'card shortcut', el('span', 'tile', icon(symbol)),
        el('div', '', el('strong', '', title), note(description)), icon('arrow'));
    }
    view.append(el('div', 'metrics',
      stat('metrics', 'repeat', rate.label, fmt(rate.value, rate.unit),
        `${rate.numerator} of ${rate.denominator} matured buyers`),
      stat('metrics', 'chart', 'Observed revenue', fmt(revenue.value),
        'Completed orders · fictional units'),
      stat('customers', 'people', customers.label, fmt(customers.value),
        `${customers.value - rate.denominator} awaiting a full 30 days`)),
      grid(revenueChart(), cohorts()),
      grid(shortcut('ask', 'workbench', 'Ask AI · Analytics Workbench', 'Explore orders, revenue and repeat buyers'),
        shortcut('health', 'shield', 'Data Health', `${D.quality.checks.length} checks · Snapshot verdict: ${D.quality.status}`)));
  }

  const engine = SignalLakeQuery;
  const dateRange = ({ start, end }) => dateFormat.formatRange(new Date(start), new Date(end));
  const filterNames = { channel: 'Channel', country: 'Country', first_order_value_band: 'First value', customer_id: 'Buyer' };

  function interpretation(plan) {
    const fields = Object.entries(plan.filters).map(([key, value]) => filterNames[key] + ' · ' + value);
    const daily = plan.source === 'revenue_daily';
    return el('div', 'interpretation',
      el('div', '', icon('calendar'), el('strong', '', dateRange(plan.period)), el('span', '', plan.period.label)),
      el('div', '', el('span', '', daily ? 'Order date' : 'First order date'),
        el('strong', '', fields.join('  /  ') || (daily ? 'Completed only' : 'All buyers'))));
  }

  // At most seven columns. Recompute each ratio from its bucket's own rows.
  function breakdown({ plan, rows, totals }) {
    const { start, end } = plan.period;
    const days = 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
    const daily = plan.source === 'revenue_daily';
    const retention = plan.family !== 'orders';
    const singleCohort = retention && start.slice(0, 7) === end.slice(0, 7);
    let title, buckets;
    if (singleCohort) {
      title = 'Cohort counts';
      buckets = plan.family === 'observed'
        ? [['Observed', totals.observed], ['2+ orders', totals.multiple]]
        : [['Observed', totals.observed], ['Eligible', totals.eligible], ['Repeated', totals.repeaters]];
    } else {
      const monthly = retention || days > 35;
      const step = days <= 7 ? 1 : 7;
      title = (daily ? 'Order date' : 'First order') + ' · ' +
        (monthly ? 'monthly' : step === 1 ? 'daily' : '7-day intervals');
      buckets = [];
      let from = start;
      while (from <= end) {
        const next = new Date(from);
        if (monthly) next.setUTCMonth(next.getUTCMonth() + 1, 1);
        else next.setUTCDate(next.getUTCDate() + step);
        const until = next.toISOString().slice(0, 10);
        const group = rows.filter(row => row[plan.dateField] >= from && row[plan.dateField] < until);
        const value = engine.summarize(plan, group)[plan.metric];
        const label = monthly ? month(from.slice(0, 7)).slice(0, 3)
          : new Date(from).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
        const last = new Date(next - 86400000).toISOString().slice(0, 10);
        buckets.push([label, value, dateRange({ start: from, end: last > end ? end : last }), plan.unit]);
        from = until;
      }
    }
    const max = Math.max(1, ...buckets.map(b => b[1] || 0));
    const plot = el('div', 'bucket-plot');
    plot.setAttribute('role', 'img');
    const descriptions = [];
    for (const [label, value, range, unit] of buckets) {
      const description = (range || label) + ' · ' + fmt(value, unit);
      descriptions.push(description);
      const bar = svg('svg', { viewBox: '0 0 40 100', preserveAspectRatio: 'none', 'aria-hidden': true });
      const height = 100 * (value || 0) / max;
      bar.append(svg('rect', { x: 0, y: 100 - height, width: 40, height, rx: 2 }));
      const column = el('div', value ? 'positive' : '', el('strong', '', fmt(value, unit === 'units' ? '' : unit)),
        bar, el('span', '', label));
      column.title = description;
      plot.append(column);
    }
    plot.setAttribute('aria-label', title + '. ' + descriptions.join(', '));
    return el('div', 'breakdown', el('h3', '', title,
      el('span', '', plan.unit === 'units' ? 'Fictional units' : singleCohort ? 'Buyers' : plan.label)), plot);
  }

  function evidence(result, details) {
    const { plan, rows } = result;
    const daily = plan.source === 'revenue_daily';
    const spend = plan.family === 'orders';
    const columns = daily ? [['Date', 'date'], ['Orders', 'order_count'], ['Revenue (u)', 'revenue']] : [
      ['Buyer ID', 'customer_id'], ['First order', 'first_order_date'], ['Channel', 'channel'],
      ['Country', 'country'], ['First value band', 'first_order_value_band'],
      ...(plan.firstOnly ? [['First value (u)', 'first_order_value']]
        : spend ? [['Orders', 'orders'], ['Revenue (u)', 'total_revenue']]
        : plan.family === 'observed' ? [['Orders', 'orders']]
          : [['Matured', 'matured'], ['Repeat 30d', r => r.repeat_30d === null ? 'Pending' : r.repeat_30d]])
    ];
    const source = el('div', 'source-title', el('h2', '', 'Source evidence'),
      el('code', '', plan.source), el('span', 'muted', rows.length + (rows.length === 1 ? ' row' : ' rows')),
      el('code', 'source-snapshot', result.snapshot_id));
    if (result.metric_id === D.metric_definition.id) {
      source.insertBefore(el('code', '', result.metric_id + ' · v' + D.metric_definition.version), source.lastChild);
    }
    const data = rows.length ? table('Source rows', rows, columns, daily ? 'daily-rows' : 'buyer-rows')
      : note('No matching rows in this covered period.');
    if (rows.length > 1) {
      data.tabIndex = 0;
      data.setAttribute('role', 'region');
      data.setAttribute('aria-label', 'Scroll evidence rows');
    }
    const info = el('div', 'evidence-note', note(details.caveat), spend ? el('small', '', 'u = fictional units')
      : plan.family === 'window' ? link('metrics', 'text-link', 'Metric definition', icon('arrow'))
        : link('customers', 'text-link', 'Customer 360', icon('arrow')));
    return el('section', 'card evidence', source, ...(daily ? [data, info] : [info, data]));
  }

  function report(result, details) {
    const { plan, totals } = result;
    const related = plan.family === 'orders'
      ? [['Orders', 'orders'], ['Revenue', 'revenue', 'units'], ['AOV', 'aov', 'units']]
      : plan.family === 'observed' ? [['Observed', 'observed'], ['2+ orders', 'multiple'], ['Share', 'share', 'fraction']]
      : [['Observed', 'observed'], ['Eligible', 'eligible'], ['Repeaters', 'repeaters'], ['Rate', 'rate', 'fraction']];
    const stats = el('dl', 'result-stats');
    for (const [name, field, unit] of related) {
      if (field !== plan.metric) stats.append(el('div', '', el('dt', '', name), el('dd', '', fmt(totals[field], unit))));
    }
    const primary = el('div', 'primary ' + plan.family, el('h2', '', plan.label),
      el('strong', 'answer', fmt(result.value, plan.unit)), el('code', 'math', details.formula), stats);
    return el('section', 'card report', interpretation(plan),
      el('div', 'analysis', primary, breakdown(result)));
  }

  const sample = 'total purchase lastweek';
  let inspectQuestion;
  let recent = [];
  function ask() {
    const input = el('textarea');
    input.id = 'question';
    input.rows = 1;
    input.placeholder = 'Ask about orders, revenue or repeat buyers';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Question');
    input.setAttribute('aria-describedby', 'mode');
    const submit = el('button', 'run', 'Run query', icon('arrow'));
    const form = el('form', 'query-form', el('div', '', icon('search'), input), submit);
    const out = el('div', 'results');
    const status = el('div', 'sr-only');
    status.setAttribute('role', 'status');
    const mode = el('p', 'muted', 'Deterministic snapshot queries · No live AI');
    mode.id = 'mode';

    function action(title, fn, symbol) {
      const button = el('button', 'tool', ...(symbol ? [icon(symbol)] : []), title);
      button.type = 'button';
      button.onclick = fn;
      return button;
    }
    const history = el('div', 'recent');
    const example = text => action(text, () => run(text));
    const guide = el('div', 'guide',
      el('div', '', el('h3', '', 'Measures'), note('Completed orders, revenue, AOV, observed or eligible buyers. Repeat count and rate use 30 days. Add “observed” for 2+ orders across the snapshot.'),
        example('Tỷ lệ mua lại 30 ngày tại Việt Nam')),
      el('div', '', el('h3', '', 'Dates'), note('Last week, last 7 or 30 days, today, yesterday, months or ISO dates. No dates means the full snapshot.'),
        example('Orders 2026-06-15 to 2026-06-21')),
      el('div', '', el('h3', '', 'Buyer filters'), note('VN / SG, web / store / CRM, buyer ID and first order value under 50 or 50+. Buyer dates select first orders. Daily totals have no buyer fields.'),
        example('May cohort web repeat rate')));
    const help = action('Supported queries', () => toggle(guide), 'help');
    const recall = action('History', () => { updateHistory(); toggle(history); }, 'history');
    function toggle(panel) {
      for (const [section, button, id] of [[guide, help, 'guide'], [history, recall, 'query-history']]) {
        section.id = id;
        section.hidden = section !== panel || !section.hidden;
        button.setAttribute('aria-controls', id);
        button.setAttribute('aria-expanded', String(!section.hidden));
      }
    }
    toggle();
    const clear = action('Clear history', () => { recent = []; updateHistory(); toggle(); recall.focus(); });
    function updateHistory() {
      history.replaceChildren(...(recent.length ? [...recent.map(example), clear]
        : [note('No recent queries in this tab.')]));
    }
    function run(text, initial = false) {
      toggle();
      input.value = text;
      if (!initial) {
        if (text.trim() && text.length <= engine.maxLength) {
          recent = [text, ...recent.filter(item => item !== text)].slice(0, 6);
        }
        input.focus();
      }
      const result = engine.query(D, text);
      if (result.status === 'answered') {
        const details = engine.describe(result);
        out.replaceChildren(report(result, details), evidence(result, details));
        status.textContent = details.summary + '. ' + dateRange(result.plan.period);
      } else {
        const title = { clarify: 'Clarify the question', grain: 'Different data grains',
          coverage: 'Outside snapshot coverage', unavailable: 'Data unavailable', unsupported: 'Unsupported question' }[result.kind];
        const message = card(title, note(result.message), example('Orders last week'), example('June cohort repeat rate'));
        message.classList.add('abstention');
        out.replaceChildren(message);
        status.textContent = title + '. ' + result.message;
      }
    }
    input.oninput = () => { out.replaceChildren(); status.textContent = ''; };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      }
    };
    form.onsubmit = event => { event.preventDefault(); run(input.value); };
    const query = el('section', 'card query-box',
      el('div', 'query-tools', mode, help, recall), guide, history, form,
      el('div', 'examples', el('span', 'muted', 'Try'), example('Orders last week'),
        example('Doanh thu 7 ngày qua'), example('June AOV'), example('30-day repeat rate')), status);
    query.onkeydown = event => {
      if (event.key === 'Escape' && (!guide.hidden || !history.hidden)) {
        (guide.hidden ? recall : help).focus();
        toggle();
      }
    };
    view.append(query, out);
    run(inspectQuestion || recent[0] || sample, true);
    inspectQuestion = undefined;
  }

  function customers() {
    const input = el('input');
    input.type = 'search';
    input.placeholder = 'ID, channel or country';
    input.setAttribute('aria-label', 'Filter customers');
    input.autocomplete = 'off';
    input.spellcheck = false;
    const count = el('span', 'muted');
    count.setAttribute('role', 'status');
    const out = el('div', 'customers');
    function draw() {
      const needle = input.value.trim().toLowerCase();
      const rows = D.customers.filter(r =>
        [r.customer_id, r.channel, r.country].join(' ').toLowerCase().includes(needle));
      count.textContent = `${rows.length} matching rows · ${D.customers.length} total`;
      out.replaceChildren(table('Synthetic customer dimension', rows, [
        ['Customer ID', r => el('code', '', r.customer_id)], ['First order', 'first_order_date'],
        ['Channel', 'channel'], ['Country', 'country'], ['First value', 'first_order_value', 'units'],
        ['Value band', 'first_order_value_band'], ['Orders', 'orders'], ['Revenue', 'total_revenue', 'units'],
        ['Matured', r => r.matured ? 'Yes' : 'No'],
        ['Repeat 30d', r => r.repeat_30d === null ? badge('Pending', 'neutral') :
          r.repeat_30d ? badge('Yes') : 'No']
      ], 'buyers'));
      if (!rows.length) out.append(note('No matching customers. Try another filter.'));
    }
    input.oninput = draw;
    view.append(card('Customer dimension',
      note('One row per observed buyer. Values in fictional units (u). Pending buyers are excluded from the repeat rate.'),
      el('div', 'controls', el('label', 'search', icon('search'), input), count), out));
    draw();
  }

  function metrics() {
    const def = D.metric_definition;
    const rules = def.rules;
    const m = metric(def.id);
    view.append(card('Versioned metric catalog',
      table('Versioned metric catalog', D.metrics, [
        ['Metric', r => el('div', 'metric-name', r.label, el('code', '', r.id + ' · v' + r.version))],
        ['Value', r => el('strong', '', fmt(r.value, r.unit))], ['Numerator', 'numerator'],
        ['Denominator', 'denominator'], ['Unit', 'unit']
      ], 'catalog'), el('small', 'caption', 'N/A indicates an undefined or inapplicable value. Revenue is in fictional units (u).')),
    grid(card(def.label, badge('v' + def.version, 'corner'), el('p', '', def.description),
      el('div', 'formula', `${m.numerator} / ${m.denominator} = ${fmt(m.value, m.unit)}`),
      note(`${def.numerator} / ${def.denominator}`),
      el('h3', '', 'Defined dimensions'), chips(def.dimensions)),
    card('Eligibility rules', facts([
      ['Observation window', rules.observation_window_days + ' days'],
      ['Complete window', rules.require_complete_window ? 'Required' : 'Optional'],
      ['Cancelled orders', rules.exclude_cancelled_orders ? 'Excluded' : 'Included'],
      ['Same-day repeat', rules.same_day_repeat],
      ['Zero denominator', fmt(rules.zero_denominator)]
    ]), link('intelligence', 'text-link', 'See cohort counts', icon('arrow')))));
  }

  function lineage() {
    return card('Source lineage', table('Source lineage', D.quality.lineage, [
      ['Source', 'source'], ['Target', 'target'], ['Contract', 'contract']
    ], 'lineage'));
  }

  function lakehouse() {
    const inventory = D.tables.map(t => el('details', 'table-info',
      el('summary', '', el('code', '', t.name), el('span', '', fmt(t.rows) + ' rows'),
        el('span', 'muted', t.columns.length + ' columns')), chips(t.columns)));
    view.append(card('Table inventory',
      note('Expand a table to see its exported column names. This snapshot has no live database connection.'),
      ...inventory),
    card('Conceptual layers',
      el('div', 'pipeline', ...[['Bronze', 'Raw synthetic events'], ['Silver', 'Validated orders'],
        ['Gold', 'Customer, cohort and revenue tables']].map(([name, text]) =>
          el('div', '', el('strong', '', name), note(text))))), lineage());
  }

  function intelligence() {
    const f = D.features;
    const tables = D.tables.filter(t => ['feature_day7', 'label_day30'].includes(t.name));
    view.append(grid(cohorts(true),
      card('Feature and label boundaries', facts([
        ['Feature grain', f.grain], ['Label boundary', f.label_boundary], ['State', f.state]
      ]), note('These cohorts describe observed behavior. They do not establish causality or predict future purchases.'))),
    card('Offline table schemas',
      note('The export includes metadata only for these tables. No training, scoring or model comparison runs here.'),
      ...tables.map(t => el('div', 'schema', el('h3', '', t.name + ' · ' + t.rows + ' rows'), chips(t.columns)))));
  }

  let stopReplay;
  function agents() {
    let timer;
    const tr = D.trace;
    const status = el('span', 'trace', `Ready · ${tr.steps.length} evidence steps`);
    status.setAttribute('role', 'status');
    const button = el('button', '', 'Replay evidence');
    const steps = tr.steps.map(s => el('li', 'step', el('div', '',
      el('h3', '', s.tool), note(s.output)), badge(s.status)));
    function reset(message) {
      clearTimeout(timer);
      timer = undefined;
      status.textContent = message;
      button.textContent = 'Replay evidence';
    }
    stopReplay = () => {
      if (!timer) return;
      reset('Replay stopped');
      steps.forEach(s => s.className = 'step');
    };
    button.onclick = () => {
      if (timer) return stopReplay();
      let i = 0;
      button.textContent = 'Stop replay';
      function next() {
        steps.forEach((s, j) => {
          s.className = j < i ? 'step done' : j === i ? 'step active' : 'step';
        });
        if (i === steps.length) return reset('Complete · read-only · no action');
        status.textContent = `Step ${i + 1} of ${steps.length} · ${tr.steps[i].tool}`;
        i++;
        timer = setTimeout(next, 850);
      }
      next();
    };
    const inspect = link('ask', 'text-link', 'Inspect exact evidence', icon('arrow'));
    inspect.onclick = event => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) inspectQuestion = tr.question;
    };
    view.append(card('Execution journal', badge('Action: ' + tr.action, 'corner'),
      note('Replay highlights a recorded trace. This browser runs no agents or tools.'),
      el('div', 'controls', button, status), el('ol', 'steps', ...steps)),
    card('Recorded answer', el('p', '', tr.answer), inspect));
  }

  function health() {
    const q = D.quality;
    view.append(card('Data quality', badge('Verdict: ' + q.status, 'corner'),
      note('Counts are specific to each recorded check. No checks or repairs run in the browser.'),
      table('Data quality', q.checks, [
        ['Check', 'name'], ['Status', r => badge(r.status)], ['Count', 'count']
      ], 'checks')), lineage());
  }

  function operations() {
    SignalLakeOperations.render(window.SIGNALLAKE_OPERATIONS, { view, el, icon, note, card, table, fmt });
  }

  const panels = { overview, ask, operations, customers, metrics, lakehouse, intelligence, agents, health };
  function closeMenu() {
    menu.setAttribute('aria-expanded', 'false');
  }
  menu.onclick = () => menu.setAttribute('aria-expanded', menu.getAttribute('aria-expanded') !== 'true');
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      closeMenu();
      menu.focus();
    }
  });
  document.querySelector('.skip').onclick = event => {
    event.preventDefault();
    closeMenu();
    document.querySelector('#workspace').focus();
  };
  document.querySelector('.rail').addEventListener('click', event => {
    if (event.target.closest('a')) closeMenu();
  });

  function render() {
    stopReplay?.();
    stopReplay = undefined;
    closeMenu();
    view.replaceChildren();
    const key = location.hash.slice(1);
    const page = Object.hasOwn(panels, key) ? key : 'overview';
    for (const a of links) {
      if (a.dataset.view === page) {
        a.setAttribute('aria-current', 'page');
        heading.textContent = page === 'ask' ? 'Analytics Workbench' : a.textContent.trim();
      } else {
        a.removeAttribute('aria-current');
      }
    }
    document.title = 'SignalLake — ' + heading.textContent;
    const ops = page === 'operations';
    const source = ops ? window.SIGNALLAKE_OPERATIONS.snapshot : D.snapshot;
    document.querySelector('.top .eyebrow').textContent = ops ? 'Operations V3  /  Simulated VND' :
      page === 'ask' ? 'Ask AI  /  EN + VI' : 'Retail analytics';
    asOf.dateTime = source.as_of + (ops ? '+07:00' : '');
    asOf.textContent = 'As of ' + date(source.as_of.slice(0, 10)) + (ops ? ' · ' + source.as_of.slice(11) + ' ICT' : '');
    document.querySelector('#snapshot-id').textContent = source.id;
    document.querySelector('#source-id').textContent = source.id;
    panels[page]();
    window.scrollTo(0, 0);
  }

  if (D?.schema_version !== 1 || D.snapshot?.synthetic !== true || D.trace?.action !== 'none'
      || !D.metric_definition?.rules || !D.features || !D.quality || !D.tables?.length
      || !D.metrics?.length || !D.customers?.length || !D.cohorts?.length || !D.revenue_daily?.length) {
    snapshot.textContent = 'No valid data';
    view.append(card('Snapshot unavailable', note('Export the reviewed synthetic demo to inspect this workspace.')));
    return;
  }
  const asOf = document.querySelector('#as-of');
  snapshot.textContent = 'Synthetic · Read-only';
  window.addEventListener('hashchange', () => {
    render();
    heading.focus({ preventScroll: true });
  });
  window.addEventListener('pagehide', () => stopReplay?.());
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopReplay?.(); });
  render();
})();
