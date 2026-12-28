// flowChase.js — 12/16 (Harrison: "obviously we need to work on entry logic"; "yes build"): flow harness v1.9, T19 —
// after a stock has already run from the open, does following it pay over the next hour, or does it come back?
// Pure functions; read-only; places no trades. The pass line is in flowBacktest.js (PASS.T19), written 12/16 BEFORE any of
// this was computed or any of its data downloaded. Graded on the v1.6 standard (flowStd.js): alpha against SPY.
//
// Why this test. Over 12/14-12/16 the agent sleeve opened 36 share positions; the 21 opened after the symbol had already
// moved 30 bp or more its way lost 30 bp on average, the other 15 made 12 (difference t -2.7; three days, a split found
// after the fact). 14 of its 18 single-stock entries were of the late kind. Thirty-six trades cannot settle whether "do
// not chase" is a rule; ten years of bars for the same symbols can say what the tape itself does after such a move.
//
// The measure of "has run" is the one the live QQQ rule uses (Zarattini, Aziz & Barbon 2024): a symbol's move from the
// open at a time of day, against its own average absolute move by that time over the last 14 sessions. At or beyond
// that average = outside its noise band = "extended".
'use strict';
const FB = require('./flowBacktest');
const STD = require('./flowStd');

const CFG = {
  STOCKS: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'AMD', 'JPM', 'XOM', 'LLY'],   // the agent's twelve
  FUNDS: ['SPY', 'QQQ', 'IWM', 'DIA', 'TLT', 'GLD'],     // its six funds; QQQ stands in for QQQM (same index, history from 2016)
  TF: 15,                                                // minute bars
  CHECKS: [600, 630, 660, 690, 720, 750, 780, 810, 840, 870],   // 10:00 ... 14:30 ET, every half hour
  HOLD: 60,                                              // minutes held
  NOISE_DAYS: 14,                                        // sessions in the average absolute move by that time of day
  K: 1.0,                                                // extended = |move from the open| >= K x that average
  COST_BP: 1,                                            // per side
  MIN_DAYS: 2000, MAX_GAP: 0.25, MIN_BARS: 24,           // a symbol's history; an open more than 25% from the prior close is a data break; a full session has 26 bars
  BUCKETS: [0, 0.5, 1, 1.5, 2],                          // the table: move as a multiple of the average, lower edges
  REV_T: -3.0,                                           // the reversal reading (see the pass line)
  // 12/27: the pass line says "full sessions only", and the bar-count rule below did not deliver it for a busy symbol: on an
  // early close its after-hours prints fill the afternoon's bars, so the day looked whole. The run of 12/27 kept every half
  // day of SPY's (2,761 days where T20's re-run has 2,738) and most of the others'. The rule that works is T20's: a day with
  // under 20% of its volume from 1:15 pm. REV: as flowDayType.CFG.REV.
  HALF_DAY_VOL: 0.20, HALF_DAY_FROM: 795, REV: 2,
};
const ALL = () => CFG.STOCKS.concat(CFG.FUNDS);
const bucketOf = (x) => { let k = 0; for (let i = 0; i < CFG.BUCKETS.length; i++) if (x >= CFG.BUCKETS[i]) k = i; return k; };
const bucketName = (i) => (i === CFG.BUCKETS.length - 1 ? `${CFG.BUCKETS[i]}x or more` : `${CFG.BUCKETS[i]}x to ${CFG.BUCKETS[i + 1]}x`);

// one symbol's 15-minute bars (Alpaca: { t, o, h, l, c, v }, regular hours, split-adjusted) -> one compact row a day, so the
// bars can be dropped before the next download:
//   { date, n: 0|1, T, dir, mult, ret, late, b: [[sum, count] x buckets] }
//   n     1 when the day had a trade: at the first check where the symbol was extended, follow the move for HOLD minutes
//   ret   that trade before costs, as a fraction; late = the same trade entered and left one bar (15 minutes) later
//   b     for the table: at EVERY check of the day, the next HOLD minutes in the direction of the move so far, by bucket
// opt.k: the multiple at which the day's one trade is taken (default CFG.K = 1.0, T19's; T22 passes 2.0). The buckets of the
// table are the same whatever k is.
function rowsOf(bars, opt = {}) {
  const map = new Map(), K = opt.k > 0 ? opt.k : CFG.K;
  for (const b of bars || []) {
    const q = FB.etParts(b.t); if (q.m < 570 || q.m >= 960 || !(+b.c > 0) || !(+b.o > 0)) continue;
    if (!map.has(q.day)) map.set(q.day, new Map());
    map.get(q.day).set(q.m, { o: +b.o, c: +b.c, v: +b.v || 0 });
  }
  const dates = [...map.keys()].sort(), hist = CFG.CHECKS.map(() => []), rows = [], gaps = [];
  let prevClose = null, days = 0, halfDays = 0;
  for (const date of dates) {
    const d = map.get(date), first = d.get(570), ms = [...d.keys()], lastM = Math.max(...ms);
    if (!first || d.size < CFG.MIN_BARS || lastM < 960 - CFG.TF) {                         // a short or gappy day: not a full session
      if (first && lastM === 780 - CFG.TF && d.size >= 13) { halfDays++; prevClose = d.get(lastM).c; }   // a clean 1:00 pm close: its close is the next day's prior close
      continue;
    }
    // 12/27: an early close whose afternoon is filled by after-hours prints (see CFG.HALF_DAY_VOL). Bars without volume
    // (older callers) are judged by the bar count alone, as before.
    const volAll = ms.reduce((x, m) => x + d.get(m).v, 0), volLate = ms.filter(m => m >= CFG.HALF_DAY_FROM).reduce((x, m) => x + d.get(m).v, 0);
    if (volAll > 0 && volLate / volAll < CFG.HALF_DAY_VOL) {
      halfDays++; const lastReg = Math.max(...ms.filter(m => m < 780)); if (isFinite(lastReg)) prevClose = d.get(lastReg).c;   // the 1:00 pm close, not an after-hours print
      continue;
    }
    const open = first.o, close = d.get(lastM).c;
    if (prevClose > 0 && Math.abs(open / prevClose - 1) > CFG.MAX_GAP) { gaps.push(date); prevClose = close; continue; }   // an unadjusted split
    prevClose = close; days++;
    const at = (m) => { const b = d.get(m - CFG.TF); return b ? b.c : null; };              // the close of the bar that ENDS at minute m
    const row = { date, n: 0, T: null, dir: 0, mult: null, ret: 0, late: 0, b: CFG.BUCKETS.map(() => [0, 0]) };
    const moves = CFG.CHECKS.map(T => { const p = at(T); return p > 0 ? p / open - 1 : null; });
    CFG.CHECKS.forEach((T, i) => {
      const mv = moves[i], h = hist[i];
      if (mv == null || h.length < CFG.NOISE_DAYS) return;
      const noise = h.reduce((a, x) => a + x, 0) / h.length;
      if (!(noise > 0) || mv === 0) return;
      const mult = Math.abs(mv) / noise, dir = mv > 0 ? 1 : -1, p0 = at(T), p1 = at(T + CFG.HOLD);
      if (p0 > 0 && p1 > 0) { const cell = row.b[bucketOf(mult)]; cell[0] += dir * (p1 / p0 - 1); cell[1]++; }
      if (!row.n && mult >= K && p0 > 0 && p1 > 0) {
        const l0 = at(T + CFG.TF), l1 = at(T + CFG.TF + CFG.HOLD);
        Object.assign(row, { n: 1, T, dir, mult: +mult.toFixed(2), ret: dir * (p1 / p0 - 1), late: l0 > 0 && l1 > 0 ? dir * (l1 / l0 - 1) : 0 });
      }
    });
    CFG.CHECKS.forEach((T, i) => { if (moves[i] != null) { hist[i].push(Math.abs(moves[i])); if (hist[i].length > CFG.NOISE_DAYS) hist[i].shift(); } });   // today joins the average only after it is used
    rows.push(row);
  }
  return { days, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, gaps, halfDays, rows };
}

const staleOf = (to, asOf) => (to && asOf ? Math.round((Date.parse(asOf + 'T12:00:00Z') - Date.parse(to + 'T12:00:00Z')) / 864e5) : null);

// bySym: { AAPL: rowsOf(...), ... } · daily: { SPY: { date: adjClose }, BIL: { date: adjClose } }
function t19(bySym, daily, opts = {}) {
  const need = ALL(), miss = need.filter(k => !(bySym && bySym[k] && bySym[k].rows && bySym[k].rows.length));
  const has = (k) => daily && daily[k] && Object.keys(daily[k]).length > 300;
  if (miss.length || !has('SPY') || !has('BIL'))
    return { note: `no data for ${miss.concat(['SPY', 'BIL'].filter(k => !has(k)).map(k => k + ' (daily)')).join(', ')}`, pass: false, grade: 'INCOMPLETE', stocks: CFG.STOCKS, funds: CFG.FUNDS };
  const ds = Object.keys(daily.SPY).filter(d => daily.SPY[d] > 0 && daily.BIL[d] > 0).sort(), mOf = {};
  for (let i = 1; i < ds.length; i++) mOf[ds[i]] = daily.SPY[ds[i]] / daily.SPY[ds[i - 1]] - 1 - (daily.BIL[ds[i]] / daily.BIL[ds[i - 1]] - 1);
  const c = 2 * CFG.COST_BP / 1e4;
  // an equal-weight portfolio: each day, the sum of the list's trade results divided by the number of symbols in the list
  const port = (list) => {
    const acc = {};
    for (const k of list) for (const r of bySym[k].rows) {
      if (mOf[r.date] == null) continue;
      const a = acc[r.date] || (acc[r.date] = { date: r.date, x: 0, x2: 0, xd: 0, g: 0, n: 0, m: mOf[r.date] });
      if (!r.n) continue;
      a.g += r.ret / list.length; a.x += (r.ret - c) / list.length; a.x2 += (r.ret - 2 * c) / list.length; a.xd += (r.late - c) / list.length; a.n++;
    }
    return Object.values(acc).sort((a, b) => (a.date < b.date ? -1 : 1));
  };
  const each = {}; let dataOk = true;
  for (const k of need) {
    const t = bySym[k], tr = t.rows.filter(r => r.n && mOf[r.date] != null), stale = staleOf(t.to, opts.asOf);
    const ok = t.days >= CFG.MIN_DAYS && stale != null && stale <= FB.MAX_STALE_DAYS;
    if (!ok && CFG.STOCKS.includes(k)) dataOk = false;
    each[k] = { days: t.days, from: t.from, to: t.to, staleDays: stale, ok, gaps: (t.gaps || []).length, halfDays: t.halfDays || 0, trades: tr.length, perTrade: FB.summ(tr.map(r => r.ret * 1e4)),
                up: FB.summ(tr.filter(r => r.dir > 0).map(r => r.ret * 1e4)), down: FB.summ(tr.filter(r => r.dir < 0).map(r => r.ret * 1e4)) };
  }
  const rows = port(CFG.STOCKS), fund = port(CFG.FUNDS), spyStale = staleOf(ds[ds.length - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: dataOk && spyStale != null && spyStale <= FB.MAX_STALE_DAYS });
  // the reversal reading, fixed in the pass line: the same trades BEFORE costs, as a daily portfolio series
  const gross = FB.summ(rows.map(r => r.g * 1e4)), gH = FB.halves(rows, r => r.g * 1e4);
  const reversal = score.grade !== 'INCOMPLETE' && gross.mean < 0 && gross.t != null && gross.t <= CFG.REV_T && gH.h1.mean < 0 && gH.h2.mean < 0;
  // the table: per day, the average over a group's symbols of "the next hour in the direction of the move so far", by bucket
  const table = (list) => CFG.BUCKETS.map((_, bi) => {
    const byDate = {};
    for (const k of list) for (const r of bySym[k].rows) { const cell = r.b && r.b[bi]; if (cell && cell[1]) { const a = byDate[r.date] || (byDate[r.date] = [0, 0]); a[0] += cell[0]; a[1] += cell[1]; } }
    const dates = Object.keys(byDate).sort(), per = dates.map(d => byDate[d][0] / byDate[d][1] * 1e4);
    return { bucket: bucketName(bi), obs: dates.reduce((a, d) => a + byDate[d][1], 0), ...FB.summ(per), h1: FB.summ(per.filter((_, i) => dates[i] < STD.SPLIT)), h2: FB.summ(per.filter((_, i) => dates[i] >= STD.SPLIT)) };
  });
  const tr = (list, f) => FB.summ(list.flatMap(k => bySym[k].rows.filter(r => r.n && mOf[r.date] != null && (!f || f(r))).map(r => r.ret * 1e4)));
  const when = (lo, hi) => (r) => r.T >= lo && r.T <= hi;
  return { stocks: CFG.STOCKS, funds: CFG.FUNDS, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, n: rows.length, score, each, reversal,
           gross, grossHalves: gH, perDay: FB.summ(rows.map(r => r.x * 1e4)), byYear: FB.byYear(rows, r => r.x * 1e4), tradesPerDay: rows.length ? rows.reduce((a, r) => a + r.n, 0) / rows.length : 0,
           perTrade: { all: tr(CFG.STOCKS), up: tr(CFG.STOCKS, r => r.dir > 0), down: tr(CFG.STOCKS, r => r.dir < 0), morning: tr(CFG.STOCKS, when(600, 630)), midday: tr(CFG.STOCKS, when(660, 750)), afternoon: tr(CFG.STOCKS, when(780, 870)) },
           fundPort: { alpha: STD.alphaStats(fund.map(r => r.x), fund.map(r => r.m)), perDay: FB.summ(fund.map(r => r.x * 1e4)), gross: FB.summ(fund.map(r => r.g * 1e4)), perTrade: tr(CFG.FUNDS) },
           table: { stocks: table(CFG.STOCKS), funds: table(CFG.FUNDS) },
           trials: 1, trialsToDate: opts.trials || FB.TRIALS_TO_DATE, asOf: opts.asOf || null, rev: CFG.REV, pass: score.pass, grade: score.grade };
}

// what the test says in one line, for the dashboard and for the agent
function verdict(res) {
  if (!res || res.note || res.grade === 'INCOMPLETE') return 'not run or incomplete: no reading';
  if (res.pass) return 'following a stock that is already extended paid over the next hour, after costs (PASS)';
  if (res.reversal) return 'following a stock that is already extended LOST over the next hour even before costs: an extended stock tended to come back';
  return 'no evidence either way: following an extended stock neither paid nor clearly lost';
}

// the compact copy the agent sleeve is shown each morning. A base rate from 2016 on, not a rule and not a backtest of the agent.
function agentTable(res) {
  if (!res || res.note || !res.table) return null;
  const row = (g, t) => [g, t.bucket, t.n, t.mean == null ? null : +t.mean.toFixed(1), t.t == null ? null : +t.t.toFixed(1)];
  return { as_of: res.asOf || res.to, history: `${res.from} to ${res.to}, 15-minute bars`, test_result: verdict(res),
           measure: `move from the open at a half-hour check (10:00-14:30), as a multiple of the symbol's own average absolute move by that time of day over ${CFG.NOISE_DAYS} sessions`,
           columns: ['group', 'move_so_far_vs_its_average', 'days', `next_${CFG.HOLD}min_in_the_direction_of_the_move_bp`, 't'],
           rows: res.table.stocks.map(t => row('your 12 stocks', t)).concat(res.table.funds.map(t => row('your 6 funds', t))),
           read_it_as: 'above 0 = the move tended to go on for the next hour, below 0 = it tended to come back; |t| under 2 = indistinguishable from nothing. Before costs. A base rate for the tape, not a rule and not a test of your trades.' };
}

function t19Report(res, sources = {}) {
  const L = [], f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  const fs = (s) => (s && s.n ? `${f2(s.mean)} bp (t ${f2(s.t)}, hit ${(s.hit * 100).toFixed(0)}%, n ${s.n})` : 'n/a');
  const p = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%');
  L.push('APEX FLOW HARNESS v1.9 — T19: after a stock has run from the open, follow it or not? (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 15-minute bars (split-adjusted), Alpaca daily SPY and BIL'}`);
  L.push(`New trials reported: 1 (pass or fail); ${res.trialsToDate || FB.TRIALS_TO_DATE} trials behind the harness to date. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push(`════════ T19 Follow an extended move for ${CFG.HOLD} minutes — ${CFG.STOCKS.join(', ')} as one equal-weight portfolio ════════`);
  if (res.note) L.push(`   not run — ${res.note}`);
  else {
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days)`);
    L.push(`   reading: ${verdict(res)}`);
    L.push(...STD.stdLines(res.score, { period: '15-minute bar' }));
    L.push(`   per day, net of ${2 * CFG.COST_BP} bp a round trip: ${fs(res.perDay)} · ${res.tradesPerDay.toFixed(1)} trades a day across the twelve`);
    L.push(`   BEFORE costs, per day: ${fs(res.gross)} · halves: 2016-20 ${fs(res.grossHalves.h1)} | 2021-on ${fs(res.grossHalves.h2)}`);
    L.push(`   the reversal reading (before-cost mean below 0 with t <= ${CFG.REV_T.toFixed(1)}, below 0 in both halves): ${res.reversal ? 'MET — an extended stock tended to come back' : 'not met'}`);
    L.push(`   by year (bp a day, net): ${Object.entries(res.byYear).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ')}`);
    L.push(`   not graded — per trade, before costs: all ${fs(res.perTrade.all)} · after an up move ${fs(res.perTrade.up)} · after a down move ${fs(res.perTrade.down)}`);
    L.push(`   not graded — by when it first became extended: 10:00-10:30 ${fs(res.perTrade.morning)} · 11:00-12:30 ${fs(res.perTrade.midday)} · 13:00-14:30 ${fs(res.perTrade.afternoon)}`);
    L.push(`   not graded — the six funds (${CFG.FUNDS.join(', ')}) as a portfolio: net ${fs(res.fundPort.perDay)}, before costs ${fs(res.fundPort.gross)}, alpha ${p(res.fundPort.alpha.alphaAnn)} a year (t ${f2(res.fundPort.alpha.t)}); per trade ${fs(res.fundPort.perTrade)}`);
    L.push('   not graded — each symbol alone, per trade before costs:');
    for (const k of ALL()) { const e = res.each[k]; L.push(`      ${k.padEnd(5)} ${fs(e.perTrade)} · up ${f2(e.up.mean, 1)} / down ${f2(e.down.mean, 1)} · ${e.days} days to ${e.to}${e.halfDays ? ` · ${e.halfDays} half days left out` : ''}${e.gaps ? ` · ${e.gaps} day(s) dropped as data breaks` : ''}${e.ok ? '' : `  ⚠ ${e.days < CFG.MIN_DAYS ? 'fewer than ' + CFG.MIN_DAYS + ' days' : 'data ends ' + e.staleDays + ' days before the run'}`}`); }
    L.push('');
    L.push(`   THE TABLE (not graded; this is what the agent is shown): the next ${CFG.HOLD} minutes in the direction of the move so far, at every`);
    L.push('   half-hour check, by how far the symbol had moved against its own average for that time of day. Day-level means, before costs.');
    for (const [g, name] of [['stocks', 'the twelve stocks'], ['funds', 'the six funds']]) {
      L.push(`      ${name}:`);
      for (const t of res.table[g]) L.push(`         ${t.bucket.padEnd(14)} ${fs(t)} · 2016-20 ${f2(t.h1.mean, 1)} | 2021-on ${f2(t.h2.mean, 1)} · ${t.obs} observations`);
    }
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/16, before any 15-minute bar was downloaded)');
  L.push(`  STD: ${FB.PASS.STD}`);
  L.push(`  T19: ${FB.PASS.T19}`);
  L.push('');
  L.push('Limits: 15-minute bars, so an entry is at a bar close and nothing between closes is seen. Bars are split-adjusted, not');
  L.push('dividend-adjusted. The twelve stocks are the agent\'s list, chosen in December 2026 as today\'s largest companies: they are');
  L.push('survivors and past winners, which favours following an up move. The table counts every half-hour check, so one long move is');
  L.push('counted several times; its t-statistics are on day-level means for that reason. A fail here does not make a fade tradable:');
  L.push('that would be a different rule and another trial.');
  return L.join('\n');
}

module.exports = { CFG, ALL, rowsOf, t19, t19Report, agentTable, verdict, bucketOf, bucketName };
