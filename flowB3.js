// flowB3.js — 12/1 (Harrison): flow harness v1.6, the three tests on DAILY data (?tests=B3) and the T11 re-score.
// Pure functions; read-only; places no trades. Pass lines are in flowBacktest.js (PASS.STD, T14, T15, T16, T11R), written
// 12/1 BEFORE any of these was computed. Graded on the v1.6 standard (flowStd.js): alpha against SPY buy-and-hold.
//   T14 Rebalancing pressure, SPY against IEF — Harvey, Mazzoleni & Melone (2025), "The Unintended Consequences of Rebalancing".
//   T15 Dual-signal VIX ETP rule — Zarattini, Mele & Aziz (2025), "The Volatility Edge", rule set 3.
//   T16 Macro announcement days — Savor & Wilson (JFQA 2013); Lucca & Moench (JF 2015); Hu, Pan, Wang & Zhu (JFE 2022).
'use strict';
const FB = require('./flowBacktest');
const STD = require('./flowStd');

const FROM = FB.B2_FROM, MIN_DAYS = 2 * FB.MIN_HALF_DAYS + 30;
const month = (d) => d.slice(0, 7);
const has = (o, k, n = 300) => !!(o && o[k] && Object.keys(o[k]).length > n);
const incomplete = (note) => ({ note, pass: false, grade: 'INCOMPLETE' });
const statsOf = (rows, f, start) => { const L = FB.levelsOf(rows, f, start); return FB.seriesStats(L.dates, L.ser); };
const current = (last, asOf) => { const s = FB.staleOf(last, asOf); return { staleDays: s, ok: s != null && s <= FB.MAX_STALE_DAYS }; };

// ── T16 calendar ─────────────────────────────────────────────────────────────────────────────────────────────────
// FROZEN 12/1/2026, before any return was looked at. Sources: Federal Reserve FOMC calendar pages (2016-2020 historical
// pages; 2021-2026 calendar) and the BLS "Schedule of Selected Releases" for each year, plus the BLS revised-dates page for
// the 2025 and 2026 lapses in appropriations. Do not edit a date after a run; a later year is a new, separately dated list.
const MACRO = {
  through: '2026-12-31',
  // Scheduled FOMC meetings, the day the statement is released. Left out on purpose: 2019-10-04, 2020-03-03 and 2020-03-15
  // (unscheduled), the cancelled 2020-03-17/18 meeting, and notation votes (2020-03-19/23/31, 2020-08-27, 2025-08-22).
  FOMC: ['2016-01-27', '2016-03-16', '2016-04-27', '2016-06-15', '2016-07-27', '2016-09-21', '2016-11-02', '2016-12-14',
    '2017-02-01', '2017-03-15', '2017-05-03', '2017-06-14', '2017-07-26', '2017-09-20', '2017-11-01', '2017-12-13',
    '2018-01-31', '2018-03-21', '2018-05-02', '2018-06-13', '2018-08-01', '2018-09-26', '2018-11-08', '2018-12-19',
    '2019-01-30', '2019-03-20', '2019-05-01', '2019-06-19', '2019-07-31', '2019-09-18', '2019-10-30', '2019-12-11',
    '2020-01-29', '2020-04-29', '2020-06-10', '2020-07-29', '2020-09-16', '2020-11-05', '2020-12-16',
    '2021-01-27', '2021-03-17', '2021-04-28', '2021-06-16', '2021-07-28', '2021-09-22', '2021-11-03', '2021-12-15',
    '2022-01-26', '2022-03-16', '2022-05-04', '2022-06-15', '2022-07-27', '2022-09-21', '2022-11-02', '2022-12-14',
    '2023-02-01', '2023-03-22', '2023-05-03', '2023-06-14', '2023-07-26', '2023-09-20', '2023-11-01', '2023-12-13',
    '2024-01-31', '2024-03-20', '2024-05-01', '2024-06-12', '2024-07-31', '2024-09-18', '2024-11-07', '2024-12-18',
    '2025-01-29', '2025-03-19', '2025-05-07', '2025-06-18', '2025-07-30', '2025-09-17', '2025-10-29', '2025-12-10',
    '2026-01-28', '2026-03-18', '2026-04-29', '2026-06-17', '2026-07-29', '2026-09-16', '2026-10-28', '2026-12-09'],
  // Employment Situation, as actually released. 2025: the September report came out 11/20 and November's 12/16 after the
  // lapse in appropriations; there was no October release. 2026: January's report moved from 2/6 to 2/11.
  // Three fall on Good Friday (2021-04-02, 2023-04-07, 2026-04-03): the NYSE is closed, so they count on the next session.
  JOBS: ['2016-01-08', '2016-02-05', '2016-03-04', '2016-04-01', '2016-05-06', '2016-06-03', '2016-07-08', '2016-08-05', '2016-09-02', '2016-10-07', '2016-11-04', '2016-12-02',
    '2017-01-06', '2017-02-03', '2017-03-10', '2017-04-07', '2017-05-05', '2017-06-02', '2017-07-07', '2017-08-04', '2017-09-01', '2017-10-06', '2017-11-03', '2017-12-08',
    '2018-01-05', '2018-02-02', '2018-03-09', '2018-04-06', '2018-05-04', '2018-06-01', '2018-07-06', '2018-08-03', '2018-09-07', '2018-10-05', '2018-11-02', '2018-12-07',
    '2019-01-04', '2019-02-01', '2019-03-08', '2019-04-05', '2019-05-03', '2019-06-07', '2019-07-05', '2019-08-02', '2019-09-06', '2019-10-04', '2019-11-01', '2019-12-06',
    '2020-01-10', '2020-02-07', '2020-03-06', '2020-04-03', '2020-05-08', '2020-06-05', '2020-07-02', '2020-08-07', '2020-09-04', '2020-10-02', '2020-11-06', '2020-12-04',
    '2021-01-08', '2021-02-05', '2021-03-05', '2021-04-02', '2021-05-07', '2021-06-04', '2021-07-02', '2021-08-06', '2021-09-03', '2021-10-08', '2021-11-05', '2021-12-03',
    '2022-01-07', '2022-02-04', '2022-03-04', '2022-04-01', '2022-05-06', '2022-06-03', '2022-07-08', '2022-08-05', '2022-09-02', '2022-10-07', '2022-11-04', '2022-12-02',
    '2023-01-06', '2023-02-03', '2023-03-10', '2023-04-07', '2023-05-05', '2023-06-02', '2023-07-07', '2023-08-04', '2023-09-01', '2023-10-06', '2023-11-03', '2023-12-08',
    '2024-01-05', '2024-02-02', '2024-03-08', '2024-04-05', '2024-05-03', '2024-06-07', '2024-07-05', '2024-08-02', '2024-09-06', '2024-10-04', '2024-11-01', '2024-12-06',
    '2025-01-10', '2025-02-07', '2025-03-07', '2025-04-04', '2025-05-02', '2025-06-06', '2025-07-03', '2025-08-01', '2025-09-05', '2025-11-20', '2025-12-16',
    '2026-01-09', '2026-02-11', '2026-03-06', '2026-04-03', '2026-05-08', '2026-06-05', '2026-07-02', '2026-08-07', '2026-09-04', '2026-10-02', '2026-11-06', '2026-12-04'],
  // ISM Manufacturing has no list: it is a rule on the sessions in the data (see macroDays).
  ISM_JAN_SECOND_FROM: 2018,
};

// sessions: sorted NYSE session dates. -> { 'YYYY-MM-DD': ['FOMC', 'JOBS', 'ISM'] } for sessions up to MACRO.through.
function macroDays(sessions) {
  const ds = (sessions || []).filter(d => d <= MACRO.through), out = {}, add = (d, k) => { (out[d] = out[d] || []).includes(k) || out[d].push(k); };
  const onOrAfter = (d) => {                       // the first session on or after a listed date (a release on a closed day)
    let lo = 0, hi = ds.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ds[mid] < d) lo = mid + 1; else hi = mid; }
    if (lo >= ds.length) return null;              // after the data ends
    return (Date.parse(ds[lo]) - Date.parse(d)) / 864e5 <= 4 ? ds[lo] : null;   // a hole in the data: no guess
  };
  for (const k of ['FOMC', 'JOBS']) for (const d of MACRO[k]) { if (!ds.length || d < ds[0]) continue; const s = onOrAfter(d); if (s) add(s, k); }
  for (let i = 1; i < ds.length; i++) {
    if (month(ds[i]) === month(ds[i - 1])) continue;                 // ds[i] is the first session of its month
    const jan2 = ds[i].slice(5, 7) === '01' && +ds[i].slice(0, 4) >= MACRO.ISM_JAN_SECOND_FROM;
    const j = jan2 ? i + 1 : i;
    if (j < ds.length && month(ds[j]) === month(ds[i])) add(ds[j], 'ISM');
  }
  return out;
}

// common sorted dates on which every named series has a positive value
function commonDates(sets, from = FROM) {
  const [first, ...rest] = sets;
  return Object.keys(first).filter(d => d >= from && first[d] > 0 && rest.every(s => s[d] > 0)).sort();
}

// ── T14: rebalancing pressure, SPY against IEF ────────────────────────────────────────────────────────────────────
const T14_BANDS = 26, T14_BAND_STEP = 0.001, T14_TARGET = 0.6, T14_SCALE = 0.015, T14_GRADE_FROM = '2016-02-01', T14_POST = '2023-03-18';
// dates sorted; rS / rB = that day's return (index 0 unused). -> { thr[], cal[], wt[] } as of each close.
function rebalanceSignals(dates, rS, rB) {
  const n = dates.length, thr = new Array(n).fill(0), cal = new Array(n).fill(0), wt = new Array(n).fill(0), legA = new Array(n).fill(0), legB = new Array(n).fill(0);
  const isLast = (i) => i < n - 1 && month(dates[i]) !== month(dates[i + 1]);      // last session of a month that has ENDED in the data
  const isFirst = (i) => i > 0 && month(dates[i]) !== month(dates[i - 1]);
  // sessions left in the month after day i (0 on its last session); null in the final, unfinished month
  const left = new Array(n).fill(null);
  for (let i = n - 1, last = null; i >= 0; i--) { if (isLast(i)) last = i; left[i] = last != null && month(dates[last]) === month(dates[i]) ? last - i : null; }
  const drift = (w, i) => w * (1 + rS[i]) / (w * (1 + rS[i]) + (1 - w) * (1 + rB[i]));
  const w = new Array(T14_BANDS).fill(T14_TARGET); let wc = T14_TARGET;
  for (let i = 1; i < n; i++) {
    let s = 0;
    for (let k = 0; k < T14_BANDS; k++) {
      w[k] = drift(w[k], i); const dev = w[k] - T14_TARGET; s += dev;
      if (Math.abs(dev) > k * T14_BAND_STEP) w[k] = T14_TARGET;      // rebalanced after this close; the trade is tomorrow's pressure
    }
    thr[i] = s / T14_BANDS;
    wc = drift(wc, i); cal[i] = wc - T14_TARGET; if (isLast(i)) wc = T14_TARGET;
    legA[i] = -thr[i] / T14_SCALE;
    legB[i] = left[i] != null && left[i] <= 4 ? Math.sign(-cal[i]) : (isFirst(i) && i >= 4 ? Math.sign(cal[i - 4]) : 0);
    wt[i] = 0.5 * legA[i] + 0.5 * legB[i];
  }
  return { thr, cal, wt, legA, legB, left };
}

// closes: { SPY, IEF, BIL: { date: adjClose } }. opts.keepRows exists for the unit tests only (the route never passes it).
function t14(closes, opts = {}) {
  const miss = ['SPY', 'IEF', 'BIL'].filter(k => !has(closes, k));
  if (miss.length) return incomplete(`no daily history for ${miss.join(', ')}`);
  const dates = commonDates([closes.SPY, closes.IEF, closes.BIL]), n = dates.length;
  if (n < MIN_DAYS) return incomplete(`not enough common days (${n})`);
  const ret = (k) => dates.map((d, i) => (i ? closes[k][d] / closes[k][dates[i - 1]] - 1 : 0));
  const rS = ret('SPY'), rB = ret('IEF'), rf = ret('BIL');
  const sig = rebalanceSignals(dates, rS, rB), wt = sig.wt, c = FB.COST_BP / 1e4;
  const rows = [];
  for (let j = 3; j < n; j++) {
    if (dates[j] < T14_GRADE_FROM) continue;
    const ls = rS[j] - rB[j], w = wt[j - 1], dw = Math.abs(wt[j - 1] - wt[j - 2]), wl = wt[j - 2], dwl = Math.abs(wt[j - 2] - wt[j - 3]);
    rows.push({ date: dates[j], m: rS[j] - rf[j], gross: w * ls,
                x: w * ls - dw * 2 * c, x2: w * ls - dw * 4 * c, xd: wl * ls - dwl * 2 * c,
                eq: w * (rS[j] - rf[j]) - dw * c, thrLeg: 0.5 * sig.legA[j - 1] * ls, calLeg: 0.5 * sig.legB[j - 1] * ls, w, dw });
  }
  const cur = current(dates[n - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: cur.ok });
  const bp = (f, sel = () => true) => FB.summ(rows.filter(sel).map(r => f(r) * 1e4));
  const eqA = STD.alphaStats(rows.map(r => r.eq), rows.map(r => r.m));
  return { from: rows[0].date, to: rows[rows.length - 1].date, n: rows.length, staleDays: cur.staleDays, score,
           stats: statsOf(rows, r => r.x, dates[dates.indexOf(rows[0].date) - 1]), perDay: bp(r => r.x), perDayGross: bp(r => r.gross),
           halves: FB.halves(rows, r => r.x * 1e4), byYear: FB.byYear(rows, r => r.x * 1e4), conc: FB.concentration(rows, r => r.x),
           equityOnly: { alpha: eqA, perDay: bp(r => r.eq), sharpe: FB.sharpe(rows.map(r => r.eq)) },
           thresholdOnly: bp(r => r.thrLeg), calendarOnly: bp(r => r.calLeg), calendarDays: rows.filter(r => r.calLeg !== 0).length,
           post: { from: T14_POST, perDay: bp(r => r.x, r => r.date >= T14_POST), sharpe: FB.sharpe(rows.filter(r => r.date >= T14_POST).map(r => r.x)) },
           avgAbsWeight: FB.summ(rows.map(r => Math.abs(r.w))).mean, turnoverPerYear: FB.summ(rows.map(r => r.dw)).mean * 2 * 252,
           now: { date: dates[n - 1], threshold: sig.thr[n - 1], calendar: sig.cal[n - 1], weight: wt[n - 1], sessionsLeftInMonth: sig.left[n - 1] },
           rows: opts.keepRows ? rows : undefined, pass: score.pass, grade: score.grade };
}

// ── T15: dual-signal VIX ETP rule ─────────────────────────────────────────────────────────────────────────────────
const T15_RV_DAYS = 10, T15_BAND = 0.02, T15_COST_BP = 5, T15_SVXY_HALF_FROM = '2018-02-27', T15_POST = '2025-06-01', T15_MAX_MOVE = 0.4;
const T15_OK_MOVES = { SVXY: ['2018-02-06'] };
// -> the state and target weights decided at the close of day i
function vixState(vix, vix3m, erv) {
  const evrp = vix - erv;
  if (vix < vix3m) return evrp > 0 ? { state: 'short', S: 0.20 } : { state: 'weak short', S: 0.10 };
  if (vix > vix3m && evrp <= 0) return { state: 'long', S: -0.20 };
  return { state: 'cash', S: 0 };
}
// closes: { SPY, SVXY, VIXY, BIL } · series: { VIX, VIX3M }
function t15(closes, series, opts = {}) {
  const miss = ['SPY', 'SVXY', 'VIXY', 'BIL'].filter(k => !has(closes, k)).concat(['VIX', 'VIX3M'].filter(k => !has(series, k)));
  if (miss.length) return incomplete(`no daily history for ${miss.join(', ')}`);
  const dates = commonDates([closes.SPY, closes.SVXY, closes.VIXY, closes.BIL, series.VIX, series.VIX3M]), n = dates.length;
  if (n < MIN_DAYS) return incomplete(`not enough common days (${n})`);
  const ret = (k) => dates.map((d, i) => (i ? closes[k][d] / closes[k][dates[i - 1]] - 1 : 0));
  const rS = ret('SPY'), rX = ret('SVXY'), rV = ret('VIXY'), rf = ret('BIL');
  const suspect = [];
  for (let i = 1; i < n; i++) for (const [k, r] of [['SVXY', rX[i]], ['VIXY', rV[i]]]) if (Math.abs(r) > T15_MAX_MOVE && !(T15_OK_MOVES[k] || []).includes(dates[i])) suspect.push(`${k} ${dates[i]} ${(r * 100).toFixed(0)}%`);
  const st = new Array(n).fill(null);
  for (let i = T15_RV_DAYS; i < n; i++) {
    const w = rS.slice(i - T15_RV_DAYS + 1, i + 1), erv = FB.summ(w).sd * Math.sqrt(252) * 100;
    st[i] = { ...vixState(series.VIX[dates[i]], series.VIX3M[dates[i]], erv), erv, evrp: series.VIX[dates[i]] - erv };
  }
  const i0 = T15_RV_DAYS + 1;                     // first decision day (the one-session-late book needs the signal of the day before)
  const book = (lag, costBp) => {
    let wS = 0, wV = 0, trades = 0, traded = 0; const rows = [];
    for (let i = i0; i < n - 1; i++) {
      const s = st[i - lag], tS = s.S > 0 ? s.S * (dates[i] >= T15_SVXY_HALF_FROM ? 2 : 1) : 0, tV = s.S < 0 ? -s.S : 0;
      let amt = 0;
      if (Math.abs(tS - wS) > T15_BAND) { amt += Math.abs(tS - wS); wS = tS; trades++; }
      if (Math.abs(tV - wV) > T15_BAND) { amt += Math.abs(tV - wV); wV = tV; trades++; }
      traded += amt;
      const j = i + 1, cost = amt * costBp / 1e4, g = wS * rX[j] + wV * rV[j] + (1 - wS - wV) * rf[j];
      rows.push({ date: dates[j], r: g - cost, x: g - cost - rf[j], m: rS[j] - rf[j], state: s.state, wS, wV });
      wS = wS * (1 + rX[j]) / (1 + g); wV = wV * (1 + rV[j]) / (1 + g);
    }
    return { rows, trades, turnoverPerYear: traded / (rows.length / 252) };
  };
  const base = book(0, T15_COST_BP), dbl = book(0, 2 * T15_COST_BP), late = book(1, T15_COST_BP);
  const rows = base.rows.map((r, k) => ({ ...r, x2: dbl.rows[k].x, xd: late.rows[k].x }));
  const cur = current(dates[n - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: cur.ok && !suspect.length });
  const share = {}; for (const r of rows) share[r.state] = (share[r.state] || 0) + 1 / rows.length;
  const worst = rows.reduce((a, r) => (r.r < a.r ? r : a), rows[0]);
  const last = st[n - 1];
  return { from: rows[0].date, to: rows[rows.length - 1].date, n: rows.length, staleDays: cur.staleDays, suspect, score,
           stats: statsOf(rows, r => r.r, dates[i0]), statsLate: statsOf(late.rows, r => r.r, dates[i0]), sharpeX: FB.sharpe(rows.map(r => r.x)),
           perDay: FB.summ(rows.map(r => r.x * 1e4)), halves: FB.halves(rows, r => r.x * 1e4), byYear: FB.byYear(rows, r => r.x * 1e4), conc: FB.concentration(rows, r => r.x),
           share, trades: base.trades, turnoverPerYear: base.turnoverPerYear, worstDay: { date: worst.date, r: worst.r, state: worst.state },
           post: { from: T15_POST, perDay: FB.summ(rows.filter(r => r.date >= T15_POST).map(r => r.x * 1e4)), sharpe: FB.sharpe(rows.filter(r => r.date >= T15_POST).map(r => r.x)) },
           now: last ? { date: dates[n - 1], state: last.state, evrp: last.evrp, vix: series.VIX[dates[n - 1]], vix3m: series.VIX3M[dates[n - 1]] } : null,
           rows: opts.keepRows ? rows : undefined, pass: score.pass, grade: score.grade };
}

// ── T16: macro announcement days ──────────────────────────────────────────────────────────────────────────────────
// closes: { SPY, BIL }
function t16(closes, opts = {}) {
  const miss = ['SPY', 'BIL'].filter(k => !has(closes, k));
  if (miss.length) return incomplete(`no daily history for ${miss.join(', ')}`);
  const all = commonDates([closes.SPY, closes.BIL]), dates = all.filter(d => d <= MACRO.through), n = dates.length;
  if (n < MIN_DAYS) return incomplete(`not enough common days (${n})`);
  const ev = macroDays(dates), c = FB.COST_BP / 1e4, rows = [];
  for (let j = 1; j < n; j++) {
    const r = closes.SPY[dates[j]] / closes.SPY[dates[j - 1]] - 1, rf = closes.BIL[dates[j]] / closes.BIL[dates[j - 1]] - 1, k = ev[dates[j]] || null;
    rows.push({ date: dates[j], r, xs: r - rf, m: r - rf, kinds: k, after: !k && !!ev[dates[j - 1]],
                x: k ? r - rf - 2 * c : 0, x2: k ? r - rf - 4 * c : 0 });
  }
  // current = the data reaches the run date, or the end of the frozen calendar (after which the test simply stops)
  const cur = all[all.length - 1] >= MACRO.through ? { staleDays: 0, ok: true } : current(all[all.length - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: cur.ok });
  const bp = (sel) => FB.summ(rows.filter(sel).map(r => r.xs * 1e4));
  const evD = bp(r => r.kinds), other = bp(r => !r.kinds);
  const se = Math.sqrt((evD.sd ** 2) / (evD.n || 1) + (other.sd ** 2) / (other.n || 1));
  const evRows = rows.filter(r => r.kinds);
  return { from: rows[0].date, to: rows[rows.length - 1].date, n: rows.length, events: evD.n, staleDays: cur.staleDays, calendarThrough: MACRO.through, score,
           stats: statsOf(rows, r => r.x + (r.r - r.xs), dates[0]), eventDay: evD, otherDay: other, diff: { bp: evD.mean - other.mean, t: se > 0 ? (evD.mean - other.mean) / se : null },
           byKind: Object.fromEntries(['FOMC', 'JOBS', 'ISM'].map(k => [k, bp(r => r.kinds && r.kinds.includes(k))])), dayAfter: bp(r => r.after),
           halves: FB.halves(evRows, r => r.xs * 1e4), byYear: FB.byYear(evRows, r => r.xs * 1e4), conc: FB.concentration(rows, r => r.x),
           worstDay: evRows.reduce((a, r) => (r.xs < a.xs ? r : a), evRows[0]),
           next: Object.keys(macroDays(nextSessions(dates[n - 1]))).filter(d => d > dates[n - 1]).sort().slice(0, 3),
           rows: opts.keepRows ? rows : undefined, pass: score.pass, grade: score.grade };
}
// weekdays after `last` through the end of the frozen calendar — only to list the next event days (holidays are not removed)
function nextSessions(last) {
  const out = [last]; let t = Date.parse(last + 'T12:00:00Z');
  for (let k = 0; k < 45; k++) { t += 864e5; const d = new Date(t), s = d.toISOString().slice(0, 10); if (s > MACRO.through) break; if (d.getUTCDay() % 6) out.push(s); }
  return out;
}

// ── T11 re-scored on the v1.6 standard ────────────────────────────────────────────────────────────────────────────
// series: { PUT, PPUT } Cboe index levels · closes: { SPY, BIL }
function t11Rescore(series, closes, opts = {}) {
  const miss = ['PUT', 'PPUT'].filter(k => !has(series, k, 50)).concat(['SPY', 'BIL'].filter(k => !has(closes, k)));
  if (miss.length) return incomplete(`no history for ${miss.join(', ')}`);
  const ds = commonDates([series.PUT, series.PPUT, closes.SPY, closes.BIL]);
  if (ds.length < MIN_DAYS) return incomplete(`not enough common days (${ds.length})`);
  const rows = [];
  for (let i = 1; i < ds.length; i++) {
    const g = (o) => o[ds[i]] / o[ds[i - 1]] - 1, spy = g(closes.SPY), rf = g(closes.BIL);
    rows.push({ date: ds[i], x: g(series.PUT) + g(series.PPUT) - spy - rf, m: spy - rf });
  }
  const cur = current(ds[ds.length - 1], opts.asOf);
  return { ...STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: cur.ok }), rescore: true, staleDays: cur.staleDays,
           spySharpeX: FB.sharpe(rows.map(r => r.m)) };
}

// closes: { SPY, IEF, BIL, SVXY, VIXY } · series: { VIX, VIX3M, PUT, PPUT }
function runB3(closes = {}, series = {}, opts = {}) {
  const P = FB.PASS;
  return { pass: { STD: P.STD, T14: P.T14, T15: P.T15, T16: P.T16, T11R: P.T11R }, asOf: opts.asOf || null,
           T14: t14(closes, opts), T15: t15(closes, series, opts), T16: t16(closes, opts), T11R: t11Rescore(series, closes, opts),
           trials: 3, trialsToDate: opts.trials || FB.TRIALS_TO_DATE };
}

function b3Report(res, sources = {}) {
  const L = [], f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  const p = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%');
  const fs = (s) => (s && s.n ? `${f2(s.mean)} bp (t ${f2(s.t)}, n ${s.n})` : 'n/a');
  const stale = (r) => (r.staleDays > FB.MAX_STALE_DAYS ? ` — ⚠ data ends ${r.staleDays} days before the run date` : '');
  const line = (nm, s) => `   ${nm.padEnd(14)} CAGR ${p(s.cagr)} · vol ${p(s.vol)} · worst drawdown ${p(s.maxDD)} (${s.maxDDAt})`;
  const yrs = (o) => Object.entries(o).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ');
  const conc = (c) => (!c || c.topYear == null ? 'n/a (total not positive)' : `largest year ${c.topYear} = ${(c.topShare * 100).toFixed(0)}% of total${c.tooConcentrated ? ' → TOO CONCENTRATED (> 50%)' : ''}`);
  L.push('APEX FLOW HARNESS v1.6 — pre-registered tests on DAILY data, graded on the v1.6 standard (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca daily bars (dividend-adjusted), Cboe VIX / VIX3M / PUT / PPUT'}`);
  L.push(`New trials reported: ${res.trials} (every one, pass or fail); ${res.trialsToDate} trials behind the harness to date. Run as of ${res.asOf || '—'}.`);
  L.push('');
  const a = res.T14;
  L.push('════════ T14 Rebalancing pressure — SPY against IEF (Harvey, Mazzoleni & Melone 2025) ════════');
  if (!a || a.note) L.push(`   not run — ${(a && a.note) || 'no data'}`);
  else {
    L.push(`${a.grade}   (${a.from} → ${a.to}, ${a.n} days${stale(a)})`);
    L.push(...STD.stdLines(a.score));
    L.push(line('rule, net', a.stats));
    L.push(`   per day, net: ${fs(a.perDay)} · before costs: ${fs(a.perDayGross)} · halves: 2016-20 ${fs(a.halves.h1)} | 2021-on ${fs(a.halves.h2)}`);
    L.push(`   average |weight| ${f2(a.avgAbsWeight)} of equity a side · turnover ${(a.turnoverPerYear * 100).toFixed(0)}% a year (both legs)`);
    L.push(`   not graded — SPY alone at the same weights: ${fs(a.equityOnly.perDay)}, alpha ${p(a.equityOnly.alpha.alphaAnn)} a year (t ${f2(a.equityOnly.alpha.t)}) · threshold signal alone: ${fs(a.thresholdOnly)} · calendar signal alone: ${fs(a.calendarOnly)} on ${a.calendarDays} days`);
    L.push(`   not graded — after the paper's sample (${a.post.from} on): ${fs(a.post.perDay)}, Sharpe ${f2(a.post.sharpe)}`);
    L.push(`   stress  Feb-2018: ${p(a.stats.stress.feb2018)} · Covid 2020: ${p(a.stats.stress.covid2020)} · 2022 bear: ${p(a.stats.stress.bear2022)}`);
    L.push(`   by year (bp a day, net): ${yrs(a.byYear)}`);
    L.push(`   concentration (diagnostic): ${conc(a.conc)}`);
    L.push(`   signal at the ${a.now.date} close: threshold ${p(a.now.threshold, 2)}, calendar ${p(a.now.calendar, 2)}, weight ${f2(a.now.weight)} (${a.now.weight > 0 ? 'long SPY / short IEF' : a.now.weight < 0 ? 'short SPY / long IEF' : 'flat'})`);
  }
  L.push('');
  const b = res.T15;
  L.push('════════ T15 Dual-signal VIX ETP rule — SVXY / VIXY / T-bills (Zarattini, Mele & Aziz 2025) ════════');
  if (!b || b.note) L.push(`   not run — ${(b && b.note) || 'no data'}`);
  else {
    L.push(`${b.grade}   (${b.from} → ${b.to}, ${b.n} days${stale(b)})`);
    if (b.suspect.length) L.push(`   ⚠ INCOMPLETE — daily moves above 40% that look like a bad split adjustment: ${b.suspect.slice(0, 8).join(', ')}${b.suspect.length > 8 ? ` and ${b.suspect.length - 8} more` : ''}`);
    L.push(...STD.stdLines(b.score));
    L.push(line('rule, net', b.stats));
    L.push(line('one day late', b.statsLate));
    L.push(`   per day over T-bills: ${fs(b.perDay)} · halves: 2016-20 ${fs(b.halves.h1)} | 2021-on ${fs(b.halves.h2)}`);
    L.push(`   share of days: ${['short', 'weak short', 'long', 'cash'].map(k => `${k} ${((b.share[k] || 0) * 100).toFixed(0)}%`).join(' · ')} · ${b.trades} trades · turnover ${(b.turnoverPerYear * 100).toFixed(0)}% a year`);
    L.push(`   worst day: ${p(b.worstDay.r)} on ${b.worstDay.date} (${b.worstDay.state}) · stress (same close / one day late)  Feb-2018: ${p(b.stats.stress.feb2018)} / ${p(b.statsLate.stress.feb2018)} · Covid 2020: ${p(b.stats.stress.covid2020)} / ${p(b.statsLate.stress.covid2020)} · 2022 bear: ${p(b.stats.stress.bear2022)} / ${p(b.statsLate.stress.bear2022)}`);
    L.push(`   not graded — after the paper (${b.post.from} on): ${fs(b.post.perDay)}, Sharpe ${f2(b.post.sharpe)}`);
    L.push(`   by year (bp a day over T-bills): ${yrs(b.byYear)}`);
    L.push(`   concentration (diagnostic): ${conc(b.conc)}`);
    if (b.now) L.push(`   state at the ${b.now.date} close: ${b.now.state} (VIX ${f2(b.now.vix, 1)}, VIX3M ${f2(b.now.vix3m, 1)}, eVRP ${f2(b.now.evrp, 1)})`);
  }
  L.push('');
  const c = res.T16;
  L.push('════════ T16 Macro announcement days — long SPY on FOMC, Employment Situation and ISM Manufacturing days ════════');
  if (!c || c.note) L.push(`   not run — ${(c && c.note) || 'no data'}`);
  else {
    L.push(`${c.grade}   (${c.from} → ${c.to}, ${c.events} event days of ${c.n}${stale(c)})`);
    L.push(...STD.stdLines(c.score, { noLate: 'the day is the event' }));
    L.push(line('rule, net', c.stats));
    L.push(`   SPY over T-bills, before costs — event days: ${fs(c.eventDay)} · other days: ${fs(c.otherDay)} · difference ${f2(c.diff.bp, 1)} bp (t ${f2(c.diff.t)})`);
    L.push(`   event days by half: 2016-20 ${fs(c.halves.h1)} | 2021-on ${fs(c.halves.h2)}`);
    L.push(`   not graded — FOMC: ${fs(c.byKind.FOMC)} · Employment Situation: ${fs(c.byKind.JOBS)} · ISM Manufacturing: ${fs(c.byKind.ISM)} · the session after an event day: ${fs(c.dayAfter)}`);
    L.push(`   worst event day: ${p(c.worstDay.xs)} on ${c.worstDay.date} (${c.worstDay.kinds.join(' + ')})`);
    L.push(`   by year (bp per event day): ${yrs(c.byYear)}`);
    L.push(`   concentration (diagnostic): ${conc(c.conc)}`);
    L.push(`   calendar frozen through ${c.calendarThrough}${c.next.length ? ` · next event days: ${c.next.join(', ')}` : ''}`);
  }
  L.push('');
  const d = res.T11R;
  L.push('════════ T11 re-scored — put credit spread (Cboe PUT + PPUT − SPY), same result, v1.6 standard ════════');
  if (!d || d.note) L.push(`   not run — ${(d && d.note) || 'no data'}`);
  else {
    L.push(`${d.from} → ${d.to}, ${d.n} days. Not a new trial: T11 passed its own line (raw Sharpe at least SPY's, drawdown no deeper).`);
    L.push(...STD.stdLines(d, { noCost: 'an index has no trade to double', noLate: 'an index has no trade to delay' }));
    L.push(`   SPY buy-and-hold, Sharpe over T-bills on the same days: ${f2(d.spySharpeX)}`);
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINES (written 12/1, before the first run of any of them)');
  for (const [k, v] of Object.entries(res.pass || {})) L.push(`  ${k}: ${v}`);
  L.push('');
  L.push('Limits: T14 uses ETF closes where the paper uses futures, and assumes the short side (SPY or IEF) can be borrowed at no');
  L.push('fee. T15 trades at the close that sets its signal (the paper decides at 3:45 pm); the one-day-late line shows what is');
  L.push('left if that is not possible, and SVXY at twice the weight only approximates a −1x fund. T16\'s ISM days follow a rule,');
  L.push('not a list. All three start in 2016 (Alpaca\'s history), so each has about 11 years where the papers have 17 to 26.');
  return L.join('\n');
}

module.exports = { MACRO, macroDays, rebalanceSignals, t14, vixState, t15, t16, t11Rescore, runB3, b3Report, commonDates };
