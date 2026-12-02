// flowTrend.js — 12/1 (Harrison): flow harness v1.8, T18 — trend following on individual stocks.
// Pure functions; read-only; places no trades. The pass line is in flowBacktest.js (PASS.T18), written 12/1 BEFORE any of
// this was computed or any of its data downloaded. Graded on the v1.6 standard (flowStd.js): alpha against SPY.
//
// The rule is Zarattini, Pagani & Wilcox (2025), "Does Trend Following Still Work on Stocks?" (SSRN 5084316): buy a stock
// at the open after it closes at an all-time high; sell at the open after it closes below a stop that trails 10 ATRs under
// the high and never moves down. Where APEX differs from the paper, and why:
//   universe   point-in-time S&P 500 members (sp500Members.json), not the Russell 3000 — it is the one free list that
//              names the companies that later disappeared, so the test is not run on survivors only;
//   history    Alpaca starts in 2016, so "all-time high" is the high since January 2016, with a one-year warm-up;
//   sizing     set once at entry, never re-weighted (the paper re-weights every day, and its own turnover control, which
//              turns a 2.5% a year net result at $100k into 13%, is not disclosed);
//   leverage   none (the paper allows 200%).
'use strict';
const FB = require('./flowBacktest');
const STD = require('./flowStd');
const MEMBERS = require('./sp500Members.json');

const CFG = {
  ATR_DAYS: 42, VOL_DAYS: 42, ADV_DAYS: 42,        // the paper's windows
  STOP_ATR: 10,                                      // stop = high x (1 - 10 x ATR / close)
  VOL_TARGET: 0.30, MIN_HOLDINGS: 200,               // weight = (30% / stock vol) / max(200, holdings)
  MAX_EXPOSURE: 1.0,                                 // APEX: no leverage
  MIN_PRICE: 10, MIN_ADV: 1e6,                       // the paper's liquidity filter
  MIN_HISTORY: 252, START: '2017-01-03',             // APEX: a year of the stock's own history before its high counts
  COST_BP: 5,                                        // per side, on the amount traded
  BREAK_UP: 3.0,                                     // a one-day move above +300% is a break in the data, not a return
  MIN_COVERAGE: 0.90, COVERED_DAYS: 0.95, FROM: '2016-01-04',
};
const nextDay = (d) => new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);

// ── data ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// One ticker at a time, so the raw bars of ~750 tickers never sit in memory together: builder(dates).add(sym, bars) keeps
// only the aligned open / close and the signal inputs; .finish() joins renamed tickers and returns the companies.
// bars: [{ date, o, h, l, c, v }] adjusted for splits and dividends · dates: sorted sessions (SPY's)
function builder(dates, members = MEMBERS) {
  const n = dates.length, idx = new Map(dates.map((d, i) => [d, i])), ents = [];
  const census = { requested: Object.keys(members.tickers).length, withData: 0, covered: 0, missing: [], thin: [], breaks: [], merged: [], through: members.through };
  const seenSym = new Set();
  function add(sym, bars) {
    const iv = members.tickers[sym]; if (!iv || seenSym.has(sym)) return false;
    seenSym.add(sym);
    const o = new Float64Array(n).fill(NaN), c = new Float64Array(n).fill(NaN);
    const stopCand = new Float32Array(n).fill(NaN), vol = new Float32Array(n).fill(NaN), adv = new Float32Array(n).fill(NaN), sigOk = new Uint8Array(n);
    const tr = [], rets = [], dv = []; let ath = 0, last = NaN, seen = 0, lastBar = -1, lastI = -1;
    for (const b of bars || []) {
      const i = idx.get(b.date); if (i == null || i <= lastI) continue;                    // unknown session, or out of order
      if (!(b.c > 0) || !(b.o > 0)) continue;
      if (last > 0 && b.c / last - 1 > CFG.BREAK_UP) { census.breaks.push(`${sym} ${b.date}`); break; }   // another company's prices under a reused ticker
      const h = b.h > 0 ? b.h : Math.max(b.o, b.c), l = b.l > 0 ? b.l : Math.min(b.o, b.c);
      o[i] = b.o; c[i] = b.c; seen++; lastBar = i; lastI = i;
      tr.push(last > 0 ? Math.max(h - l, Math.abs(h - last), Math.abs(l - last)) : h - l);
      if (last > 0) rets.push(b.c / last - 1);
      dv.push(b.c * (+b.v || 0));
      if (tr.length > CFG.ATR_DAYS) tr.shift(); if (rets.length > CFG.VOL_DAYS) rets.shift(); if (dv.length > CFG.ADV_DAYS) dv.shift();
      const atHigh = b.c >= ath; ath = Math.max(ath, b.c); last = b.c;
      if (tr.length === CFG.ATR_DAYS) stopCand[i] = ath * (1 - CFG.STOP_ATR * (tr.reduce((q, x) => q + x, 0) / CFG.ATR_DAYS) / b.c);
      if (rets.length === CFG.VOL_DAYS) vol[i] = FB.summ(rets).sd * Math.sqrt(252);
      if (dv.length === CFG.ADV_DAYS) adv[i] = dv.reduce((q, x) => q + x, 0) / CFG.ADV_DAYS;
      sigOk[i] = atHigh && seen >= CFG.MIN_HISTORY && b.c >= CFG.MIN_PRICE && adv[i] >= CFG.MIN_ADV && vol[i] > 0 && isFinite(stopCand[i]) ? 1 : 0;
    }
    const member = new Uint8Array(n); let mDays = 0, mBars = 0;
    for (let i = 0; i < n; i++) {
      const d = dates[i];
      if (iv.some(([a, b]) => d >= a && (b == null || d <= b))) { member[i] = 1; mDays++; if (c[i] > 0) mBars++; }
    }
    if (!seen) { census.missing.push(sym); return false; }
    census.withData++;
    if (mDays && mBars / mDays >= CFG.COVERED_DAYS) census.covered++; else if (mDays) census.thin.push(`${sym} ${mBars}/${mDays}`); else census.covered++;   // never a member inside the price window: nothing to cover
    ents.push({ sym, o, c, stopCand, vol, adv, sigOk, member, lastBar, bars: seen, ended: iv[iv.length - 1][1], started: iv[0][0] });
    return true;
  }
  function finish() {
    for (const sym of Object.keys(members.tickers)) if (!seenSym.has(sym)) census.missing.push(sym);
    // one company under two tickers (a rename shows in the list as one ticker leaving and another joining the next day):
    // if the two price series are the same on the days both have, they are one company — otherwise it could be held twice
    const drop = new Set();
    for (const a of ents) {
      if (!a.ended || drop.has(a.sym)) continue;
      for (const b of ents) {
        if (b === a || drop.has(b.sym) || b.started !== nextDay(a.ended)) continue;
        let both = 0, same = 0;
        for (let i = 0; i < n; i++) if (a.c[i] > 0 && b.c[i] > 0) { both++; if (Math.abs(a.c[i] / b.c[i] - 1) < 1e-4) same++; }
        if (both >= 60 && same / both >= 0.95) {
          const keep = a.bars >= b.bars ? a : b, gone = keep === a ? b : a;
          for (let i = 0; i < n; i++) if (gone.member[i]) keep.member[i] = 1;
          drop.add(gone.sym); census.merged.push(`${gone.sym}→${keep.sym}`);
          if (gone === a) break;
        }
      }
    }
    const out = ents.filter(e => !drop.has(e.sym)).sort((x, y) => (x.sym < y.sym ? -1 : 1));   // the result must not depend on the order the downloads arrived in
    for (const e of out) { const elig = new Uint8Array(n); for (let i = 0; i < n; i++) elig[i] = e.sigOk[i] && e.member[i] ? 1 : 0; e.elig = elig; delete e.sigOk; }
    census.entities = out.length;
    census.endedInSample = out.filter(e => e.lastBar < n - 6).length;       // price history stops before the end: acquired, delisted
    return { ents: out, census };
  }
  return { add, finish };
}
function buildEntities(barsBySym, dates, members = MEMBERS) {
  const B = builder(dates, members);
  for (const sym of Object.keys(members.tickers)) if (barsBySym && barsBySym[sym]) B.add(sym, barsBySym[sym]);
  return B.finish();
}

// ── the book ─────────────────────────────────────────────────────────────────────────────────────────────────────
// lag: sessions between the signal's close and the open it trades at (0 = the next open, as in the paper; 1 = a day late)
function simulate(ents, dates, rf, opts = {}) {
  const n = dates.length, lag = opts.lag || 0, cost = (opts.costBp != null ? opts.costBp : CFG.COST_BP) / 1e4;
  const start = dates.findIndex(d => d >= CFG.START); if (start < 2) return { rows: [], trades: [] };
  const held = new Map();                               // entity index -> { val, stop, lastC, inIdx, cost0, exitAt }
  const entryAt = new Map();                            // execution day -> [{ k, sig }]
  let cash = 1, E = 1; const rows = [], trades = [];
  const close = (k, p, i, proceeds, why) => { cash += proceeds; trades.push({ sym: ents[k].sym, in: dates[p.inIdx], out: dates[i], days: i - p.inIdx, ret: proceeds / p.cost0 - 1, why }); held.delete(k); };
  for (let i = start; i < n; i++) {
    const E0 = E;
    cash *= 1 + rf[i];
    // 1. exits at this open
    for (const [k, p] of [...held]) {
      const e = ents[k];
      if (e.lastBar < i) { close(k, p, i, p.val * (1 - cost), 'history ended'); continue; }          // acquired or delisted: out at the last price
      if (p.exitAt != null && i >= p.exitAt && e.o[i] > 0) close(k, p, i, p.val * (e.o[i] / p.lastC) * (1 - cost), 'stop');
    }
    // 2. entries at this open, most liquid first while there is room
    const todo = (entryAt.get(i) || []).filter(x => !held.has(x.k) && ents[x.k].o[i] > 0 && ents[x.k].c[i] > 0).sort((a, b) => ents[b.k].adv[b.sig] - ents[a.k].adv[a.sig]);
    entryAt.delete(i);
    for (const x of todo) {
      const e = ents[x.k], w = (CFG.VOL_TARGET / e.vol[x.sig]) / Math.max(CFG.MIN_HOLDINGS, held.size);
      let exposure = 0; for (const p of held.values()) exposure += p.val;
      if (!(w > 0) || exposure / E0 + w > CFG.MAX_EXPOSURE + 1e-9) continue;
      const val = w * E0; cash -= val * (1 + cost);
      held.set(x.k, { val, stop: e.stopCand[x.sig], lastC: e.o[i], inIdx: i, cost0: val * (1 + cost), exitAt: null });
    }
    // 3. mark to the close; move the stops; decide tomorrow's orders
    let inv = 0;
    for (const [k, p] of held) {
      const e = ents[k];
      if (e.c[i] > 0) {
        p.val *= e.c[i] / p.lastC; p.lastC = e.c[i];
        if (isFinite(e.stopCand[i])) p.stop = Math.max(p.stop, e.stopCand[i]);
        if (p.exitAt == null && e.c[i] < p.stop) p.exitAt = i + 1 + lag;
      }
      inv += p.val;
    }
    for (let k = 0; k < ents.length; k++) {
      if (!ents[k].elig[i] || held.has(k)) continue;
      const at = i + 1 + lag; if (at >= n) continue;
      const q = entryAt.get(at) || []; if (!q.some(x => x.k === k)) { q.push({ k, sig: i }); entryAt.set(at, q); }
    }
    E = cash + inv;
    rows.push({ date: dates[i], r: E / E0 - 1, exposure: inv / E, held: held.size });
  }
  return { rows, trades, open: [...held].map(([k, p]) => ({ sym: ents[k].sym, since: dates[p.inIdx], weight: p.val / E })).sort((a, b) => b.weight - a.weight) };
}

// the sessions every series is aligned to: days SPY and BIL both have, 2016-01-04 on
const sessionsOf = (daily) => Object.keys((daily && daily.SPY) || {}).filter(d => d >= CFG.FROM && daily.SPY[d] > 0 && daily.BIL && daily.BIL[d] > 0).sort();

// barsBySym: adjusted daily bars for every ticker in the membership file · daily: { SPY: { date: adjClose }, BIL: { ... } }
// opts.built = builder(sessionsOf(daily)).finish() when the caller fed the tickers in one at a time (the server does)
function t18(barsBySym, daily, opts = {}) {
  const has = (k) => daily && daily[k] && Object.keys(daily[k]).length > 300, mem = opts.members || MEMBERS;
  const out = { members: { source: mem.source, through: mem.through, tickers: Object.keys(mem.tickers).length }, cfg: CFG, trials: 1, trialsToDate: opts.trials || FB.TRIALS_TO_DATE, asOf: opts.asOf || null };
  if (!has('SPY') || !has('BIL')) return { ...out, note: `no daily history for ${['SPY', 'BIL'].filter(k => !has(k)).join(', ')}`, pass: false, grade: 'INCOMPLETE' };
  const dates = sessionsOf(daily), n = dates.length;
  const { ents, census } = opts.built || buildEntities(barsBySym || {}, dates, mem);
  out.census = census; out.coverage = census.requested ? census.covered / census.requested : 0;
  const stale = FB.staleOf(dates[n - 1], opts.asOf), current = stale != null && stale <= FB.MAX_STALE_DAYS;
  out.staleDays = stale;
  // the data check comes first: without the companies that left the index the result would be a survivors' result,
  // so nothing about performance is computed or shown
  if (out.coverage < CFG.MIN_COVERAGE)
    return { ...out, note: `price history covers ${census.covered} of ${census.requested} member tickers (${(out.coverage * 100).toFixed(0)}%; the line needs ${CFG.MIN_COVERAGE * 100}%) — no result is computed`, pass: false, grade: 'INCOMPLETE' };
  const rf = dates.map((d, i) => (i ? daily.BIL[d] / daily.BIL[dates[i - 1]] - 1 : 0)), spy = dates.map((d, i) => (i ? daily.SPY[d] / daily.SPY[dates[i - 1]] - 1 : 0));
  const at = new Map(dates.map((d, i) => [d, i]));
  const base = simulate(ents, dates, rf, { lag: 0 }), dbl = simulate(ents, dates, rf, { lag: 0, costBp: 2 * CFG.COST_BP }), late = simulate(ents, dates, rf, { lag: 1 });
  if (base.rows.length < 2 * FB.MIN_HALF_DAYS) return { ...out, note: `not enough days (${base.rows.length})`, pass: false, grade: 'INCOMPLETE' };
  const rows = base.rows.map((r, k) => { const i = at.get(r.date); return { date: r.date, r: r.r, x: r.r - rf[i], m: spy[i] - rf[i], x2: dbl.rows[k].r - rf[i], xd: late.rows[k].r - rf[i], exposure: r.exposure, held: r.held }; });
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: current });
  const lv = (f) => { const L = FB.levelsOf(rows, f, dates[at.get(rows[0].date) - 1]); return FB.seriesStats(L.dates, L.ser); };
  const tr = base.trades, wins = tr.filter(t => t.ret > 0), losses = tr.filter(t => t.ret <= 0), avg = (a, f) => (a.length ? a.reduce((s, t) => s + f(t), 0) / a.length : null);
  // how much of the profit a few trades carry: profit is weighted by the money in each trade, which sizing makes about equal
  const sorted = tr.map(t => t.ret).sort((a, b) => b - a), total = sorted.reduce((s, x) => s + x, 0), top = Math.max(1, Math.round(sorted.length * 0.07));
  const yr = {}; for (const r of rows) { const y = r.date.slice(0, 4), o = yr[y] || (yr[y] = { s: 1, b: 1 }); o.s *= 1 + r.r; o.b *= 1 + r.m + (r.r - r.x); }
  return { ...out, from: rows[0].date, to: rows[rows.length - 1].date, n: rows.length, score,
           stats: lv(r => r.r), spyStats: lv(r => r.m + (r.r - r.x)), statsLate: lv(r => r.xd + (r.r - r.x)), sharpeX: FB.sharpe(rows.map(r => r.x)), spySharpeX: FB.sharpe(rows.map(r => r.m)),
           perDay: FB.summ(rows.map(r => r.x * 1e4)), halves: FB.halves(rows, r => r.x * 1e4), conc: FB.concentration(rows, r => r.x),
           byYear: Object.fromEntries(Object.entries(yr).map(([y, o]) => [y, { rule: o.s - 1, spy: o.b - 1 }])),
           avgExposure: avg(rows, r => r.exposure), avgHeld: avg(rows, r => r.held), maxHeld: Math.max(...rows.map(r => r.held)),
           trades: { n: tr.length, perYear: tr.length / (rows.length / 252), winRate: tr.length ? wins.length / tr.length : null, avgWin: avg(wins, t => t.ret), avgLoss: avg(losses, t => t.ret),
                     avgDays: avg(tr, t => t.days), avgWinDays: avg(wins, t => t.days), historyEnded: tr.filter(t => t.why === 'history ended').length,
                     topShare: total > 0 ? sorted.slice(0, top).reduce((s, x) => s + x, 0) / total : null, topN: top },
           open: { n: base.open.length, top: base.open.slice(0, 10) },
           pass: score.pass, grade: score.grade };
}

function t18Report(res, sources = {}) {
  const L = [], f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  const p = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%');
  const fs = (s) => (s && s.n ? `${f2(s.mean)} bp (t ${f2(s.t)}, n ${s.n})` : 'n/a');
  L.push('APEX FLOW HARNESS v1.8 — T18: trend following on individual stocks (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca daily bars (adjusted), S&P 500 membership history'}`);
  L.push(`New trials reported: 1 (pass or fail); ${res.trialsToDate || FB.TRIALS_TO_DATE} trials behind the harness to date. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push('════════ T18 Buy at an all-time high, trail a stop 10 ATRs under it — S&P 500 members, 2017 on (Zarattini, Pagani & Wilcox 2025) ════════');
  const c = res.census;
  if (c) {
    L.push(`Data check: ${c.requested} tickers were in the index at some point since ${CFG.FROM} (list to ${c.through}); price history for ${c.withData}, covering the membership of ${c.covered} (${(res.coverage * 100).toFixed(0)}%; the line needs ${CFG.MIN_COVERAGE * 100}%).`);
    L.push(`   ${c.entities} companies after joining ${c.merged.length} renamed ticker(s)${c.merged.length ? ` (${c.merged.slice(0, 8).join(', ')}${c.merged.length > 8 ? ', …' : ''})` : ''}; ${c.endedInSample} have a price history that stops before the end (acquired or delisted — these are the ones a survivors-only test would miss).`);
    if (c.missing.length) L.push(`   no prices at all: ${c.missing.slice(0, 30).join(', ')}${c.missing.length > 30 ? ` and ${c.missing.length - 30} more` : ''}`);
    if (c.thin.length) L.push(`   prices for only part of the membership (bars / member days): ${c.thin.slice(0, 20).join(', ')}${c.thin.length > 20 ? ` and ${c.thin.length - 20} more` : ''}`);
    if (c.breaks.length) L.push(`   cut at a one-day move above +${CFG.BREAK_UP * 100}% (a reused ticker): ${c.breaks.slice(0, 12).join(', ')}`);
  }
  if (res.note) L.push(`INCOMPLETE — ${res.note}`);
  else {
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days${res.staleDays > FB.MAX_STALE_DAYS ? ` — ⚠ data ends ${res.staleDays} days before the run date` : ''})`);
    L.push(...STD.stdLines(res.score, { h1: '2017-20' }));
    const line = (nm, s, sh) => `   ${nm.padEnd(16)} CAGR ${p(s.cagr)} · vol ${p(s.vol)} · Sharpe over T-bills ${f2(sh)} · worst drawdown ${p(s.maxDD)} (${s.maxDDAt})`;
    L.push(line('rule, net', res.stats, res.sharpeX)); L.push(line('SPY buy-and-hold', res.spyStats, res.spySharpeX));
    L.push(`   one day late     CAGR ${p(res.statsLate.cagr)} · worst drawdown ${p(res.statsLate.maxDD)}`);
    L.push(`   per day over T-bills: ${fs(res.perDay)} · halves: 2017-20 ${fs(res.halves.h1)} | 2021-on ${fs(res.halves.h2)}`);
    L.push(`   invested ${p(res.avgExposure, 0).replace('+', '')} of equity on average, in ${Math.round(res.avgHeld)} stocks (at most ${res.maxHeld}); never more than 100%`);
    const t = res.trades;
    L.push(`   ${t.n} closed trades (${t.perYear.toFixed(0)} a year) · ${(t.winRate * 100).toFixed(0)}% made money · average winner ${p(t.avgWin)} held ${Math.round(t.avgWinDays)} sessions · average loser ${p(t.avgLoss)} · average hold ${Math.round(t.avgDays)} sessions`);
    L.push(`   the best ${t.topN} trades (7%) carry ${t.topShare == null ? 'n/a' : (t.topShare * 100).toFixed(0) + '%'} of the summed trade returns · ${t.historyEnded} trade(s) ended because the stock's price history ended`);
    L.push(`   stress (rule / SPY)  Covid 2020: ${p(res.stats.stress.covid2020)} / ${p(res.spyStats.stress.covid2020)} · 2022 bear: ${p(res.stats.stress.bear2022)} / ${p(res.spyStats.stress.bear2022)}`);
    L.push(`   by year (rule / SPY): ${Object.entries(res.byYear).map(([y, o]) => `${y} ${p(o.rule, 0)}/${p(o.spy, 0)}`).join('  ')}`);
    L.push(`   concentration (diagnostic): ${!res.conc || res.conc.topYear == null ? 'n/a (total not positive)' : `largest year ${res.conc.topYear} = ${(res.conc.topShare * 100).toFixed(0)}% of total${res.conc.tooConcentrated ? ' → TOO CONCENTRATED (> 50%)' : ''}`}`);
    L.push(`   held at the end: ${res.open.n} stocks; largest: ${res.open.top.map(o => `${o.sym} ${(o.weight * 100).toFixed(1)}%`).join(', ')}`);
    L.push('   for comparison, the paper\'s own Russell 3000 version before costs (its Table 1): 2017 +27.7%, 2018 -9.1%, 2019 +31.7%, 2020 -0.1%, 2021 +22.8%, 2022 -17.0%, 2023 +8.1%');
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/1, before any of this data was downloaded)');
  L.push(`  STD: ${FB.PASS.STD}`);
  L.push(`  T18: ${FB.PASS.T18}`);
  L.push('');
  L.push('Limits: S&P 500 members only (about 500 large companies at a time), where the paper uses about 3,000 and reports that');
  L.push('a small share of trades — often in smaller companies — carries the profit. "All-time high" here means the high since');
  L.push('January 2016. A stock that is acquired or delisted is sold at its last price; one that collapses overnight is sold at');
  L.push('the next open, whatever that is. The membership list ends ' + MEMBERS.through + '; the last list is used after that.');
  return L.join('\n');
}

module.exports = { CFG, MEMBERS, builder, buildEntities, sessionsOf, simulate, t18, t18Report };
