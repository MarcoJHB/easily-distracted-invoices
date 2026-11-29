// Revenue: month-by-month income, URSSAF contributions, limits and bank imports.
import { store } from './store.js';
import {
  esc, fmtMoney, fmtDate, todayISO, daysBetween, parseNumber, round2, uid, clone, downloadBlob,
} from './util.js';
import { icons, modal, field, formValues, toast, confirmDialog } from './ui.js';
import {
  monthlyRows, sumRows, monthsFor, chartMonthsFor, yearsWithData, monthLabel, MONTHS_SHORT, addMonths, monthOf,
  parseYouTubeCsv, coverage, addStatementPeriod, periodsBefore, declarationHistory, periodInfo,
  incomeItems, nextDeclaration, declarationAmounts, expectedIncome, sourceRate, normalizeRevenue,
  parseBankCsv, detectIncome, matchInvoice, projection, isMonth,
} from './revenue.js';
import { loadGis, getToken, listAccounts, listPayments, toEuros, mergeSameMonth, planPayments, applyPlan } from './adsense.js';

const PREFS_KEY = 'edg.revenue.prefs.v1';
function loadPrefs() { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch { return {}; } }
function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ } }

const eur = (n) => fmtMoney(n, 'EUR');
const pct = (n) => `${(Math.round(n * 10) / 10).toLocaleString('en-US')}%`;
const catLabel = (cat) => (cat === 'bnc' ? 'BNC' : 'BIC');

export function renderRevenue(root, { navigate }) {
  const prefs = loadPrefs();
  const state = {
    year: prefs.year && prefs.year !== 'last12' ? prefs.year : todayISO().slice(0, 4),
    view: prefs.view === 'earned' ? 'earned' : 'received',
  };
  const persist = () => savePrefs({ year: state.year, view: state.view });

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Revenue</h1>
        <p class="sub">AdSense and sponsor income, what to set aside for URSSAF, and what’s left.</p>
      </div>
      <div class="head-actions">
        <button class="btn btn-ghost" data-act="adsense">${icons.refresh}<span>Sync AdSense</span></button>
        <button class="btn btn-ghost" data-act="import">${icons.upload}<span>Import CSV</span></button>
        <button class="btn btn-primary" data-act="add">${icons.plus}Add income</button>
      </div>
    </div>
    <div class="toolbar rev-filters">
      <div class="seg year-seg" role="group" aria-label="Period" data-role="years"></div>
      <div class="seg" role="group" aria-label="Count income by">
        <button data-view="received" title="The month the money reached your bank. This is what URSSAF uses.">When received</button>
        <button data-view="earned" title="The month the views or the campaign happened.">When earned</button>
      </div>
      <span class="toolbar-note" data-role="viewnote"></span>
    </div>
    <section class="card chart-card" aria-labelledby="chart-h">
      <div class="card-head">
        <h2 id="chart-h" data-role="charttitle">Revenue by month</h2>
        <div class="legend" aria-hidden="true">
          <span><i class="sw sw-adsense"></i>AdSense</span>
          <span><i class="sw sw-sponsor"></i>Sponsors</span>
          <span><i class="sw sw-est"></i>AdSense estimate</span>
        </div>
      </div>
      <div class="chart" data-role="chart"></div>
    </section>
    <div class="stats rev-stats" data-role="stats"></div>
    <section class="card coverage" data-role="coverage" aria-labelledby="cov-h"></section>
    <div class="rev-grid">
      <section class="card decl" data-role="decl" aria-labelledby="decl-h"></section>
      <section class="card limits" data-role="limits" aria-labelledby="limits-h"></section>
    </div>
    <section class="card table-card" aria-labelledby="table-h">
      <div class="card-head">
        <h2 id="table-h">Monthly breakdown</h2>
        <span class="row"><a href="#/settings/tax" class="link-btn" data-role="rates"></a><button type="button" class="btn btn-ghost btn-sm" data-act="exportcsv">${icons.download}CSV</button></span>
      </div>
      <div class="rev-table-wrap"><table class="rev-table" data-role="table"></table></div>
      <p class="fineprint">Click any amount to see or edit the payments behind it. “est.” means the AdSense figure is still YouTube’s estimate.</p>
    </section>
    <section class="card history" data-role="history" aria-labelledby="hist-h"></section>
    <section class="card insights" data-role="insights" aria-labelledby="ins-h"></section>`;

  const q = (s) => root.querySelector(s);

  // ---------- data for the current view ----------
  function compute() {
    const months = monthsFor(store.data, state.year, state.view);
    const rows = monthlyRows(store.data, { months, view: state.view });
    const chartRows = monthlyRows(store.data, { months: chartMonthsFor(store.data, state.year, state.view), view: state.view });
    return { months, rows, chartRows, total: sumRows(rows) };
  }

  // ---------- stats ----------
  function drawStats({ total }) {
    const exp = expectedIncome(store.data);
    const start = store.data.settings.tax.startMonth;
    const label = state.year === 'lifetime' ? (start ? `since ${monthLabel(start, true)}` : 'all time') : state.year;
    q('[data-role=stats]').innerHTML = `
      <div class="stat stat-hero">
        <span class="stat-label">Revenue · ${esc(label)}</span>
        <span class="stat-value">${eur(total.total)}</span>
        <span class="stat-note">${eur(total.adsense)} AdSense · ${eur(total.sponsor)} sponsors</span>
      </div>
      <div class="stat">
        <span class="stat-label">URSSAF contributions</span>
        <span class="stat-value">${eur(total.tax)}</span>
        <span class="stat-note">Set aside ${total.total ? pct((total.tax / total.total) * 100) : '—'} of what comes in</span>
      </div>
      <div class="stat">
        <span class="stat-label">Take-home</span>
        <span class="stat-value">${eur(total.net)}</span>
        <span class="stat-note">After contributions${total.fees ? ` and ${eur(total.fees)} bank fees` : ''}</span>
      </div>
      <a class="stat" href="#/invoices?status=open" title="Unpaid invoices plus AdSense earned but not paid out yet">
        <span class="stat-label">Still to come</span>
        <span class="stat-value">${eur(exp.total)}</span>
        <span class="stat-note">${[exp.count ? `${exp.count} unpaid invoice${exp.count === 1 ? '' : 's'}` : '', exp.adsense ? `${eur(exp.adsense)} AdSense on its way` : ''].filter(Boolean).join(' · ') || 'Nothing pending'}${exp.noRate ? ` (+${exp.noRate} without a rate)` : ''}</span>
      </a>`;
  }

  // ---------- what's missing ----------
  function drawCoverage() {
    const el = q('[data-role=coverage]');
    const c = coverage(store.data);
    if (c.needsStart) {
      el.innerHTML = `
        <div class="card-head"><h2 id="cov-h">When did you register?</h2></div>
        <p class="modal-text">Pick the month you became a micro-entrepreneur. Income before it isn’t counted for URSSAF, and the dashboard starts there.</p>
        <div class="row start-row"><input type="month" data-role="startmonth" aria-label="Registration month" value="2025-01"><button type="button" class="btn btn-primary btn-sm" data-act="setStart">Save</button></div>`;
      return;
    }
    const item = (ok, title, text, action = '') => `<li class="${ok ? 'ok' : 'todo'}"><span class="cov-ic" aria-hidden="true">${ok ? icons.check : '!'}</span><span><b>${title}</b><small>${text}</small></span>${action}</li>`;
    const L = (m) => monthLabel(m, true);
    const st = c.statements.map((p) => `${fmtDate(p.from)} – ${fmtDate(p.to)}`).join(', ');
    const items = [
      item(!c.adsMissingCount, 'AdSense months',
        c.adsMissingCount ? `No AdSense recorded for ${esc(c.adsMissing)}.` : `Every month since ${esc(L(addMonths(c.start, -1)))} is in.`,
        c.adsMissingCount ? '<button type="button" class="btn btn-ghost btn-sm" data-act="import">Import YouTube CSV</button>' : ''),
      item(!c.adsEstimatedCount, 'Real AdSense payments',
        c.adsEstimatedCount ? `${c.adsEstimatedCount} of ${c.adsReceivedCount} months still use YouTube’s estimates. Google’s actual payments usually differ by a few euros; sync AdSense for exact URSSAF figures.` : 'All AdSense months use the real paid amounts.',
        c.adsEstimatedCount ? '<button type="button" class="btn btn-ghost btn-sm" data-act="adsense">Sync AdSense</button>' : ''),
      item(!c.sponsorGapCount, 'Sponsor payments',
        c.sponsorGapCount ? `No bank statement or paid invoice covers ${esc(c.sponsorGaps)}. Any sponsor money from those months is missing.${st ? ` Imported so far: ${esc(st)}.` : ''}` : 'Every month since you registered is covered by a bank statement or a paid invoice.',
        c.sponsorGapCount ? '<button type="button" class="btn btn-ghost btn-sm" data-act="import">Import bank statement</button>' : ''),
      item(!c.invoiceGapCount, 'Past invoices',
        c.invoiceGapCount ? `${esc(c.invoiceGapText)} ${c.invoiceGapCount === 1 ? 'isn’t' : 'aren’t'} in the app. Add them if you want them in the tracker (their payments still count once imported from your bank).` : 'Your invoice numbers have no gaps.'),
    ];
    const todo = [c.adsMissingCount, c.adsEstimatedCount, c.sponsorGapCount, c.invoiceGapCount].filter(Boolean).length;
    el.innerHTML = `
      <div class="card-head"><h2 id="cov-h">${todo ? 'What’s missing' : 'Your data is complete'}</h2><span class="chip-soft">Since ${esc(monthLabel(c.start))} · <a href="#/settings/tax">change</a></span></div>
      <ul class="cov-list">${items.join('')}</ul>`;
  }

  // ---------- URSSAF declaration ----------
  function drawDecl() {
    const data = store.data;
    const tax = data.settings.tax;
    const next = nextDeclaration(data);
    const info = next.info;
    const a = declarationAmounts(data, info);
    const today = todayISO();
    const days = daysBetween(today, info.due);
    const when = next.upcoming
      ? `Next one covers ${esc(info.label)}${info.sub ? ` (${esc(info.sub)})` : ''}, due ${esc(fmtDate(info.due))}`
      : days < 0 ? `<span class="warn">Was due ${esc(fmtDate(info.due))} (${-days} days ago)</span>`
        : `Due <b>${esc(fmtDate(info.due))}</b> · ${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}`;
    const line = (cat, amount, src) => `
      <div class="decl-row">
        <span><b>${cat === 'bic' ? 'BIC – prestations de services' : 'BNC – prestations de services'}</b><small>${esc(src)}</small></span>
        <span class="decl-amt"><output>${eur(amount).replace('.00', '')}</output><button type="button" class="icon-btn" data-copy="${amount}" aria-label="Copy ${amount}" title="Copy">${icons.copy}</button></span>
      </div>`;
    const srcFor = (cat) => [tax.adsenseCategory === cat ? 'AdSense' : '', tax.sponsorCategory === cat ? 'Sponsors' : ''].filter(Boolean).join(' + ') || 'Nothing in this category';
    q('[data-role=decl]').innerHTML = `
      <div class="card-head"><h2 id="decl-h">URSSAF declaration</h2><span class="chip-soft">${tax.period === 'monthly' ? 'Monthly' : 'Quarterly'}</span></div>
      <p class="decl-period"><b>${esc(info.label)}</b>${info.sub ? ` <span class="muted">${esc(info.sub)}</span>` : ''}</p>
      <p class="decl-due ${!next.upcoming && days <= 7 ? 'soon' : ''}">${when}</p>
      ${next.upcoming ? '<p class="muted">Nothing to declare right now.</p>' : `
        <div class="decl-rows">
          ${line('bic', a.bic, srcFor('bic'))}
          ${line('bnc', a.bnc, srcFor('bnc'))}
          <div class="decl-row decl-total"><span>Contributions to pay</span><span class="decl-amt"><b>≈ ${eur(a.contributions)}</b></span></div>
        </div>
        ${a.alreadyDeclared ? `<p class="fineprint">${eur(a.alreadyDeclared)} of AdSense received in this period isn’t included: you already declared it by month earned, before switching to month received.</p>` : ''}
        ${a.estimated ? '<p class="warnbox small">These AdSense figures are YouTube estimates. Before you declare, <button type="button" class="link-btn" data-act="adsense">sync AdSense</button> to get what Google actually paid.</p>' : ''}
        <div class="btn-row">
          <button type="button" class="btn btn-soft btn-sm" data-act="declared" data-key="${esc(info.key)}">${icons.check}Mark ${esc(info.label)} as declared</button>
          <a class="link-btn" href="https://autoentrepreneur.urssaf.fr" target="_blank" rel="noopener">Open URSSAF</a>
        </div>`}
      ${next.overdue?.length ? `<p class="fineprint">Not ticked off yet: ${next.overdue.map((p) => `<button type="button" class="link-btn" data-act="declared" data-key="${esc(p.key)}">${esc(p.label)}</button>`).join(', ')}. ${data.settings.tax.startMonth ? `<button type="button" class="link-btn" data-act="declareAll" data-key="${esc(info.key)}">I declared everything before ${esc(info.label)}</button>` : 'Tick them off if you already declared them.'}</p>` : ''}
      <p class="fineprint">Amounts count money by the day it reached your bank, rounded to whole euros as URSSAF asks.</p>`;
  }

  // ---------- limits ----------
  function drawLimits({ rows }) {
    const tax = store.data.settings.tax;
    const year = state.year === 'lifetime' ? todayISO().slice(0, 4) : state.year;
    const yRows = monthlyRows(store.data, { months: Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`), view: 'received' });
    const proj = projection(yRows, year);
    const ytd = proj.ytd;
    const meter = (label, value, limit, high, note) => {
      const share = Math.min(100, (value / (high || limit)) * 100);
      const p = (value / limit) * 100;
      const level = p >= 100 ? 'bad' : p >= 80 ? 'warn' : 'ok';
      const mark = high ? (limit / high) * 100 : null;
      return `
        <div class="meter-block">
          <div class="meter-top"><span>${esc(label)}</span><span><b>${eur(value)}</b> <span class="muted">of ${eur(limit).replace('.00', '')}</span></span></div>
          <div class="meter meter-${level}" role="meter" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${value}" aria-label="${esc(label)}">
            <span style="width:${share}%"></span>${mark ? `<i style="left:${mark}%" title="${eur(limit)}"></i>` : ''}
          </div>
          <p class="meter-note">${note}</p>
        </div>`;
    };
    q('[data-role=limits]').innerHTML = `
      <div class="card-head"><h2 id="limits-h">Limits for ${esc(year)}</h2></div>
      ${meter('VAT exemption (franchise)', ytd, tax.vatThreshold, tax.vatThresholdHigh, `${eur(Math.max(0, tax.vatThreshold - ytd))} left before you lose the exemption from next year. Above ${eur(tax.vatThresholdHigh).replace('.00', '')}, VAT applies straight away.`)}
      ${meter('Micro-entreprise ceiling', ytd, tax.microCeiling, null, `${pct((ytd / tax.microCeiling) * 100)} used.`)}
      ${proj.avg ? `<p class="proj">At your current pace (${eur(proj.avg)} a month) you’ll end ${esc(year)} around <b>${eur(proj.year)}</b>${proj.year > tax.vatThreshold ? ' – <span class="warn">above the VAT threshold</span>' : ', comfortably under both limits'}.</p>` : ''}
      <p class="fineprint">Counted on money received in ${esc(year)} so far, as the rules do.</p>`;
    void rows;
  }

  // ---------- chart ----------
  // clean axis: step of 1/2/2.5/5 × 10^n, about 4 ticks, top tick above the tallest bar
  function niceScale(v) {
    if (v <= 0) return { max: 1000, step: 250 };
    const raw = v / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw);
    return { max: Math.ceil((v * 1.08) / step) * step, step };
  }
  const kfmt = (n) => (n >= 1000 ? `€${(n / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : `€${n}`);

  function drawChart({ chartRows: rows }) {
    const host = q('[data-role=chart]');
    const W = Math.max(300, host.clientWidth || 600);
    const H = 260;
    const m = { l: 46, r: 10, t: 26, b: 30 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    if (!rows.length || rows.every((r) => r.total === 0)) {
      host.innerHTML = `<div class="empty small"><p>No income ${state.year === 'lifetime' ? 'recorded' : `in ${esc(state.year)}`} yet. Import your YouTube revenue CSV or a bank statement, or add income by hand.</p><button class="btn btn-soft btn-sm" data-act="add">${icons.plus}Add income</button></div>`;
      return;
    }
    const { max, step } = niceScale(Math.max(...rows.map((r) => r.total)));
    const y = (v) => m.t + ph - (v / max) * ph;
    const band = pw / rows.length;
    const bw = Math.min(28, band * 0.56);
    const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
    const best = rows.reduce((a, b) => (b.total > a.total ? b : a));
    const today = monthOf(todayISO());
    const roundTop = (x, top, w, h, r) => {
      r = Math.min(r, h, w / 2);
      return `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${top + h}Z`;
    };
    let bars = '';
    rows.forEach((r, i) => {
      const cx = m.l + band * i + band / 2;
      const x = cx - bw / 2;
      const gap = r.adsense > 0 && r.sponsor > 0 ? 2 : 0;
      const hA = (r.adsense / max) * ph;
      const hS = (r.sponsor / max) * ph;
      const base = m.t + ph;
      const aTop = base - hA;
      const sTop = aTop - gap - hS;
      const aIsTop = r.sponsor <= 0;
      const future = r.month > today;
      if (future && r.total > 0) bars += '<g class="future">';
      const est = r.estimated;
      if (hA > 0) {
        const d = aIsTop ? roundTop(x, aTop, bw, hA, 4) : `M${x},${aTop}h${bw}v${hA}h${-bw}Z`;
        bars += `<path d="${d}" class="bar-adsense${est ? ' est' : ''}"/>`;
        if (est) bars += `<path d="${d}" fill="url(#hatch)"/>`;
      }
      if (hS > 0) bars += `<path d="${roundTop(x, sTop, bw, hS, 4)}" class="bar-sponsor"/>`;
      if (future && r.total > 0) bars += '</g>';
      // labels
      const mi = Number(r.month.slice(5, 7)) - 1;
      const many = rows.length > 12;
      const every = band < 34 ? 3 : 1; // thin bars: label every quarter
      if (!many || mi % every === 0) {
        const lab = MONTHS_SHORT[mi] + (many && (mi === 0 || i === 0) ? ` ${r.month.slice(2, 4)}` : '');
        bars += `<text x="${cx}" y="${H - 10}" class="ax-x${r.month === today ? ' now' : ''}" text-anchor="middle">${esc(lab)}</text>`;
      }
      if (r === best && r.total > 0) bars += `<text x="${cx}" y="${y(r.total) - 7}" class="bar-val" text-anchor="middle">${esc(kfmt(Math.round(r.total)))}</text>`;
      bars += `<rect x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ph}" class="hit" data-i="${i}" tabindex="0" aria-label="${esc(monthLabel(r.month))}: ${eur(r.total)}"/>`;
    });
    host.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Stacked columns of monthly revenue, AdSense and sponsors">
        <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="hatch-line"/></pattern></defs>
        ${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${m.l - 8}" y="${y(t) + 4}" class="ax-y" text-anchor="end">${esc(kfmt(t))}</text>`).join('')}
        <g class="hl" data-role="hl"></g>
        ${bars}
      </svg>
      <div class="tip" data-role="tip" hidden></div>`;
    const svg = host.querySelector('svg');
    const tip = host.querySelector('[data-role=tip]');
    const hl = host.querySelector('[data-role=hl]');
    const show = (i) => {
      const r = rows[i];
      hl.innerHTML = `<rect x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ph}" class="band"/>`;
      tip.innerHTML = `<b>${esc(monthLabel(r.month))}${r.month > monthOf(todayISO()) ? ' · expected' : ''}</b>
        <span><i class="sw sw-adsense"></i>AdSense<em>${eur(r.adsense)}${r.estimated ? ' est.' : ''}</em></span>
        <span><i class="sw sw-sponsor"></i>Sponsors<em>${eur(r.sponsor)}</em></span>
        <span class="tip-total">Total<em>${eur(r.total)}</em></span>
        <span class="tip-muted">Contributions<em>${eur(r.tax)}</em></span>`;
      tip.hidden = false;
      const cx = (m.l + band * i + band / 2) * (svg.clientWidth / W);
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.max(0, Math.min(host.clientWidth - tw, cx - tw / 2))}px`;
      tip.style.top = `${Math.max(0, y(r.total) * (svg.clientHeight / H) - tip.offsetHeight - 10)}px`;
    };
    const hide = () => { tip.hidden = true; hl.innerHTML = ''; };
    host.querySelectorAll('.hit').forEach((h) => {
      h.addEventListener('mouseenter', () => show(Number(h.dataset.i)));
      h.addEventListener('focus', () => show(Number(h.dataset.i)));
      h.addEventListener('blur', hide);
      h.addEventListener('click', () => show(Number(h.dataset.i)));
    });
    svg.addEventListener('mouseleave', hide);
  }

  // ---------- table ----------
  function drawTable({ rows, total }) {
    const tax = store.data.settings.tax;
    const today = monthOf(todayISO());
    q('[data-role=rates]').textContent = `AdSense ${catLabel(tax.adsenseCategory)} ${pct(sourceRate(tax, 'adsense'))} · Sponsors ${catLabel(tax.sponsorCategory)} ${pct(sourceRate(tax, 'sponsor'))} · change`;
    const cell = (r, type, val, est) => `<td class="num"><button type="button" class="cell-btn" data-month="${r.month}" data-type="${type}" aria-label="${type === 'adsense' ? 'AdSense' : 'Sponsors'} in ${esc(monthLabel(r.month))}: ${eur(val)}">${val ? eur(val) : '<span class="muted">—</span>'}${est ? '<sup>est.</sup>' : ''}</button></td>`;
    const money = (v, cls = '') => `<td class="num ${cls}">${v ? eur(v) : '<span class="muted">—</span>'}</td>`;
    q('[data-role=table]').innerHTML = `
      <thead><tr>
        <th scope="col">Month</th>
        <th scope="col" class="num"><i class="sw sw-adsense"></i>AdSense</th>
        <th scope="col" class="num"><i class="sw sw-sponsor"></i>Sponsors</th>
        <th scope="col" class="num">Total</th>
        <th scope="col" class="num">${catLabel(tax.adsenseCategory)} tax (AdSense)</th>
        <th scope="col" class="num">${catLabel(tax.sponsorCategory)} tax (Sponsors)</th>
        <th scope="col" class="num">Tax total</th>
        <th scope="col" class="num col-extra">Bank fees</th>
        <th scope="col" class="num col-extra">Take-home</th>
      </tr></thead>
      <tbody>${rows.slice().reverse().map((r) => `
        <tr class="${r.month === today ? 'now' : ''}">
          <th scope="row">${esc(monthLabel(r.month))}${r.month === today ? '<span class="tag">in progress</span>' : r.month > today ? '<span class="tag">expected</span>' : ''}</th>
          ${cell(r, 'adsense', r.adsense, r.estimated && r.adsense > 0)}
          ${cell(r, 'sponsor', r.sponsor, false)}
          <td class="num strong">${r.total ? eur(r.total) : '<span class="muted">—</span>'}</td>
          ${money(r.adsenseTax)}
          ${money(r.sponsorTax)}
          ${money(r.tax, 'strong')}
          ${money(r.fees, 'col-extra')}
          ${money(r.net, 'col-extra strong')}
        </tr>`).join('')}</tbody>
      <tfoot><tr>
        <th scope="row">Total</th>
        <td class="num">${eur(total.adsense)}</td>
        <td class="num">${eur(total.sponsor)}</td>
        <td class="num">${eur(total.total)}</td>
        <td class="num">${eur(total.adsenseTax)}</td>
        <td class="num">${eur(total.sponsorTax)}</td>
        <td class="num">${eur(total.tax)}</td>
        <td class="num col-extra">${eur(total.fees)}</td>
        <td class="num col-extra">${eur(total.net)}</td>
      </tr></tfoot>`;
  }

  // ---------- insights ----------
  // ---------- what you declared vs what arrived ----------
  function drawHistory() {
    const el = q('[data-role=history]');
    const hist = declarationHistory(store.data);
    if (!hist.length) { el.hidden = true; return; }
    el.hidden = false;
    const filled = hist.filter((h) => h.declared != null);
    // small gaps are normal: YouTube's estimates differ a little from what Google pays
    const tol = (h) => Math.max(15, h.received * 0.02);
    const off = filled.filter((h) => Math.abs(h.diff) >= tol(h));
    el.innerHTML = `
      <div class="card-head"><h2 id="hist-h">What you declared to URSSAF</h2>
        <span class="muted small">${filled.length ? `${filled.length} of ${hist.length} filled in${off.length ? ` · <b class="warn">${off.length} don’t match</b>` : ' · all match'}` : 'Copy the amounts from your URSSAF account'}</span></div>
      <p class="card-sub">Type in the turnover (chiffre d’affaires) and contributions from each declaration in your URSSAF account. The app compares them with the money that reached your bank in that period.</p>
      <div class="rev-table-wrap"><table class="rev-table hist-table">
        <thead><tr><th scope="col">Period</th><th scope="col" class="num">Arrived in bank</th><th scope="col" class="num">You declared</th><th scope="col" class="num">Difference</th><th scope="col" class="num">Contributions paid</th></tr></thead>
        <tbody>${hist.map((h) => `
          <tr data-key="${esc(h.key)}" class="${h.diff != null && Math.abs(h.diff) >= tol(h) ? 'mismatch' : ''}">
            <th scope="row">${esc(h.info.label)}</th>
            <td class="num">${eur(h.received).replace('.00', '')}<small>${h.adsense ? `AdSense ${eur(h.adsense)}${h.estimated ? ' est.' : ''}` : ''}${h.adsense && h.sponsor ? ' · ' : ''}${h.sponsor ? `Sponsors ${eur(h.sponsor)}` : ''}</small></td>
            <td class="num"><input class="hist-in" data-f="ca" inputmode="decimal" value="${h.declared ?? ''}" placeholder="—" aria-label="Turnover declared for ${esc(h.info.label)}"></td>
            <td class="num">${h.diff == null ? '<span class="muted">—</span>' : Math.abs(h.diff) < tol(h) ? `<span class="ok-txt">${icons.check}OK</span>` : `<b class="${h.diff > 0 ? 'warn' : 'over'}">${h.diff > 0 ? `${eur(h.diff).replace('.00', '')} not declared` : `${eur(-h.diff).replace('.00', '')} too much`}</b>`}</td>
            <td class="num"><input class="hist-in" data-f="contributions" inputmode="decimal" value="${h.contributions ?? ''}" placeholder="—" aria-label="Contributions paid for ${esc(h.info.label)}"></td>
          </tr>`).join('')}</tbody>
      </table></div>
      <p class="fineprint">“Arrived in bank” is only as complete as the data you’ve imported. Months before your first bank statement show AdSense only, and AdSense uses YouTube’s estimates until you add Google’s real payments.</p>`;
  }

  function drawInsights({ rows, total }) {
    const items = incomeItems(store.data).filter((it) => rows.some((r) => r.month === (state.view === 'earned' ? it.earned : it.received)));
    const sponsorPays = items.filter((it) => it.type === 'sponsor');
    const withFees = sponsorPays.filter((it) => it.fees > 0);
    const feeTotal = round2(withFees.reduce((s, it) => s + it.fees, 0));
    const worst = withFees.reduce((a, b) => (!a || b.fees / b.amount > a.fees / a.amount ? b : a), null);
    const now = monthOf(todayISO());
    const active = rows.filter((r) => r.total > 0 && r.month < now); // finished months only
    const best = active.reduce((a, b) => (!a || b.total > a.total ? b : a), null);
    const avg = active.length ? active.reduce((s, r) => s + r.total, 0) / active.length : 0;
    const shareA = total.total ? (total.adsense / total.total) * 100 : 0;
    const facts = [];
    if (feeTotal > 0) {
      facts.push(`<li class="fact-warn"><b>${eur(feeTotal)} lost to bank fees</b> on ${withFees.length} sponsor payment${withFees.length === 1 ? '' : 's'}, ${pct((feeTotal / (total.sponsor || 1)) * 100)} of sponsor income.${worst ? ` The worst: ${eur(worst.fees)} taken from a ${eur(worst.amount)} payment.` : ''} The fees are a flat ~€33 per transfer, so a few larger payments cost far less than many small ones.</li>`);
    }
    if (best) facts.push(`<li><b>Best month:</b> ${esc(monthLabel(best.month))} with ${eur(best.total)}.</li>`);
    const avgNet = active.length ? active.reduce((s, r) => s + r.net, 0) / active.length : 0;
    if (active.length > 1) facts.push(`<li><b>Average finished month:</b> ${eur(avg)} in, ${eur(avgNet)} take-home after contributions and fees.</li>`);
    if (total.total) facts.push(`<li><b>Mix:</b> ${pct(shareA)} AdSense, ${pct(100 - shareA)} sponsors.</li>`);
    if (store.data.settings.tax.versementLiberatoire === false && total.total) {
      const t = store.data.settings.tax;
      const base = round2(total.adsense * (t.adsenseCategory === 'bnc' ? 0.66 : 0.5) + total.sponsor * (t.sponsorCategory === 'bnc' ? 0.66 : 0.5));
      facts.push(`<li><b>Income tax:</b> not included above. On your yearly return (2042-C-PRO) this income adds about ${eur(base)} to your taxable income after the micro allowances (34% BNC, 50% BIC).</li>`);
    }
    q('[data-role=insights]').innerHTML = `
      <div class="card-head"><h2 id="ins-h">Good to know</h2></div>
      ${facts.length ? `<ul class="facts">${facts.join('')}</ul>` : '<p class="muted">Add some income to see insights here.</p>'}`;
  }

  function draw() {
    const years = yearsWithData(store.data);
    if (state.year !== 'lifetime' && !years.includes(state.year)) state.year = years[0];
    q('[data-role=years]').innerHTML = [...years, 'lifetime'].map((y) => `<button type="button" data-year="${y}" aria-pressed="${y === state.year}">${y === 'lifetime' ? 'Lifetime' : y}</button>`).join('');
    q('[data-role=charttitle]').textContent = state.year === 'lifetime' ? 'Revenue by month, lifetime' : `Revenue by month, ${state.year}`;
    root.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
    q('[data-role=viewnote]').textContent = state.view === 'received'
      ? 'Counted on the day the money arrived, as URSSAF does. AdSense usually lands the month after.'
      : 'Counted in the month the views or campaign happened.';
    const c = compute();
    drawStats(c);
    drawCoverage();
    drawDecl();
    drawLimits(c);
    drawChart(c);
    drawTable(c);
    drawHistory();
    drawInsights(c);
    lastC = c;
  }
  let lastC = null;

  // ---------- events ----------
  root.addEventListener('click', async (e) => {
    const yb = e.target.closest('[data-year]');
    if (yb) { state.year = yb.dataset.year; persist(); draw(); return; }
    const v = e.target.closest('[data-view]');
    if (v) { state.view = v.dataset.view; persist(); draw(); return; }
    const cellBtn = e.target.closest('.cell-btn');
    if (cellBtn) { monthDetail(cellBtn.dataset.month, cellBtn.dataset.type, state.view, navigate); return; }
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); toast(`Copied ${copy.dataset.copy}`); } catch { toast('Couldn’t copy – select the number instead', { type: 'error' }); }
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    switch (btn.dataset.act) {
      case 'add': editEntry(null); break;
      case 'exportcsv': {
        const c = compute();
        const decl = store.data.settings.tax.declarations || {};
        const head = ['Month', 'AdSense received (EUR)', 'AdSense is estimate', 'Sponsors received (EUR)', 'Total received (EUR)', 'AdSense contributions', 'Sponsor contributions', 'Contributions total', 'Bank fees', 'Take-home', 'Declared to URSSAF (EUR)', 'Contributions paid (EUR)'];
        const lines = c.rows.map((r) => [r.month, r.adsense, r.estimated ? 'yes' : 'no', r.sponsor, r.total, r.adsenseTax, r.sponsorTax, r.tax, r.fees, r.net, decl[r.month]?.ca ?? '', decl[r.month]?.contributions ?? '']);
        const csv = '\uFEFF' + [head, ...lines].map((l) => l.join(',')).join('\r\n');
        downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `revenue-${state.year}-${state.view}.csv`);
        break;
      }
      case 'import': importDialog(); break;
      case 'adsense': adsenseDialog(); break;
      case 'declareAll': {
        const keys = periodsBefore(store.data, btn.dataset.key);
        const before = clone(store.data.settings.tax.declared);
        store.update((d) => { d.settings.tax.declared = [...new Set([...d.settings.tax.declared, ...keys])]; });
        toast(`${keys.length} earlier period${keys.length === 1 ? '' : 's'} marked as declared`, { action: { label: 'Undo', fn: () => store.update((d) => { d.settings.tax.declared = before; }) } });
        break;
      }
      case 'setStart': {
        const val = q('[data-role=startmonth]')?.value;
        if (!isMonth(val)) { toast('Pick the month you registered', { type: 'error' }); return; }
        store.update((d) => { d.settings.tax.startMonth = val; });
        toast(`Counting from ${monthLabel(val)}`);
        break;
      }
      case 'declared': {
        const key = btn.dataset.key;
        const a = declarationAmounts(store.data, periodInfo(key));
        store.update((d) => {
          if (!d.settings.tax.declared.includes(key)) d.settings.tax.declared.push(key);
          const t = d.settings.tax;
          if (!t.declarations?.[key] && (a.bic + a.bnc) > 0) t.declarations = { ...(t.declarations || {}), [key]: { ca: a.bic + a.bnc, contributions: a.contributions } };
        });
        toast(`${key.replace('-', ' ')} marked as declared`, { action: { label: 'Undo', fn: () => store.update((d) => { d.settings.tax.declared = d.settings.tax.declared.filter((k) => k !== key); }) } });
        break;
      }
      default:
    }
  });

  root.addEventListener('change', (e) => {
    const inp = e.target.closest('.hist-in');
    if (!inp) return;
    const key = inp.closest('[data-key]').dataset.key;
    const raw = inp.value.trim();
    const val = raw === '' ? null : Math.round(parseNumber(raw) * 100) / 100;
    store.update((d) => {
      const t = d.settings.tax;
      t.declarations = { ...(t.declarations || {}) };
      const rec = { ...(t.declarations[key] || {}) };
      rec[inp.dataset.f] = val;
      t.declarations[key] = rec;
      if (rec.ca != null && !t.declared.includes(key)) t.declared.push(key);
    });
  });

  const ro = new ResizeObserver(() => { if (lastC) drawChart(lastC); });
  ro.observe(q('[data-role=chart]'));
  const off = store.on(() => draw());
  draw();
  return () => { off(); ro.disconnect(); };
}

// ---------- add / edit an entry ----------
export async function editEntry(existing, preset = {}) {
  const e = existing ? clone(existing) : normalizeRevenue({ type: preset.type || 'adsense', earnedMonth: preset.earnedMonth || addMonths(monthOf(todayISO()), -1), receivedDate: preset.receivedDate || '', estimated: true });
  if (!existing && preset.type === 'sponsor') { e.receivedDate = preset.receivedDate || todayISO(); e.earnedMonth = monthOf(e.receivedDate); }
  const clients = store.data.clients.map((c) => c.name);
  const body = `
    <div class="seg type-seg" role="radiogroup" aria-label="Type of income">
      <button type="button" role="radio" data-type="adsense" aria-checked="${e.type === 'adsense'}">YouTube AdSense</button>
      <button type="button" role="radio" data-type="sponsor" aria-checked="${e.type === 'sponsor'}">Sponsor payment</button>
    </div>
    <div class="grid2" data-for="adsense">
      ${field({ label: 'Month earned', name: 'earnedMonth', type: 'month', value: e.earnedMonth, hint: 'The month of the views, as in YouTube Studio.' })}
      ${field({ label: 'Amount (EUR)', name: 'amountA', value: e.type === 'adsense' && e.amount ? e.amount : '', placeholder: '1,625.88', attrs: 'inputmode="decimal"' })}
      <label class="check full"><input type="checkbox" name="final" ${e.type === 'adsense' && !e.estimated ? 'checked' : ''}> This is the final amount Google paid (not YouTube’s estimate)</label>
      ${field({ label: 'Date it reached your bank (optional)', name: 'receivedA', type: 'date', value: e.type === 'adsense' ? e.receivedDate : '', hint: 'Leave empty and it counts the month after it was earned. AdSense pays around the 21st.' })}
    </div>
    <div class="grid2" data-for="sponsor">
      ${field({ label: 'Date received', name: 'receivedS', type: 'date', value: e.type === 'sponsor' ? e.receivedDate : todayISO() })}
      ${field({ label: 'Amount received (EUR)', name: 'amountS', value: e.type === 'sponsor' && e.amount ? e.amount : '', placeholder: '596.81', attrs: 'inputmode="decimal"', hint: 'What landed in your account, before fees.' })}
      ${field({ label: 'From', name: 'payer', value: e.payer, placeholder: 'Puka BV', attrs: 'list="payer-list"' })}
      ${field({ label: 'Bank fees (EUR)', name: 'fees', value: e.fees || '', placeholder: '33.10', attrs: 'inputmode="decimal"' })}
      ${field({ label: 'Campaign month (optional)', name: 'campaignMonth', type: 'month', value: e.type === 'sponsor' && e.earnedMonth !== monthOf(e.receivedDate) ? e.earnedMonth : '' })}
      ${field({ label: 'Note', name: 'note', value: e.note, placeholder: 'Invoice A00018' })}
    </div>
    <datalist id="payer-list">${clients.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    <p class="fineprint">Paid invoices count automatically. Use this for money that has no invoice in the app.</p>`;
  let type = e.type;
  const actions = [
    ...(existing ? [{ label: 'Delete', value: 'delete', kind: 'danger' }] : []),
    { label: 'Cancel', value: null, kind: 'ghost' },
    {
      label: existing ? 'Save' : 'Add',
      kind: 'primary',
      submit: true,
      validate: (el) => {
        const v = formValues(el);
        if (type === 'adsense') {
          if (!isMonth(v.earnedMonth)) return 'Pick the month the AdSense was earned.';
          if (parseNumber(v.amountA) <= 0) return 'Enter the AdSense amount in euros.';
        } else {
          if (!v.receivedS) return 'When did the money arrive?';
          if (parseNumber(v.amountS) <= 0) return 'Enter the amount received in euros.';
        }
        return '';
      },
    },
  ];
  const res = await modal({
    title: existing ? 'Edit income' : 'Add income',
    body,
    wide: true,
    actions,
    getValue: (el) => ({ ...formValues(el), type }),
    onMount: (el) => {
      const sync = () => {
        el.querySelectorAll('[data-for]').forEach((g) => { g.hidden = g.dataset.for !== type; });
        el.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.type === type)));
      };
      el.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => { type = b.dataset.type; sync(); }));
      sync();
    },
  });
  if (!res) return;
  if (res === 'delete') {
    const backup = clone(existing);
    store.update((d) => { d.revenue = d.revenue.filter((x) => x.id !== existing.id); });
    toast('Income deleted', { action: { label: 'Undo', fn: () => store.update((d) => d.revenue.push(backup)) } });
    return;
  }
  const rec = res.type === 'adsense'
    ? normalizeRevenue({
      ...e, type: 'adsense', earnedMonth: res.earnedMonth, amount: parseNumber(res.amountA), estimated: !res.final,
      receivedDate: res.receivedA, payer: 'YouTube AdSense', fees: 0, updatedAt: new Date().toISOString(),
    })
    : normalizeRevenue({
      ...e, type: 'sponsor', receivedDate: res.receivedS, earnedMonth: res.campaignMonth || monthOf(res.receivedS),
      amount: parseNumber(res.amountS), fees: parseNumber(res.fees), payer: res.payer.trim(), note: res.note.trim(), estimated: false,
      updatedAt: new Date().toISOString(),
    });
  // one AdSense entry per earned month: replace rather than duplicate
  const dupe = rec.type === 'adsense' && store.data.revenue.find((x) => x.type === 'adsense' && x.earnedMonth === rec.earnedMonth && x.id !== rec.id);
  if (dupe) {
    const ok = await confirmDialog(`You already have ${eur(dupe.amount)} of AdSense for ${monthLabel(rec.earnedMonth)}. Replace it with ${eur(rec.amount)}?`, { title: 'Replace AdSense month', ok: 'Replace' });
    if (!ok) return;
  }
  store.update((d) => {
    if (dupe) d.revenue = d.revenue.filter((x) => x.id !== dupe.id);
    const i = d.revenue.findIndex((x) => x.id === rec.id);
    if (i >= 0) d.revenue[i] = rec; else d.revenue.push(rec);
  });
  toast(existing || dupe ? 'Income updated' : `Added ${eur(rec.amount)} ${rec.type === 'adsense' ? `AdSense for ${monthLabel(rec.earnedMonth)}` : 'sponsor payment'}`);
}

// ---------- what's behind a cell ----------
async function monthDetail(month, type, view, navigate) {
  const items = incomeItems(store.data).filter((it) => it.type === type && (view === 'earned' ? it.earned : it.received) === month);
  const name = type === 'adsense' ? 'AdSense' : 'Sponsor payments';
  const list = items.length ? `<ul class="pay-list">${items.map((it) => `
    <li>
      <span class="pay-main"><b>${eur(it.amount)}</b>${it.estimated ? ' <span class="tag">estimate</span>' : ''}<small>${esc(it.label)}${it.receivedDate ? ` · received ${esc(fmtDate(it.receivedDate))}` : type === 'adsense' ? ` · earned ${esc(monthLabel(it.earned))}, expected ${esc(monthLabel(it.received))}` : ''}${it.fees ? ` · ${eur(it.fees)} fees` : ''}</small></span>
      <button type="button" class="btn btn-ghost btn-sm" data-open="${esc(it.kind)}:${esc(it.id)}">${it.kind === 'invoice' ? 'Open invoice' : 'Edit'}</button>
    </li>`).join('')}</ul>` : `<p class="modal-text">Nothing counted here yet.</p>`;
  const presetMonth = type === 'adsense' ? (view === 'received' ? addMonths(month, -1) : month) : month;
  const res = await modal({
    title: `${name} · ${monthLabel(month)}`,
    body: `${list}${view === 'received' && type === 'adsense' ? '<p class="fineprint">You’re counting by date received, so this shows AdSense earned the month before unless a received date says otherwise.</p>' : ''}`,
    actions: [
      { label: 'Close', value: null, kind: 'ghost' },
      { label: type === 'adsense' ? `Add AdSense for ${monthLabel(presetMonth, true)}` : 'Add sponsor payment', value: 'add', kind: 'primary', submit: true },
    ],
    onMount: (el, { close }) => {
      el.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => close(b.dataset.open)));
    },
  });
  if (!res) return;
  if (res === 'add') {
    editEntry(null, type === 'adsense' ? { type, earnedMonth: presetMonth } : { type, receivedDate: month === monthOf(todayISO()) ? todayISO() : `${month}-15` });
    return;
  }
  const [kind, id] = res.split(':');
  if (kind === 'invoice') navigate(`#/invoices/${id}`);
  else editEntry(store.data.revenue.find((x) => x.id === id));
}

// ---------- import ----------
function isImported(ref) {
  return store.data.revenue.some((x) => x.bankRef === ref) || store.data.invoices.some((i) => i.bankRef === ref);
}
// Same money already recorded another way (another CSV format, typed in by hand, a paid invoice)?
function sameMoney({ receivedDate, date, amount }) {
  const d = receivedDate || date;
  if (!d) return false;
  const near = (a) => Math.abs(a - amount) < 0.01;
  return store.data.revenue.some((x) => x.receivedDate === d && near(x.amount))
    || store.data.invoices.some((i) => i.status === 'paid' && i.paidDate === d && near(Number(i.paidAmountEur) || 0));
}
const alreadyIn = (f) => isImported(f.ref) || sameMoney(f);

async function importDialog() {
  let found = null; // detected rows
  let jsonEntries = null;
  let yt = null; // YouTube Studio revenue export
  let period = null;
  const ytPlan = () => {
    const start = store.data.settings.tax.startMonth || '';
    return yt.months.map((m) => {
      const ex = store.data.revenue.find((x) => x.type === 'adsense' && x.earnedMonth === m.month);
      const paidIn = addMonths(m.month, 1);
      let action = 'new';
      if (ex && !ex.estimated) action = 'keep'; // a real paid amount wins over an estimate
      else if (ex && Math.abs(ex.amount - m.amount) < 0.01) action = 'same';
      else if (ex) action = 'update';
      return { ...m, ex, action, before: start && paidIn < start };
    });
  };
  const render = (el) => {
    const out = el.querySelector('[data-role=result]');
    if (yt) {
      const plan = ytPlan();
      const n = (a) => plan.filter((p) => p.action === a).length;
      const before = plan.filter((p) => p.before).length;
      const total = plan.reduce((s, p) => s + p.amount, 0);
      const label = { new: 'New', update: 'Updates estimate', same: 'Already in', keep: 'Kept (real payment in app)' };
      out.innerHTML = `
        <p class="modal-text">YouTube revenue export: <b>${plan.length} months</b> (${esc(monthLabel(plan[0].month, true))} – ${esc(monthLabel(plan[plan.length - 1].month, true))}), ${eur(total)} in total. ${n('new')} new, ${n('update')} updated, ${n('same') + n('keep')} unchanged.${before ? ` ${before} month${before === 1 ? ' was' : 's were'} paid before you registered, so ${before === 1 ? 'it’s' : 'they’re'} kept for reference but not counted.` : ''}</p>
        <div class="imp-wrap"><table class="imp-table"><thead><tr><th>Earned</th><th class="num">Amount</th><th>In the app</th></tr></thead><tbody>
          ${plan.slice().reverse().map((p) => `<tr class="${p.action === 'same' || p.action === 'keep' ? 'done' : ''}"><td>${esc(monthLabel(p.month))}${p.before ? '<small>before registration</small>' : ''}</td><td class="num"><b>${eur(p.amount)}</b>${p.action === 'update' ? `<small class="was">was ${eur(p.ex.amount)}</small>` : ''}</td><td>${esc(label[p.action])}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="fineprint">These are YouTube’s estimates by the month the views happened. Each one counts for URSSAF in the following month, when Google pays.</p>`;
      const go = el.querySelector('[data-role=go]');
      const k = n('new') + n('update');
      go.textContent = k ? `Import ${k} month${k === 1 ? '' : 's'}` : 'Nothing new to import';
      return;
    }
    if (jsonEntries) {
      const fresh = jsonEntries.filter((x) => !store.data.revenue.some((r) => r.id === x.id || (x.type === 'adsense' && r.type === 'adsense' && r.earnedMonth === x.earnedMonth && (!r.estimated || x.estimated))) && !(x.bankRef && isImported(x.bankRef)) && !sameMoney(x));
      out.innerHTML = `<p class="modal-text">This file has <b>${jsonEntries.length}</b> income entries${fresh.length < jsonEntries.length ? `, ${jsonEntries.length - fresh.length} already in the app` : ''}.</p>
        <ul class="pay-list">${fresh.map((x) => `<li><span class="pay-main"><b>${eur(x.amount)}</b><small>${x.type === 'adsense' ? `AdSense earned ${esc(monthLabel(x.earnedMonth))}${x.estimated ? ' (estimate)' : ''}` : `${esc(x.payer || 'Sponsor')} · ${esc(fmtDate(x.receivedDate))}${x.fees ? ` · ${eur(x.fees)} fees` : ''}`}</small></span></li>`).join('')}</ul>`;
      return;
    }
    if (!found) { out.innerHTML = ''; return; }
    const biz = found.filter((f) => f.kind !== 'skip' || f.include);
    const other = found.filter((f) => f.kind === 'skip' && !f.include);
    const unpaid = store.data.invoices.filter((i) => i.status !== 'paid');
    const row = (f, i) => {
      const done = alreadyIn(f);
      return `<tr class="${done ? 'done' : ''}">
        <td>${esc(fmtDate(f.date))}</td>
        <td class="num"><b>${eur(f.amount)}</b>${f.fees ? `<small>−${eur(f.fees)} fees</small>` : ''}</td>
        <td><span class="imp-label">${esc(f.payer || f.label)}</span><small>${esc(f.info || f.reason)}</small></td>
        <td>${done ? '<span class="tag">Already imported</span>' : `<select data-i="${i}" data-f="kind" aria-label="Type">
            <option value="sponsor"${f.kind === 'sponsor' ? ' selected' : ''}>Sponsor</option>
            <option value="adsense"${f.kind === 'adsense' ? ' selected' : ''}>AdSense</option>
            <option value="skip"${f.kind === 'skip' ? ' selected' : ''}>Skip (personal)</option></select>`}</td>
        <td>${done || f.kind !== 'sponsor' ? '' : `<select data-i="${i}" data-f="invoice" aria-label="Pays invoice">
            <option value="">No invoice in the app</option>
            ${unpaid.map((inv) => `<option value="${esc(inv.id)}"${f.invoiceId === inv.id ? ' selected' : ''}>Pays ${esc(inv.number)} (${esc(inv.client?.name || '')})</option>`).join('')}</select>`}</td>
      </tr>`;
    };
    const todo = biz.filter((f) => !alreadyIn(f) && f.kind !== 'skip');
    out.innerHTML = `
      <p class="modal-text">${period ? `Statement from ${esc(fmtDate(period[0]))} to ${esc(fmtDate(period[1]))}. ` : ''}${biz.length ? `Found <b>${biz.length}</b> business payment${biz.length === 1 ? '' : 's'}${todo.length ? `, <b>${todo.length}</b> new` : ', all already in the app'}.` : 'No sponsor or AdSense payments found. If one is listed under the skipped credits, mark it as business income.'} Bank fees linked to each transfer are picked up too.</p>
      ${biz.length ? `<div class="imp-wrap"><table class="imp-table"><thead><tr><th>Date</th><th class="num">Amount</th><th>From</th><th>Type</th><th>Invoice</th></tr></thead><tbody>${biz.map((f) => row(f, found.indexOf(f))).join('')}</tbody></table></div>` : ''}
      ${other.length ? `<details class="imp-other"><summary>${other.length} other credit${other.length === 1 ? '' : 's'} skipped as personal (transfers, refunds, sales…)</summary>
        <table class="imp-table"><tbody>${other.map((f) => `<tr><td>${esc(fmtDate(f.date))}</td><td class="num">${eur(f.amount)}</td><td><span class="imp-label">${esc(f.label)}</span><small>${esc(f.info || f.reason)}</small></td><td><button type="button" class="link-btn" data-include="${found.indexOf(f)}">It’s business income</button></td></tr>`).join('')}</tbody></table></details>` : ''}`;
    el.querySelector('[data-role=go]').textContent = todo.length ? `Import ${todo.length} payment${todo.length === 1 ? '' : 's'}` : 'Nothing new to import';
  };
  const res = await modal({
    title: 'Import CSV',
    wide: true,
    body: `
      <p class="modal-text">Drop in either file. The app works out which one it is.</p>
      <ul class="imp-kinds">
        <li><b>YouTube revenue:</b> YouTube Studio → Analytics → Revenue → Advanced mode, set the period, group by month, then export as CSV.</li>
        <li><b>Bank statement:</b> the CSV export from your bank’s website. Sponsor payments and their transfer fees are picked out, and personal spending is ignored.</li>
      </ul>
      <label class="dropzone small" data-role="drop">
        <input type="file" accept=".csv,text/csv,.json,application/json" class="sr-only" data-role="file">
        ${icons.upload}<b>Choose a CSV file</b><span>or drop it here · nothing leaves your browser until you import</span>
      </label>
      <div data-role="result"></div>`,
    actions: [
      { label: 'Cancel', value: null, kind: 'ghost' },
      { label: 'Import', value: 'go', kind: 'primary', submit: true, validate: () => (!found && !jsonEntries && !yt ? 'Choose a file first.' : '') },
    ],
    onMount: (el) => {
      el.querySelector('.modal-foot .btn-primary').dataset.role = 'go';
      const handle = async (file) => {
        if (!file) return;
        try {
          const text = await file.text();
          if (/\.json$/i.test(file.name) || text.trim().startsWith('{')) {
            let j;
            try { j = JSON.parse(text); } catch { throw new Error('That JSON file is damaged and can’t be read.'); }
            if (!Array.isArray(j) && j.declarations && typeof j.declarations === 'object' && !j.revenue) {
              const n = Object.keys(j.declarations).length;
              store.update((d) => {
                const t = d.settings.tax;
                t.declarations = { ...(t.declarations || {}), ...j.declarations };
                t.declared = [...new Set([...t.declared, ...Object.keys(j.declarations)])];
                if (j.startMonth && !t.startMonth) t.startMonth = j.startMonth;
              });
              toast(`Recorded ${n} URSSAF declaration${n === 1 ? '' : 's'}`);
              el.closest('.modal-wrap').querySelector('[data-close]').click();
              return;
            }
            const list = Array.isArray(j) ? j : j.revenue;
            if (!Array.isArray(list)) throw new Error('This JSON has no revenue entries.');
            jsonEntries = list.filter((x) => x && typeof x === 'object').map(normalizeRevenue);
            found = null;
            yt = null;
          } else {
            yt = parseYouTubeCsv(text);
            if (yt) {
              if (yt.currency !== 'EUR') throw new Error(`This export is in ${yt.currency}. Switch YouTube Studio to show revenue in EUR and export again.`);
              found = null;
              jsonEntries = null;
              el.querySelector('.modal-error').hidden = true;
              el.querySelector('[data-role=drop]').classList.add('loaded');
              el.querySelector('[data-role=drop] b').textContent = file.name;
              render(el);
              return;
            }
            const parsed = parseBankCsv(text);
            period = parsed.period;
            found = detectIncome(parsed, store.data).map((f) => {
              const m = f.kind === 'sponsor' ? matchInvoice(f, store.data) : null;
              return { ...f, invoiceId: m?.invoice.id || '' };
            });
            jsonEntries = null;
          }
          el.querySelector('.modal-error').hidden = true;
          el.querySelector('[data-role=drop]').classList.add('loaded');
          el.querySelector('[data-role=drop] b').textContent = file.name;
          render(el);
        } catch (err) {
          const box = el.querySelector('.modal-error');
          box.textContent = err.message;
          box.hidden = false;
        }
      };
      const input = el.querySelector('[data-role=file]');
      input.addEventListener('change', () => handle(input.files[0]));
      const drop = el.querySelector('[data-role=drop]');
      ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.remove('over'); }));
      drop.addEventListener('drop', (ev) => handle(ev.dataTransfer.files[0]));
      el.addEventListener('change', (ev) => {
        const s = ev.target.closest('select[data-i]');
        if (!s) return;
        const f = found[Number(s.dataset.i)];
        if (s.dataset.f === 'kind') { f.kind = s.value; f.include = s.value !== 'skip'; } else f.invoiceId = s.value;
        render(el);
      });
      el.addEventListener('click', (ev) => {
        const inc = ev.target.closest('[data-include]');
        if (!inc) return;
        const f = found[Number(inc.dataset.include)];
        f.kind = 'sponsor';
        f.include = true;
        render(el);
      });
    },
  });
  if (res !== 'go') return;
  if (yt) {
    const plan = ytPlan().filter((p) => p.action === 'new' || p.action === 'update');
    const now = new Date().toISOString();
    store.update((d) => {
      for (const p of plan) {
        const ex = d.revenue.find((x) => x.type === 'adsense' && x.earnedMonth === p.month);
        if (ex) Object.assign(ex, { amount: p.amount, estimated: true, source: 'youtube', updatedAt: now });
        else d.revenue.push(normalizeRevenue({ type: 'adsense', earnedMonth: p.month, amount: p.amount, estimated: true, payer: 'YouTube AdSense', note: 'YouTube Studio estimate', source: 'youtube', updatedAt: now }));
      }
    });
    toast(plan.length ? `Imported ${plan.length} AdSense month${plan.length === 1 ? '' : 's'}` : 'Nothing new to import');
    return;
  }
  if (jsonEntries) {
    const fresh = jsonEntries.filter((x) => !store.data.revenue.some((r) => r.id === x.id || (x.type === 'adsense' && r.type === 'adsense' && r.earnedMonth === x.earnedMonth && (!r.estimated || x.estimated))) && !(x.bankRef && isImported(x.bankRef)) && !sameMoney(x));
    store.update((d) => {
      for (const x of fresh) {
        // a real AdSense payment replaces the estimate for that month
        if (x.type === 'adsense') d.revenue = d.revenue.filter((r) => !(r.type === 'adsense' && r.earnedMonth === x.earnedMonth));
        d.revenue.push(x);
      }
    });
    toast(`Imported ${fresh.length} income entr${fresh.length === 1 ? 'y' : 'ies'}`);
    return;
  }
  const todo = found.filter((f) => f.kind !== 'skip' && !alreadyIn(f));
  let invoicesPaid = 0, added = 0, replaced = 0;
  store.update((d) => {
    if (period) d.settings.tax.bankStatements = addStatementPeriod(d.settings.tax.bankStatements, period[0], period[1]);
    for (const f of todo) {
      if (f.kind === 'sponsor' && f.invoiceId) {
        const inv = d.invoices.find((i) => i.id === f.invoiceId);
        if (inv) {
          Object.assign(inv, { status: 'paid', paidDate: f.date, paidAmountEur: f.amount, paidFees: f.fees, bankRef: f.ref, updatedAt: new Date().toISOString() });
          invoicesPaid++;
          continue;
        }
      }
      if (f.kind === 'adsense') {
        const earned = addMonths(monthOf(f.date), -1);
        const est = d.revenue.find((x) => x.type === 'adsense' && x.earnedMonth === earned && !x.bankRef);
        if (est) {
          Object.assign(est, { amount: f.amount, receivedDate: f.date, estimated: false, bankRef: f.ref, source: 'bank', updatedAt: new Date().toISOString() });
          replaced++;
          continue;
        }
      }
      d.revenue.push(normalizeRevenue({
        id: uid('rev'), type: f.kind, receivedDate: f.date,
        earnedMonth: f.kind === 'adsense' ? addMonths(monthOf(f.date), -1) : monthOf(f.date),
        amount: f.amount, fees: f.fees, estimated: false, payer: f.payer || f.label, note: f.info, source: 'bank', bankRef: f.ref,
      }));
      added++;
    }
  });
  const parts = [];
  if (added) parts.push(`${added} payment${added === 1 ? '' : 's'} added`);
  if (invoicesPaid) parts.push(`${invoicesPaid} invoice${invoicesPaid === 1 ? '' : 's'} marked paid`);
  if (replaced) parts.push(`${replaced} AdSense estimate${replaced === 1 ? '' : 's'} replaced with the real amount`);
  toast(parts.join(' · ') || (period ? `No new payments. Statement ${fmtDate(period[0])} – ${fmtDate(period[1])} marked as checked.` : 'Nothing new to import'), { timeout: 7000 });
}

// ---------- AdSense sync ----------
const ORIGIN = () => location.origin;

async function adsenseSetup() {
  const t = store.data.settings.tax;
  const res = await modal({
    title: 'Connect AdSense',
    wide: true,
    body: `
      <p class="modal-text">The app reads your payments straight from Google, read-only. You need a free Google Cloud “client ID” once (about 10 minutes). It isn’t a password, so it’s fine to keep it in your data file.</p>
      <ol class="steps">
        <li>Go to <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud</a> and create a project (e.g. “Easily Distracted Invoices”). Use the Google account that owns your AdSense.</li>
        <li><b>APIs & Services → Library</b> → search <b>AdSense Management API</b> → <b>Enable</b>.</li>
        <li><b>Google Auth Platform</b> (or “OAuth consent screen”) → Get started → app name, your email → Audience: <b>External</b>. Leave it in <b>Testing</b> and add your own Gmail under <b>Test users</b>.</li>
        <li><b>Data access → Add scopes</b> → tick <code>…/auth/adsense.readonly</code> → Save.</li>
        <li><b>Clients → Create client</b> → type <b>Web application</b>. Under <b>Authorised JavaScript origins</b> add:
          <div class="row"><code>${esc(ORIGIN())}</code><button type="button" class="icon-btn" data-copy-origin title="Copy">${icons.copy}</button></div>
          ${location.hostname === 'localhost' ? '' : '<small class="field-hint">Add <code>http://localhost:8000</code> too if you run the app on your computer.</small>'}
        </li>
        <li>Create, then copy the <b>Client ID</b> (ends in <code>.apps.googleusercontent.com</code>) and paste it below.</li>
      </ol>
      ${field({ label: 'Google OAuth client ID', name: 'clientId', value: t.adsenseClientId || '', placeholder: '1234567890-abc….apps.googleusercontent.com', full: true })}
      <p class="fineprint">When you sign in, Google will say the app isn’t verified. That’s expected for a private app only you use: click <b>Continue</b>.</p>`,
    actions: [
      { label: 'Cancel', value: null },
      {
        label: 'Save', kind: 'primary', submit: true,
        validate: (el) => (/\.apps\.googleusercontent\.com$/.test(el.querySelector('[name=clientId]').value.trim()) ? '' : 'That doesn’t look like a client ID. It ends in .apps.googleusercontent.com'),
        value: (el) => el.querySelector('[name=clientId]').value.trim(),
      },
    ],
    onMount: (el) => {
      el.querySelector('[data-copy-origin]')?.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(ORIGIN()); toast('Copied'); } catch { /* ignore */ }
      });
    },
  });
  if (!res) return false;
  store.update((d) => { d.settings.tax.adsenseClientId = res; });
  return true;
}

async function adsenseDialog() {
  if (!store.data.settings.tax.adsenseClientId && !(await adsenseSetup())) return;
  let plan = null;
  let reopenSetup = false;
  const choose = new Set();
  const label = {
    new: 'New', replace: 'Replaces estimate', update: 'Updated', same: 'Already in', before: 'Before registration',
    differs: 'Different from yours', norate: 'No exchange rate',
  };
  const render = (el) => {
    const out = el.querySelector('[data-role=result]');
    const go = el.querySelector('[data-role=go]');
    if (!plan) { go.hidden = true; return; }
    const todo = plan.filter((p) => ['new', 'replace', 'update'].includes(p.action) || (p.action === 'differs' && choose.has(p.ref)));
    const start = store.data.settings.tax.startMonth;
    const shown = plan.filter((p) => !start || p.earned >= addMonths(start, -2)).slice().reverse();
    out.innerHTML = plan.length ? `
      <p class="modal-text">Google has <b>${plan.length}</b> payment${plan.length === 1 ? '' : 's'} on record. <b>${todo.length}</b> to save.</p>
      <div class="imp-wrap"><table class="imp-table"><thead><tr><th>Paid</th><th>For</th><th class="num">Amount</th><th>In the app</th></tr></thead><tbody>
        ${shown.map((p) => {
          const done = p.action === 'same' || p.action === 'before' || p.action === 'norate' || (p.action === 'differs' && !choose.has(p.ref));
          const money = p.eur == null ? esc(p.raw) : eur(p.eur);
          const sub = p.currency !== 'EUR' ? `<small>${esc(p.raw)}${p.rate ? ` at ${p.rate}` : ''}</small>` : '';
          const was = p.ex && ['replace', 'update', 'differs'].includes(p.action) ? `<small class="was">${p.action === 'replace' ? 'estimate' : 'yours'} ${eur(p.ex.amount)}</small>` : '';
          const pick = p.action === 'differs' ? `<label class="check"><input type="checkbox" data-ref="${esc(p.ref)}" ${choose.has(p.ref) ? 'checked' : ''}> Use Google’s</label>` : '';
          return `<tr class="${done ? 'done' : ''}"><td>${esc(fmtDate(p.date))}</td><td>${esc(monthLabel(p.earned))}</td><td class="num"><b>${money}</b>${sub}${was}</td><td>${esc(label[p.action])}${pick}</td></tr>`;
        }).join('')}
      </tbody></table></div>
      <p class="fineprint">Each payment counts for URSSAF in the month Google paid it. If it reached your bank in a later month, click the amount on the Revenue table and change the date.${plan.some((p) => p.currency !== 'EUR') ? ' Payments in other currencies use the ECB rate for the payment day.' : ''}</p>`
      : '<p class="modal-text">Google has no completed payments on this account yet.</p>';
    go.hidden = false;
    go.disabled = !todo.length;
    go.textContent = todo.length ? `Save ${todo.length} payment${todo.length === 1 ? '' : 's'}` : 'Nothing new';
  };
  const fetchAll = async (el) => {
    const status = el.querySelector('[data-role=status]');
    const btn = el.querySelector('[data-act=signin]');
    btn.disabled = true;
    status.textContent = 'Waiting for Google…';
    try {
      const tax = store.data.settings.tax;
      const tok = await getToken(tax.adsenseClientId);
      status.textContent = 'Reading your payments…';
      let account = tax.adsenseAccount;
      if (!account) {
        const accounts = await listAccounts(tok);
        if (!accounts.length) throw new Error('No AdSense account on that Google account. Sign in with the one that owns your AdSense.');
        account = accounts[0].name;
        store.update((d) => { d.settings.tax.adsenseAccount = account; });
      }
      const payments = mergeSameMonth(await toEuros(await listPayments(tok, account)));
      plan = planPayments(store.data, payments);
      status.textContent = `Account ${account.replace('accounts/', '')}`;
      btn.hidden = true;
      render(el);
    } catch (err) {
      status.textContent = '';
      btn.disabled = false;
      btn.textContent = 'Try again';
      el.querySelector('[data-role=result]').innerHTML = `<p class="warnbox small" role="alert">${esc(err.message || String(err))}</p>`;
    }
  };
  const last = store.data.settings.tax.adsenseLastSync;
  const res = await modal({
    title: 'Sync AdSense payments',
    wide: true,
    body: `
      <p class="modal-text">Reads what Google actually paid you (AdSense → Payments) and swaps out YouTube’s estimates. Read-only: nothing changes in AdSense.</p>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-act="signin">${icons.refresh}Sign in with Google</button><span class="muted" data-role="status">${last ? `Last synced ${esc(fmtDate(last.slice(0, 10)))}` : ''}</span></div>
      <div data-role="result"></div>
      <p class="fineprint"><button type="button" class="link-btn" data-act="setup">Change client ID</button></p>`,
    actions: [
      { label: 'Cancel', value: null },
      { label: 'Save', value: 'go', kind: 'primary', submit: true },
    ],
    onMount: (el, { close }) => {
      loadGis().catch(() => {}); // ready before the click, so the popup isn't blocked
      const go = el.querySelector('.modal-foot .btn-primary');
      go.dataset.role = 'go';
      render(el);
      el.querySelector('[data-act=signin]').addEventListener('click', () => fetchAll(el));
      el.querySelector('[data-act=setup]').addEventListener('click', () => { reopenSetup = true; close(null); });
      el.addEventListener('change', (ev) => {
        const cb = ev.target.closest('input[data-ref]');
        if (!cb) return;
        if (cb.checked) choose.add(cb.dataset.ref); else choose.delete(cb.dataset.ref);
        render(el);
      });
    },
  });
  if (reopenSetup) {
    if (await adsenseSetup()) {
      store.update((d) => { d.settings.tax.adsenseAccount = ''; });
      adsenseDialog();
    }
    return;
  }
  if (res !== 'go' || !plan) return;
  let counts;
  store.update((d) => {
    counts = applyPlan(d, plan, choose);
    d.settings.tax.adsenseLastSync = new Date().toISOString();
  });
  const parts = [];
  if (counts.added) parts.push(`${counts.added} added`);
  if (counts.replaced) parts.push(`${counts.replaced} estimate${counts.replaced === 1 ? '' : 's'} replaced`);
  if (counts.updated) parts.push(`${counts.updated} updated`);
  toast(parts.length ? `AdSense: ${parts.join(' · ')}` : 'AdSense is up to date', { timeout: 6000 });
}
