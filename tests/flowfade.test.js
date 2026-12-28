// 12/28: harness test T22, the 47th trial: fade a move that is already 2x (Harrison, to writing it up as a trial: "Yes").
// T19's table (not a trial) showed the hour after a 2x move going against it on the agent's eighteen symbols. A rule fitted to
// that table and graded on the same bars would pass by construction, so T22 is graded on sixteen stocks the harness had
// never downloaded, with the rule, the cost and the pass line fixed first (flowBacktest.PASS.T22).
// This file: what is pre-registered; the row builder at 2x; the grader on synthetic rows; the route and the dashboard.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js")), FC = require(H.R("flowChase.js")), FF = require(H.R("flowFade.js"));
let seed = 22; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const gauss = () => { let u = 0; for (let i = 0; i < 12; i++) u += rnd(); return u - 6; };
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) { const [y, mo, d] = day.split("-").map(Number); for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; } throw new Error("tz"); }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const dayBars = (day, f) => { const out = []; for (let m = 570; m < 960; m += 15) out.push({ t: iso(day, m), o: f(m), c: f(m + 15), v: 1000 }); return out; };

try {
  // =============== what is fixed before the run ===============
  const P = FB.PASS.T22, src = H.read("flowBacktest.js"), CFG = FF.CFG;
  H.ok(FB.TRIALS_TO_DATE === 47 && /1 in v2\.2 \(T22\)/.test(src) && CFG.K === 2 && CFG.HOLD === 60 && CFG.COST_BP === 1 && CFG.MIN_DAYS === 2000 && CFG.HOLDOUT.length === 16 && new Set(CFG.HOLDOUT).size === 16,
    "T22 is the 47th trial: 2x, 60 minutes, 1 bp a side, sixteen stocks");
  H.ok(!CFG.HOLDOUT.some(k => FC.ALL().includes(k) || FB.T17_TICKERS.includes(k) || k === "QQQM" || k === "SPY") && CFG.HOLDOUT.join() === "BAC,WFC,GS,JNJ,UNH,PFE,PG,KO,WMT,HD,CVX,CAT,BA,CSCO,INTC,DIS" && CFG.HOLDOUT.every(k => P.includes(k)),
    "the holdout shares no symbol with T19's eighteen or T17's eight, and the pass line names all sixteen");
  H.ok(/Written 12\/28, before any bar of the sixteen was downloaded\. Tier B/.test(P) && /THOSE EIGHTEEN SYMBOLS ARE EXCLUDED HERE: a rule fitted to a table and graded on the same bars would pass by construction/.test(P)
    && /at the FIRST check of the day at which a stock's move is at least 2\.0 times that average, take the OTHER side \(short after a rise, long after a fall\)/.test(P) && /leave 60 minutes later at a bar close; one trade per stock per day; 1 bp per side/.test(P)
    && /alpha against SPY buy-and-hold t >= 3\.0; alpha > 0 in both halves \(2016-20, 2021-on\); alpha t >= 2\.0 at twice the cost \(4 bp a round trip\); alpha > 0 with every entry and exit one 15-minute bar late/.test(P)
    && /no second multiple, holding time or symbol list will be run to rescue it/.test(P) && /a CANDIDATE for the agent sleeve, to be shadowed on its own tape before anything is switched on/.test(P)
    && /My expectation, stated before the run: .* the likeliest result is a fail on the twice-cost line or the one-bar-late line/.test(P) && /its cost measured on 12\/28 from its own fills is 2\.6 bp a round trip, so that argument was wrong/.test(P),
    "the pass line: the origin and why the eighteen are excluded, the rule, the four checks, what a pass and a fail mean, why now, and my expectation");

  // =============== the row builder at 2x ===============
  // 14 sessions that are 0.40% from the open at 10:00 and stay there; then a day up 1.0% by 10:00 (2.5x) that gives back 0.3% by 11:00;
  // then one up 0.6% by 10:00 (1.5x) and 1.0% by 11:30 (2.5x at its FIRST 2x check) that keeps going.
  { const D = weekdays("2026-03-02", 18), path = (o, a, steps = {}) => (m) => { let l = m <= 570 ? 0 : m >= 600 ? a : a * (m - 570) / 30; for (const k of Object.keys(steps).map(Number).sort((x, y) => x - y)) if (m >= k) l = steps[k]; return o * (1 + l); };
    let bars = []; for (let i = 0; i < 14; i++) bars = bars.concat(dayBars(D[i], path(100, i % 2 ? 0.004 : -0.004)));
    bars = bars.concat(dayBars(D[14], path(100, 0.010, { 660: 0.007 }))).concat(dayBars(D[15], path(100, 0.006, { 690: 0.010, 750: 0.012 }))).concat(dayBars(D[16], path(100, -0.012, { 660: -0.009 }))).concat(dayBars(D[17], path(100, 0.007)));
    const R2 = FF.rowsOf(bars), R1 = FC.rowsOf(bars), r = (R, d) => R.rows.find(x => x.date === d);
    H.ok(r(R2, D[14]).n === 1 && r(R2, D[14]).T === 600 && r(R2, D[14]).dir === 1 && r(R2, D[14]).mult >= 2.4 && near(r(R2, D[14]).ret * 1e4, -29.7, 0.3), "up 2.5x at 10:00, back 0.3% by 11:00: the day's trade is at 10:00 and following it lost 29.7 bp (the fade made it)", JSON.stringify(r(R2, D[14])));
    H.ok(r(R2, D[15]).n === 1 && r(R2, D[15]).T === 690 && r(R2, D[15]).ret > 0 && r(R1, D[15]).T === 600, "a stock at 1.5x at 10:00 and 2x only at 11:30: T22 trades at 11:30 (its FIRST 2x check), where T19's rule traded at 10:00");
    H.ok(r(R2, D[16]).dir === -1 && r(R2, D[16]).ret < 0 && r(R2, D[17]).n === 0 && r(R1, D[17]).n === 1, "a fall of 3x that comes back is a trade too (the fade is long); a day that never reaches 2x has no trade"); }

  // =============== the grader ===============
  const DAYS = weekdays("2016-01-04", 2860).filter(d => d <= "2026-12-24"), LAST = DAYS[DAYS.length - 1];
  const spy = {}, bil = {}; { let a = 200, b = 90; for (const d of DAYS) { a *= 1 + 0.0004 + gauss() * 0.01; b *= 1.00008; spy[d] = a; bil[d] = b; } }
  const daily = { SPY: spy, BIL: bil };
  // cont = the continuation in the direction of the move (negative = it came back); 30% of stock-days reach 2x
  const mk = (cont, sd = 0.006, lateLoss = 0.00003) => { const rows = DAYS.slice(1).map(d => { const n = rnd() < 0.3 ? 1 : 0, ret = n ? cont + gauss() * sd : 0; return { date: d, n, T: n ? 600 + 30 * Math.floor(rnd() * 10) : null, dir: n ? (rnd() < 0.5 ? 1 : -1) : 0, mult: n ? 2 + rnd() * 2 : null, ret, late: n ? ret + lateLoss : 0, b: [] }; });
    return { days: rows.length, from: rows[0].date, to: LAST, gaps: [], halfDays: 23, rows }; };
  const book = (cont, sd, ll) => Object.fromEntries(FF.CFG.HOLDOUT.map(k => [k, mk(cont, sd, ll)]));
  const good = FF.t22(book(-0.0010), daily, { asOf: LAST });
  H.ok(good.grade === "PASS" && good.pass && good.score.tier === "B" && good.score.full.t >= 3 && good.score.checks.halves && good.score.checks.cost2 === true && good.score.checks.late === true && good.trials === 1 && good.trialsToDate === 47 && good.rev === FC.CFG.REV
    && near(good.perTrade.all.mean, 10, 1.2) && near(good.tradesPerDay, 16 * 0.3, 0.2) && /PASS/.test(FF.verdict(good)), "the move comes back 10 bp: the FADE earns it, and the portfolio of sixteen passes all four checks", JSON.stringify([good.grade, good.score.full.t, good.perTrade.all.mean]));
  H.ok(near(good.perDay.mean, good.gross.mean - 2 * good.tradesPerDay / 16, 0.02) && Object.keys(good.each).length === 16 && good.each.BAC.trades > 500 && good.each.BAC.halfDays === 23 && good.perTrade.afterUp.n + good.perTrade.afterDown.n === good.perTrade.all.n && good.perTrade.x2to3.n + good.perTrade.x3up.n === good.perTrade.all.n,
    "net is gross less 2 bp a trade, spread over sixteen; shorts and longs, and the two bands of how far it had gone, add up to all trades");
  const thin = FF.t22(book(-0.00032, 0.006), daily, { asOf: LAST });
  H.ok(thin.grade === "fail" && thin.gross.mean > 0 && thin.score.checks.cost2 === false && /fail/.test(FF.verdict(thin)), "it comes back 3 bp: real before costs, and a fail (the twice-cost line)", JSON.stringify([thin.gross.t, thin.score.full.t, thin.score.checks]));
  const lateFail = FF.t22(book(-0.0010, 0.006, 0.0012), daily, { asOf: LAST });
  H.ok(lateFail.grade === "fail" && lateFail.score.full.t >= 3 && lateFail.score.checks.late === false, "a reversal that is over within one bar: passes on time, fails one bar late, so the grade is a fail", JSON.stringify(lateFail.score.checks));
  const cont = FF.t22(book(0.0008), daily, { asOf: LAST });
  H.ok(cont.grade === "fail" && cont.gross.mean < 0 && /did not clearly come back/.test(FF.verdict(cont)), "on the new stocks the move goes on: the fade loses and the reading says so");
  const short = book(-0.001); short.GS = Object.assign({}, short.GS, { days: 1500 }); const stale = book(-0.001); stale.DIS = Object.assign({}, stale.DIS, { to: DAYS[DAYS.length - 30] }); const miss = book(-0.001); delete miss.KO;
  H.ok(FF.t22(short, daily, { asOf: LAST }).grade === "INCOMPLETE" && FF.t22(stale, daily, { asOf: LAST }).grade === "INCOMPLETE" && FF.t22(miss, daily, { asOf: LAST }).grade === "INCOMPLETE" && /no data for KO/.test(FF.t22(miss, daily, { asOf: LAST }).note) && FF.t22(book(-0.001), { SPY: {}, BIL: {} }, { asOf: LAST }).grade === "INCOMPLETE",
    "INCOMPLETE if any of the sixteen is missing, has under 2,000 days or stale data, or the benchmark is missing: never graded on part of the list");
  const rep = FF.t22Report(good, { "Alpaca 15-minute bars (split-adjusted)": "16 symbols, 1150000 bars" });
  H.ok(/^APEX FLOW HARNESS v2\.2 — T22: fade a move that is already 2x/.test(rep) && /47 trials behind the harness to date/.test(rep) && /the holdout: none of them was in T19/.test(rep) && /PRE-REGISTERED PASS LINE \(written 12\/28, before any bar of the sixteen was downloaded\)/.test(rep)
    && rep.includes(FB.PASS.T22) && /BAC {3}\+\d/.test(rep) && /23 half days left out/.test(rep) && /A pass makes the fade a CANDIDATE for the agent, shadowed first; it does not switch anything on/.test(rep),
    "the report: the grade, the standard's lines, each symbol, the whole pass line and the limits");
  const facts = FF.agentFacts(good);
  H.ok(facts.grade === "PASS" && facts.before_costs.per_trade_bp > 8 && /not yet a rule here/.test(facts.read_it_as) && FF.agentFacts(FF.t22(miss, daily, { asOf: LAST })) === null && /a failed test/.test(FF.agentFacts(thin).read_it_as), "the compact copy for the agent says what a pass is and is not; an incomplete run gives none");

  // =============== the route and the dashboard ===============
  const sv = H.read("server.js"), page = H.read("public/index.html");
  H.ok(/onlyT22 = String\(req\.query\.tests \|\| ""\)\.toUpperCase\(\) === "T22"/.test(sv) && /onlyT21 \? "T21" : onlyT22 \? "T22" : null/.test(sv) && /const runT22 = \(\) => \{ const FF = require\("\.\/flowFade"\); return runExt\(FF\.CFG\.HOLDOUT, \(b\) => FF\.rowsOf\(b\)/.test(sv)
    && /bigTest === "T22" \? runT22\(\) : runT19\(\)/.test(sv) && /T22: "\.\/flowFade"/.test(sv), "the harness route knows T22: its own job on the sixteen, and the same stored-result rule as T19 to T21");
  H.ok(/id="fbt-run-t22" onclick="runBigTest\('T22'\)"/.test(page) && /clearBigTest\('T22'\)/.test(page) && /T22: \{ btn: 'fbt-run-t22', label: '▶ RUN T22 — FADE A 2x MOVE\? \(after the close, 20–75 min\)', verdict: _t22Verdict \}/.test(page) && /function _t22Verdict\(res\)/.test(page),
    "the FLOW HARNESS tab has RUN T22, its result card and its place in the clear row");
} catch (e) { H.ok(false, "flowfade.test crashed: " + (e && e.stack || e)); }
H.done();
