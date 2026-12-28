// flowDaySize.js — 12/27 (Harrison: "running t20 now get to work on t21"): flow harness v2.1,
// T21 — can the SIZE of the rest of the day be told in the morning?
// Pure functions; read-only; places no trades. The pass line is in flowBacktest.js (PASS.T21), written 12/27 BEFORE any of
// this was computed, before any bar was downloaded for it, and before any size figure had been computed anywhere.
//
// Why this test. T20 asked whether the KIND of day (trend up, trend down, range) can be named at 10:00, 10:30 or 11:00. Its
// first run, on 1,928 SPY days, had every one of 13 cells 12 to 43 points behind always saying "range". The kind of day is
// not in the morning's price. But the trade that started the question, the 12/23 condor, did not lose because the day was
// misnamed; it lost because SPY ended 0.5% beyond a strike. A stop distance, a target and an option structure all depend on
// how FAR the price goes from here, not on what the day is called. And size, unlike direction, is the part of a market that
// is known to persist (volatility clusters within the day: Andersen & Bollerslev 1997).
//
// What is graded is again a classification, so the agent can be given a count and not a formula: is the rest of the day
// BIG or SMALL against its own last 20 sessions, and does a morning reading say which. What the agent would be shown for a
// reading that passes is the table of sizes that followed it: how far the close was from the price at the check, and how
// far the price went.
//
// Sessions are chosen by T20's rules (flowDayType.rowsOf): full sessions only, a half day found by its thin afternoon, an
// open more than 25% from the prior close dropped. tests/flowdaysize.test.js checks that the two agree day for day.
'use strict';
const FB = require('./flowBacktest');

const CFG = {
  SYMS: ['SPY', 'QQQ'], GRADED: 'SPY', REPLICA: 'QQQ',
  TF: 15, CHECKS: [600, 630, 660],                       // 10:00, 10:30, 11:00 ET
  HIST: 20,                                              // BIG or SMALL is against the median of the previous 20 sessions
  LIFT_MIN: 0.05, T_MIN: 3.0,                            // the pass line: 5 points over the best constant guess, t >= 3.0
  REV: 2,   // 12/27: as flowDayType.CFG.REV: a stored result from another revision of the data rules is not offered as current
  MIN_DAYS: 2000, MAX_GAP: 0.25, MIN_BARS: 24, HALF_DAY_VOL: 0.20, HALF_DAY_FROM: 795,   // as T20. The pass line says "under 5% from 1:00 pm"; that rule found no half day on real data and was replaced 12/27, after the verdict (see flowDayType.js)
  WITHIN: [0.0025, 0.005, 0.0075, 0.01], BEYOND: [0.005, 0.01],     // the table: ended within / never went beyond
};
const READINGS = ['morning_range', 'morning_move', 'morning_volume', 'gap', 'yesterday'];
const CELLS = () => READINGS.flatMap(r => CFG.CHECKS.map(T => [r, T]));
const NAME = { B: 'big', S: 'small' };
const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const quant = (a, q) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
// a trailing window of the last CFG.HIST values: .med() is null until it is full; a value joins only after it has been used
const hist = () => { const v = []; return { med: () => (v.length >= CFG.HIST ? median(v) : null), push: (x) => { if (x != null && isFinite(x)) { v.push(x); if (v.length > CFG.HIST) v.shift(); } } }; };
const side = (x, med) => (x == null || med == null || !(med > 0) ? null : x > med ? 'B' : 'S');

// one symbol's 15-minute bars (Alpaca: { t, o, h, l, c, v }, regular hours, split-adjusted) -> one compact row a day:
//   { date, c: { 600: { r: { morning_range, ... }, x: { morning_range: ratio to its median, ... }, f, y, rr, am, ex }, ... } }
//   r   each reading, 'B' | 'S' (above its own 20-session median or not); absent where it cannot be made
//   f   the label: the rest of the day's range above ('B') or not above ('S') the median of the previous 20 sessions' at that check
//   rr  the rest of the day's range / price at the check;  am  |close / price at the check - 1|;  ex  the furthest the price went from it
//   x, y  the reading and the range as ratios to their medians (for the rank correlation)
// Every reading uses only bars that ENDED at or before the check (and earlier days); rr, am and ex use only bars that began at or after it.
function rowsOf(bars) {
  const map = new Map();
  for (const b of bars || []) {
    const q = FB.etParts(b.t); if (q.m < 570 || q.m >= 960 || !(+b.c > 0) || !(+b.o > 0)) continue;
    if (!map.has(q.day)) map.set(q.day, new Map());
    const h = +b.h > 0 ? +b.h : Math.max(+b.o, +b.c), l = +b.l > 0 ? +b.l : Math.min(+b.o, +b.c);
    map.get(q.day).set(q.m, { o: +b.o, h, l, c: +b.c, v: +b.v > 0 ? +b.v : 0 });
  }
  const dates = [...map.keys()].sort(), rows = [], gaps = [];
  const H = { rr: CFG.CHECKS.map(hist), mr: CFG.CHECKS.map(hist), mv: CFG.CHECKS.map(hist), vol: CFG.CHECKS.map(hist), gap: hist(), day: hist() };
  let prevClose = null, days = 0, halfDays = 0, yDay = null, yMed = null;        // yDay: the prior session's whole-day range; yMed: the median of the 20 sessions before it
  for (const date of dates) {
    const d = map.get(date), first = d.get(570), ms = [...d.keys()].sort((a, b) => a - b), lastM = ms[ms.length - 1];
    const volAll = ms.reduce((x, m) => x + d.get(m).v, 0), volLate = ms.filter(m => m >= CFG.HALF_DAY_FROM).reduce((x, m) => x + d.get(m).v, 0);
    const halfDay = !!first && (lastM === 780 - CFG.TF && d.size >= 13 || (volAll > 0 && lastM >= 780 && volLate / volAll < CFG.HALF_DAY_VOL));
    if (!first || halfDay || d.size < CFG.MIN_BARS || lastM < 960 - CFG.TF) {     // not a full session: no row; "yesterday" for the next session is then not a full day's range, so that reading is skipped once
      prevClose = halfDay && d.get(780 - CFG.TF) ? d.get(780 - CFG.TF).c : null;
      if (halfDay) halfDays++;
      yDay = null; yMed = null;
      continue;
    }
    const open = first.o, close = d.get(lastM).c;
    if (prevClose > 0 && Math.abs(open / prevClose - 1) > CFG.MAX_GAP) { gaps.push(date); prevClose = close; yDay = null; yMed = null; continue; }
    days++;
    const all = ms.map(m => d.get(m)), dayRange = (Math.max(...all.map(b => b.h)) - Math.min(...all.map(b => b.l))) / open;
    const gap = prevClose > 0 ? Math.abs(open / prevClose - 1) : null, gapMed = H.gap.med();
    const row = { date, c: {} }, used = [];
    CFG.CHECKS.forEach((T, i) => {
      const pb = d.get(T - CFG.TF), p = pb ? pb.c : null, bs = ms.filter(m => m < T).map(m => d.get(m)), rest = ms.filter(m => m >= T).map(m => d.get(m));
      if (!(p > 0) || !bs.length || !rest.length) return;
      const hi = Math.max(p, ...rest.map(b => b.h)), lo = Math.min(p, ...rest.map(b => b.l)), C = rest[rest.length - 1].c;
      const rr = (hi - lo) / p, am = Math.abs(C / p - 1), ex = Math.max(hi - p, p - lo) / p;
      const mr = (Math.max(...bs.map(b => b.h)) - Math.min(...bs.map(b => b.l))) / open, mv = Math.abs(p / open - 1), vol = bs.reduce((x, b) => x + b.v, 0);
      const med = { rr: H.rr[i].med(), mr: H.mr[i].med(), mv: H.mv[i].med(), vol: H.vol[i].med() };
      const r = {}, x = {}, put = (k, val, m) => { const s = side(val, m); if (s) { r[k] = s; x[k] = val / m; } };
      put('morning_range', mr, med.mr); put('morning_move', mv, med.mv); put('morning_volume', vol > 0 ? vol : null, med.vol); put('gap', gap, gapMed); put('yesterday', yDay, yMed);
      const f = side(rr, med.rr);
      if (f) row.c[T] = { r, x, f, y: rr / med.rr, rr, am, ex };
      used.push(() => { H.rr[i].push(rr); H.mr[i].push(mr); H.mv[i].push(mv); if (vol > 0) H.vol[i].push(vol); });
    });
    used.forEach(f => f());                              // today joins the medians only after every reading and label of today has been made
    H.gap.push(gap);
    yMed = H.day.med(); yDay = dayRange; H.day.push(dayRange);     // for tomorrow: today's range, against the median of the 20 sessions before today
    prevClose = close;
    rows.push(row);
  }
  return { days, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, gaps, halfDays, rows };
}

const staleOf = (to, asOf) => (to && asOf ? Math.round((Date.parse(asOf + 'T12:00:00Z') - Date.parse(to + 'T12:00:00Z')) / 864e5) : null);
const share = (v, f) => (v.length ? v.filter(f).length / v.length : null);
// Spearman rank correlation (average ranks for ties)
function rankCorr(xs, ys) {
  const n = xs.length; if (n < 3) return null;
  const rank = (a) => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]), r = new Array(n); let i = 0; while (i < n) { let j = i; while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++; const rk = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k][1]] = rk; i = j + 1; } return r; };
  const rx = rank(xs), ry = rank(ys), mx = (n + 1) / 2; let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - mx) * (ry[i] - mx); sxx += (rx[i] - mx) ** 2; syy += (ry[i] - mx) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}
// the sizes that followed one group of days
function sizes(g) {
  const rr = g.map(x => x.rr), am = g.map(x => x.am), ex = g.map(x => x.ex);
  return { days: g.length, then_big: share(g, x => x.f === 'B'),
           range: { median: median(rr), p80: quant(rr, 0.8) },
           close_from_check: { median: median(am), p80: quant(am, 0.8), p90: quant(am, 0.9), within: CFG.WITHIN.map(w => share(g, x => x.am <= w)) },
           furthest: { median: median(ex), p80: quant(ex, 0.8), never_beyond: CFG.BEYOND.map(w => share(g, x => x.ex <= w)) } };
}

// one reading at one check on one symbol's rows -> its count against the best constant guess, and the sizes that followed
function cellStats(rows, reading, T) {
  const v = [];
  for (const r of rows || []) { const c = r.c && r.c[T]; if (c && c.r && c.r[reading]) v.push({ date: r.date, said: c.r[reading], x: c.x[reading], f: c.f, y: c.y, rr: c.rr, am: c.am, ex: c.ex }); }
  if (!v.length) return { n: 0 };
  const nB = v.filter(x => x.f === 'B').length, base = nB * 2 >= v.length ? 'B' : 'S';
  const d = v.map(x => ({ date: x.date, d: (x.said === x.f ? 1 : 0) - (base === x.f ? 1 : 0) }));
  const lift = FB.summ(d.map(x => x.d)), hv = FB.halves(d, x => x.d);
  return { n: v.length, from: v[0].date, to: v[v.length - 1].date,
           right: share(v, x => x.said === x.f), constant: NAME[base], constantRight: share(v, x => base === x.f), lift: lift.mean, t: lift.t,
           h1: { n: hv.h1.n, lift: hv.h1.mean }, h2: { n: hv.h2.n, lift: hv.h2.mean },
           saidBig: share(v, x => x.said === 'B'), rankCorr: rankCorr(v.map(x => x.x), v.map(x => x.y)),
           after: { big: sizes(v.filter(x => x.said === 'B')), small: sizes(v.filter(x => x.said === 'S')), all: sizes(v) } };
}

// bySym: { SPY: rowsOf(...), QQQ: rowsOf(...) }
function t21(bySym, opts = {}) {
  const miss = CFG.SYMS.filter(k => !(bySym && bySym[k] && bySym[k].rows && bySym[k].rows.length));
  if (miss.length) return { note: `no data for ${miss.join(', ')}`, pass: false, grade: 'INCOMPLETE', syms: CFG.SYMS };
  const each = {}; let dataOk = true;
  for (const k of CFG.SYMS) {
    const t = bySym[k], stale = staleOf(t.to, opts.asOf), ok = t.days >= CFG.MIN_DAYS && stale != null && stale <= FB.MAX_STALE_DAYS;
    if (!ok) dataOk = false;
    each[k] = { days: t.days, from: t.from, to: t.to, staleDays: stale, ok, gaps: (t.gaps || []).length, halfDays: t.halfDays || 0 };
  }
  const cells = CELLS().map(([reading, T]) => {
    const g = cellStats(bySym[CFG.GRADED].rows, reading, T), q = cellStats(bySym[CFG.REPLICA].rows, reading, T);
    const checks = { lift: g.lift != null && g.lift >= CFG.LIFT_MIN, t: g.t != null && g.t >= CFG.T_MIN,
                     halves: !!(g.h1 && g.h2 && g.h1.n >= FB.MIN_HALF_DAYS && g.h2.n >= FB.MIN_HALF_DAYS && g.h1.lift > 0 && g.h2.lift > 0), replica: q.lift != null && q.lift > 0 };
    return { reading, T, at: hhmm(T), [CFG.GRADED]: g, [CFG.REPLICA]: q, checks, pass: dataOk && checks.lift && checks.t && checks.halves && checks.replica };
  });
  const passed = cells.filter(c => c.pass), g0 = bySym[CFG.GRADED];
  return { syms: CFG.SYMS, graded: CFG.GRADED, from: g0.from, to: g0.to, n: g0.days, each, cells, passed: passed.map(c => `${c.reading} at ${c.at}`),
           trials: 1, cellsLooked: cells.length, asOf: opts.asOf || null, rev: CFG.REV, pass: dataOk && passed.length > 0, grade: dataOk ? (passed.length ? 'PASS' : 'fail') : 'INCOMPLETE' };
}

function verdict(res) {
  if (!res || res.note || res.grade === 'INCOMPLETE') return 'not run or incomplete: no reading';
  const g = res.graded, best = (res.cells || []).filter(c => c[g] && c[g].lift != null).sort((a, b) => b[g].lift - a[g].lift)[0];
  if (res.pass) return `the size of the rest of the day is told better than a constant guess by ${res.passed.length} of ${res.cells.length} cells; the best is ${best.reading} at ${best.at}, right ${(best[g].right * 100).toFixed(1)}% against ${(best[g].constantRight * 100).toFixed(1)}% (PASS)`;
  return `no reading told the size of the rest of the day better than a constant guess by the 5 points asked${best ? ` (the best, ${best.reading} at ${best.at}, was ${Math.abs(best[g].lift * 100).toFixed(1)} points ${best[g].lift >= 0 ? 'ahead' : 'behind'})` : ''}`;
}

// a compact copy for the open route: the grade, one row a cell, and the sizes that followed. Counts and percentages only.
function summary(res) {
  if (!res) return null;
  if (res.note || !res.cells) return { grade: res.grade || 'INCOMPLETE', note: res.note || null };
  const p1 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(1)), p2 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(2)), g = res.graded, q = res.syms.find(k => k !== g);
  const sz = (s) => (s && s.days ? [s.days, p1(s.then_big), p2(s.range.median), p2(s.range.p80), p2(s.close_from_check.median), p2(s.close_from_check.p80), p2(s.close_from_check.p90), ...s.close_from_check.within.map(p1), p2(s.furthest.median), p2(s.furthest.p80), ...s.furthest.never_beyond.map(p1)] : null);
  return { grade: res.grade, as_of: res.asOf || res.to, history: `${res.from} to ${res.to}, ${res.n} days`, reading: verdict(res),
           ...(res.rev === CFG.REV ? {} : { rule_note: 'computed before the half-day rule of 12/27 (under 20% of the volume from 1:15 pm): the half days are still in these counts; a re-run is pending' }),
           data: Object.fromEntries(res.syms.map(k => [k, `${res.each[k].days} days to ${res.each[k].to}, ${res.each[k].halfDays} half days left out${res.each[k].ok ? '' : ' (short)'}`])),
           columns: ['reading', 'at', 'days', 'right_pct', 'constant_guess', 'constant_right_pct', 'lift_points', 't', 'lift_2016_20', 'lift_2021_on', `${q}_lift_points`, 'said_big_pct', 'rank_corr', 'pass'],
           rows: res.cells.map(c => { const s = c[g], r = c[q]; return [c.reading, c.at, s.n, p1(s.right), s.constant || null, p1(s.constantRight), p1(s.lift), s.t == null ? null : +s.t.toFixed(2), s.h1 ? p1(s.h1.lift) : null, s.h2 ? p1(s.h2.lift) : null, p1(r.lift), p1(s.saidBig), s.rankCorr == null ? null : +s.rankCorr.toFixed(3), c.pass]; }),
           after_columns: ['days', 'then_big_pct', 'range_median_pct', 'range_p80_pct', 'close_from_check_median_pct', 'close_p80_pct', 'close_p90_pct', ...CFG.WITHIN.map(w => `ended_within_${(w * 100).toFixed(2)}pct`), 'furthest_median_pct', 'furthest_p80_pct', ...CFG.BEYOND.map(w => `never_beyond_${(w * 100).toFixed(2)}pct`)],
           after: res.cells.map(c => ({ reading: c.reading, at: c.at, said_big: sz(c[g].after && c[g].after.big), said_small: sz(c[g].after && c[g].after.small), all_days: sz(c[g].after && c[g].after.all) })) };
}

// 12/27: what the agent sleeve is given once a run is complete: for each check at which `reading` PASSED, how often it was right
// and the sizes that followed BIG, SMALL and all days, in percent of the price at the check. -> null when nothing to give.
function agentTable(res, reading = 'morning_range') {
  if (!res || res.note || !res.cells || res.grade === 'INCOMPLETE') return null;
  const g = res.graded, p1 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(1)), p2 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(2));
  const sz = (s) => (s && s.days ? { days: s.days, rest_of_day_was_big_pct: p1(s.then_big), rest_of_day_range_pct: { median: p2(s.range.median), p80: p2(s.range.p80) },
    close_from_check_pct: { median: p2(s.close_from_check.median), p80: p2(s.close_from_check.p80), p90: p2(s.close_from_check.p90) },
    close_ended_within: Object.fromEntries(CFG.WITHIN.map((w, i) => [(w * 100).toFixed(2) + '%', p1(s.close_from_check.within[i])])),
    furthest_from_check_pct: { median: p2(s.furthest.median), p80: p2(s.furthest.p80) },
    never_went_beyond: Object.fromEntries(CFG.BEYOND.map((w, i) => [(w * 100).toFixed(2) + '%', p1(s.furthest.never_beyond[i])])) } : null);
  const checks = {};
  for (const c of res.cells) if (c.reading === reading && c.pass && c[g] && c[g].after) checks[c.T] = { right_pct: p1(c[g].right), constant_guess_right_pct: p1(c[g].constantRight), big: sz(c[g].after.big), small: sz(c[g].after.small), all_days: sz(c[g].after.all) };
  return Object.keys(checks).length ? { reading, tested_on: `${g}, ${res.from} to ${res.to}, ${res.n} sessions`, hist: CFG.HIST, checks } : null;
}

function t21Report(res, sources = {}) {
  const L = [], pc = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%'), pts = (x) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(1));
  const f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  L.push('APEX FLOW HARNESS v2.1 — T21: can the SIZE of the rest of the day be told in the morning? (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 15-minute bars (split-adjusted)'}`);
  L.push(`A classification test: no return is graded, so it is not added to the count of return trials behind the deflated Sharpe ratio. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push(`════════ T21 The size of the rest of the day, named at 10:00, 10:30 and 11:00 — ${CFG.GRADED} graded, ${CFG.REPLICA} as the replication ════════`);
  if (res.note) L.push(`   not run — ${res.note}`);
  else {
    const g = res.graded, q = res.syms.find(k => k !== g);
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days)`);
    L.push(`   reading: ${verdict(res)}`);
    for (const k of res.syms) { const e = res.each[k], why = [e.days < CFG.MIN_DAYS ? 'fewer than ' + CFG.MIN_DAYS + ' days' : null, !(e.staleDays != null && e.staleDays <= FB.MAX_STALE_DAYS) ? 'bars ' + e.staleDays + ' days old' : null].filter(Boolean).join(', ');
      L.push(`   ${k}: ${e.days} days to ${e.to}${e.halfDays ? `, ${e.halfDays} half days left out` : ''}${e.gaps ? `, ${e.gaps} dropped as data breaks` : ''}${e.ok ? '' : `  ⚠ ${why}`}`); }
    L.push('');
    L.push(`   GRADED — is the rest of the day BIG or SMALL against its own last ${CFG.HIST} sessions, on ${g}. "constant" is always saying the more common of the two.`);
    L.push('   reading           at      days   right   constant (right)     lift     t     2016-20 | 2021-on   ' + q + ' lift   said big   rank corr   pass');
    for (const c of res.cells) { const s = c[g], r = c[q];
      L.push(`   ${c.reading.padEnd(17)} ${c.at.padEnd(6)} ${String(s.n || 0).padStart(5)}   ${pc(s.right).padStart(6)}  ${(s.constant || '—').padEnd(6)} (${pc(s.constantRight)})   ${pts(s.lift).padStart(6)}  ${f2(s.t).padStart(6)}   ${pts(s.h1 && s.h1.lift).padStart(6)} | ${pts(s.h2 && s.h2.lift).padEnd(6)}   ${pts(r.lift).padStart(6)}     ${pc(s.saidBig).padStart(6)}     ${f2(s.rankCorr).padStart(6)}     ${c.pass ? 'PASS' : 'no'}`); }
    L.push(`   a cell passes with lift >= ${pts(CFG.LIFT_MIN)} points, t >= ${CFG.T_MIN.toFixed(1)}, ahead in both halves, and ${q} ahead of its own constant guess.`);
    L.push('');
    L.push(`   NOT GRADED — THE TABLE: the sizes that followed each reading, on ${g}, as a percent of the price at the check`);
    L.push('   "close" = how far the session close was from the price at the check; "furthest" = the furthest the price went from it, either way');
    const line = (lab, s) => (s && s.days ? `      ${lab.padEnd(11)} ${String(s.days).padStart(5)} days · then big ${pc(s.then_big)} · range median ${pc(s.range.median, 2)}, 80th ${pc(s.range.p80, 2)} · close median ${pc(s.close_from_check.median, 2)}, 80th ${pc(s.close_from_check.p80, 2)}, 90th ${pc(s.close_from_check.p90, 2)}; ended within ${CFG.WITHIN.map((w, i) => `${(w * 100).toFixed(2)}%: ${pc(s.close_from_check.within[i], 0)}`).join(', ')} · furthest median ${pc(s.furthest.median, 2)}, 80th ${pc(s.furthest.p80, 2)}; never beyond ${CFG.BEYOND.map((w, i) => `${(w * 100).toFixed(2)}%: ${pc(s.furthest.never_beyond[i], 0)}`).join(', ')}` : `      ${lab.padEnd(11)}     0 days`);
    for (const c of res.cells) { const a = c[g].after || {}; L.push(`   ${c.reading} at ${c.at}${c.pass ? '  (PASS)' : ''}:`); L.push(line('said big', a.big)); L.push(line('said small', a.small)); L.push(line('all days', a.all)); }
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/27, before any bar was downloaded for it)');
  L.push(`  T21: ${FB.PASS.T21}`);
  L.push('');
  L.push('Half days: a session with under 20% of its volume from 1:15 pm on is left out. The pass line says 5% from 1:00 pm; that rule');
  L.push('found none of them on real data and was changed 12/27, after the verdict was in. About 21 fall in 2016-2026.');
  L.push('Limits: 15-minute bars, so highs and lows are bar highs and lows and a reading is taken at a bar close. BIG and SMALL are');
  L.push('against the last 20 sessions, so a quiet month and a wild one each have their own line; the table gives the sizes in');
  L.push('percent. Implied volatility, VIX and dealer gamma cannot be rebuilt from bars: a pass says the morning tells the size,');
  L.push('not that it tells more than option prices already do. A pass names a reading worth showing the agent; it is not a');
  L.push('trading rule, and a rule built on it would be a new trial.');
  return L.join('\n');
}

module.exports = { CFG, READINGS, CELLS, NAME, median, quant, rankCorr, rowsOf, cellStats, sizes, t21, t21Report, verdict, summary, agentTable };
