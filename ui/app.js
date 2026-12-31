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
      grid(shortcut('ask', 'spark', 'Ask AI · Demo', D.trace.question),
        shortcut('health', 'shield', 'Data Health', `${D.quality.checks.length} checks · Snapshot verdict: ${D.quality.status}`)));
  }

  function ask() {
    const tr = D.trace;
    const input = el('input');
    input.type = 'text';
    input.value = tr.question;
    input.setAttribute('aria-label', 'Question');
    input.autocomplete = 'off';
    input.spellcheck = false;
    const submit = el('button', '', 'Inspect answer');
    const form = el('form', 'controls', input, submit);
    const result = el('div', 'results');
    result.setAttribute('aria-live', 'polite');
    function answer() {
      if (input.value.trim() !== tr.question) {
        const reset = el('button', 'secondary', 'Use supplied question');
        reset.onclick = () => {
          input.value = tr.question;
          answer();
          input.focus();
        };
        result.replaceChildren(card('Unsupported question', note(
          'No recorded evidence matches this question. The demo abstains.'), reset));
        return;
      }
      const evidence = tr.evidence.map(e => {
        const m = metric(e.metric_id);
        return card('Exact evidence', facts([
          ['Value', fmt(e.value, m.unit)], ['Repeaters / eligible', `${m.numerator} / ${m.denominator}`],
          ['Metric', el('code', '', e.metric_id + ' · v' + m.version)],
          ['Snapshot', el('code', '', e.snapshot_id)]
        ]), link('metrics', 'text-link', 'Inspect definition', icon('arrow')));
      });
      result.replaceChildren(grid(card('Recorded answer', el('p', 'answer', tr.answer),
        note('The replay rounds the percentage to one decimal place.'),
        badge(tr.status), badge('Action: ' + tr.action, 'neutral')), ...evidence));
    }
    input.oninput = () => result.replaceChildren();
    form.onsubmit = event => { event.preventDefault(); answer(); };
    view.append(card('Ask a supported question',
      note('This deterministic demo replays one saved question. No model or live query runs.'), form), result);
    answer();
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
    view.append(card('Execution journal', badge('Action: ' + tr.action, 'corner'),
      note('Replay highlights a recorded trace. This browser runs no agents or tools.'),
      el('div', 'controls', button, status), el('ol', 'steps', ...steps)),
    card('Recorded answer', el('p', '', tr.answer), link('ask', 'text-link', 'Inspect exact evidence', icon('arrow'))));
  }

  function health() {
    const q = D.quality;
    view.append(card('Data quality', badge('Verdict: ' + q.status, 'corner'),
      note('Counts are specific to each recorded check. No checks or repairs run in the browser.'),
      table('Data quality', q.checks, [
        ['Check', 'name'], ['Status', r => badge(r.status)], ['Count', 'count']
      ], 'checks')), lineage());
  }

  const panels = { overview, ask, customers, metrics, lakehouse, intelligence, agents, health };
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
        heading.textContent = page === 'ask' ? 'Ask AI' : a.textContent.trim();
      } else {
        a.removeAttribute('aria-current');
      }
    }
    document.title = 'SignalLake — ' + heading.textContent;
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
  asOf.dateTime = D.snapshot.as_of;
  asOf.textContent = 'As of ' + date(D.snapshot.as_of);
  snapshot.textContent = 'Synthetic · Read-only';
  document.querySelector('#snapshot-id').textContent = D.snapshot.id;
  document.querySelector('#source-id').textContent = D.snapshot.id;
  window.addEventListener('hashchange', () => {
    render();
    heading.focus({ preventScroll: true });
  });
  window.addEventListener('pagehide', () => stopReplay?.());
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopReplay?.(); });
  render();
})();
