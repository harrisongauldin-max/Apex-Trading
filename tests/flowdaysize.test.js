// Flow harness v2.1 (12/27, Harrison: "running t20 now get to work on t21"): T21 — can the SIZE of the rest of the day be told
// in the morning? Hand-built 15-minute days with KNOWN sizes, a check that no reading can see past its check and no size
// uses anything before it, the same sessions as T20 day for day, synthetic histories for every branch of the pass line, the
// table of sizes, the summary on the open route, and the background job behind /api/flow-backtest?tests=T21 (Alpaca mocked).
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js")), FS = require(H.R("flowDaySize.js")), FD = require(H.R("flowDayType.js"));
FB.DL.PACE_MS = 0;   // 12/27: as flowdaytype.test.js
const CFG = FS.CFG;

let seed = 4242; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 1e-9 : tol);
// one session of 15-minute bars from a function minute -> price; o.v(m) gives a bar's volume (default 1000)
const dayBars = (day, f, o = {}) => { const out = []; for (let m = 570; m < (o.until || 960); m += 15) out.push({ t: iso(day, m), o: f(m), h: Math.max(f(m), f(m + 15)), l: Math.min(f(m), f(m + 15)), c: f(m + 15), v: o.v ? o.v(m) : 1000 }); return out; };
// `open` at 9:30, open x (1 + a) from 10:00, then steps { minute: level as a fraction from the open }
const path = (open, a, steps = {}) => (m) => { let lvl = m <= 570 ? 0 : m >= 600 ? a : a * (m - 570) / 30; for (const k of Object.keys(steps).map(Number).sort((x, y) => x - y)) if (m >= k) lvl = steps[k]; return open * (1 + lvl); };

(async () => {
  try {
    // ───────── the pass line ─────────
    const P = FB.PASS.T21, src = H.read("flowBacktest.js");
    H.ok(/Written 12\/27, before any bar was downloaded for it and before any size figure was computed/.test(P) && /A classification, not a trading rule: no return is graded/.test(P) && /SPY graded, QQQ the replication/.test(P) && /That is 15 cells/.test(P)
      && /at least 5 percentage points above the best constant guess/.test(P) && /has t >= 3\.0/.test(P) && /ahead of the constant guess in both halves/.test(P) && /ahead of its own constant guess on QQQ/.test(P) && /T21 passes if any cell passes/.test(P)
      && /My expectation, stated before the run: morning_range passes at all three checks with about 60% right/.test(P) && /gap is the weakest and fails/.test(P) && /it does not say the morning tells more than option prices already do/.test(P)
      && /v2\.1 — written 12\/27, BEFORE any bar was downloaded/.test(src) && FB.TRIALS_TO_DATE === 47,
      "T21 pass line: big or small against the last 20 sessions, SPY graded and QQQ the replication, 15 cells, 5 points and t 3.0 over the best constant guess, both halves; the expectation is stated; no return trial is added (46)");
    H.ok(CFG.SYMS.join() === "SPY,QQQ" && CFG.GRADED === "SPY" && CFG.TF === 15 && CFG.CHECKS.join() === "600,630,660" && CFG.HIST === 20 && CFG.LIFT_MIN === 0.05 && CFG.T_MIN === 3 && CFG.MIN_DAYS === 2000 && CFG.MAX_GAP === 0.25 && CFG.HALF_DAY_VOL === 0.2 && CFG.HALF_DAY_FROM === 795 && CFG.HALF_DAY_FROM === FD.CFG.HALF_DAY_FROM
      && CFG.WITHIN.join() === "0.0025,0.005,0.0075,0.01" && CFG.BEYOND.join() === "0.005,0.01" && FS.CELLS().length === 15 && FS.READINGS.join() === "morning_range,morning_move,morning_volume,gap,yesterday"
      && /previous 20 sessions/.test(P) && /0\.25%, 0\.50%, 0\.75% and 1\.00%/.test(P) && /never went beyond 0\.50% and 1\.00%/.test(P) && /under 5% of its volume from 1:00 pm on/.test(P)
      && CFG.MIN_DAYS === FD.CFG.MIN_DAYS && CFG.MAX_GAP === FD.CFG.MAX_GAP && CFG.MIN_BARS === FD.CFG.MIN_BARS && CFG.HALF_DAY_VOL === FD.CFG.HALF_DAY_VOL,
      "the numbers in the code match the line, and the session rules are T20's (the half-day rule is the one changed 12/27 after the verdict: the line's own wording, 5% from 1:00 pm, is left as written and the report says what replaced it)");
    H.ok(/Half days: a session with under 20% of its volume from 1:15 pm on is left out\. The pass line says 5% from 1:00 pm; that rule/.test(FS.t21Report({ note: "x", grade: "INCOMPLETE" })), "every T21 report states the half-day rule in force and that it differs from the line");

    // ───────── the small helpers ─────────
    H.ok(FS.median([3, 1, 2]) === 2 && FS.median([4, 1, 3, 2]) === 2.5 && FS.median([]) === null && near(FS.quant([1, 2, 3, 4, 5], 0.8), 4.2) && FS.quant([7], 0.9) === 7 && FS.quant([], 0.5) === null
      && near(FS.rankCorr([1, 2, 3, 4], [10, 20, 30, 40]), 1) && near(FS.rankCorr([1, 2, 3, 4], [9, 7, 5, 1]), -1) && near(FS.rankCorr([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.8) && FS.rankCorr([1, 1, 1], [1, 2, 3]) === null && FS.rankCorr([1, 2], [1, 2]) === null,
      "median, quantile (interpolated) and rank correlation, including ties and too few points");

    // ───────── one symbol's bars -> rows, on days whose sizes are known ─────────
    // 22 ordinary days: +/-0.3% by 10:00, a 0.2% excursion at 11:40 and back by 13:20. 2,000 shares by 10:00.
    const D = weekdays("2026-03-02", 30);
    const ord = (i) => dayBars(D[i], path(100, i % 2 ? 0.003 : -0.003, { 700: (i % 2 ? 0.003 : -0.003) + 0.002, 800: i % 2 ? 0.003 : -0.003 }));
    let base = []; for (let i = 0; i < 22; i++) base = base.concat(ord(i));
    // day X (index 22): opens 1% above the prior close, +0.6% by 10:00 on three times the volume, then a 0.8% run and a fade below the 10:00 price
    const dayX = dayBars(D[22], path(101, 0.006, { 700: 0.014, 900: 0.004 }), { v: (m) => (m < 600 ? 3000 : 1000) });
    // day Y (index 23): opens at the prior close, +0.1% by 10:00 on half the volume, and barely moves
    const yOpen = 101 * 1.004, dayY = dayBars(D[23], path(yOpen, 0.001, { 700: 0.0015, 800: 0.001 }), { v: (m) => (m < 600 ? 500 : 1000) });
    const rowsA = FS.rowsOf(base.concat(dayX, dayY)), R = (d) => rowsA.rows.find(r => r.date === d);
    { const x = R(D[22]).c[600], p = 101 * 1.006;
      H.ok(rowsA.days === 24 && x.f === "B" && near(x.rr, (101 * 1.014 - 101 * 1.004) / p, 1e-12) && near(x.am, Math.abs(101 * 1.004 / p - 1), 1e-12) && near(x.ex, (101 * 1.014 - p) / p, 1e-12),
        "day X from 10:00: the range (high to low over the rest of the day), the close's distance from the 10:00 price, and the furthest the price went, each as a share of the 10:00 price", JSON.stringify(x));
      H.ok(x.r.morning_range === "B" && x.r.morning_move === "B" && x.r.morning_volume === "B" && x.r.gap === "B" && x.r.yesterday === "B" && near(x.x.morning_range, 0.006 / 0.003, 1e-9) && near(x.x.morning_volume, 3, 1e-9) && near(x.y, x.rr / R(D[21]).c[600].rr, 0.02),
        "day X's readings: twice the usual morning range and move, three times the volume, a 1% gap against 0.3%, and yesterday (an 0.5% day) above the 0.4% median: all BIG; the ratios are to the last 20 sessions' medians", JSON.stringify([x.r, x.x])); }
    { const y = R(D[23]).c[600];
      H.ok(y.f === "S" && y.r.morning_range === "S" && y.r.morning_move === "S" && y.r.morning_volume === "S" && y.r.gap === "S" && y.r.yesterday === "B" && near(y.am, 0, 1e-12) && y.rr < 0.001,
        "day Y: a quiet morning on half the volume with no gap, and a rest of day of 0.05%: SMALL on every count but yesterday (day X's 1.4% range)", JSON.stringify([y.r, y.rr])); }
    // what cannot be made is absent, never guessed
    H.ok(!R(D[0]).c[600] && !R(D[19]).c[600] && R(D[20]).c[600] && R(D[20]).c[600].r.morning_range && R(D[20]).c[600].r.gap === undefined && R(D[20]).c[600].r.yesterday === undefined && R(D[21]).c[600].r.gap && R(D[21]).c[600].r.yesterday,
      "no label before 20 sessions of history; the gap needs 20 earlier gaps and yesterday needs 20 sessions before yesterday (one more day each)");
    // a value equal to the median is not above it
    H.ok(R(D[21]).c[600].r.morning_volume === "S" && R(D[21]).c[600].r.morning_range === "S", "a reading equal to its median is SMALL (the line says above)");

    // ───────── nothing can see past its check, and no size uses what came before it ─────────
    { const mk = (late, o) => FS.rowsOf(base.concat(dayBars(D[22], path(101, 0.006, late), o || { v: (m) => (m < 600 ? 3000 : 1000) }))).rows.pop();
      const a = mk({ 700: 0.014, 900: 0.004 }), b = mk({ 615: -0.03, 900: 0.05 }), c = mk({ 700: 0.014, 900: 0.004 }, { v: (m) => (m < 600 ? 3000 : 90000) });
      H.ok(JSON.stringify(a.c[600].r) === JSON.stringify(b.c[600].r) && JSON.stringify(a.c[600].x) === JSON.stringify(b.c[600].x) && b.c[600].rr > a.c[600].rr * 5 && JSON.stringify(a.c[600].r) === JSON.stringify(c.c[600].r) && c.c[660].r.morning_volume === "B",
        "changing the day (prices or volume) after a check changes no reading taken at it; only the sizes that followed move");
      const t1 = FS.rowsOf(base.concat(dayBars(D[22], (m) => (m <= 660 ? path(101, 0.006)(m) : 101.6 + (m - 660) * 0.002)))).rows.pop();
      const t2 = FS.rowsOf(base.concat(dayBars(D[22], (m) => (m < 660 ? 101 - (660 - m) * 0.02 : m === 660 ? 101.606 : 101.6 + (m - 660) * 0.002)))).rows.pop();
      H.ok(near(t1.c[660].rr, t2.c[660].rr, 1e-12) && near(t1.c[660].am, t2.c[660].am, 1e-12) && near(t1.c[660].ex, t2.c[660].ex, 1e-12) && t1.c[660].x.morning_range !== t2.c[660].x.morning_range,
        "the sizes from 11:00 depend only on the 11:00 price and what came after: a different morning leaves them unchanged"); }

    // ───────── the same sessions as T20, day for day ─────────
    { const half = dayBars(D[24], path(100, 0.01, { 800: 0.03 })).map((b, i) => Object.assign({}, b, { v: i < 14 ? 1000 : 30 })), holes = dayBars(D[25], path(100, 0.002), { until: 700 }), split = dayBars(D[26], path(160, 0.001));
      const all = base.concat(dayX, dayY, half, holes, split, dayBars(D[27], path(160, 0.002)), dayBars(D[28], path(160.3, 0.001)));
      const s = FS.rowsOf(all), t = FD.rowsOf(all.map(b => Object.assign({ vw: (b.h + b.l + b.c) / 3 }, b)));
      H.ok(s.days === t.days && s.halfDays === t.halfDays && s.halfDays === 1 && s.gaps.join() === t.gaps.join() && s.rows.map(r => r.date).join() === t.rows.map(r => r.date).join() && s.from === t.from && s.to === t.to && !s.rows.find(r => r.date === D[24]) && !s.rows.find(r => r.date === D[25]),
        "T21 keeps exactly the sessions T20 keeps: the half day (thin afternoon) and the day with missing bars are out, the same data break is dropped", JSON.stringify([s.days, t.days, s.halfDays, s.gaps]));
      // after a half day: the gap is measured from its 1:00 pm close; "yesterday" is skipped once (it was not a full day's range)
      const s2 = FS.rowsOf(base.concat(dayX, dayY, half, dayBars(D[25], path(101.2, 0.003, { 700: 0.006, 800: 0.003 })), dayBars(D[26], path(101.5, 0.003, { 700: 0.006, 800: 0.003 })))), aft = s2.rows.find(r => r.date === D[25]).c[600], nxt = s2.rows.find(r => r.date === D[26]).c[600];
      H.ok(aft.r.yesterday === undefined && aft.r.gap === "S" && near(aft.x.gap * 0.003, Math.abs(101.2 / 101 - 1), 2e-4) && nxt.r.yesterday !== undefined,
        "the session after a half day: its gap is from the half day's 1:00 pm price (101), and it has no yesterday reading; the one after has it again", JSON.stringify([aft.r, aft.x.gap])); }

    // ───────── synthetic histories: every branch of the pass line ─────────
    const DAYS = weekdays("2016-01-04", 2700), LAST = DAYS[DAYS.length - 1];
    // the rest of the day is BIG on half the days; acc(reading, T, date) = the chance that reading names it. Sizes: a big rest of day is about 3x a small one.
    const mkHist = (acc, o = {}) => ({ days: (o.n || DAYS.length), from: DAYS[0], to: DAYS[(o.n || DAYS.length) - 1], gaps: [], halfDays: 0, rows: DAYS.slice(0, o.n || DAYS.length).map(date => {
      const c = {};
      for (const T of CFG.CHECKS) { const f = rnd() < 0.5 ? "B" : "S", r = {}, x = {}, y = f === "B" ? 1.05 + rnd() * 2 : 0.2 + rnd() * 0.8, rr = y * 0.006, am = rr * (0.2 + rnd() * 0.6), ex = Math.max(am, rr * (0.5 + rnd() * 0.5));
        for (const k of FS.READINGS) { const said = rnd() < acc(k, T, date) ? f : (f === "B" ? "S" : "B"); r[k] = said; x[k] = said === "B" ? 1.05 + rnd() * 2 : 0.2 + rnd() * 0.8; }
        c[T] = { r, x, f, y, rr, am, ex }; }
      return { date, c };
    }) });
    const only = (name, T, a) => (k, t) => (k === name && t === T ? a : 0.5);
    const cell = (res, name, T) => res.cells.find(c => c.reading === name && c.T === T);
    // (a) one reading at one check names the size 65% of the time on both symbols
    const good = FS.t21({ SPY: mkHist(only("morning_range", 630, 0.65)), QQQ: mkHist(only("morning_range", 630, 0.62)) }, { asOf: LAST });
    { const c = cell(good, "morning_range", 630), s = c.SPY;
      H.ok(good.grade === "PASS" && good.pass && good.passed.join() === "morning_range at 10:30" && c.pass && c.checks.lift && c.checks.t && c.checks.halves && c.checks.replica && good.cells.filter(x => x.pass).length === 1 && good.cellsLooked === 15 && good.trials === 1,
        "a reading that names the size 65% of the time passes its cell, and only that cell passes", JSON.stringify(good.passed));
      H.ok(s.n === 2700 && near(s.constantRight, 0.5, 0.03) && near(s.right, 0.65, 0.03) && near(s.lift, s.right - s.constantRight, 1e-9) && s.t > 6 && s.h1.n + s.h2.n === 2700 && s.h1.lift > 0.08 && s.h2.lift > 0.08 && s.rankCorr > 0.15 && near(s.saidBig, 0.5, 0.04),
        "the cell's numbers: lift = share right minus the share the more common of big and small is right; halves; a positive rank correlation", JSON.stringify([s.right, s.constantRight, s.lift, s.t, s.rankCorr]));
      const a = s.after;
      H.ok(a.big.days + a.small.days === 2700 && a.all.days === 2700 && a.big.then_big > 0.6 && a.small.then_big < 0.4 && a.big.range.median > a.small.range.median * 1.3 && a.big.range.p80 > a.big.range.median && a.big.close_from_check.p90 >= a.big.close_from_check.p80 && a.big.close_from_check.p80 >= a.big.close_from_check.median
        && a.big.close_from_check.within.length === 4 && a.big.close_from_check.within.every((w, i, v) => i === 0 || w >= v[i - 1]) && a.small.close_from_check.within[1] > a.big.close_from_check.within[1] && a.big.furthest.never_beyond.length === 2 && a.small.furthest.never_beyond[0] > a.big.furthest.never_beyond[0] && a.big.furthest.median >= a.big.close_from_check.median,
        "the table: after BIG the rest of the day was big more often and larger at every measure; the ended-within shares rise with the band; the furthest point is never nearer than the close", JSON.stringify([a.big.range, a.small.range, a.big.close_from_check.within, a.small.close_from_check.within])); }
    // recount one cell by hand from the rows
    { const h = mkHist(only("gap", 600, 0.58)), s = FS.cellStats(h.rows, "gap", 600), v = h.rows.map(r => r.c[600]);
      const right = v.filter(x => x.r.gap === x.f).length / v.length, nB = v.filter(x => x.f === "B").length, base0 = nB * 2 >= v.length ? "B" : "S", baseR = v.filter(x => x.f === base0).length / v.length;
      const d = v.map(x => (x.r.gap === x.f ? 1 : 0) - (x.f === base0 ? 1 : 0)), m = d.reduce((a, b) => a + b, 0) / d.length, sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (d.length - 1));
      const big = v.filter(x => x.r.gap === "B"), w50 = big.filter(x => x.am <= 0.005).length / big.length;
      H.ok(near(s.right, right, 1e-12) && near(s.constantRight, baseR, 1e-12) && near(s.lift, right - baseR, 1e-12) && near(s.t, m / (sd / Math.sqrt(d.length)), 1e-9) && s.constant === (base0 === "B" ? "big" : "small") && near(s.after.big.close_from_check.within[1], w50, 1e-12) && s.after.big.days === big.length
        && FS.cellStats([], "gap", 600).n === 0 && FS.cellStats(h.rows, "nope", 600).n === 0,
        "cellStats agrees with a count made by hand, the table's share included; a cell with no readings is empty, not an error"); }
    // (b) nothing tells the size
    const none = FS.t21({ SPY: mkHist(() => 0.5), QQQ: mkHist(() => 0.5) }, { asOf: LAST });
    H.ok(none.grade === "fail" && !none.pass && none.passed.length === 0 && none.cells.every(c => !c.pass && Math.abs(c.SPY.lift) < 0.05) && /no reading told the size of the rest of the day better than a constant guess by the 5 points asked \(the best, \w+ at 1[01]:[03]0, was \d+\.\d points (ahead|behind)\)/.test(FS.verdict(none)),
      "readings that are right half the time: fail, and the verdict names the best and its margin", FS.verdict(none));
    // (c) ahead by 3 points with a large t: the 5-point floor holds
    const thin = FS.t21({ SPY: mkHist(only("morning_range", 630, 0.535)), QQQ: mkHist(only("morning_range", 630, 0.6)) }, { asOf: LAST });
    { const c = cell(thin, "morning_range", 630); H.ok(c.SPY.lift > 0 && c.SPY.lift < 0.05 && !c.checks.lift && !c.pass && thin.grade === "fail", "a reading 3 points ahead does not pass: the 5-point floor", JSON.stringify([c.SPY.lift, c.SPY.t])); }
    // (d) right in the first half only
    const half1 = FS.t21({ SPY: mkHist((k, T, date) => (k === "morning_range" && T === 630 ? (date < STD.SPLIT ? 0.8 : 0.47) : 0.5)), QQQ: mkHist(only("morning_range", 630, 0.62)) }, { asOf: LAST });
    { const c = cell(half1, "morning_range", 630); H.ok(c.checks.lift && c.checks.t && c.SPY.h1.lift > 0.2 && c.SPY.h2.lift < 0 && !c.checks.halves && !c.pass && half1.grade === "fail", "ahead over the whole sample but behind since 2021: no pass", JSON.stringify([c.SPY.h1, c.SPY.h2])); }
    // (e) QQQ against
    const lone = FS.t21({ SPY: mkHist(only("morning_range", 630, 0.65)), QQQ: mkHist(only("morning_range", 630, 0.44)) }, { asOf: LAST });
    { const c = cell(lone, "morning_range", 630); H.ok(c.checks.lift && c.checks.t && c.checks.halves && !c.checks.replica && !c.pass && lone.grade === "fail", "strong on SPY and behind its constant guess on QQQ: no pass"); }
    // (f) data
    const short = FS.t21({ SPY: mkHist(only("morning_range", 630, 0.65), { n: 1500 }), QQQ: mkHist(only("morning_range", 630, 0.62)) }, { asOf: DAYS[1499] });
    const old = FS.t21({ SPY: mkHist(only("morning_range", 630, 0.65)), QQQ: mkHist(only("morning_range", 630, 0.62)) }, { asOf: "2026-12-27" }), gone = FS.t21({ SPY: mkHist(() => 0.5), QQQ: null }, { asOf: LAST });
    H.ok(short.grade === "INCOMPLETE" && !short.pass && short.cells.every(c => !c.pass) && !short.each.SPY.ok && old.grade === "INCOMPLETE" && !old.pass && old.each.SPY.staleDays > 10 && gone.grade === "INCOMPLETE" && /no data for QQQ/.test(gone.note) && FS.verdict(short) === "not run or incomplete: no reading",
      "fewer than 2,000 days, bars more than 10 days old, or a missing symbol: INCOMPLETE, and nothing passes however strong it looks");

    // ───────── the report and the summary ─────────
    { const rep = FS.t21Report(good, { "Alpaca 15-minute bars": "2 symbols" }), repN = FS.t21Report(none), repI = FS.t21Report(gone), repS = FS.t21Report(short);
      H.ok(/APEX FLOW HARNESS v2\.1 — T21/.test(rep) && /^PASS {3}\(2016-01-04 → /m.test(rep) && /morning_range {5}10:30 {3}2700/.test(rep) && (rep.match(/ {5}PASS$/gm) || []).length === 1 && (rep.match(/ {5}no$/gm) || []).length === 14 && /NOT GRADED — THE TABLE/.test(rep) && /morning_range at 10:30 {2}\(PASS\):/.test(rep)
        && /said big {5,}\d+ days · then big \d+\.\d% · range median \d\.\d\d%, 80th \d\.\d\d% · close median/.test(rep) && /ended within 0\.25%: \d+%, 0\.50%: \d+%, 0\.75%: \d+%, 1\.00%: \d+%/.test(rep) && /never beyond 0\.50%: \d+%, 1\.00%: \d+%/.test(rep) && rep.includes(FB.PASS.T21)
        && /^fail {3}\(/m.test(repN) && /not run — no data for QQQ/.test(repI) && /SPY: 1500 days to .* ⚠ fewer than 2000 days/.test(repS) && !/undefined|NaN/.test(rep + repN + repI + repS),
        "the report: the grade, one line a cell with its pass mark, the table of sizes after big, after small and on all days, and the pass line in full; a fail and incomplete runs read correctly");
      const s = FS.summary(good), sN = FS.summary(none), sI = FS.summary(gone), txt = JSON.stringify(s);
      H.ok(s.grade === "PASS" && s.rows.length === 15 && s.rows.every(r => r.length === s.columns.length) && s.rows.filter(r => r[r.length - 1] === true).length === 1 && s.after.length === 15 && s.after[0].said_big.length === s.after_columns.length && s.after[0].all_days[0] === 2700 && /morning_range at 10:30, right 6\d\.\d% against \d\d\.\d% \(PASS\)/.test(s.reading) && /2700 days to/.test(s.data.SPY)
        && sN.grade === "fail" && sI.grade === "INCOMPLETE" && /no data for QQQ/.test(sI.note) && FS.summary(null) === null && txt.length < 16000 && !/undefined|NaN|@/.test(txt),
        "the summary for the open route: the grade, one row a cell, the sizes that followed; small, and nothing but counts and percentages", String(txt.length)); }

    // ───────── end to end through real bars: a tape whose days have a size, and one whose mornings say nothing ─────────
    { const mk = (linked) => { let b = [], sd2 = 99; const r2 = () => { sd2 = (sd2 * 16807) % 2147483647; return sd2 / 2147483647; }; let px = 100;
        for (const d of weekdays("2017-01-02", 2100)) { const sAm = 0.001 + r2() * 0.009, sPm = linked ? sAm * (0.8 + r2() * 0.4) : 0.001 + r2() * 0.009, sg = r2() < 0.5 ? 1 : -1, a = sg * sAm, up = a + sPm * (r2() < 0.5 ? 1 : -1), end = a + (up - a) * r2();
          b = b.concat(dayBars(d, path(px, a, { 720: up, 870: end }), { v: (m) => (m < 660 ? Math.round(1000 + sAm * 4e5) : 1000) })); px *= 1 + end; if (px > 400 || px < 30) px = 100; }
        return FS.rowsOf(b); };
      const lk = mk(true), un = mk(false), asOf = lk.to, resL = FS.t21({ SPY: lk, QQQ: lk }, { asOf }), resU = FS.t21({ SPY: un, QQQ: un }, { asOf });
      const cL = cell(resL, "morning_range", 600), cV = cell(resL, "morning_volume", 600), cU = cell(resU, "morning_range", 600);
      H.ok(lk.days === 2100 && resL.grade === "PASS" && cL.pass && cL.SPY.right > 0.8 && cL.SPY.rankCorr > 0.6 && cV.pass && cL.SPY.after.big.range.median > cL.SPY.after.small.range.median * 1.5 && near(cL.SPY.constantRight, 0.5, 0.05),
        "through real bars: on a tape where a big morning means a big rest of day, the morning's range and its volume both pass, and the sizes after BIG are larger", JSON.stringify([cL.SPY.right, cL.SPY.constantRight, cL.SPY.rankCorr]));
      H.ok(resU.grade === "fail" && !cU.pass && Math.abs(cU.SPY.lift) < 0.05 && Math.abs(cU.SPY.rankCorr) < 0.08, "and on a tape where the morning says nothing about the rest, nothing passes", JSON.stringify([cU.SPY.right, cU.SPY.lift, cU.SPY.rankCorr])); }

    // ───────── the background job behind ?tests=T21 ─────────
    const JD = weekdays("2025-09-01", 300), jb = []; for (const d of JD) for (const b of dayBars(d, path(100, gauss() * 0.006, { 690: gauss() * 0.008, 780: gauss() * 0.008 }))) jb.push(Object.assign({ vw: 100 }, b));
    let hour = 17; const asked = { m15: [], other: [], adj: new Set() };
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const nodeFetch = async (url) => { url = String(url); const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
      if (/timeframe=15Min/.test(url)) { asked.m15.push(m[1]); asked.adj.add((url.match(/adjustment=(\w+)/) || [])[1]); return resp(200, { bars: jb, next_page_token: null }); }
      asked.other.push(m[1]); return resp(404, ""); };
    const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [], JLAST = JD[JD.length - 1];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => JLAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 27, hour, 0));
    const call = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, o); });
    const waitDone = async (t) => { for (let i = 0; i < 2000; i++) { const j = (await call({ tests: t, format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
    delete global.__apexJobs;
    const idle = await call({ tests: "t21" });
    H.ok(/T21 has not been run/.test(idle.body) && /it takes 3-8 minutes/.test(idle.body) && asked.m15.length === 0, "before a run: says so, downloads nothing");
    const st = await call({ tests: "T21", start: "1", format: "json" }), fin = await waitDone("T21");
    H.ok(st.json.state === "running" && fin.state === "done" && asked.m15.join() === "SPY,QQQ" && [...asked.adj].join() === "split" && asked.other.length === 0 && /^SPY: 7800 bars, 300 days to /.test(fin.progress[0])
      && fin.result.grade === "INCOMPLETE" && fin.result.cells.length === 15 && !fin.result.pass && fin.result.cells[0].SPY.n === 280 && /APEX FLOW HARNESS v2\.1 — T21/.test(fin.report) && /fewer than 2000 days/.test(fin.report)
      && logs.some(l => /\[FLOW-HARNESS\] T21 ran in \d+s — INCOMPLETE — not run or incomplete: no reading/.test(l)) && global.__apexJobs.T21.state === "done",
      "the job: SPY and QQQ, split-adjusted 15-minute bars; 300 days is not ten years, so it counts every cell (280 days once 20 are history) and grades INCOMPLETE", JSON.stringify([fin.progress, logs.slice(-1)]));
    // T20 runs through the same job code and is unchanged by the sharing
    asked.m15.length = 0; await call({ tests: "T20", start: "1", format: "json" }); const fin20 = await waitDone("T20");
    H.ok(fin20.state === "done" && fin20.result.cells.length === 13 && /APEX FLOW HARNESS v2\.0 — T20/.test(fin20.report) && global.__apexJobs.T21.state === "done" && global.__apexJobs.T21.result.cells.length === 15 && /T19 has not been run/.test((await call({ tests: "T19" })).body),
      "T20 still runs through the shared job code, each test keeps its own result, and T19 is untouched");

    // ───────── 12/27 (Harrison: "I need a way to clear runs"): clearing a run, and what is kept across a restart ─────────
    { const kv = {}, ops = [], jobsBefore = global.__apexJobs; let slow = null;
      const nf3 = async (url, o) => { url = String(url);
        if (/\/pipeline$/.test(url)) { const cmd = JSON.parse(o.body)[0]; ops.push(cmd[0] + " " + cmd[1]); if (cmd[0] === "set") kv[cmd[1]] = cmd[2]; if (cmd[0] === "del") { if (kv.failDel) return resp(500, ""); delete kv[cmd[1]]; } return resp(200, [{ result: "OK" }]); }
        const g = url.match(/\/get\/(.+)$/); if (g) return resp(200, { result: kv[g[1]] || null });
        if (/timeframe=15Min/.test(url)) { if (slow) await slow; return resp(200, { bars: jb, next_page_token: null }); }
        return resp(404, ""); };
      const realC = require(H.R("constants.js")), req3 = (mm) => mm === "node-fetch" ? nf3 : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => JLAST } : mm === "./constants" ? Object.assign({}, realC, { REDIS_URL: "http://kv", REDIS_TOKEN: "t" }) : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
      const logs3 = [], h3 = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req3, (t, m) => logs3.push(m), () => new Date(2026, 11, 27, 17, 0));
      const call3 = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; h3({ query }, o); });
      const wait3 = async (t) => { for (let i = 0; i < 2000; i++) { const j = (await call3({ tests: t, format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
      delete global.__apexJobs;
      await call3({ tests: "T20", start: "1", format: "json" }); const d1 = await wait3("T20");
      H.ok(d1.state === "done" && d1.result.grade === "INCOMPLETE" && !!kv["apex:harness:T20"], "a finished run is stored (here an incomplete one: 300 days)");
      // a restart: the incomplete run is not offered again, so the same button starts a new run even on a page loaded before the fix
      delete global.__apexJobs; const afterRestart = (await call3({ tests: "T20", format: "json" })).json;
      H.ok(afterRestart.state === "idle" && afterRestart.result === null && !!kv["apex:harness:T20"], "after a restart an INCOMPLETE stored run is not restored: the test reads as not run, and RUN starts a new one");
      // a graded run IS kept across a restart, as before
      // 12/27 (later): ...unless it was computed under an older rule for which days count. The two complete runs of 12/27 left out
      // none of the half days; their stored copies have no revision. Not restored, so one press of RUN starts the new run; the
      // stored copy itself stays for the agent and the open route until that run replaces it.
      { const old = JSON.parse(JSON.stringify(good)); delete old.rev;
        kv["apex:harness:T21"] = JSON.stringify({ state: "done", finishedAt: Date.now() - 1000, result: old, report: "the old report" });
        delete global.__apexJobs; const o1 = (await call3({ tests: "T21", format: "json" })).json, o1t = (await call3({ tests: "T21" })).body;
        const fnO = H.extractBlock(sv, "async function harnessSummary(test, modPath)", { includeHead: true }), hsO = new Function("require", "const _hsView = {}; " + fnO + "; return harnessSummary;")(req3);
        const openO = await hsO("T21", "./flowDaySize");
        H.ok(good.rev === FS.CFG.REV && FS.CFG.REV === 2 && FD.CFG.REV === 2 && o1.state === "idle" && o1.result === null && o1.oldRule === true && /T21 has not been run under the rules now in force \(the stored result did not leave out the half days/.test(o1t) && !!kv["apex:harness:T21"],
          "a stored result from before the half-day rule of 12/27 is not offered as done (the stored copy is left where it is)", JSON.stringify([o1.state, o1.oldRule, o1t.slice(0, 120)]));
        H.ok(openO.grade === "PASS" && /computed before the half-day rule of 12\/27 .* a re-run is pending/.test(openO.rule_note) && !("rule_note" in FS.summary(good)), "the open route still shows that stored result, and says it predates the rule; a current result carries no such note", JSON.stringify(openO.rule_note));
        ops.length = 0; logs3.length = 0;
        const st = (await call3({ tests: "T21", start: "1", format: "json" })).json, dn = await wait3("T21");
        H.ok(st.state === "running" && dn.state === "done" && dn.oldRule === false && dn.result.grade === "INCOMPLETE", "one RUN starts the new run (here it comes out INCOMPLETE: 300 days)");
        // an INCOMPLETE run never replaces a stored graded result: the agent reads its day-size table from the stored copy
        H.ok(dn.keptStored === true && JSON.parse(kv["apex:harness:T21"]).report === "the old report" && !ops.some(o => /^set apex:harness:T21/.test(o)) && logs3.some(l => /T21: this run is INCOMPLETE, so the stored graded result is kept \(not replaced\)/.test(l)),
          "an INCOMPLETE run does not overwrite the stored graded result, and the log says so", JSON.stringify(ops));
        // with only an incomplete copy stored (or none), the new run is stored as before
        kv["apex:harness:T21"] = JSON.stringify({ state: "done", finishedAt: 1, result: { grade: "INCOMPLETE", note: "x" }, report: "an incomplete report" }); ops.length = 0; delete global.__apexJobs;
        await call3({ tests: "T21", start: "1", format: "json" }); const dn2 = await wait3("T21");
        H.ok(dn2.keptStored === false && ops.some(o => /^set apex:harness:T21/.test(o)) && JSON.parse(kv["apex:harness:T21"]).report !== "an incomplete report", "where the stored copy is itself incomplete, the new run replaces it"); }
      kv["apex:harness:T21"] = JSON.stringify({ state: "done", finishedAt: Date.now() - 1000, result: JSON.parse(JSON.stringify(good)), report: "the stored report" });
      delete global.__apexJobs; const kept = (await call3({ tests: "T21", format: "json" })).json;
      H.ok(kept.state === "done" && kept.restored === true && kept.oldRule === false && kept.result.grade === "PASS" && kept.report === "the stored report", "a graded run under the rules in force is still restored after a restart");
      // clearing it: gone from this process and from the store; the open route forgets its copy; nothing else is touched
      const fn = H.extractBlock(sv, "async function harnessSummary(test, modPath)", { includeHead: true });
      const hs = new Function("require", "const _hsView = {}; " + fn + "; return harnessSummary;")(req3);
      delete global.__apexJobs.T21; const before = await hs("T21", "./flowDaySize");               // read from the store and held for 10 minutes
      kv["apex:harness:T19"] = "x"; ops.length = 0;
      const cl = (await call3({ tests: "T21", clear: "1", format: "json" })).json, after = (await call3({ tests: "T21", format: "json" })).json, open = await hs("T21", "./flowDaySize");
      H.ok(before.grade === "PASS" && cl.cleared === true && cl.state === "idle" && cl.storedCopyDeleted === true && cl.wasRunning === false && ops.join() === "del apex:harness:T21" && !kv["apex:harness:T21"] && kv["apex:harness:T19"] === "x" && after.state === "idle" && after.result === null && after.report === null
        && open.note === "not run" && logs3.some(l => /\[FLOW-HARNESS\] T21: run cleared/.test(l)),
        "clear: the stored copy is deleted, the test reads as not run, the open summary route drops its held copy, and no other test's run is touched", JSON.stringify([cl, ops, open]));
      // clearing a run in progress stops it: it saves nothing and its result never appears
      let release; slow = new Promise(r => { release = r; }); ops.length = 0;
      const stR = (await call3({ tests: "T20", start: "1", format: "json" })).json, clR = (await call3({ tests: "T20", clear: "1", format: "json" })).json;
      release(); slow = null; await H.sleep(150);
      const afterR = (await call3({ tests: "T20", format: "json" })).json;
      H.ok(stR.state === "running" && clR.cleared === true && clR.wasRunning === true && afterR.state === "idle" && afterR.result === null && !ops.some(o => /^set apex:harness:T20/.test(o)) && !kv["apex:harness:T20"] && logs3.some(l => /T20: run cleared \(a run in progress was stopped\)/.test(l)),
        "clear during a run: the run stops at its next step, stores nothing, and the test reads as not run", JSON.stringify([afterR.state, ops]));
      // and a new run starts from nothing afterwards
      await call3({ tests: "T20", start: "1", format: "json" }); const d2 = await wait3("T20");
      H.ok(d2.state === "done" && d2.restored === false && !!kv["apex:harness:T20"], "after a clear, RUN starts a new run and its result is stored");
      // a clear with nothing there, and one the store refuses
      const none2 = (await call3({ tests: "T18", clear: "1", format: "json" })).json; kv.failDel = true; const bad = (await call3({ tests: "T20", clear: "1", format: "json" })).json; kv.failDel = false;
      H.ok(none2.cleared === true && none2.hadResult === false && bad.cleared === true && bad.storedCopyDeleted === false && logs3.some(l => /T20: run cleared — the stored copy could NOT be deleted/.test(l)), "clearing a test that was never run is harmless; a store that refuses the delete is reported, not hidden");
      global.__apexJobs = jobsBefore; }

    // the dashboard's Clear buttons
    { const pg = H.read("public/index.html"), body = H.extractBlock(pg, "async function clearBigTest(name)", { includeHead: true });
      H.ok(["T17", "T18", "T19", "T20", "T21"].every(t => pg.includes(`onclick="clearBigTest('${t}')"`)) && /Clear a run:/.test(pg), "dashboard: a Clear button for each of the five background tests");
      const run = async (reply, ok = true, yes = true) => { const calls = [], st = { style: {}, textContent: "" }, el = { textContent: "x", style: {}, disabled: false, innerHTML: "old result" }, timers = { T20: 7 }, cleared = [];
        const fn = new Function("document", "sessionStorage", "prompt", "confirm", "fetch", "_bigTests", "_bigTimers", "clearInterval", "_fbtLast", body + "; return clearBigTest;")(
          { getElementById: (id) => (id === "fbt-status" ? st : el) }, { getItem: () => "s", setItem: () => {} }, () => "s", () => yes,
          async (url, o) => { calls.push(url + "|" + o.headers["x-argo-secret"]); return { ok, status: ok ? 200 : 401, json: async () => reply, text: async () => "no" }; },
          { T20: { btn: "b", label: "RUN T20", verdict: () => "" } }, timers, (x) => cleared.push(x), { report: "r" });
        await fn("T20"); return { calls, st, el, timers, cleared }; };
      const a = await run({ cleared: true, storedCopyDeleted: true, wasRunning: false }), b = await run({ cleared: true, storedCopyDeleted: true, wasRunning: true }), c = await run({ cleared: true, storedCopyDeleted: false }), d = await run({ state: "done" }), e = await run({}, false), f = await run({}, true, false);
      H.ok(a.calls.join() === "/api/flow-backtest?format=json&tests=T20&clear=1|s" && /^T20 cleared\. Press RUN T20 to start a new run\.$/.test(a.st.textContent) && a.el.innerHTML === "" && a.el.textContent === "RUN T20" && a.cleared.join() === "7" && a.timers.T20 === null
        && /the run in progress was stopped/.test(b.st.textContent) && /could not be deleted; try again/.test(c.st.textContent) && /T20 clear failed: the server did not confirm/.test(d.st.textContent) && d.el.innerHTML === "old result" && /T20 clear failed: HTTP 401 \(bad\/missing secret\)/.test(e.st.textContent) && f.calls.length === 0,
        "dashboard: Clear asks first, calls the server with the secret, empties the result and stops the status timer; it says so when a run was stopped, when the store refused, when the server is an older build, when the secret is wrong; saying no does nothing", JSON.stringify([a.st.textContent, d.st.textContent])); }

    // ───────── the open route and the dashboard ─────────
    { const fn = H.extractBlock(sv, "async function harnessSummary(test, modPath)", { includeHead: true });
      const hs = new Function("require", "const _hsView = {}; " + fn + "; return harnessSummary;")((mm) => mm === "./constants" ? { REDIS_URL: "", REDIS_TOKEN: "" } : require(H.R(mm.replace("./", "") + ".js")));
      const a = await hs("T21", "./flowDaySize"), b = await hs("T20", "./flowDayType");
      H.ok(a.grade === "INCOMPLETE" && a.rows.length === 15 && b.rows.length === 13 && /app\.get\("\/api\/day-size-test", async \(req, res\) => \{ res\.json\(await harnessSummary\("T21", "\.\/flowDaySize"\)\); \}\);/.test(sv),
        "open route: /api/day-size-test serves T21's summary and /api/day-type-test T20's, each from its own job"); }
    const page = H.read("public/index.html");
    H.ok(/id="fbt-run-t21" onclick="runBigTest\('T21'\)"/.test(page) && /T21: \{ btn: 'fbt-run-t21'/.test(page) && /function _t21Verdict\(res\)/.test(page), "dashboard: the RUN T21 button is wired to the same background-job runner");
    // 12/27: pressing RUN on an INCOMPLETE result starts a new run (it used to show the incomplete one for 18 hours)
    { const body = H.extractBlock(page, "async function runBigTest(name)", { includeHead: true });
      const run = async (first) => { const calls = [], st = { style: {}, textContent: "" }, el = { textContent: "", style: {}, disabled: false, innerHTML: "" };
        const fn = new Function("document", "sessionStorage", "prompt", "fetch", "_bigTests", "_bigTimers", "setInterval", "clearInterval", "_fbtLast", body + "; return runBigTest;")(
          { getElementById: (id) => (id === "fbt-status" ? st : el) }, { getItem: () => "s", setItem: () => {} }, () => "s",
          async (url) => { calls.push(/start=1/.test(url) ? "start" : "ask"); return { ok: true, json: async () => (/start=1/.test(url) ? { state: "running", startedAt: Date.now(), progress: [] } : first) }; },
          { T20: { btn: "b", label: "RUN", verdict: () => "" } }, {}, () => 1, () => {}, null);
        await fn("T20"); return calls.join(); };
      const now = Date.now();
      H.ok(await run({ state: "done", finishedAt: now - 3600000, result: { grade: "INCOMPLETE" }, report: "x" }) === "ask,start" && await run({ state: "done", finishedAt: now - 3600000, result: { grade: "fail" }, report: "x" }) === "ask"
        && await run({ state: "done", finishedAt: now - 3600000, result: { grade: "PASS" }, report: "x" }) === "ask" && await run({ state: "done", finishedAt: now - 20 * 3600000, result: { grade: "fail" }, report: "x" }) === "ask,start" && await run({ state: "idle" }) === "ask,start" && await run({ state: "running", startedAt: now, progress: [] }) === "ask",
        "the RUN button: an INCOMPLETE result an hour old starts a new run; a graded one is shown as it is for 18 hours; never run or older starts; a run in progress is left alone"); }
    const vf = new Function(H.extractBlock(page, "function _t21Verdict(res)", { includeHead: true }) + "; return _t21Verdict;")();
    const card = vf(JSON.parse(JSON.stringify(good))), cardN = vf(JSON.parse(JSON.stringify(none))), cardI = vf(JSON.parse(JSON.stringify(gone))), cardS = vf(JSON.parse(JSON.stringify(short)));
    H.ok(/T21 — CAN THE SIZE OF THE REST OF THE DAY BE TOLD IN THE MORNING/.test(card) && />PASS<\/b> · 1 of 15 cells passed; the best is morning range at 10:30, right 6\d\.\d% against \d\d\.\d%/.test(card) && (card.match(/>PASS<\/td>/g) || []).length === 1 && /THE SIZES THAT FOLLOWED MORNING RANGE AT 10:30/.test(card) && (card.match(/<tr style="border-top/g) || []).length === 18
      && />FAIL<\/b> · no reading passed; the best was [a-z ]+ at 1[01]:[03]0, [+-]\d+\.\d points/.test(cardN) && /INCOMPLETE<\/b> — no data for QQQ/.test(cardI) && />INCOMPLETE<\/b> · the history is short: SPY has 1500 days to \d{4}-\d\d-\d\d/.test(cardS) && !/undefined|NaN/.test(card + cardN + cardI + cardS) && vf(null) === "",
      "dashboard: the card shows the grade, fifteen rows, and the sizes that followed the best reading; a short history says which symbol and how far it got");
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
