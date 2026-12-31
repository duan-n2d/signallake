// Read-only operations view. The V2 query language and retail data stay separate.
const SignalLakeOperations = (() => {
  'use strict';

  const questions = [
    { id: 'adCpl', en: 'Ad CPL', vi: 'Chi phí quảng cáo mỗi lead',
      aliases: ['Which campaign has lower ad CPL?', 'Chiến dịch nào có CPL quảng cáo thấp hơn?'] },
    { id: 'combinedPerRepeat', en: 'Combined cost per repeat', vi: 'Tổng chi phí mỗi khách mua lại',
      aliases: ['Which campaign has lower combined cost per repeat?', 'Chiến dịch nào có tổng chi phí mỗi khách mua lại thấp hơn?'] },
    { id: 'repeatRate', en: '30-day repeat rate', vi: 'Tỷ lệ mua lại 30 ngày' },
    { id: 'sla', en: 'First attempt SLA', vi: 'SLA cuộc gọi đầu tiên' }
  ];
  // Canonical Unicode equivalents are safe. Tone marks distinguish words such as mỗi and mời.
  const normalize = text => text.normalize('NFC').toLowerCase().trim().replace(/[?.!]$/, '').replace(/\s+/g, ' ');

  function lowerCost(campaigns, metric) {
    if (!['adCpl', 'combinedPerRepeat'].includes(metric) || campaigns.length < 2 ||
        campaigns.some(c => c.metrics[metric] === null)) return null;
    const min = Math.min(...campaigns.map(c => c.metrics[metric]));
    const matches = campaigns.filter(c => c.metrics[metric] === min);
    return matches.length === 1 ? matches[0].campaign : null;
  }

  function query(report, text) {
    const base = { action: 'none', snapshot_id: report.snapshot.id, as_of: report.snapshot.as_of };
    if (report.status === 'incomplete_parent') {
      return { ...base, status: report.status, rows: [], message: report.message };
    }
    // Check the entire submission before trimming, collapsing spaces or matching a phrase.
    if (typeof text !== 'string' || text.length > 120) return { ...base, status: 'clarify', rows: [],
      message: 'Use at most 120 characters. / Vui lòng nhập tối đa 120 ký tự.' };
    const phrase = normalize(text);
    const q = questions.find(item =>
      [item.en, item.vi, ...(item.aliases ?? [])].some(term => normalize(term) === phrase));
    if (!q) return { ...base, status: 'clarify', rows: [],
      message: 'Choose one question for both campaigns. / Chọn một câu hỏi cho cả hai chiến dịch và viết đúng dấu.' };
    const rows = report.campaigns.map(({ campaign, metrics: m, leads }) => {
      if (q.id === 'sla') {
        const assigned = leads.filter(l => l.assignments.length);
        return { campaign, attempts: assigned.map(l => ({ lead: l.id, ...l.sla })), unassigned: m.unassigned };
      }
      const [numerator, denominator] = {
        adCpl: [m.ads, m.crm], combinedPerRepeat: [m.ads + m.outreach, m.ru1], repeatRate: [m.ru1, m.mature]
      }[q.id];
      const eligible = leads.filter(l => q.id === 'adCpl' ||
        (q.id === 'repeatRate' ? l.repeats !== null : l.repeats?.length));
      return { campaign, numerator, denominator, value: m[q.id], denominatorIds: eligible.map(l => l.id) };
    });
    return { ...base, status: 'answered', metric: q.id, lower: lowerCost(report.campaigns, q.id), rows };
  }

  function render(report, { view, el, icon, note, card, table, fmt }) {
    if (report.status === 'incomplete_parent') {
      const notice = note(report.message);
      notice.setAttribute('role', 'status');
      view.replaceChildren(card('Incomplete assignment history', notice));
      return;
    }
    const { campaigns, snapshot, overall, unlinked, unattributed } = report;
    const time = t => t.slice(5).replace('T', ' · ');
    const owner = a => [a.employee, a.team, a.shift].join(' / ');
    const slaText = s => s.minutes === null ? s.status : s.minutes + ' min · ' + s.status;
    const details = (label, ...children) => el('details', 'ops-details', el('summary', '', label), ...children);

    function ask() {
      // Native maxlength would discard a pasted scope suffix before query() can see it.
      const input = el('textarea');
      input.id = 'question';
      input.rows = 1;
      input.setAttribute('aria-label', 'Operations question');
      input.placeholder = 'Ad CPL';
      const result = el('div', 'ops-answer');
      result.setAttribute('role', 'status');
      function run(text) {
        input.value = text;
        const answer = query(report, text);
        showReport(answer.status === 'answered');
        if (answer.status !== 'answered') return result.replaceChildren(note(answer.message));
        result.replaceChildren(...answer.rows.map(row => {
          const { campaign, attempts, numerator, denominator, value } = row;
          const unit = answer.metric === 'repeatRate' ? 'fraction' : 'VND';
          const line = attempts
            ? attempts.map(a => a.lead + ' ' + slaText(a)).concat(row.unassigned + ' unassigned').join(' · ')
            : `${fmt(numerator)} ÷ ${denominator} = ${fmt(value, unit)}${unit === 'VND' && value !== null ? ' VND' : ''}` +
              ' · Denominator IDs ' + (row.denominatorIds.join(', ') || 'none');
          return el('p', '', el('strong', '', 'Campaign ' + campaign + '  ·  '), line);
        }));
        if (answer.lower) result.prepend(el('strong', '', 'Lower cost / Chi phí thấp hơn · ' + answer.lower));
      }
      input.oninput = () => {
        result.replaceChildren();
        showReport(false);
      };
      const form = el('form', 'query-form', el('div', '', input), el('button', 'run', 'Compare'));
      input.onkeydown = e => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          form.requestSubmit();
        }
      };
      form.onsubmit = e => { e.preventDefault(); run(input.value); };
      const examples = questions.flatMap(q => [q.en, q.vi]).map(text => {
        const button = el('button', 'tool', text);
        button.onclick = () => run(text);
        return button;
      });
      return details('Ask about both campaigns · EN / VI', el('div', 'examples', ...examples), form, result);
    }

    function comparison(metric, title, formula) {
      const values = campaigns.map(c => c.metrics[metric]).filter(v => v !== null);
      const lower = lowerCost(campaigns, metric);
      const rows = campaigns.map(({ campaign, metrics: m }) => {
        const value = m[metric];
        const bar = el('progress');
        bar.max = Math.max(1, ...values);
        bar.value = value ?? 0;
        bar.setAttribute('aria-hidden', 'true');
        return el('div', 'ops-bar' + (campaign === lower ? ' lower' : ''),
          el('b', '', campaign), bar, el('strong', '', fmt(value)),
          el('small', '', formula(m) + (campaign === lower ? ' · Lower cost' : '')));
      });
      return el('section', 'ops-compare', el('h3', '', title), ...rows);
    }

    function sourceRows(c) {
      return details('Inspect ad spend, media links and outreach costs',
        table('Ad spend in VND', c.spend, [
          ['ICT date', r => r.at.slice(0, 10)], ['Ad', 'ad'], ['Placement', 'placement'], ['VND', 'vnd']
        ], 'buyer-rows'),
        table('Form to CRM links', c.media, [
          ['Capture', r => r.id + ' · ' + time(r.at)], ['Ad', 'ad'], ['Identity', 'identity'],
          ['Primary CRM link', r => c.leads.find(l => l.media === r.id)?.id ?? 'No link']
        ], 'buyer-rows'),
        table('Logged outreach in VND', c.channels, [
          ['Channel', 'channel'], ['Attempts', 'attempts'], ['Distinct leads', 'leads'], ['VND', 'vnd']
        ], 'buyer-rows'),
        note('Ad spend is summed once per campaign, day and ad. Each outbound event counts once. Channel audiences overlap.'));
    }

    function funnel(c) {
      const m = c.metrics;
      const steps = [
        ['Media forms', c.media.length, 'All captures'],
        ['CRM leads', m.crm, m.touched + ' with outreach'],
        ['First buyers', m.nu, m.nonbuyers + ' nonbuyers'],
        ['Mature NU', m.mature, m.pending + ' pending'],
        ['Repeat buyers', m.ru1, fmt(m.repeatRate, 'fraction') + ' of mature NU']
      ];
      return el('div', 'ops-funnel', ...steps.map(([label, value, hint]) =>
        el('div', '', el('span', '', label), el('strong', '', value), el('small', '', hint))));
    }

    function timeline(c, l) {
      const events = [];
      function add(row, title, detail, cls = '') {
        const delay = row.known === row.at ? '' : ' · Arrived ' + time(row.known);
        events.push({ at: row.at, node: el('li', cls, el('code', '', time(row.at)),
          el('div', '', el('strong', '', row.id + ' · ' + title), note(detail + delay))) });
      }
      const form = c.media.find(r => r.id === l.media);
      const daily = c.spend.find(r => r.ad === form.ad && r.at.slice(0, 10) === form.at.slice(0, 10));
      add(form, 'Campaign ' + c.campaign + ' · ' + form.ad, (daily?.placement ?? 'Unknown placement') + ' · ' + form.identity);
      add(l, 'CRM lead from ' + l.media, 'Simulated message consent · ' + (l.consent ? 'yes' : 'no'));
      add(l.match, 'Identity match', 'Links ' + l.id + ' to observed orders');
      l.assignments.forEach((a, i) => add(a, i ? 'Reassigned' : 'First assignment', owner(a)));
      for (const t of l.touches) {
        const assignment = l.assignments.find(a => a.id === t.assignment);
        const first = t.id === l.sla.attempt;
        add(t, (first ? 'First human call' : t.channel) + ' · ' + t.status,
          (assignment ? owner(assignment) + ' · ' : '') + fmt(t.vnd) + ' VND' +
          (first ? ' · ' + slaText(l.sla) : ''), first ? 'attempt' : '');
        for (const r of t.responses) add(r, t.channel + ' · ' + r.status, 'Response to ' + t.id + ' · No additional cost');
      }
      for (const o of l.orders) {
        const repeat = l.repeats?.indexOf(o.id) ?? -1;
        const label = o.status === 'cancelled' ? 'Cancelled' : o.id === l.nu ? 'First purchase · NU' :
          repeat >= 0 ? 'Repeat ' + (repeat + 1) : l.repeats === null ? 'Pending window' : 'Outside repeat window';
        const items = o.lines.map(i => '#' + i.line + ' ' + i.sku + ' × ' + i.quantity + ' at ' + fmt(i.unitVnd));
        if (o.voucher) items.push(o.voucher + ' −' + fmt(o.discount));
        add(o, label + (o.status === 'completed' ? ' · ' + fmt(o.netVnd) + ' VND' : ''), items.join(' · '), 'order');
      }
      events.sort((a, b) => a.at.localeCompare(b.at));
      return el('div', 'ops-history', el('h3', '', l.id + ' · ' + l.stage + ' · SLA ' + slaText(l.sla)),
        note((l.closes ? 'Day 30 closes ' + l.closes.replace('T', ' ') + ' ICT' : 'No observed completed order') +
          ' · All times ICT (MM-DD)'),
        el('ol', '', ...events.map(e => e.node)));
    }

    function staffing(c) {
      const filter = el('select');
      filter.setAttribute('aria-label', 'Leads handled by employee, team and shift');
      filter.append(new Option('All leads', 'all'));
      c.workload.forEach((group, i) => filter.append(new Option(owner(group), String(i))));
      if (c.metrics.unassigned) filter.append(new Option('Unassigned', 'none'));
      const choices = el('div', 'ops-buttons');
      const history = el('div');
      function showLeads() {
        const group = c.workload[filter.value];
        const leads = c.leads.filter(l => filter.value === 'all' ||
          (group ? group.handled.includes(l.id) : !l.assignments.length));
        const buttons = leads.map(l => el('button', 'secondary', l.id + ' · ' + l.stage));
        function select(i) {
          buttons.forEach((b, n) => b.setAttribute('aria-pressed', i === n));
          history.replaceChildren(timeline(c, leads[i]));
        }
        buttons.forEach((b, i) => b.onclick = () => select(i));
        choices.replaceChildren(...buttons);
        if (leads.length) select(0);
        else history.replaceChildren(note('No leads in this selection.'));
      }
      filter.onchange = showLeads;
      showLeads();
      return card('Workload and first calls · ' + c.campaign,
        note(`The first owner keeps the ${snapshot.slaMinutes}-minute SLA. Calls count for the acting shift. Open means assigned with no human call.`),
        table('Shift workload', c.workload, [
          ['Employee / team / shift', owner], ['Intake', 'intake'], ['Transfers in', 'transfers'], ['Calls', 'calls'],
          ['Met', 'met'], ['Missed', 'missed'], ['Overdue', 'overdue'], ['Open', 'open']
        ], 'ops-work buyer-rows'),
        el('div', 'ops-filter', el('label', '', 'Lead history by handler ', filter),
          note(c.metrics.unassigned + ' unassigned · Handler filters only the history below.')),
        choices, history);
    }

    const content = el('div', 'results');
    const selectors = campaigns.map(c => el('button', 'secondary', 'Campaign ' + c.campaign));
    function choose(i) {
      selectors.forEach((b, n) => b.setAttribute('aria-pressed', n === i));
      const c = campaigns[i];
      const m = c.metrics;
      content.replaceChildren(funnel(c),
        note(`NU is the first observed purchase. After ${snapshot.windowDays} full days, count completed repeats on days 1–${snapshot.windowDays}. ` +
          `Buyers with 1+ repeats (RU1) · ${m.ru1}, 2+ (RU2) · ${m.ru2}, 3+ (RU3+) · ${m.ru3plus}. These groups overlap.`),
        sourceRows(c), staffing(c));
    }
    selectors.forEach((b, i) => b.onclick = () => choose(i));
    choose(0);
    const charts = el('div', 'grid',
      comparison('adCpl', 'Ads ÷ distinct CRM leads', m => fmt(m.ads) + ' ÷ ' + m.crm),
      comparison('combinedPerRepeat', '(Ads + logged outreach) ÷ mature repeat buyers',
        m => '(' + fmt(m.ads) + ' + ' + fmt(m.outreach) + ') ÷ ' + m.ru1));
    const prompt = ask();
    const compare = card('Ad CPL vs. cost per observed repeat',
      note('Fictional VND · Lower values in teal. Follow-up varies by lead. These comparisons cannot establish causation.'),
      prompt);
    const audit = card('Reconciliation across campaigns',
      note(`${overall.crm} CRM leads · ${unattributed.length} without a campaign · ${overall.orders} completed orders · ${fmt(overall.netVnd)} VND net overall`),
      ...unlinked.map(o => note(`${o.id} · ${o.status} · ${fmt(o.netVnd)} VND · No linked lead. Excluded from campaign metrics.`)));
    const drilldown = [el('div', 'ops-buttons', ...selectors), content, audit];
    function showReport(show) {
      if (show) {
        prompt.before(charts);
        view.append(...drilldown);
      } else {
        charts.remove();
        for (const node of drilldown) node.remove();
      }
    }
    view.append(el('p', 'ops-notice', icon('shield'),
      'Simulated calls, ZNS/ZBS and consent only. No real provider, address, contact or personal data. No actions.'), compare);
    showReport(true);
  }

  return { query, render };
})();

if (typeof module !== 'undefined') module.exports = SignalLakeOperations;
