// flowDayType.js — 12/23 (Harrison: "lets train the agent on how to correctly identify a day" ... "yes"): flow harness v2.0,
// T20 — can the kind of day be told in the morning?
// Pure functions; read-only; places no trades. The pass line is in flowBacktest.js (PASS.T20), written 12/23 BEFORE any of
// this was computed or any bar downloaded for it.
//
// Why this test. The agent sleeve's plan named the kind of day at 9:20 on five days and was right on one. Since 12/22 three
// mechanical readings have been recorded at 10:05, 10:35 and 11:05 and scored each night; after eight days none is ahead of
// a coin (the noise band 4 of 8 at 10:35). On 12/23 all three said "range" at 11:05 on a day that kept 76% of its range,
// and the agent sold a condor on them. Eight days cannot say whether the kind of day can be read in the morning at all;
// ten years of bars can.
//
// What is graded is a classification, not a trading rule: no return is graded. And the label is the REST of the day, from
// the check to the close. The label the agent is scored on each night (the whole day, open to close) is reported too, but a
// reading made at 11:00 already contains ninety minutes of that day, so being "right" about it is partly arithmetic and is
// no help to a trade put on at 11:00. What a trade put on at the check needs is what happens after it.
//
// The readings are the ones the agent was being shown, plus the two the literature points to: the noise band (Zarattini,
// Aziz & Barbon 2024, the rule the QQQ momentum sleeve trades), the price against the open and the session VWAP, the first
// half hour (Gao, Han, Li & Zhou 2018: the first half-hour return from the prior close predicts the last half hour), the
// opening range (the first half hour's high and low), and the three price readings agreeing.
'use strict';
const FB = require('./flowBacktest');
const STD = require('./flowStd');

const CFG = {
  SYMS: ['SPY', 'QQQ'], GRADED: 'SPY', REPLICA: 'QQQ',   // SPY is graded (the agent's day type is SPY's); QQQ must not contradict it
  TF: 15,                                                // minute bars
  CHECKS: [600, 630, 660],                               // 10:00, 10:30, 11:00 ET
  NOISE_DAYS: 14, K: 1.0,                                // the noise band, as the QQQ rule and T19 measure it
  OR_END: 600,                                           // the opening range is the first half hour
  KEPT: 0.6,                                             // a trend keeps 60% of its range: the agent sleeve's own line (READ_TREND_KEPT)
  LIFT_MIN: 0.05, T_MIN: 3.0,                            // the pass line: 5 points over the best constant guess, t >= 3.0
  MIN_DAYS: 2000, MAX_GAP: 0.25, MIN_BARS: 24,           // history; an open more than 25% from the prior close is a data break; a full session has 26 bars
  // 12/27, after the first complete run: the rule "under 5% of the volume from 1:00 pm on" left out 0 of SPY's half days in
  // 2,761 sessions (QQQ: 1). On a 1:00 pm close these funds trade until 1:15 pm, and what trades after that is thin against
  // a full day but not against half of one. An ordinary session does 40-55% of its volume from 1:15 pm on, its last hour
  // alone about a quarter; a half day a few percent. The line is now 20% from 1:15 pm. About 21 half days fall in 2016-2026;
  // the report prints how many were left out, so the next run shows whether this rule finds them. Both verdicts were in
  // before the change (T20 fail by 13 to 41 points, T21 pass on 14 of 15 cells), and it moves under 1% of days.
  HALF_DAY_VOL: 0.20, HALF_DAY_FROM: 795,
  // 12/27: the revision of the rules that decide which days are in the data. A stored result from another revision is not
  // offered as the current result (the two runs of 12/27 left out none of the half days; revision 2 is the 20% rule above).
  REV: 2,
};
const READINGS = ['noise_band', 'open_and_vwap', 'first_half_hour', 'opening_range', 'agreement'];
const LATE_ONLY = new Set(['opening_range', 'agreement']);           // these need the first half hour to be over: 10:30 and 11:00 only
const CELLS = () => READINGS.flatMap(r => CFG.CHECKS.filter(T => !(LATE_ONLY.has(r) && T <= CFG.OR_END)).map(T => [r, T]));
const LABELS = ['U', 'D', 'R'], NAME = { U: 'trend_up', D: 'trend_down', R: 'range' };
const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// a stretch of the day from price p0 to close C with high H and low L -> 'U' | 'D' | 'R'
function label(p0, C, H, L) {
  if (!(p0 > 0) || !(C > 0) || !(H > L)) return 'R';
  return Math.abs(C - p0) / (H - L) >= CFG.KEPT - 1e-9 ? (C > p0 ? 'U' : 'D') : 'R';   // 1e-9: 0.6 of a range must not fail on floating point
}

// one symbol's 15-minute bars (Alpaca: { t, o, h, l, c, v, vw }, regular hours, split-adjusted) -> one compact row a day:
//   { date, w, c: { 600: { r: { noise_band, open_and_vwap, ... }, f, fr }, 630: ..., 660: ... } }
//   w   the whole day's label, open to close (what the agent is scored on each night)
//   r   each reading at that check, 'U' | 'D' | 'R'; a reading that cannot be made is absent
//   f   the label of the rest of the day, from the price at the check to the close; fr = that move as a fraction
// Every reading uses only bars that ENDED at or before the check; every f uses only bars that began at or after it.
function rowsOf(bars) {
  const map = new Map();
  for (const b of bars || []) {
    const q = FB.etParts(b.t); if (q.m < 570 || q.m >= 960 || !(+b.c > 0) || !(+b.o > 0)) continue;
    if (!map.has(q.day)) map.set(q.day, new Map());
    const h = +b.h > 0 ? +b.h : Math.max(+b.o, +b.c), l = +b.l > 0 ? +b.l : Math.min(+b.o, +b.c);
    map.get(q.day).set(q.m, { o: +b.o, h, l, c: +b.c, v: +b.v > 0 ? +b.v : 0, vw: +b.vw > 0 ? +b.vw : (h + l + +b.c) / 3 });
  }
  const dates = [...map.keys()].sort(), moveHist = CFG.CHECKS.map(() => []), firstHist = [], rows = [], gaps = [];
  let prevClose = null, days = 0, halfDays = 0;
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  for (const date of dates) {
    const d = map.get(date), first = d.get(570), ms = [...d.keys()].sort((a, b) => a - b), lastM = ms[ms.length - 1];
    // 12/27: a half day (1:00 pm close) still has bars until 4:00 pm in the feed: after-hours trades, a few percent of the day's
    // volume. The first run counted every one of them as a full session (1,928 SPY days from 2016-01-04 to 2023-08-30 is every
    // session in that span, half days included). The pass line says full sessions only, so a day whose bars from 1:00 pm on hold
    // under 5% of its volume is treated as the half day it is (an ordinary afternoon holds 40-50%). [Later the same day: that
    // rule found none on real data; see CFG.HALF_DAY_VOL for the one in force.]
    const volAll = ms.reduce((x, m) => x + d.get(m).v, 0), volLate = ms.filter(m => m >= CFG.HALF_DAY_FROM).reduce((x, m) => x + d.get(m).v, 0);
    const halfDay = !!first && (lastM === 780 - CFG.TF && d.size >= 13 || (volAll > 0 && lastM >= 780 && volLate / volAll < CFG.HALF_DAY_VOL));
    if (!first || halfDay || d.size < CFG.MIN_BARS || lastM < 960 - CFG.TF) {                // a half day or a gappy one: not a full session, so no row
      prevClose = halfDay && d.get(780 - CFG.TF) ? d.get(780 - CFG.TF).c : null;              // a half day still gives the next day its prior close (its 1:00 pm close); after a day with holes there is none, and no first-half-hour reading
      if (halfDay) halfDays++;
      continue;
    }
    const open = first.o, close = d.get(lastM).c;
    if (prevClose > 0 && Math.abs(open / prevClose - 1) > CFG.MAX_GAP) { gaps.push(date); prevClose = close; continue; }   // an unadjusted split
    days++;
    const before = (T) => ms.filter(m => m < T).map(m => d.get(m)), from = (T) => ms.filter(m => m >= T).map(m => d.get(m));
    const at = (T) => { const b = d.get(T - CFG.TF); return b ? b.c : null; };              // the close of the bar that ENDS at minute T
    const all = ms.map(m => d.get(m));
    const row = { date, w: label(open, close, Math.max(...all.map(b => b.h)), Math.min(...all.map(b => b.l))), c: {} };
    const p10 = at(CFG.OR_END), r1 = prevClose > 0 && p10 > 0 ? p10 / prevClose - 1 : null;
    const orB = before(CFG.OR_END), orH = orB.length ? Math.max(...orB.map(b => b.h)) : null, orL = orB.length ? Math.min(...orB.map(b => b.l)) : null;
    const firstNoise = firstHist.length >= CFG.NOISE_DAYS ? avg(firstHist) : null;
    const moves = CFG.CHECKS.map(T => { const p = at(T); return p > 0 ? p / open - 1 : null; });
    CFG.CHECKS.forEach((T, i) => {
      const p = at(T), rest = from(T); if (!(p > 0) || !rest.length) return;
      const r = {}, mv = moves[i], h = moveHist[i];
      if (h.length >= CFG.NOISE_DAYS) { const noise = avg(h); if (noise > 0) r.noise_band = Math.abs(mv) >= CFG.K * noise ? (mv > 0 ? 'U' : 'D') : 'R'; }
      { const bs = before(T), vol = bs.reduce((x, b) => x + b.v, 0);
        if (vol > 0) { const vwap = bs.reduce((x, b) => x + b.vw * b.v, 0) / vol; r.open_and_vwap = p > open && p > vwap ? 'U' : p < open && p < vwap ? 'D' : 'R'; } }
      if (r1 != null && firstNoise > 0) r.first_half_hour = Math.abs(r1) >= CFG.K * firstNoise ? (r1 > 0 ? 'U' : 'D') : 'R';
      if (T > CFG.OR_END && orH > 0 && orL > 0) r.opening_range = p > orH ? 'U' : p < orL ? 'D' : 'R';
      if (T > CFG.OR_END && r.noise_band && r.open_and_vwap && r.opening_range)
        r.agreement = r.noise_band !== 'R' && r.noise_band === r.open_and_vwap && r.noise_band === r.opening_range ? r.noise_band : 'R';
      const C = rest[rest.length - 1].c;
      row.c[T] = { r, f: label(p, C, Math.max(p, ...rest.map(b => b.h)), Math.min(p, ...rest.map(b => b.l))), fr: C / p - 1 };
    });
    CFG.CHECKS.forEach((T, i) => { if (moves[i] != null) { moveHist[i].push(Math.abs(moves[i])); if (moveHist[i].length > CFG.NOISE_DAYS) moveHist[i].shift(); } });   // today joins the averages only after it is used
    if (r1 != null) { firstHist.push(Math.abs(r1)); if (firstHist.length > CFG.NOISE_DAYS) firstHist.shift(); }
    prevClose = close;
    rows.push(row);
  }
  return { days, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, gaps, halfDays, rows };
}

const staleOf = (to, asOf) => (to && asOf ? Math.round((Date.parse(asOf + 'T12:00:00Z') - Date.parse(to + 'T12:00:00Z')) / 864e5) : null);
const share = (v, f) => (v.length ? v.filter(f).length / v.length : null);
const most = (v, f) => { let best = 'R', n = -1; for (const L of LABELS) { const k = v.filter(x => f(x) === L).length; if (k > n) { n = k; best = L; } } return best; };

// one reading at one check on one symbol's rows -> its count against the best constant guess
function cellStats(rows, reading, T) {
  const v = [];
  for (const r of rows || []) { const c = r.c && r.c[T]; if (c && c.r && c.r[reading]) v.push({ date: r.date, said: c.r[reading], f: c.f, w: r.w, fr: c.fr }); }
  if (!v.length) return { n: 0 };
  const base = most(v, x => x.f), baseW = most(v, x => x.w);
  const d = v.map(x => ({ date: x.date, d: (x.said === x.f ? 1 : 0) - (base === x.f ? 1 : 0) }));
  const lift = FB.summ(d.map(x => x.d)), hv = FB.halves(d, x => x.d);
  const named = v.filter(x => x.said !== 'R');
  const after = LABELS.map(L => { const g = v.filter(x => x.said === L); return { said: NAME[L], days: g.length, then_trend_up: share(g, x => x.f === 'U'), then_trend_down: share(g, x => x.f === 'D'), then_range: share(g, x => x.f === 'R'), move_to_close: FB.summ(g.map(x => x.fr * 1e4)) }; });
  return { n: v.length, from: v[0].date, to: v[v.length - 1].date,
           right: share(v, x => x.said === x.f), constant: NAME[base], constantRight: share(v, x => base === x.f), lift: lift.mean, t: lift.t,
           h1: { n: hv.h1.n, lift: hv.h1.mean }, h2: { n: hv.h2.n, lift: hv.h2.mean },
           restOfDay: { trend_up: share(v, x => x.f === 'U'), trend_down: share(v, x => x.f === 'D'), range: share(v, x => x.f === 'R') },
           saidTrend: named.length / v.length, moveItsWay: FB.summ(named.map(x => (x.said === 'U' ? 1 : -1) * x.fr * 1e4)),
           wholeDay: { right: share(v, x => x.said === x.w), constant: NAME[baseW], constantRight: share(v, x => baseW === x.w) }, after };
}

// bySym: { SPY: rowsOf(...), QQQ: rowsOf(...) }
function t20(bySym, opts = {}) {
  const miss = CFG.SYMS.filter(k => !(bySym && bySym[k] && bySym[k].rows && bySym[k].rows.length));
  if (miss.length) return { note: `no data for ${miss.join(', ')}`, pass: false, grade: 'INCOMPLETE', syms: CFG.SYMS };
  const each = {}; let dataOk = true;
  for (const k of CFG.SYMS) {
    const t = bySym[k], stale = staleOf(t.to, opts.asOf), ok = t.days >= CFG.MIN_DAYS && stale != null && stale <= FB.MAX_STALE_DAYS;
    if (!ok) dataOk = false;
    each[k] = { days: t.days, from: t.from, to: t.to, staleDays: stale, ok, gaps: (t.gaps || []).length, halfDays: t.halfDays || 0,
                wholeDay: { trend_up: share(t.rows, r => r.w === 'U'), trend_down: share(t.rows, r => r.w === 'D'), range: share(t.rows, r => r.w === 'R') } };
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

// what the test says in one line, for the dashboard and for the agent
function verdict(res) {
  if (!res || res.note || res.grade === 'INCOMPLETE') return 'not run or incomplete: no reading';
  if (res.pass) return `the rest of the day could be told better than a constant guess by: ${res.passed.join('; ')} (PASS)`;
  const best = (res.cells || []).filter(c => c[res.graded] && c[res.graded].lift != null).sort((a, b) => b[res.graded].lift - a[res.graded].lift)[0];
  return `no reading told what the rest of the day became better than always guessing the most common kind${best ? ` (the best, ${best.reading} at ${best.at}, was ${Math.abs(best[res.graded].lift * 100).toFixed(1)} points ${best[res.graded].lift >= 0 ? 'ahead' : 'behind'})` : ''}`;
}

// a compact copy for the open agent route: the grade and one row a cell. No prices, nothing about the account.
function summary(res) {
  if (!res) return null;
  if (res.note || !res.cells) return { grade: res.grade || 'INCOMPLETE', note: res.note || null };
  const p1 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(1)), g = res.graded, q = res.syms.find(k => k !== g);
  return { grade: res.grade, as_of: res.asOf || res.to, history: `${res.from} to ${res.to}, ${res.n} days`, reading: verdict(res),
           ...(res.rev === CFG.REV ? {} : { rule_note: 'computed before the half-day rule of 12/27 (under 20% of the volume from 1:15 pm): the half days are still in these counts; a re-run is pending' }),
           whole_day_share_pct: res.each[g] ? { trend_up: p1(res.each[g].wholeDay.trend_up), trend_down: p1(res.each[g].wholeDay.trend_down), range: p1(res.each[g].wholeDay.range) } : null,
           columns: ['reading', 'at', 'days', 'right_pct', 'constant_guess', 'constant_right_pct', 'lift_points', 't', 'lift_2016_20', 'lift_2021_on', `${q}_lift_points`, 'said_trend_pct', 'move_its_way_bp', 'move_t', 'whole_day_right_pct', 'pass'],
           rows: res.cells.map(c => { const s = c[g], r = c[q]; return [c.reading, c.at, s.n, p1(s.right), s.constant || null, p1(s.constantRight), p1(s.lift), s.t == null ? null : +s.t.toFixed(2), s.h1 ? p1(s.h1.lift) : null, s.h2 ? p1(s.h2.lift) : null, p1(r.lift),
             p1(s.saidTrend), s.moveItsWay && s.moveItsWay.mean != null ? +s.moveItsWay.mean.toFixed(1) : null, s.moveItsWay && s.moveItsWay.t != null ? +s.moveItsWay.t.toFixed(2) : null, s.wholeDay ? p1(s.wholeDay.right) : null, c.pass]; }),
           after: res.cells.map(c => ({ reading: c.reading, at: c.at, rows: (c[g].after || []).map(a => [a.said, a.days, p1(a.then_trend_up), p1(a.then_trend_down), p1(a.then_range), a.move_to_close.mean == null ? null : +a.move_to_close.mean.toFixed(1), a.move_to_close.t == null ? null : +a.move_to_close.t.toFixed(2)]) })),
           after_columns: ['reading_said', 'days', 'rest_of_day_trend_up_pct', 'rest_of_day_trend_down_pct', 'rest_of_day_range_pct', 'move_to_close_bp', 't'] };
}

// 12/27: what the agent sleeve is told once a COMPLETE run exists (a fail included: that nothing reads the kind of day is the
// finding). Counts and shares only. -> null while the run is missing or incomplete.
function agentFacts(res) {
  if (!res || res.note || !res.cells || res.grade === 'INCOMPLETE') return null;
  const g = res.graded, p1 = (x) => (x == null || !isFinite(x) ? null : +(x * 100).toFixed(1)), e = res.each[g];
  const best = res.cells.filter(c => c[g] && c[g].lift != null).sort((a, b) => b[g].lift - a[g].lift)[0], ref = res.cells.find(c => c.T === 630 && c[g] && c[g].restOfDay) || best;
  return { tested_on: `${g}, ${res.from} to ${res.to}, ${res.n} sessions`,
           whole_days_pct: { range: p1(e.wholeDay.range), trend_up: p1(e.wholeDay.trend_up), trend_down: p1(e.wholeDay.trend_down) },
           rest_of_day_from_1030_pct: ref && ref[g].restOfDay ? { range: p1(ref[g].restOfDay.range), trend_up: p1(ref[g].restOfDay.trend_up), trend_down: p1(ref[g].restOfDay.trend_down) } : null,
           morning_readings_tested: res.cells.length, that_beat_always_saying_the_most_common_kind: res.passed.length,
           best_of_them: best ? `${best.reading.replace(/_/g, ' ')} at ${best.at}: right ${p1(best[g].right)}% of the time, against ${p1(best[g].constantRight)}% for always saying ${best[g].constant}` : null,
           passed: res.passed.length ? res.passed : undefined };
}

function t20Report(res, sources = {}) {
  const L = [], pc = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%'), pts = (x) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(1));
  const f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  L.push('APEX FLOW HARNESS v2.0 — T20: can the kind of day be told in the morning? (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 15-minute bars (split-adjusted)'}`);
  L.push(`A classification test: no return is graded, so it is not added to the count of return trials behind the deflated Sharpe ratio. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push(`════════ T20 The rest of the day, named at 10:00, 10:30 and 11:00 — ${CFG.GRADED} graded, ${CFG.REPLICA} as the replication ════════`);
  if (res.note) L.push(`   not run — ${res.note}`);
  else {
    const g = res.graded, q = res.syms.find(k => k !== g);
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days)`);
    L.push(`   reading: ${verdict(res)}`);
    for (const k of res.syms) { const e = res.each[k], why = [e.days < CFG.MIN_DAYS ? 'fewer than ' + CFG.MIN_DAYS + ' days' : null, !(e.staleDays != null && e.staleDays <= FB.MAX_STALE_DAYS) ? 'bars ' + e.staleDays + ' days old' : null].filter(Boolean).join(', ');
      L.push(`   ${k}: ${e.days} days to ${e.to}${e.halfDays ? `, ${e.halfDays} half days left out` : ''}${e.gaps ? `, ${e.gaps} dropped as data breaks` : ''}${e.ok ? '' : `  ⚠ ${why}`} · whole days: trend up ${pc(e.wholeDay.trend_up)}, trend down ${pc(e.wholeDay.trend_down)}, range ${pc(e.wholeDay.range)}`); }
    L.push('');
    L.push(`   GRADED — the rest of the day (from the check to the close), on ${g}. "constant" is always guessing the most common kind.`);
    L.push('   reading           at      days   right   constant (right)       lift     t     2016-20 | 2021-on   ' + q + ' lift   pass');
    for (const c of res.cells) { const s = c[g], r = c[q];
      L.push(`   ${c.reading.padEnd(17)} ${c.at.padEnd(6)} ${String(s.n).padStart(5)}   ${pc(s.right).padStart(6)}  ${(s.constant || '—').padEnd(10)} (${pc(s.constantRight)})   ${pts(s.lift).padStart(6)}  ${f2(s.t).padStart(6)}   ${pts(s.h1 && s.h1.lift).padStart(6)} | ${pts(s.h2 && s.h2.lift).padEnd(6)}   ${pts(r.lift).padStart(6)}     ${c.pass ? 'PASS' : 'no'}`); }
    L.push(`   a cell passes with lift >= ${pts(CFG.LIFT_MIN)} points, t >= ${CFG.T_MIN.toFixed(1)}, ahead in both halves, and ${q} ahead of its own constant guess.`);
    L.push('');
    L.push('   NOT GRADED — when a reading named a trend: how often it did, and the move from the check to the close in that direction (before costs)');
    for (const c of res.cells) { const s = c[g]; L.push(`   ${c.reading.padEnd(17)} ${c.at.padEnd(6)} named a trend on ${pc(s.saidTrend)} of days · move its way ${s.moveItsWay && s.moveItsWay.n ? `${f2(s.moveItsWay.mean, 1)} bp (t ${f2(s.moveItsWay.t)}, n ${s.moveItsWay.n})` : 'n/a'}`); }
    L.push('');
    L.push('   NOT GRADED — the whole-day label the agent is scored on each night (a morning reading already contains part of it)');
    for (const c of res.cells) { const s = c[g]; L.push(`   ${c.reading.padEnd(17)} ${c.at.padEnd(6)} right ${pc(s.wholeDay && s.wholeDay.right)} · always "${s.wholeDay ? s.wholeDay.constant : '—'}" ${pc(s.wholeDay && s.wholeDay.constantRight)}`); }
    L.push('');
    L.push(`   NOT GRADED — THE TABLE: what the rest of the day became after each reading, on ${g}`);
    for (const c of res.cells) {
      L.push(`   ${c.reading} at ${c.at}:`);
      for (const a of c[g].after || []) L.push(`      said ${a.said.padEnd(10)} ${String(a.days).padStart(5)} days → trend up ${pc(a.then_trend_up)}, trend down ${pc(a.then_trend_down)}, range ${pc(a.then_range)} · move to the close ${a.move_to_close.n ? `${f2(a.move_to_close.mean, 1)} bp (t ${f2(a.move_to_close.t)})` : 'n/a'}`);
    }
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/23, before any bar was downloaded for it)');
  L.push(`  T20: ${FB.PASS.T20}`);
  L.push('');
  L.push('Half days: a session with under 20% of its volume from 1:15 pm on is left out (the rule first written, 5% from 1:00 pm, found');
  L.push('none of them on real data; changed 12/27 after both verdicts were in). About 21 fall in 2016-2026.');
  L.push('Limits: 15-minute bars, so a reading is taken at a bar close and the session VWAP is built from 15-minute bar VWAPs.');
  L.push('The label is one line (60% of the range kept) on a stretch of the day; a quiet stretch of a few basis points is labelled');
  L.push('like a large one, which is why the move to the close is printed beside it. Dealer gamma, breadth and VIX cannot be');
  L.push('rebuilt from bars and are not tested here. A pass names a reading worth showing the agent; it is not a trading rule,');
  L.push('and a rule built on it would be a new trial.');
  return L.join('\n');
}

module.exports = { CFG, READINGS, CELLS, NAME, label, rowsOf, cellStats, t20, t20Report, verdict, summary, agentFacts };
