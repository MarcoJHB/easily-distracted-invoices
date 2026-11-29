// AdSense payments straight from Google (AdSense Management API v2), read-only.
// Uses the app's Google sign-in (google.js). No DOM in here.

import { round2, parseNumber, uid } from './util.js';
import { addMonths, monthOf, normalizeRevenue } from './revenue.js';
import { getRate } from './rates.js';
import { dropToken } from './google.js';

const API = 'https://adsense.googleapis.com/v2';

async function api(path, accessToken) {
  let res;
  try {
    res = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new Error('Couldn’t reach the AdSense API. Check your connection.');
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json())?.error?.message || ''; } catch { /* ignore */ }
    if (res.status === 401) dropToken();
    if (res.status === 403 && /has not been used|disabled/i.test(msg)) throw new Error('The AdSense Management API isn’t switched on in your Google Cloud project. Enable it (APIs & Services → Library → “AdSense Management API”) and try again.');
    if (res.status === 403) throw new Error(`Google refused access to AdSense: ${msg || 'check you signed in with the Google account that owns your AdSense'}.`);
    throw new Error(`AdSense API error ${res.status}${msg ? `: ${msg}` : ''}`);
  }
  return res.json();
}

// [{ name: "accounts/pub-123", displayName }]
export async function listAccounts(accessToken) {
  const j = await api('accounts', accessToken);
  return (j.accounts || []).map((a) => ({ name: a.name, displayName: a.displayName || a.name.replace('accounts/', '') }));
}

const SYMBOLS = [['€', 'EUR'], ['US$', 'USD'], ['$', 'USD'], ['£', 'GBP'], ['¥', 'JPY'], ['CHF', 'CHF'], ['R', 'ZAR']];

// "€1,234.56" / "1 234,56 €" / "$1,234.57" / "R 12 345,67" / "¥1,235 JPY" -> { amount, currency }
export function parseAmount(text) {
  const s = String(text || '').trim();
  const code = /\b([A-Z]{3})\b/.exec(s)?.[1];
  let currency = code || '';
  if (!currency) for (const [sym, c] of SYMBOLS) if (s.includes(sym)) { currency = c; break; }
  const amount = round2(parseNumber(s));
  return { amount, currency: currency || 'EUR' };
}

// Paid payments only (the "unpaid" balance has no date), oldest first.
// [{ ref, date: "2026-10-21", amount, currency, raw }]
export async function listPayments(accessToken, account) {
  const j = await api(`${account}/payments`, accessToken);
  return (j.payments || [])
    .filter((p) => p.date && p.date.year && !/\/unpaid$/.test(p.name || ''))
    .map((p) => {
      const date = `${p.date.year}-${String(p.date.month).padStart(2, '0')}-${String(p.date.day).padStart(2, '0')}`;
      const { amount, currency } = parseAmount(p.amount);
      return { ref: `adsense-${date}`, date, amount, currency, raw: p.amount };
    })
    .filter((p) => p.amount > 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Adds the euro amount (ECB rate on the payment day when Google paid in another currency).
export async function toEuros(payments) {
  const out = [];
  for (const p of payments) {
    if (p.currency === 'EUR') { out.push({ ...p, eur: p.amount, rate: 1, rateDate: '' }); continue; }
    try {
      const r = await getRate(p.currency, 'EUR', p.date);
      out.push({ ...p, eur: round2(p.amount * r.rate), rate: r.rate, rateDate: r.date });
    } catch {
      out.push({ ...p, eur: null, rate: null, rateDate: '' });
    }
  }
  return out;
}

// Two payments in the same calendar month (rare: a held payment released alongside the
// usual one) are one month of AdSense income, so they're added together.
export function mergeSameMonth(payments) {
  const byMonth = new Map();
  for (const p of payments) {
    const m = monthOf(p.date);
    const cur = byMonth.get(m);
    if (!cur) { byMonth.set(m, { ...p }); continue; }
    const sameCur = cur.currency === p.currency;
    Object.assign(cur, {
      date: p.date > cur.date ? p.date : cur.date,
      ref: `adsense-${m}`,
      amount: sameCur ? round2(cur.amount + p.amount) : cur.amount,
      eur: cur.eur == null || p.eur == null ? null : round2(cur.eur + p.eur),
      raw: `${cur.raw} + ${p.raw}`,
      rate: sameCur ? cur.rate : null,
    });
  }
  return [...byMonth.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// What each payment would do to the ledger. Google pays a month's earnings around the
// 21st of the next month, so a payment on 2026-10-21 is for September 2026.
// action: new | replace (an estimate) | update (an earlier sync, amount changed) | same | differs (you
// entered it another way and the figure doesn't match) | before (paid before you registered) | norate
export function planPayments(data, payments) {
  const start = data.settings.tax.startMonth || '';
  return payments.map((p) => {
    const earned = addMonths(monthOf(p.date), -1);
    const ex = (data.revenue || []).find((x) => x.type === 'adsense' && x.earnedMonth === earned) || null;
    const before = !!start && monthOf(p.date) < start;
    let action;
    if (before) action = 'before';
    else if (p.eur == null) action = 'norate';
    else if (!ex) action = 'new';
    else if (ex.estimated) action = 'replace';
    else if (Math.abs(ex.amount - p.eur) < 0.01) action = 'same';
    else if (ex.source === 'adsense-api') action = 'update';
    else action = 'differs';
    return { ...p, earned, ex, action, before };
  });
}

// Applies a plan to a ledger draft (inside store.update). `useGoogle` is the set of refs
// where you chose Google's figure over the one already in the app.
export function applyPlan(d, plan, useGoogle = new Set()) {
  const now = new Date().toISOString();
  let added = 0, replaced = 0, updated = 0;
  for (const p of plan) {
    const go = p.action === 'new' || p.action === 'replace' || p.action === 'update' || (p.action === 'differs' && useGoogle.has(p.ref));
    if (!go) continue;
    const note = p.currency === 'EUR' ? 'AdSense payment (synced from Google)'
      : `AdSense payment of ${p.raw}${p.rate ? ` at ${p.rate} (ECB ${p.rateDate || p.date})` : ' at ECB rates'}, synced from Google`;
    const fields = { amount: p.eur, receivedDate: p.date, estimated: false, source: 'adsense-api', bankRef: p.ref, payer: 'YouTube AdSense', note, updatedAt: now };
    const ex = d.revenue.find((x) => x.type === 'adsense' && x.earnedMonth === p.earned);
    if (ex) {
      // keep the day it reached the bank if you already recorded that
      if (!ex.estimated && ex.receivedDate && ex.source !== 'adsense-api') fields.receivedDate = ex.receivedDate;
      if (p.action === 'replace') replaced++; else updated++;
      Object.assign(ex, fields);
    } else {
      d.revenue.push(normalizeRevenue({ id: uid('rev'), type: 'adsense', earnedMonth: p.earned, fees: 0, ...fields }));
      added++;
    }
  }
  return { added, replaced, updated };
}
