// Flow harness v2.0 (12/23, Harrison: "lets train the agent on how to correctly identify a day" ... "yes"): T20 — can the
// kind of day be told in the morning? Hand-built 15-minute days with KNOWN answers, a check that no reading can see past
// its own check time, synthetic histories for every branch of the pass line, the summary the open agent route serves, and
// the background job behind /api/flow-backtest?tests=T20 with Alpaca mocked.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js")), FD = require(H.R("flowDayType.js"));
FB.DL.PACE_MS = 0;   // 12/27: the live pace is one request every 0.4 s; the tests that page through hundreds of pages run without it
const CFG = FD.CFG;

let seed = 2020; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 1e-9 : tol);
// one session of 15-minute bars from a function: minute -> price at that minute (the bar starting at m opens at f(m), closes at f(m + 15))
const dayBars = (day, f, o = {}) => { const out = []; for (let m = 570; m < (o.until || 960); m += 15) out.push(Object.assign({ t: iso(day, m), o: f(m), h: Math.max(f(m), f(m + 15)), l: Math.min(f(m), f(m + 15)), c: f(m + 15), v: 1000 }, o.vw ? { vw: o.vw(m) } : {})); return out; };
// a path that is `open` at 9:30, reaches open x (1 + a) at 10:00 and stays there; then optional steps { minute: level-as-a-fraction-from-the-open }
const path = (open, a, steps = {}) => (m) => { let lvl = m <= 570 ? 0 : m >= 600 ? a : a * (m - 570) / 30; for (const k of Object.keys(steps).map(Number).sort((x, y) => x - y)) if (m >= k) lvl = steps[k]; return open * (1 + lvl); };

(async () => {
  try {
    // ───────── the pass line ─────────
    const P = FB.PASS.T20, src = H.read("flowBacktest.js");
    H.ok(/Written 12\/23, before any bar was downloaded for it/.test(P) && /A classification, not a trading rule: no return is graded/.test(P) && /SPY \(graded/.test(P) && /QQQ \(the replication\)/.test(P) && /That is 13 cells/.test(P)
      && /at least 5 percentage points above the best constant guess/.test(P) && /has t >= 3\.0/.test(P) && /ahead of the constant guess in both halves/.test(P) && /ahead of its own constant guess on QQQ/.test(P) && /T20 passes if any cell passes/.test(P)
      && /My expectation, stated before the run: no cell passes on SPY/.test(P) && /dealer gamma, breadth and VIX/.test(P) && /it is not counted in TRIALS_TO_DATE/.test(src) && FB.TRIALS_TO_DATE === 47,
      "T20 pass line: a classification on the rest of the day, SPY graded and QQQ the replication, 13 cells, 5 points and t 3.0 over the best constant guess, both halves; the expectation is stated; no return trial is added (46)");
    H.ok(CFG.SYMS.join() === "SPY,QQQ" && CFG.GRADED === "SPY" && CFG.TF === 15 && CFG.CHECKS.join() === "600,630,660" && CFG.NOISE_DAYS === 14 && CFG.K === 1 && CFG.KEPT === 0.6 && CFG.LIFT_MIN === 0.05 && CFG.T_MIN === 3 && CFG.MIN_DAYS === 2000 && CFG.MAX_GAP === 0.25
      && FD.CELLS().length === 13 && FD.CELLS().filter(c => c[1] === 600).map(c => c[0]).join() === "noise_band,open_and_vwap,first_half_hour" && FD.CELLS().filter(c => c[0] === "agreement").map(c => c[1]).join() === "630,660"
      && /10:00, 10:30, 11:00 ET/.test(P) && /previous 14 sessions/.test(P) && /60% or more of its range/.test(P) && /fewer than 2,000 days/.test(P) && /more than 25% from the prior close/.test(P)
      && require(H.R("agentSleeve.js")).CFG.READ_TREND_KEPT === CFG.KEPT,
      "the numbers in the code match the line, and the 60% line is the agent sleeve's own");

    // ───────── the label ─────────
    H.ok(FD.label(100, 101, 101, 100) === "U" && FD.label(100, 99, 100, 99) === "D" && FD.label(100, 100.6, 101, 100) === "U" && FD.label(100, 100.59, 101, 100) === "R" && FD.label(100, 99.4, 100, 99) === "D" && FD.label(100, 100, 100, 100) === "R" && FD.label(0, 1, 2, 1) === "R",
      "label: a stretch that keeps 60% of its range is a trend in its direction (60% counts, 59% does not); no range, or no price, is a range");

    // ───────── one symbol's bars -> rows, on days whose answer is known ─────────
    const D = weekdays("2026-03-02", 22);
    let bars = [];
    for (let i = 0; i < 14; i++) bars = bars.concat(dayBars(D[i], path(100, i % 2 ? 0.005 : -0.005)));          // 14 days: +/-0.5% by 10:00, flat after -> the average absolute move is 0.5% at every check
    const day15 = dayBars(D[14], path(100, 0.002, { 630: 0.006, 690: 0.010 }));                                  // +0.2% at 10:00 (0.4x), +0.6% from 10:30 (1.2x), +1.0% from 11:30 to the close
    const day16 = dayBars(D[15], path(101, 0.008, { 720: -0.004 }));                                             // +0.8% by 10:00 (beyond the band), then down through the open at 12:00 and flat
    const day17 = dayBars(D[16], path(100, 0.001, { 700: 0.004, 800: -0.003, 900: 0.0015 }));                    // a wander: up, down, back
    const day18 = dayBars(D[17], path(102, 0.004));                                                              // opens 1.8% over the prior close and adds 0.4% by 10:00
    const halfD = dayBars(D[18], path(100, 0.01), { until: 780 }), split = dayBars(D[19], path(140, 0.001));      // a half day; an open 39% from the prior close (the half day's 101)
    const rowsA = FD.rowsOf(bars.concat(day15, day16, day17, day18, halfD, split));
    const R = (d) => rowsA.rows.find(r => r.date === d);
    { const r = R(D[14]);
      H.ok(rowsA.days === 18 && rowsA.rows.length === 18 && rowsA.gaps.join() === D[19] && !R(D[18]) && !R(D[19]) && rowsA.from === D[0] && rowsA.to === D[17], "rows: full sessions only; the half day is skipped and the 39% open is dropped as a data break", JSON.stringify([rowsA.days, rowsA.gaps]));
      H.ok(r.w === "U" && r.c[600].f === "U" && r.c[630].f === "U" && r.c[660].f === "U" && near(r.c[600].fr, 101 / 100.2 - 1, 1e-9) && near(r.c[660].fr, 101 / 100.6 - 1, 1e-9),
        "day 15: the whole day and the rest of the day from each check are a trend up; the move to the close is measured from the price at the check", JSON.stringify(r));
      H.ok(r.c[600].r.noise_band === "R" && r.c[630].r.noise_band === "U" && r.c[660].r.noise_band === "U", "noise band: +0.2% at 10:00 is inside a 0.5% average (range); +0.6% at 10:30 and 11:00 is beyond it (trend up)");
      H.ok(r.c[600].r.open_and_vwap === "U" && r.c[600].r.first_half_hour === undefined && r.c[600].r.opening_range === undefined && r.c[600].r.agreement === undefined && r.c[630].r.opening_range === "U" && r.c[630].r.agreement === "U" && r.c[660].r.agreement === "U",
        "the other readings: above the open and VWAP; the opening range and the agreement exist from 10:30 only, and all three price readings agree there; no first-half-hour reading yet (13 earlier days have a prior close, 14 are needed)", JSON.stringify(r.c[600].r)); }
    { const r = R(D[15]);
      H.ok(r.c[600].r.noise_band === "U" && r.c[600].f === "D" && r.c[660].f === "D" && r.w === "R" && r.c[630].r.opening_range === "R" && r.c[630].r.agreement === "R" && near(r.c[600].fr, (101 * 0.996) / (101 * 1.008) - 1, 1e-9),
        "day 16: beyond the band and up at 10:00, and the rest of the day went down: the reading is wrong, and the whole day (up, then under the open) is a range; price at its opening-range high is not a break, so no agreement", JSON.stringify(r.c[600])); }
    { const r = R(D[16]);
      H.ok(r.c[600].f === "R" && r.c[630].f === "R" && r.c[660].f === "R" && r.w === "R" && r.c[600].r.noise_band === "R", "day 17: a wander is a range from every check"); }
    { const a = R(D[15]), b = R(D[17]);
      H.ok(a.c[600].r.first_half_hour === "R" && a.c[660].r.first_half_hour === "R" && b.c[600].r.first_half_hour === "U" && b.c[630].r.first_half_hour === "U" && b.c[660].r.first_half_hour === "U" && b.c[600].r.noise_band === "R",
        "first half hour: +0.8% from the prior close is inside its 0.9% average (range); +2.2% (a gap up and a little more) is a trend up, the same at all three checks, while the move from the OPEN (+0.4%) is inside the band", JSON.stringify([a.c[600].r, b.c[600].r])); }
    // the day after a half day takes its prior close from the half day; the day after a day with holes has none
    { const hd = dayBars(D[18], path(100, 0.01), { until: 780 }), nxt = (pre) => FD.rowsOf(bars.concat(day15, day16, day17, day18, pre, dayBars(D[19], path(104, 0.001)))).rows.pop();
      const afterHalf = nxt(hd), afterHoles = nxt(dayBars(D[18], path(100, 0.01), { until: 700 }));
      H.ok(afterHalf.date === D[19] && afterHalf.c[600].r.first_half_hour === "U" && afterHoles.date === D[19] && afterHoles.c[600].r.first_half_hour === undefined && afterHoles.c[600].r.open_and_vwap === "U",
        "the session after a half day measures its first half hour from the half day's close (101 -> 104.1: a trend up); after a day with missing bars there is no prior close and no such reading", JSON.stringify([afterHalf.c[600].r, afterHoles.c[600].r])); }
    // 12/27: a half day as the feed really gives it: 26 bars, the ones from 1:00 pm on being thin after-hours trades
    // (the rule first written, under 5% of the volume from 1:00 pm, found 0 of SPY's half days in the first complete run: these funds
    //  trade until 1:15 pm on such a day. The rule in force: under 20% of the volume from 1:15 pm on.)
    { // the 13:00 bar carries `at13` of the day's volume (the last quarter hour of trading), the eleven bars after it share `late`
      const thin = (at13, late) => dayBars(D[18], path(100, 0.01, { 800: 0.03 })).map((b, i) => Object.assign({}, b, { v: i < 14 ? 1000 : i === 14 ? Math.round(14000 * at13 / (1 - at13 - late)) : Math.round(14000 * late / (1 - at13 - late) / 11) }));
      const run = (pre) => FD.rowsOf(bars.concat(day15, day16, day17, day18, pre, dayBars(D[19], path(104, 0.001))));
      const half = run(thin(0.08, 0.03)), half2 = run(thin(0.02, 0.15)), full = run(thin(0.05, 0.25)), nx = half.rows[half.rows.length - 1];
      H.ok(half.halfDays === 1 && half.days === 19 && !half.rows.find(r => r.date === D[18]) && nx.date === D[19] && nx.c[600].r.first_half_hour === "U" && half2.halfDays === 1 && full.halfDays === 0 && full.days === 20 && !!full.rows.find(r => r.date === D[18]) && rowsA.halfDays === 1
        && CFG.HALF_DAY_VOL === 0.2 && CFG.HALF_DAY_FROM === 795,
        "a session with 8% of its volume in the 1:00 pm bar and 3% after it is a half day (11% from 1:00 pm: the first rule missed it): no row, counted, and the next day's prior close is its 1:00 pm price (101), not the after-hours 4:00 pm one (103); 15% from 1:15 pm is still a half day, 25% is a full session", JSON.stringify([half.halfDays, half2.halfDays, full.halfDays, nx.c[600].r])); }
    // the first 14 days have no noise band (no history yet), and day 1 has no first-half-hour reading (no prior close)
    H.ok(R(D[0]).c[600].r.noise_band === undefined && R(D[0]).c[600].r.first_half_hour === undefined && R(D[0]).c[600].r.open_and_vwap === "D" && R(D[13]).c[600].r.noise_band === undefined && R(D[14]).c[600].r.noise_band !== undefined,
      "a reading that cannot be made is absent: no band before 14 sessions of history, no first half hour without a prior close");

    // ───────── nothing can see past its check ─────────
    { const mk = (late) => FD.rowsOf(bars.concat(dayBars(D[14], path(100, 0.002, Object.assign({ 630: 0.006 }, late))))).rows.find(r => r.date === D[14]);
      const a = mk({ 690: 0.010 }), b = mk({ 675: -0.02, 900: 0.03 }), c = mk({ 660: -0.02 });
      H.ok(JSON.stringify(a.c[600].r) === JSON.stringify(b.c[600].r) && JSON.stringify(a.c[630].r) === JSON.stringify(b.c[630].r) && JSON.stringify(a.c[660].r) === JSON.stringify(b.c[660].r) && JSON.stringify(a.c[630].r) === JSON.stringify(c.c[630].r)
        && a.c[660].f === "U" && b.c[660].f !== undefined && (a.c[660].fr !== b.c[660].fr) && c.c[630].f === "D",
        "changing the day after a check changes no reading taken at or before it; only the label of what followed moves", JSON.stringify([a.c[660], b.c[660]]));
      // and the label of the rest of the day does not use what came before the check: same tail, different morning
      const t1 = FD.rowsOf(bars.concat(dayBars(D[14], (m) => (m <= 660 ? path(100, 0.002)(m) : 100.2 + (m - 660) * 0.002)))).rows.pop(), t2 = FD.rowsOf(bars.concat(dayBars(D[14], (m) => (m < 660 ? 100 - (660 - m) * 0.01 : m === 660 ? 100.2 : 100.2 + (m - 660) * 0.002)))).rows.pop();
      H.ok(t1.c[660].f === "U" && t2.c[660].f === "U" && near(t1.c[660].fr, t2.c[660].fr, 1e-12) && t1.c[660].r.noise_band !== t2.c[660].r.noise_band, "the rest-of-day label and move depend only on the price at the check and what came after"); }
    // VWAP: the bar's own VWAP is used when the feed gives one
    { const v = FD.rowsOf(bars.concat(dayBars(D[14], path(100, 0.002), { vw: () => 100.5 }))).rows.pop();
      H.ok(v.c[600].r.open_and_vwap === "R" && R(D[14]).c[600].r.open_and_vwap === "U", "open and VWAP: above the open but under the session VWAP is a range (the feed's bar VWAP is used when present)"); }

    // ───────── synthetic histories: every branch of the pass line ─────────
    const DAYS = weekdays("2016-01-04", 2700), LAST = DAYS[DAYS.length - 1];
    // acc(date) = the chance the named reading equals what the rest of the day became; the day is U 20%, D 20%, R 60%
    const hist = (acc, o = {}) => ({ days: (o.n || DAYS.length), from: DAYS[0], to: DAYS[(o.n || DAYS.length) - 1], gaps: [], rows: DAYS.slice(0, o.n || DAYS.length).map(date => {
      const c = {};
      for (const T of CFG.CHECKS) { const u = rnd(), f = u < 0.2 ? "U" : u < 0.4 ? "D" : "R", other = () => { const xs = ["U", "D", "R"].filter(x => x !== f); return xs[Math.floor(rnd() * 2)]; }, r = {};
        for (const k of FD.READINGS) { if ((k === "opening_range" || k === "agreement") && T === 600) continue; const a = acc(k, T, date); r[k] = a == null ? (rnd() < 0.15 ? "U" : rnd() < 0.18 ? "D" : "R") === f ? f : (rnd() < 0.3 ? other() : "R") : rnd() < a ? f : other(); }
        c[T] = { r, f, fr: (f === "U" ? 1 : f === "D" ? -1 : 0) * 0.003 + gauss() * 0.002 }; }
      return { date, w: rnd() < 0.2 ? "U" : rnd() < 0.4 ? "D" : "R", c };
    }) });
    const only = (name, T, a) => (k, t) => (k === name && t === T ? a : 0.45);       // every other cell is right 45% of the time: behind always saying "range" (60%)
    const cell = (res, name, T) => res.cells.find(c => c.reading === name && c.T === T);
    // (a) one reading at one check is right 85% of the time on both symbols
    const good = FD.t20({ SPY: hist(only("noise_band", 630, 0.85)), QQQ: hist(only("noise_band", 630, 0.8)) }, { asOf: LAST });
    { const c = cell(good, "noise_band", 630), s = c.SPY;
      H.ok(good.grade === "PASS" && good.pass && good.passed.join() === "noise_band at 10:30" && c.pass && c.checks.lift && c.checks.t && c.checks.halves && c.checks.replica && good.cells.filter(x => x.pass).length === 1 && good.cellsLooked === 13 && good.trials === 1,
        "a reading that names the rest of the day 85% of the time passes its cell, and only that cell passes", JSON.stringify(good.passed));
      H.ok(s.n === 2700 && s.constant === "range" && near(s.constantRight, 0.6, 0.03) && near(s.right, 0.85, 0.03) && near(s.lift, s.right - s.constantRight, 1e-9) && s.t > 20 && s.h1.n + s.h2.n === 2700 && s.h1.n >= 250 && s.h1.lift > 0.15 && s.h2.lift > 0.15
        && near(s.restOfDay.trend_up + s.restOfDay.trend_down + s.restOfDay.range, 1, 1e-9) && s.after.length === 3 && s.after.reduce((a, x) => a + x.days, 0) === 2700 && s.after[0].said === "trend_up" && s.after[0].then_trend_up > 0.7 && s.after[0].move_to_close.mean > 15 && s.moveItsWay.mean > 15 && s.moveItsWay.t > 10,
        "the cell's numbers: lift = share right minus the share always saying the most common kind is right; halves; the table of what followed each reading; the move its way", JSON.stringify([s.right, s.constantRight, s.lift, s.t])); }
    // recount one cell by hand from the rows
    { const h = hist(only("open_and_vwap", 600, 0.7)), s = FD.cellStats(h.rows, "open_and_vwap", 600), v = h.rows.map(r => r.c[600]);
      const right = v.filter(x => x.r.open_and_vwap === x.f).length / v.length, cnt = { U: 0, D: 0, R: 0 }; v.forEach(x => cnt[x.f]++); const base = Math.max(cnt.U, cnt.D, cnt.R) / v.length;
      const d = v.map(x => (x.r.open_and_vwap === x.f ? 1 : 0) - (x.f === "R" ? 1 : 0)), m = d.reduce((a, b) => a + b, 0) / d.length, sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (d.length - 1));
      H.ok(near(s.right, right, 1e-12) && near(s.constantRight, base, 1e-12) && near(s.lift, right - base, 1e-12) && near(s.t, m / (sd / Math.sqrt(d.length)), 1e-9) && FD.cellStats(h.rows, "opening_range", 600).n === 0 && FD.cellStats([], "noise_band", 600).n === 0,
        "cellStats agrees with a count made by hand; a cell with no readings is empty, not an error"); }
    // (b) nothing tells the day
    const none = FD.t20({ SPY: hist(() => 0.45), QQQ: hist(() => 0.45) }, { asOf: LAST });
    H.ok(none.grade === "fail" && !none.pass && none.passed.length === 0 && none.cells.every(c => !c.pass && c.SPY.lift < 0) && /no reading told what the rest of the day became better than always guessing the most common kind \(the best, \w+ at 1[01]:[03]0, was \d+\.\d points behind\)/.test(FD.verdict(none)),
      "readings that are right 45% of the time lose to always saying range (60%): fail, and the verdict names the best and how far behind it was", FD.verdict(none));
    // (c) ahead, but by under 5 points: the floor holds even when t is large
    const thin = FD.t20({ SPY: hist(only("noise_band", 630, 0.62)), QQQ: hist(only("noise_band", 630, 0.7)) }, { asOf: LAST });
    { const c = cell(thin, "noise_band", 630); H.ok(c.SPY.lift > 0 && c.SPY.lift < 0.05 && !c.checks.lift && !c.pass && thin.grade === "fail", "a reading 3 points ahead does not pass: the 5-point floor", JSON.stringify([c.SPY.lift, c.SPY.t])); }
    // (d) right in the first half only
    const half = FD.t20({ SPY: hist((k, T, date) => (k === "noise_band" && T === 630 ? (date < STD.SPLIT ? 0.99 : 0.57) : 0.45)), QQQ: hist(only("noise_band", 630, 0.8)) }, { asOf: LAST });
    { const c = cell(half, "noise_band", 630); H.ok(c.checks.lift && c.checks.t && c.SPY.h1.lift > 0.3 && c.SPY.h2.lift < 0 && !c.checks.halves && !c.pass && half.grade === "fail", "ahead over the whole sample but behind since 2021: no pass", JSON.stringify([c.SPY.h1, c.SPY.h2])); }
    // (e) QQQ contradicts it
    const lone = FD.t20({ SPY: hist(only("noise_band", 630, 0.85)), QQQ: hist(() => 0.45) }, { asOf: LAST });
    { const c = cell(lone, "noise_band", 630); H.ok(c.checks.lift && c.checks.t && c.checks.halves && !c.checks.replica && !c.pass && lone.grade === "fail", "strong on SPY and behind its constant guess on QQQ: no pass"); }
    // (f) data: too few days, old bars, a missing symbol
    const short = FD.t20({ SPY: hist(only("noise_band", 630, 0.85), { n: 1500 }), QQQ: hist(only("noise_band", 630, 0.8)) }, { asOf: DAYS[1499] });
    const old = FD.t20({ SPY: hist(only("noise_band", 630, 0.85)), QQQ: hist(only("noise_band", 630, 0.8)) }, { asOf: "2026-12-23" }), gone = FD.t20({ SPY: hist(() => 0.5), QQQ: null }, { asOf: LAST });
    H.ok(short.grade === "INCOMPLETE" && !short.pass && short.cells.every(c => !c.pass) && !short.each.SPY.ok && old.grade === "INCOMPLETE" && !old.pass && old.each.SPY.staleDays > 10 && gone.grade === "INCOMPLETE" && /no data for QQQ/.test(gone.note) && FD.verdict(short) === "not run or incomplete: no reading",
      "fewer than 2,000 days, bars more than 10 days old, or a missing symbol: INCOMPLETE, and nothing passes however strong it looks");

    // ───────── the report and the summary ─────────
    { const rep = FD.t20Report(good, { "Alpaca 15-minute bars": "2 symbols" }), repN = FD.t20Report(none), repI = FD.t20Report(gone);
      H.ok(/APEX FLOW HARNESS v2\.0 — T20/.test(rep) && /^PASS {3}\(2016-01-04 → /m.test(rep) && /noise_band {8}10:30 {3}2700/.test(rep) && (rep.match(/ {5}PASS$/gm) || []).length === 1 && (rep.match(/ {5}no$/gm) || []).length === 12 && /NOT GRADED — THE TABLE/.test(rep) && /said trend_up/.test(rep) && rep.includes(FB.PASS.T20)
        && /^fail {3}\(/m.test(repN) && /not run — no data for QQQ/.test(repI) && !/undefined|NaN/.test(rep + repN + repI) && /Half days: a session with under 20% of its volume from 1:15 pm on is left out \(the rule first written, 5% from 1:00 pm, found/.test(rep),
        "the report: the grade, one line a cell with its pass mark, the ungraded tables, and the pass line in full; a fail and an incomplete run read correctly");
      const s = FD.summary(good), sN = FD.summary(none), sI = FD.summary(gone), txt = JSON.stringify(s);
      H.ok(s.grade === "PASS" && s.rows.length === 13 && s.rows.every(r => r.length === s.columns.length) && s.rows.filter(r => r[r.length - 1] === true).length === 1 && s.after.length === 13 && s.after[0].rows[0].length === s.after_columns.length && /noise_band at 10:30 \(PASS\)/.test(s.reading)
        && sN.grade === "fail" && sI.grade === "INCOMPLETE" && /no data for QQQ/.test(sI.note) && FD.summary(null) === null && txt.length < 12000 && !/undefined|NaN|@/.test(txt),
        "the summary for the open route: the grade, one row a cell, the table of what followed; small, and nothing but counts", String(txt.length)); }

    // ───────── end to end through real bars: a tape where a break of the band goes on, and one where it does not ─────────
    { const mk = (follow) => { let b = [], sd2 = 77; const r2 = () => { sd2 = (sd2 * 16807) % 2147483647; return sd2 / 2147483647; }; let px = 100;
        // 40% of days move about 0.9% by 10:00 (beyond the band), the rest under 0.1% (inside it). A quiet day wanders around its 10:00 price.
        // A big day either goes on to 2.2x by 14:30 (follow) or wanders around its 10:00 price like a quiet one.
        for (const d of weekdays("2017-01-02", 2100)) { const big = r2() < 0.4, sg = r2() < 0.5 ? 1 : -1, a = sg * (big ? 0.008 + r2() * 0.002 : r2() * 0.001), wob = (r2() < 0.5 ? 1 : -1) * 0.002;
          const mid = big && follow ? a * 1.6 : a + wob, late = big && follow ? a * 2.2 : a + (r2() - 0.5) * 0.0006;
          b = b.concat(dayBars(d, path(px, a, { 720: mid, 870: late }))); px *= 1 + late; if (px > 400 || px < 30) px = 100; }
        return FD.rowsOf(b); };
      const fol = mk(true), flat = mk(false), asOf = fol.to;
      const resF = FD.t20({ SPY: fol, QQQ: fol }, { asOf }), resX = FD.t20({ SPY: flat, QQQ: flat }, { asOf });
      const cF = cell(resF, "noise_band", 600), cX = cell(resX, "noise_band", 600);
      H.ok(fol.days === 2100 && resF.grade === "PASS" && cF.pass && cF.SPY.lift >= 0.05 && cF.SPY.after.find(a => a.said === "trend_up").then_trend_up > 0.9 && cF.SPY.moveItsWay.mean > 0,
        "through real bars: on a tape where a move beyond the band always goes on, the noise band at 10:00 passes", JSON.stringify([cF.SPY.right, cF.SPY.constantRight, cF.SPY.lift]));
      H.ok(resX.grade === "fail" && !cX.pass, "and on a tape where it does not, nothing passes", JSON.stringify([cX.SPY.right, cX.SPY.constantRight, cX.SPY.lift, cX.SPY.t])); }

    // ───────── the background job behind ?tests=T20 ─────────
    const JD = weekdays("2025-09-01", 300), jb = []; for (const d of JD) for (const b of dayBars(d, path(100, gauss() * 0.006, { 690: gauss() * 0.008, 780: gauss() * 0.008 }), { vw: (m) => 100 })) jb.push(b);
    let hour = 17; const asked = { m15: [], other: [], adj: new Set(), urls: [] };
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const nodeFetch = async (url) => {
      url = String(url); asked.urls.push(url);
      const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
      if (/timeframe=15Min/.test(url)) {
        const tok = (url.match(/page_token=(\d+)/) || [])[1], pg = tok ? +tok : 0;
        if (asked.paged) { asked.pages[m[1]] = (asked.pages[m[1]] || 0) + 1; const per = asked.paged, sl = jb.slice((pg * per) % jb.length, (pg * per) % jb.length + per); return resp(200, { bars: asked.endless ? jb.slice(0, 26) : sl, next_page_token: asked.endless || (pg + 1) * per < jb.length ? String(pg + 1) : null }); }
        asked.m15.push(m[1]); asked.adj.add((url.match(/adjustment=(\w+)/) || [])[1]); return resp(200, { bars: m[1] === "QQQ" && asked.thin ? jb.slice(0, 2000) : jb, next_page_token: null }); }
      asked.other.push(m[1]); return resp(404, "");
    };
    const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [], JLAST = JD[JD.length - 1];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => JLAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 23, hour, 0));
    const call = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, o); });
    const waitDone = async () => { for (let i = 0; i < 2000; i++) { const j = (await call({ tests: "T20", format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
    delete global.__apexJobs;
    const idle = await call({ tests: "t20" });
    H.ok(/T20 has not been run/.test(idle.body) && /it takes 3-8 minutes/.test(idle.body) && asked.m15.length === 0, "before a run: says so, downloads nothing");
    hour = 11; const busy = await call({ tests: "T20", start: "1", format: "json" });
    H.ok(busy.status === 409 && asked.m15.length === 0, "a start during market hours is refused");
    hour = 17; const st = await call({ tests: "T20", start: "1", format: "json" }), fin = await waitDone();
    H.ok(st.json.state === "running" && fin.state === "done" && asked.m15.join() === "SPY,QQQ" && [...asked.adj].join() === "split" && asked.other.length === 0 && fin.progress.length === 2 && /^SPY: 7800 bars, 300 days to /.test(fin.progress[0]),
      "the job: SPY and QQQ, split-adjusted 15-minute bars, one after the other; no benchmark download", JSON.stringify(fin.progress));
    H.ok(fin.result && fin.result.grade === "INCOMPLETE" && fin.result.cells.length === 13 && !fin.result.pass && /APEX FLOW HARNESS v2\.0 — T20/.test(fin.report) && /fewer than 2000 days/.test(fin.report) && logs.some(l => /\[FLOW-HARNESS\] T20 ran in \d+s — INCOMPLETE — not run or incomplete: no reading/.test(l))
      && global.__apexJobs.T20.state === "done" && fin.result.cells[0].SPY.n > 250,
      "300 days is not ten years: the run finishes, counts every cell and grades INCOMPLETE; the log line says so", JSON.stringify(logs.slice(-1)));
    // the feed's bar VWAP and the high and low reach the test (T19's bars carry neither)
    { const j = global.__apexJobs.T20; H.ok(j && fin.result.cells.find(c => c.reading === "open_and_vwap" && c.T === 600).SPY.n === 300, "the job keeps each bar's high, low, volume and VWAP: the VWAP reading is made on every day"); }
    asked.thin = true; asked.m15.length = 0; await call({ tests: "T20", start: "1", format: "json" }); const fin2 = await waitDone();
    H.ok(fin2.result.grade === "INCOMPLETE" && /no data for QQQ/.test(fin2.result.note) && /^QQQ: not enough history \(2000 bars\)/.test(fin2.progress[1]), "a symbol with too little history is named");
    // 12/27: the first live run stopped at 150 pages (SPY to 2023-08-30) without a word. T20 now pages through the whole history...
    asked.thin = false; asked.paged = 26; asked.pages = {}; await call({ tests: "T20", start: "1", format: "json" }); const fin3 = await waitDone();
    H.ok(asked.pages.SPY === 300 && asked.pages.QQQ === 300 && /^SPY: 7800 bars, 300 days to /.test(fin3.progress[0]) && !Object.keys(global.__apexJobs.T20.sources).some(k => / note$/.test(k)) && fin3.result.each.SPY.days === 300,
      "a history that comes in 300 pages a symbol is read to its end (the old limit was 150 pages), with no note", JSON.stringify([asked.pages, fin3.progress]));
    // ...and a cap that IS reached says so, in the report's own sources line
    asked.endless = true; asked.pages = {}; await call({ tests: "T20", start: "1", format: "json" }); const fin4 = await waitDone();
    H.ok(asked.pages.SPY === 900 && /stopped at the 900-page cap with history still to come \(last bar \d{4}-\d\d-\d\d\)/.test(global.__apexJobs.T20.sources["SPY note"]) && /SPY note: stopped at the 900-page cap/.test(fin4.report),
      "a download that reaches its page cap says so in the report (the first run's cut was silent)", JSON.stringify(Object.keys(global.__apexJobs.T20.sources)));
    asked.paged = 0; asked.endless = false;
    { const sv2 = H.read("server.js"); H.ok(FB.DL.CAP === 900 && FB.DL.BUDGET_MIN === 12 && /const CAP15 = FB\.DL\.CAP, BUDGET15_MIN = FB\.DL\.BUDGET_MIN/.test(sv2) && !/full \? 900 : 150/.test(sv2) && /stopped at the \$\{BUDGET_MIN\}-minute budget after \$\{pages\} pages/.test(sv2), "12/27 (later): one limit for every test (900 pages, 12 minutes a symbol); T19 no longer keeps the 150-page cap that cut T20"); }
    H.ok(/T19 has not been run/.test((await call({ tests: "T19" })).body) && /T18 has not been run/.test((await call({ tests: "T18" })).body) && /T17 has not been run/.test((await call({ tests: "T17" })).body), "T17, T18 and T19 are untouched by the new test");

    // ───────── the open agent route's copy ─────────
    { const i0 = sv.indexOf("async function harnessSummary(test, modPath)"), fn = H.extractBlock(sv, "async function harnessSummary(test, modPath)", { includeHead: true });
      const kv = { hit: 0, body: null }, nf2 = async (url) => { kv.hit++; kv.url = String(url); return resp(200, { result: kv.body }); };
      const mkS = (consts) => { const f = new Function("require", "const _hsView = {}; " + fn + "; return harnessSummary;")((mm) => mm === "node-fetch" ? nf2 : mm === "./broker" ? fakeBroker : mm === "./constants" ? consts : require(H.R(mm.replace("./", "") + ".js"))); return () => f("T20", "./flowDayType"); };
      const withJob = await mkS({ REDIS_URL: "http://kv", REDIS_TOKEN: "t" })();
      H.ok(i0 > 0 && withJob.grade === "INCOMPLETE" && withJob.rows.length === 13 && kv.hit === 0, "open route: a job finished in this process is served from memory");
      global.__apexJobs.T20 = { state: "running" }; const run = await mkS({ REDIS_URL: "http://kv", REDIS_TOKEN: "t" })();
      delete global.__apexJobs; kv.body = JSON.stringify({ result: JSON.parse(JSON.stringify(good)), report: "x" });
      const f1 = mkS({ REDIS_URL: "http://kv", REDIS_TOKEN: "t" }), stored = await f1(), again = await f1();
      kv.body = null; const never = await mkS({ REDIS_URL: "http://kv", REDIS_TOKEN: "t" })(), noKv = await mkS({ REDIS_URL: "", REDIS_TOKEN: "" })();
      const boom = await new Function("require", "const _hsView = {}; " + fn + "; return harnessSummary;")(() => { throw new Error("x"); })("T20", "./flowDayType");
      H.ok(run.note === "running" && stored.grade === "PASS" && stored.rows.length === 13 && again.grade === "PASS" && kv.hit === 2 && /\/get\/apex:harness:T20$/.test(kv.url) && never.note === "not run" && noKv.note === "not run" && boom.note === "not available",
        "open route: after a restart the stored result is read (once in 10 minutes); running, never run, no store and a failure each say so without throwing", JSON.stringify([run, never, boom]));
      H.ok(/app\.get\("\/api\/day-type-test", async \(req, res\) => \{ res\.json\(await harnessSummary\("T20", "\.\/flowDayType"\)\); \}\);/.test(sv) && !/requireSecret[^\n]*day-type-test|day-type-test[^\n]*requireSecret/.test(sv) && /app\.get\("\/api\/agent", \(req, res\) =>/.test(sv), "open route: /api/day-type-test serves the summary; /api/agent is as it was"); }

    // ───────── the dashboard ─────────
    const page = H.read("public/index.html");
    H.ok(/id="fbt-run-t20" onclick="runBigTest\('T20'\)"/.test(page) && /T20: \{ btn: 'fbt-run-t20'/.test(page) && /function _t20Verdict\(res\)/.test(page), "dashboard: the RUN T20 button is wired to the same background-job runner as T17-T19");
    const vf = new Function(H.extractBlock(page, "function _t20Verdict(res)", { includeHead: true }) + "; return _t20Verdict;")();
    const card = vf(JSON.parse(JSON.stringify(good))), cardN = vf(JSON.parse(JSON.stringify(none))), cardI = vf(fin2.result), cardS = vf(JSON.parse(JSON.stringify(short)));
    H.ok(/T20 — CAN THE KIND OF DAY BE TOLD IN THE MORNING/.test(card) && />PASS<\/b> · passed: noise_band at 10:30/.test(card) && (card.match(/<tr style="border-top/g) || []).length === 13 && (card.match(/>PASS<\/td>/g) || []).length === 1
      && />FAIL<\/b> · no reading passed; the best was [a-z ]+ at 1[01]:[03]0, -\d+\.\d points/.test(cardN) && /INCOMPLETE<\/b> — no data for QQQ/.test(cardI) && />INCOMPLETE<\/b>/.test(cardS) && !/undefined|NaN/.test(card + cardN + cardI + cardS) && vf(null) === "",
      "dashboard: the card shows the grade, what passed or the best that did not, and thirteen rows; incomplete runs say why");
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
