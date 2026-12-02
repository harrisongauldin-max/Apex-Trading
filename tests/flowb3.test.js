// Flow harness v1.6 (12/1): T14 rebalancing pressure, T15 dual-signal VIX ETP rule, T16 macro announcement days, and the
// T11 re-score — synthetic series with KNOWN answers, the frozen calendar checked against itself, and
// /api/flow-backtest?tests=B3 end to end with Alpaca and Cboe mocked.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), B3 = require(H.R("flowB3.js"));

let seed = 9001; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
const DAYS = weekdays("2016-01-04", 2850).filter(d => d <= "2026-11-30"), LAST = DAYS[DAYS.length - 1], N = DAYS.length;
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const levels = (rets, start = 100) => { const o = {}; let L = start; DAYS.forEach((d, i) => { if (i) L *= 1 + rets[i]; o[d] = L; }); return o; };
const RF = DAYS.map(() => 0.00008), BIL = levels(RF, 90);
const dow = (d) => new Date(d + "T12:00:00Z").getUTCDay();

(async () => {
  try {
    // ───────── the frozen calendar ─────────
    const M = B3.MACRO, sorted = (a) => a.every((d, i) => !i || a[i - 1] < d);
    H.ok(M.FOMC.length === 87 && M.JOBS.length === 131 && sorted(M.FOMC) && sorted(M.JOBS) && M.through === "2026-12-31" && /FROZEN 12\/1\/2026, before any return was looked at/.test(H.read("flowB3.js")),
      "calendar: 87 scheduled FOMC statement days and 131 Employment Situation releases, 2016-2026, sorted, marked frozen");
    const perYear = (a) => a.reduce((o, d) => { o[d.slice(0, 4)] = (o[d.slice(0, 4)] || 0) + 1; return o; }, {});
    const fy = perYear(M.FOMC), jy = perYear(M.JOBS);
    H.ok(Object.keys(fy).length === 11 && Object.entries(fy).every(([y, n]) => n === (y === "2020" ? 7 : 8)) && Object.entries(jy).every(([y, n]) => n === (y === "2025" ? 11 : 12)),
      "8 FOMC days a year (7 in 2020: the March meeting was replaced by unscheduled ones); 12 jobs reports a year (11 in 2025: no October release)");
    H.ok(M.FOMC.every(d => dow(d) === 3 || dow(d) === 4) && !M.FOMC.includes("2020-03-15") && !M.FOMC.includes("2020-03-03") && !M.FOMC.includes("2019-10-04") && !M.FOMC.includes("2025-08-22"),
      "every FOMC day is a Wednesday or Thursday; unscheduled meetings and notation votes are not in the list");
    const notFri = M.JOBS.filter(d => dow(d) !== 5);
    H.ok(JSON.stringify(notFri) === JSON.stringify(["2020-07-02", "2025-07-03", "2025-11-20", "2025-12-16", "2026-02-11", "2026-07-02"]), "jobs reports are Fridays except the six known ones (two July 4 weeks, three shutdown delays, one more July 4 week)", notFri.join(" "));
    // sessions with the closures that matter removed
    const closed = ["2017-01-02", "2018-01-01", "2019-01-01", "2020-01-01", "2021-01-01", "2023-01-02", "2024-01-01", "2025-01-01", "2026-01-01", "2021-04-02", "2023-04-07", "2026-04-03", "2025-09-01"];
    const sess = DAYS.filter(d => !closed.includes(d)), ev = B3.macroDays(sess);
    const kind = (k) => Object.keys(ev).filter(d => ev[d].includes(k)).sort();
    H.ok(ev["2021-04-05"] && ev["2021-04-05"].includes("JOBS") && !ev["2021-04-02"] && ev["2023-04-10"].includes("JOBS") && ev["2026-04-06"].includes("JOBS"), "a jobs report on Good Friday counts on the next session");
    H.ok(kind("FOMC").length === 86 && kind("JOBS").length === 130 && !ev["2026-12-04"] && !ev["2026-12-09"], "events after the data ends are not placed (86 FOMC and 130 jobs days through 11/30/2026)");
    const ism = kind("ISM"), jan = ism.filter(d => d.slice(5, 7) === "01");
    H.ok(JSON.stringify(jan) === JSON.stringify(["2017-01-03", "2018-01-03", "2019-01-03", "2020-01-03", "2021-01-05", "2022-01-04", "2023-01-04", "2024-01-03", "2025-01-03", "2026-01-05"]),
      "ISM in January: the first session in 2017, the second from 2018 (2026-01-05 is the date on ISM's own calendar)", jan.join(" "));
    H.ok(ism.length === 130 && ism.includes("2025-09-02") && ism.includes("2026-11-02") && ism.includes("2016-02-01") && ["2026-02-02", "2026-03-02", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-03", "2026-09-01", "2026-10-01", "2026-11-02"].every(d => ism.includes(d)),
      "ISM other months: the first session (after Labor Day when the 1st is the holiday); the 2026 dates match ISM's calendar");
    H.ok(ev["2017-02-01"].includes("FOMC") && ev["2017-02-01"].includes("ISM") && ev["2017-02-01"].length === 2, "two releases on one day make one event day");
    const hole = B3.macroDays(sess.filter(d => d < "2020-03-01" || d > "2020-03-20"));
    H.ok(!Object.keys(hole).some(d => d > "2020-03-20" && d < "2020-04-01" && hole[d].includes("JOBS")) , "a hole in the data: a release inside it is dropped, not moved weeks later");

    // ───────── T14: the signals, by hand ─────────
    const d60 = weekdays("2016-01-04", 60), z = () => new Array(60).fill(0), rS1 = z(), rB1 = z(); rS1[1] = 0.02;
    const s1 = B3.rebalanceSignals(d60, rS1, rB1), d0 = 0.6 * 1.02 / (0.6 * 1.02 + 0.4) - 0.6;
    const lastJan = d60.findIndex((d, i) => d.slice(0, 7) === "2016-01" && d60[i + 1].slice(0, 7) === "2016-02");
    H.ok(near(s1.thr[1], d0, 1e-12) && near(s1.thr[2], d0 * 21 / 26, 1e-12) && near(s1.thr[10], d0 * 21 / 26, 1e-12),
      "threshold signal: +2% on stocks moves the weight to 60.47%; the five copies with bands under 0.47% rebalance, the other 21 keep the drift", `${(d0 * 100).toFixed(4)}%`);
    H.ok(near(s1.cal[lastJan], d0, 1e-12) && s1.cal[lastJan + 1] === 0 && s1.left[lastJan] === 0 && s1.left[lastJan - 4] === 4 && s1.left[59] === null, "calendar signal: drift since the last month-end, reset after the month's last session; the unfinished last month has no month-end");
    const legB = d60.map((_, i) => s1.legB[i] + 0);
    H.ok([0, 1, 2, 3, 4].every(k => legB[lastJan - k] === -1) && legB[lastJan - 5] === 0 && legB[lastJan + 1] === 1 && legB[lastJan + 2] === 0,
      "calendar leg: short stocks on the last five sessions of an up month, long on the first session of the next (the reversal), flat otherwise");
    H.ok(near(s1.wt[lastJan], 0.5 * (-(d0 * 21 / 26) / 0.015) - 0.5, 1e-12) && near(s1.wt[5], 0.5 * (-(d0 * 21 / 26) / 0.015), 1e-12), "weight = half of (−threshold / 1.5%) plus half of the calendar leg");
    const rS2 = z(), rB2 = z(); rS2[1] = -0.02; const s2 = B3.rebalanceSignals(d60, rS2, rB2);
    H.ok(s2.wt[5] > 0 && s2.legB[lastJan] === 1 && s2.legB[lastJan + 1] === -1, "stocks down: the rule is long stocks (funds must buy), and the reversal leg is short");
    // no look-ahead: changing later returns never changes an earlier weight
    const ra = DAYS.map(() => gauss() * 0.01), rb = DAYS.map(() => gauss() * 0.003), ra2 = ra.map((r, i) => (i > 1500 ? gauss() * 0.02 : r));
    const wa = B3.rebalanceSignals(DAYS, ra, rb).wt, wb = B3.rebalanceSignals(DAYS, ra2, rb).wt;
    H.ok(wa.slice(0, 1501).every((w, i) => w === wb[i]) && wa.slice(1502).some((w, i) => w !== wb[1502 + i]), "no look-ahead: weights through day 1500 are unchanged when every later return changes");

    // ───────── T14: graded ─────────
    const flatB = levels(rb, 100), noiseS = levels(ra.map(r => r + 0.0004), 200);
    const n14 = B3.t14({ SPY: noiseS, IEF: flatB, BIL }, { asOf: LAST, keepRows: true });
    H.ok(n14.grade === "fail" && n14.score.tier === "B" && n14.from >= "2016-02-01" && n14.rows[0].date === n14.from, "T14 on noise -> fail; graded from the first session of February 2016", `alpha t ${n14.score.full.t.toFixed(2)}`);
    const sg = B3.rebalanceSignals(DAYS, DAYS.map((d, i) => (i ? noiseS[d] / noiseS[DAYS[i - 1]] - 1 : 0)), DAYS.map((d, i) => (i ? flatB[d] / flatB[DAYS[i - 1]] - 1 : 0)));
    const j = n14.rows.findIndex(r => r.dw > 0.2), row = n14.rows[j], gi = DAYS.indexOf(row.date), ls = noiseS[row.date] / noiseS[DAYS[gi - 1]] - flatB[row.date] / flatB[DAYS[gi - 1]];
    H.ok(near(row.gross, sg.wt[gi - 1] * ls, 1e-12) && near(row.x, row.gross - Math.abs(sg.wt[gi - 1] - sg.wt[gi - 2]) * 2e-4, 1e-12) && near(row.x2, row.gross - Math.abs(sg.wt[gi - 1] - sg.wt[gi - 2]) * 4e-4, 1e-12)
      && near(row.xd, sg.wt[gi - 2] * ls - Math.abs(sg.wt[gi - 2] - sg.wt[gi - 3]) * 2e-4, 1e-12) && near(row.m, noiseS[row.date] / noiseS[DAYS[gi - 1]] - 1 - 0.00008, 1e-9),
      "a row: yesterday's weight x (SPY − IEF), 1 bp per side on each leg for the change in weight; twice that for the cost check; the day-before's weight for the delay check");
    // planted: stocks do better the day after the rule is long them
    const rSp = [0], rBp = [0]; let wPrev = 0;
    for (let i = 1; i < N; i++) {
      rSp.push(0.0004 + gauss() * 0.009 + 0.004 * wPrev); rBp.push(gauss() * 0.003);
      const cut = Math.min(N, i + 30), a = rSp.concat(new Array(cut - rSp.length).fill(0)), b = rBp.concat(new Array(cut - rBp.length).fill(0));
      wPrev = B3.rebalanceSignals(DAYS.slice(0, cut), a, b).wt[i];
    }
    const p14 = B3.t14({ SPY: levels(rSp, 200), IEF: levels(rBp, 100), BIL }, { asOf: LAST });
    H.ok(p14.grade === "PASS" && p14.score.full.t >= 3 && p14.score.checks.cost2 === true && p14.score.checks.late === true && p14.equityOnly.alpha.t > 2 && p14.thresholdOnly.mean > 0 && p14.calendarOnly.mean > 0 && p14.post.perDay.n > 800,
      "T14 with the effect planted -> PASS; the equity-only variant, each signal alone and the post-sample period are reported", `alpha t ${p14.score.full.t.toFixed(2)}, ${p14.perDay.mean.toFixed(2)} bp a day`);
    H.ok(B3.t14({ SPY: noiseS, IEF: flatB, BIL }, { asOf: "2027-03-01" }).grade === "INCOMPLETE" && /IEF/.test(B3.t14({ SPY: noiseS, BIL }, { asOf: LAST }).note), "T14: stale data or a missing series -> INCOMPLETE");

    // ───────── T15 ─────────
    const st = (a, b, c) => B3.vixState(a, b, c).state;
    H.ok(st(18, 20, 12) === "short" && B3.vixState(18, 20, 12).S === 0.2 && st(18, 20, 25) === "weak short" && B3.vixState(18, 20, 25).S === 0.1 && st(30, 25, 40) === "long" && B3.vixState(30, 25, 40).S === -0.2 && st(30, 25, 20) === "cash" && st(20, 20, 30) === "cash" && st(18, 20, 18) === "weak short",
      "the four states: short 20% (premium positive, term structure up), weak short 10%, long 20% (premium negative, term structure inverted), cash otherwise");
    const BLOCK = ["short", "cash", "weak short", "long"], blockOf = (i) => BLOCK[Math.floor(i / 60) % 4];
    const VIXS = { short: [30, 32], cash: [30, 28], "weak short": [5, 6], long: [5, 4] };
    const spyR = DAYS.map(() => 0.0004 + gauss() * 0.009), SPY = levels(spyR, 200), VIX = {}, VIX3M = {};
    DAYS.forEach((d, i) => { [VIX[d], VIX3M[d]] = VIXS[blockOf(i)]; });
    const mk15 = (edge) => {
      // state decided at the close of day i-1 earns on day i
      const sv = DAYS.map((_, i) => { const b = blockOf(Math.max(0, i - 1)); return edge ? (b === "short" || b === "weak short" ? 0.004 : 0) + gauss() * 0.012 : 2.5 * (spyR[i] - 0.00008) + gauss() * 0.01; });
      const vx = DAYS.map((_, i) => { const b = blockOf(Math.max(0, i - 1)); return edge ? (b === "long" ? 0.005 : -0.001) + gauss() * 0.02 : -3 * (spyR[i] - 0.00008) + gauss() * 0.015; });
      return { sv, vx };
    };
    const e = mk15(true), c15 = { SPY, SVXY: levels(e.sv, 50), VIXY: levels(e.vx, 40), BIL };
    const p15 = B3.t15(c15, { VIX, VIX3M }, { asOf: LAST, keepRows: true });
    H.ok(p15.grade === "PASS" && p15.score.full.t >= 3 && p15.score.cost2.alpha < p15.score.full.alpha && p15.suspect.length === 0, "T15 with the edge planted in each state -> PASS; twice the cost earns less", `alpha t ${p15.score.full.t.toFixed(2)}`);
    const okW = p15.rows.every(r => {
      const i = DAYS.indexOf(r.date) - 1, b = blockOf(i), half = DAYS[i] >= "2018-02-27" ? 2 : 1, tS = b === "short" ? 0.2 * half : b === "weak short" ? 0.1 * half : 0, tV = b === "long" ? 0.2 : 0;
      return r.state === b && Math.abs(r.wS - tS) <= 0.02 + 1e-9 && Math.abs(r.wV - tV) <= 0.02 + 1e-9;
    });
    const pre = p15.rows.find(r => r.state === "short" && r.date < "2018-02-01"), post = p15.rows.find(r => r.state === "short" && r.date > "2018-06-01");
    H.ok(okW && near(pre.wS, 0.2, 0.021) && near(post.wS, 0.4, 0.021), "every day's holdings are within 2 points of the target for the state decided at the PRIOR close; SVXY is 20% before its leverage was halved and 40% after");
    H.ok(p15.trades < p15.rows.length / 4 && p15.trades >= 2 * Math.floor(N / 60) - 4 && near(Object.values(p15.share).reduce((a, b) => a + b, 0), 1, 1e-9) && near(p15.share.short, 0.25, 0.03),
      "holdings are traded only when more than 2 points from target (a few trades a block, not daily)", `${p15.trades} trades on ${p15.rows.length} days`);
    const n = mk15(false), n15 = B3.t15({ SPY, SVXY: levels(n.sv, 50), VIXY: levels(n.vx, 40), BIL }, { VIX, VIX3M }, { asOf: LAST });
    H.ok(n15.grade === "fail" && Math.abs(n15.score.full.t) < 3 && Math.abs(n15.score.full.beta) > 0.05, "T15 where both funds are only leveraged SPY (no premium) -> fail: beta is not alpha", `alpha t ${n15.score.full.t.toFixed(2)}, beta ${n15.score.full.beta.toFixed(2)}`);
    // a gap the day after the signal turns: the same-close book is out, the one-day-late book is not
    const k = DAYS.findIndex((d, i) => d > "2019-01-01" && blockOf(i) === "cash" && blockOf(i - 1) === "short"), gap = e.sv.slice(); gap[k + 1] = -0.38;
    const g15 = B3.t15({ ...c15, SVXY: levels(gap, 50) }, { VIX, VIX3M }, { asOf: LAST, keepRows: true }), gr = g15.rows.find(r => r.date === DAYS[k + 1]);
    H.ok(gr.state === "cash" && gr.wS === 0 && near(gr.x, 0, 1e-3) && g15.statsLate.maxDD < g15.stats.maxDD - 0.08 && g15.suspect.length === 0,
      "a −38% SVXY day right after the signal turns: flat at the same close, hit when one day late — the delay check and the 'one day late' line see it", `worst drawdown ${(g15.stats.maxDD * 100).toFixed(0)}% vs ${(g15.statsLate.maxDD * 100).toFixed(0)}% late`);
    const bad = e.vx.slice(); bad[900] = -0.47; const xiv = e.sv.slice(); xiv[DAYS.indexOf("2018-02-06")] = -0.83;
    const s15 = B3.t15({ ...c15, VIXY: levels(bad, 40) }, { VIX, VIX3M }, { asOf: LAST }), x15 = B3.t15({ ...c15, SVXY: levels(xiv, 50) }, { VIX, VIX3M }, { asOf: LAST });
    H.ok(s15.grade === "INCOMPLETE" && s15.suspect.length === 1 && /VIXY/.test(s15.suspect[0]) && x15.suspect.length === 0 && x15.grade !== "INCOMPLETE",
      "a −47% day in VIXY looks like an unadjusted 2-for-1 split -> INCOMPLETE; SVXY's −83% on 2018-02-06 is real and allowed");
    H.ok(/VIX3M/.test(B3.t15(c15, { VIX }, { asOf: LAST }).note) && /SVXY/.test(B3.t15({ SPY, VIXY: c15.VIXY, BIL }, { VIX, VIX3M }, { asOf: LAST }).note), "T15: a missing series is named");

    // ───────── T16 ─────────
    const evD = B3.macroDays(DAYS), mk16 = (onEvent, after) => levels(DAYS.map((d, i) => 0.0003 + gauss() * 0.01 + (evD[d] ? onEvent : 0) + (i && evD[DAYS[i - 1]] && !evD[d] ? after : 0)), 200);
    const p16 = B3.t16({ SPY: mk16(0.003, 0), BIL }, { asOf: LAST, keepRows: true });
    H.ok(p16.grade === "PASS" && p16.score.full.t >= 3 && p16.eventDay.mean > 20 && p16.diff.t > 3 && p16.score.checks.late === null && p16.score.checks.cost2 === true && p16.events === Object.keys(evD).filter(d => d > DAYS[0]).length,
      "T16 with +30 bp planted on event days -> PASS; the delay check does not apply", `alpha t ${p16.score.full.t.toFixed(2)}, ${p16.events} event days`);
    const er = p16.rows.find(r => r.kinds), nr = p16.rows.find(r => !r.kinds);
    H.ok(near(er.x, er.r - 0.00008 - 2e-4, 1e-9) && near(er.x2, er.r - 0.00008 - 4e-4, 1e-9) && nr.x === 0 && nr.x2 === 0 && near(nr.m, nr.r - 0.00008, 1e-9), "a row: SPY over T-bills less 2 bp on an event day (4 bp for the cost check), exactly 0 on every other day");
    const n16 = B3.t16({ SPY: mk16(0, 0), BIL }, { asOf: LAST }), a16 = B3.t16({ SPY: mk16(0, 0.003), BIL }, { asOf: LAST });
    H.ok(n16.grade === "fail" && a16.grade === "fail" && a16.dayAfter.mean > 20 && a16.dayAfter.t > 3 && Math.abs(n16.dayAfter.t) < 3, "no effect -> fail; an effect on the day AFTER events -> fail, and the placebo line shows it", `day after ${a16.dayAfter.mean.toFixed(1)} bp`);
    H.ok(p16.byKind.FOMC.n === 86 && p16.byKind.JOBS.n === 130 && p16.byKind.ISM.n >= 129 && p16.next.length && p16.next[0] > LAST && p16.calendarThrough === "2026-12-31", "each release is reported on its own; the next event days are listed", p16.next.join(" "));
    // data past the end of the frozen calendar is not used, and the test is not stale for stopping there
    const D27 = weekdays("2016-01-04", 2960), spy27 = {}, bil27 = {}; let a = 200, b = 90; for (const d of D27) { a *= 1 + 0.0003 + gauss() * 0.01; b *= 1.00008; spy27[d] = a; bil27[d] = b; }
    const y27 = B3.t16({ SPY: spy27, BIL: bil27 }, { asOf: D27[D27.length - 1] });
    H.ok(D27[D27.length - 1] > "2027-03-01" && y27.to === "2026-12-31" && y27.grade !== "INCOMPLETE", "T16 stops at 2026-12-31 however far the data runs (a later year needs its own dated list)", y27.to);

    // ───────── T11 re-scored ─────────
    const mkIdx = (alpha) => { const put = DAYS.map((_, i) => 0.00008 + 0.4 * (spyR[i] - 0.00008) + alpha + gauss() * 0.003), pput = DAYS.map((_, i) => spyR[i] - 0.0001 + gauss() * 0.0005); return { PUT: levels(put, 1000), PPUT: levels(pput, 500) }; };
    const r11 = B3.t11Rescore(mkIdx(0.0005), { SPY, BIL }, { asOf: LAST }), f11 = B3.t11Rescore(mkIdx(0.0001), { SPY, BIL }, { asOf: LAST });
    H.ok(r11.grade === "PASS" && r11.rescore && r11.cost2 === null && r11.late === null && near(r11.full.beta, 0.4, 0.03) && f11.grade === "fail" && near(f11.full.alpha, 0, 0.00015),
      "T11 re-score: alpha of PUT + PPUT − SPY over T-bills against SPY; no cost or delay check; no alpha -> fail", `t ${r11.full.t.toFixed(2)} / ${f11.full.t.toFixed(2)}`);
    // the case the re-score exists for: a raw Sharpe at least SPY's, drawdown no deeper, and no alpha
    const old = FB.t11({ ...mkIdx(0.0001), SPYTR: SPY }, { asOf: LAST });
    H.ok(/PUT/.test(B3.t11Rescore({ PPUT: mkIdx(0).PPUT }, { SPY, BIL }, { asOf: LAST }).note) && ["PASS", "fail"].includes(old.grade), "a missing index is named; T11's own grade is computed as before");

    // ───────── runB3 + report ─────────
    const IDX11 = mkIdx(0.0005);
    const all = B3.runB3({ ...c15, IEF: flatB }, { VIX, VIX3M, ...IDX11 }, { asOf: LAST }), rep = B3.b3Report(all, {});
    H.ok(all.trials === 3 && all.trialsToDate === 45 && all.T14.grade && all.T15.grade === "PASS" && all.T16.grade && all.T11R.grade === "PASS" && Object.keys(all.pass).join() === "STD,T14,T15,T16,T11R", "runB3: three new trials, 45 to date; the T11 re-score is not counted as a trial");
    H.ok(/APEX FLOW HARNESS v1\.6/.test(rep) && /T14 Rebalancing pressure/.test(rep) && /T15 Dual-signal VIX ETP rule/.test(rep) && /T16 Macro announcement days/.test(rep) && /T11 re-scored/.test(rep) && /Not a new trial/.test(rep)
      && (rep.match(/v1\.6 standard, tier B \(alpha t >= 3\.0\)/g) || []).length === 4 && /the day is the event \[does not apply\]/.test(rep) && /an index has no trade to double \[does not apply\]/.test(rep) && /STD: The v1\.6 standard/.test(rep) && /written 12\/1, before the first run/.test(rep) && /Limits:/.test(rep),
      "report: all four sections, each with the standard's four lines; the pass lines and the limits are printed");
    const empty = B3.b3Report(B3.runB3({}, {}, { asOf: LAST }), {});
    H.ok((empty.match(/not run — no (daily )?history for/g) || []).length === 4, "nothing fetched: every section says what is missing, nothing throws");

    // ───────── the route ─────────
    let dailyHits = 0, cboeHits = 0, fiveMin = 0, cboeDown = false; const asked = [];
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const idx = { VIX, VIX3M, ...IDX11 }, cl = { ...c15, IEF: flatB };
    const nodeFetch = async (url) => {
      url = String(url);
      if (url.includes("cdn.cboe.com")) { cboeHits++; if (cboeDown) return resp(403, ""); const m = url.match(/daily_prices\/([A-Z0-9]+)_History/), ser = m && idx[m[1]]; return ser ? resp(200, "DATE,CLOSE\n" + DAYS.map(d => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)},${ser[d]}`).join("\n")) : resp(404, ""); }
      const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
      if (!/timeframe=1Day/.test(url)) { fiveMin++; return resp(500, ""); }
      if (!/adjustment=all/.test(url)) return resp(400, "");
      dailyHits++; asked.push(m[1]);
      return cl[m[1]] ? resp(200, { bars: DAYS.map(d => ({ t: d + "T05:00:00Z", o: cl[m[1]][d], c: cl[m[1]][d] })), next_page_token: null }) : resp(404, "");
    };
    const broker = require(H.R("broker.js"));
    const fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"');
    const src = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => LAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + src + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 1, 11, 0));
    const call = (query) => new Promise((resolve) => { const r = { _s: 200, status(s) { this._s = s; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, r); });
    const q = await call({ tests: "B3", format: "json" });
    H.ok(q.status === 200 && fiveMin === 0 && dailyHits === 5 && asked.sort().join() === "BIL,IEF,SPY,SVXY,VIXY" && cboeHits === 4 && q.json.result.trials === 3, "?tests=B3 runs mid-session: 5 daily downloads + 4 Cboe files, no 5-minute bars, no alpacaGet", JSON.stringify({ status: q.status, fiveMin, dailyHits, cboeHits }));
    const key = (r) => JSON.stringify([r.T14.grade, r.T15.grade, r.T16.grade, r.T11R.grade, r.T14.score.full.t, r.T15.score.full.alpha, r.T16.events, r.T11R.full.t]);
    H.ok(key(q.json.result) === key(all) && /VIXY \d+ to /.test(q.json.sources["Alpaca daily (dividend- and split-adjusted)"]) && /VIX3M \d+ days to/.test(q.json.sources.Cboe) && /frozen 12\/1\/2026/.test(q.json.sources["T16 calendar"]) && q.json.result.T14.rows === undefined,
      "route result matches the direct run; sources list every series, its last date and the calendar");
    H.ok(logs.some(l => /\[FLOW-HARNESS\] B3 ran in \d+s — T14 \w+ · T15 PASS · T16 \w+ · T11 re-scored PASS/.test(l)), "one log line with the four verdicts", logs[0]);
    const txt = await call({ tests: "b3" });
    H.ok(txt.status === 200 && typeof txt.body === "string" && /APEX FLOW HARNESS v1\.6/.test(txt.body), "plain-text report by default (tests=b3 in any case)");
    cboeDown = true; const nc = await call({ tests: "B3", format: "json" });
    H.ok(nc.status === 200 && /VIX/.test(nc.json.result.T15.note) && nc.json.result.T11R.note && nc.json.result.T14.grade === all.T14.grade && nc.json.result.T16.grade === all.T16.grade, "Cboe unreachable: T14 and T16 still run; T15 and the T11 re-score say what is missing");
    cboeDown = false; dailyHits = 0; cboeHits = 0;
    const b2 = await call({ tests: "B2", format: "json" });
    H.ok(b2.status === 200 && dailyHits === 7 && cboeHits === 2, "?tests=B2 is unchanged by the shared download helper (7 daily downloads + 2 Cboe files)");
    const busy = await call({});
    H.ok(busy.status === 409, "the full 5-minute harness still refuses to run mid-session");

    // ───────── dashboard ─────────
    const html = H.read("public/index.html");
    H.ok(/id="fbt-run-b3" onclick="runFlowHarnessTab\('B3'\)"/.test(html) && /mode === 'B3' \? 'fbt-run-b3'/.test(html) && /tks === 'T8' \|\| tks === 'B2' \|\| tks === 'B3' \? '&tests=' \+ tks/.test(html) && /res\.T14 \|\| res\.T15 \|\| res\.T16 \|\| res\.T11R/.test(html) && /T2 re-scored on the v1\.6 standard/.test(html),
      "dashboard: a T14–T16 button on the FLOW HARNESS tab, its verdict table, and a T2 re-score row in the main grid");
  } catch (e) { H.ok(false, "flow B3 test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
