// Flow harness v1.8 (12/1): T18 — trend following on individual stocks (buy at an all-time high, trail a stop 10 ATRs
// under it) on point-in-time S&P 500 members. Hand-built price paths with KNOWN trades, the membership file checked
// against itself, the survivorship guard, and the background job behind /api/flow-backtest?tests=T18 with Alpaca and
// Redis mocked.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), FT = require(H.R("flowTrend.js")), C = require(H.R("constants.js"));

let seed = 1818; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
// closes -> bars: opens at the prior close, high / low half a point outside the body (so a flat day has a true range of 1)
const barsOf = (dates, closes, vol = 1e6) => closes.map((c, i) => { const o = i ? closes[i - 1] : c; return { date: dates[i], o, h: Math.max(o, c) + 0.5, l: Math.min(o, c) - 0.5, c, v: vol }; });

(async () => {
  try {
    const CFG = FT.CFG, M = FT.MEMBERS;
    // ───────── the pass line and the membership file ─────────
    const P = FB.PASS.T18, src = H.read("flowBacktest.js");
    H.ok(/written 12\/1 \(night\), BEFORE any stock's daily bars were downloaded for it/.test(src) && /alpha against SPY buy-and-hold t >= 3\.0/.test(P) && /at least 252 sessions/.test(P) && /1 − 10 × 42-day ATR ÷ close/.test(P) && /never lowered/.test(P)
      && /\(30% ÷ its 42-day annualised volatility\) ÷ max\(200, stocks held\)/.test(P) && /above 100% of equity/.test(P) && /5 bp per side/.test(P) && /10 bp per side/.test(P) && /2017-01-03/.test(P) && /fewer than 90% of the tickers/.test(P) && /a fail is the likelier outcome/.test(P),
      "T18 pass line: the rule, the size, the costs, the v1.6 standard, the survivorship guard and the expectation, written before any download");
    H.ok(CFG.MIN_HISTORY === 252 && CFG.STOP_ATR === 10 && CFG.ATR_DAYS === 42 && CFG.VOL_DAYS === 42 && CFG.ADV_DAYS === 42 && CFG.VOL_TARGET === 0.30 && CFG.MIN_HOLDINGS === 200 && CFG.MAX_EXPOSURE === 1 && CFG.COST_BP === 5 && CFG.MIN_PRICE === 10 && CFG.MIN_ADV === 1e6 && CFG.START === "2017-01-03" && CFG.MIN_COVERAGE === 0.9 && FB.TRIALS_TO_DATE === 46,
      "the numbers in the code match the line; 46 trials to date (45 when this test was written)");
    const T = M.tickers, syms = Object.keys(T);
    const okIv = syms.every(s => T[s].length >= 1 && T[s].every(([a, b], i) => /^\d{4}-\d\d-\d\d$/.test(a) && (b === null ? i === T[s].length - 1 : b >= a) && (!i || a > T[s][i - 1][1])));
    H.ok(syms.length === 745 && okIv && M.through === "2026-08-18" && M.from === "2016-01-04" && /fja05680\/sp500/.test(M.source) && M.frozen === "2026-12-01", "membership file: 745 tickers since 2016, well-formed spells, lists to 2026-08-18, source and freeze date recorded");
    const on = (d) => syms.filter(s => T[s].some(([a, b]) => d >= a && (b === null || d <= b))).length;
    H.ok([on("2016-01-04"), on("2018-06-29"), on("2020-03-23"), on("2023-01-03"), on("2026-08-18")].every(k => k >= 495 && k <= 510), "about 500 members on any day", [on("2016-01-04"), on("2020-03-23"), on("2026-08-18")].join(" / "));
    H.ok(T.FB[0][1] === "2022-06-08" && T.META[0][0] === "2022-06-09" && T.MON[0][1] === "2018-06-06" && T.TSLA[0][0] === "2020-12-21" && T.SIVB[0][1] === "2023-03-14" && T.AAPL[0][1] === null && syms.filter(s => T[s][T[s].length - 1][1] !== null).length === 242,
      "spot checks: FB → META in June 2022, Monsanto leaves June 2018, Tesla joins December 2020, SVB leaves March 2023; 242 tickers have left");

    // ───────── builder: signal inputs on a hand-built path ─────────
    const D = weekdays("2016-01-04", 700), n = D.length;
    // A: 105 on day 0, then 100 flat to day 299, then +1 a day to 160 (day 360), then -3 a day
    const pathA = D.map((_, i) => (i === 0 ? 105 : i < 300 ? 100 : i <= 360 ? 100 + (i - 300) : Math.max(20, 160 - 3 * (i - 360))));
    const mem1 = { source: "test", through: D[n - 1], tickers: { AAA: [[D[0], null]] } };
    const b1 = FT.builder(D, mem1); b1.add("AAA", barsOf(D, pathA)); const e1 = b1.finish(), A = e1.ents[0];
    const firstHigh = D.findIndex((_, i) => i > 0 && pathA[i] >= 105);          // day 305: the first close at or above the old high
    H.ok(A.elig.slice(0, firstHigh).every(x => x === 0) && A.elig[firstHigh] === 1 && firstHigh === 305 && A.elig[360] === 1 && A.elig[361] === 0, "eligible only on a close at or above the highest close so far (not on the flat stretch under the old high, not on the way down)");
    // on day 305: ATH 105; the last 42 true ranges are 37 flat days (1.0) and 5 rising days (2.0)
    const atr305 = (37 * 1 + 5 * 2) / 42;
    H.ok(near(A.stopCand[305], 105 * (1 - 10 * atr305 / 105), 1e-3) && near(A.stopCand[200], 105 * (1 - 10 * 1 / 100), 1e-3) && isNaN(A.stopCand[30]), "stop level = high x (1 - 10 x 42-day ATR / close); none before 42 days of history", `${A.stopCand[305].toFixed(3)}`);
    H.ok(near(A.adv[305], (37 * 100 + 101 + 102 + 103 + 104 + 105) / 42 * 1e6, 1e3) && A.vol[305] > 0 && A.lastBar === n - 1, "42-day average dollar volume and volatility are kept beside it");
    // membership, history, price and liquidity each gate the signal
    const gate = (mem, bars) => { const b = FT.builder(D, mem); b.add("AAA", bars); return b.finish().ents[0]; };
    H.ok(gate({ ...mem1, tickers: { AAA: [[D[320], D[340]]] } }, barsOf(D, pathA)).elig.reduce((s, x, i) => s + (x && (i < 320 || i > 340) ? 1 : 0), 0) === 0 && gate({ ...mem1, tickers: { AAA: [[D[320], D[340]]] } }, barsOf(D, pathA)).elig[330] === 1, "no signal on a day the stock is not in the index");
    H.ok(gate(mem1, barsOf(D.slice(100), pathA.slice(100)).map((b, i) => ({ ...b, date: D[100 + i] }))).elig[305] === 0 && gate(mem1, barsOf(D.slice(60), pathA.slice(60))).elig[305] === 0, "no signal before the stock has 252 sessions of its own history");
    H.ok(gate(mem1, barsOf(D, pathA.map(x => x / 20))).elig[305] === 0 && gate(mem1, barsOf(D, pathA, 5000)).elig[305] === 0 && gate(mem1, barsOf(D, pathA, 1e6)).elig[305] === 1, "no signal under $10 or under $1 million a day of trading");

    // ───────── builder: data rules ─────────
    const pathB = D.map((_, i) => 50 + i * 0.05), reused = pathB.map((x, i) => (i >= 400 ? x * 6 : x));
    // as in the real list, a spell ends the calendar day before the next list's date
    const dayBefore = (d) => new Date(Date.parse(d + "T12:00:00Z") - 864e5).toISOString().slice(0, 10);
    const mem2 = { source: "test", through: D[n - 1], tickers: { AAA: [[D[0], null]], BBB: [[D[0], dayBefore(D[450])]], CCC: [[D[450], null]], GONE: [[D[0], D[200]]], RE: [[D[0], null]] } };
    const b2 = FT.builder(D, mem2);
    b2.add("AAA", barsOf(D, pathA)); b2.add("BBB", barsOf(D, pathB).slice(0, 500)); b2.add("CCC", barsOf(D, pathB)); b2.add("RE", barsOf(D, reused)); b2.add("AAA", barsOf(D, pathB));
    const e2 = b2.finish(), names = e2.ents.map(e => e.sym).sort().join();
    const merged = e2.ents.find(e => e.sym === "CCC");
    H.ok(names === "AAA,CCC,RE" && e2.census.merged.join() === "BBB→CCC" && merged.member[100] === 1 && merged.member[600] === 1 && e2.census.entities === 3, "a renamed ticker (one leaves, another joins the next day, same prices) becomes ONE company with both spells", e2.census.merged.join());
    H.ok(e2.census.missing.join() === "GONE" && e2.census.requested === 5 && e2.census.withData === 4 && e2.census.breaks.length === 1 && /^RE /.test(e2.census.breaks[0]) && e2.ents.find(e => e.sym === "RE").lastBar === 399 && e2.census.endedInSample === 1,
      "a ticker with no prices is listed; a one-day move above +300% ends that ticker's history there (a reused symbol); a second add of the same ticker is ignored");

    // ───────── the book: one stock, by hand ─────────
    const rf0 = D.map(() => 0), sim = FT.simulate(e1.ents, D, rf0, {}), tr = sim.trades;
    const exitSig = D.findIndex((_, i) => i > 360 && pathA[i] < 160 * (1 - 10 * A.stopCand.length * 0) && pathA[i] < Math.max(...Array.from(A.stopCand.slice(305, i + 1)).filter(isFinite)));
    const c = CFG.COST_BP / 1e4, inO = pathA[305], outO = pathA[exitSig];           // opens = the prior close
    H.ok(tr.length === 1 && tr[0].sym === "AAA" && tr[0].in === D[306] && tr[0].out === D[exitSig + 1] && tr[0].why === "stop" && near(tr[0].ret, outO * (1 - c) / (inO * (1 + c)) - 1, 1e-9),
      "one trade: bought at the open after the first close at a new high, sold at the open after the first close under the trailing stop, 5 bp a side", `${tr[0] && tr[0].in} → ${tr[0] && tr[0].out}, ${(tr[0].ret * 100).toFixed(1)}%`);
    const stopAtPeak = Math.max(...Array.from(A.stopCand.slice(305, 361)).filter(isFinite));
    H.ok(pathA[exitSig] < stopAtPeak && pathA[exitSig - 1] >= stopAtPeak && stopAtPeak > A.stopCand[305] && tr[0].ret > 0.2, "the stop rose with the price and never came down: the exit keeps most of a 105 → 160 move", `stop ${stopAtPeak.toFixed(1)}, sold near ${outO}`);
    const w0 = (0.30 / A.vol[305]) / 200, r306 = sim.rows.find(r => r.date === D[306]);
    H.ok(near(r306.exposure, w0 * (pathA[306] / pathA[305]), 2e-4) && r306.held === 1 && sim.rows[0].date >= "2017-01-03" && sim.rows.find(r => r.date === D[305]).held === 0, "size at entry = (30% / the stock's volatility) / 200 of equity; nothing before 2017-01-03 or before the signal", `weight ${(w0 * 100).toFixed(2)}%`);
    const late = FT.simulate(e1.ents, D, rf0, { lag: 1 }).trades[0], dbl = FT.simulate(e1.ents, D, rf0, { costBp: 10 }).trades[0];
    H.ok(late.in === D[307] && late.out === D[exitSig + 2] && near(dbl.ret, outO * (1 - 2 * c) / (inO * (1 + 2 * c)) - 1, 1e-9) && dbl.ret < tr[0].ret, "one session late: both orders move a day; twice the cost: 10 bp a side");
    // cash earns T-bills while it waits
    const rfx = D.map(() => 0.0001), idle = FT.simulate(e1.ents, D, rfx, {}).rows.filter(r => r.held === 0 && r.date < D[300]);
    H.ok(idle.length > 20 && idle.every(r => near(r.r, 0.0001, 1e-12)), "uninvested cash earns the T-bill return");

    // ───────── the book: a company that disappears, the 100% cap, no look-ahead ─────────
    const pathC = D.map((_, i) => (i === 0 ? 105 : i < 300 ? 100 : 100 + (i - 300))), barsC = barsOf(D, pathC).slice(0, 341);     // acquired: history ends on day 340 at 140
    const bC = FT.builder(D, { source: "t", through: D[n - 1], tickers: { CCC: [[D[0], D[340]]] } }); bC.add("CCC", barsC);
    const sC = FT.simulate(bC.finish().ents, D, rf0, {}).trades;
    H.ok(sC.length === 1 && sC[0].why === "history ended" && sC[0].out === D[341] && near(sC[0].ret, 140 * (1 - c) / (105 * (1 + c)) - 1, 1e-9), "a stock whose price history ends while held is sold at its last price (an acquisition), the next day");
    const many = {}, manyBars = {}; for (let k = 0; k < 12; k++) { const s = "S" + String(k).padStart(2, "0"); many[s] = [[D[0], null]]; manyBars[s] = barsOf(D, pathC, (k + 1) * 1e6); }     // the same path, so all twelve signal on the same close; only their liquidity differs
    const save = { MIN: CFG.MIN_HOLDINGS, VT: CFG.VOL_TARGET }; CFG.MIN_HOLDINGS = 2; CFG.VOL_TARGET = 0.02;        // big positions, so the cap binds
    const bM = FT.builder(D, { source: "t", through: D[n - 1], tickers: many }); for (const s of Object.keys(many)) bM.add(s, manyBars[s]);
    const eM = bM.finish().ents, sM = FT.simulate(eM, D, rf0, {});
    CFG.MIN_HOLDINGS = save.MIN; CFG.VOL_TARGET = save.VT;
    const firstDay = sM.rows.find(r => r.held > 0), firstBuys = sM.open.filter(o => o.since === firstDay.date).map(o => o.sym).sort();
    const want = Object.keys(many).sort().slice(12 - firstDay.held);                    // the most liquid ones: S11 down
    H.ok(firstDay.held < 12 && firstDay.held >= 3 && firstDay.date === D[306] && firstDay.exposure <= 1.02 && sM.rows.every(r => r.exposure < 1.25) && firstBuys.join() === want.join() && firstBuys.includes("S11") && !firstBuys.includes("S00"),
      "no entry takes the book above 100% of equity; when several compete on one morning the most liquid are bought first", `${firstDay.held} of 12 bought on the first day: ${firstBuys.join(" ")}; invested ${(firstDay.exposure * 100).toFixed(0)}%`);
    const bars3 = { X: barsOf(D, D.map((_, i) => 100 * Math.exp(0.0012 * i + 0.05 * Math.sin(i / 23)))), Y: barsOf(D, D.map((_, i) => 80 * Math.exp(0.0009 * i + 0.08 * Math.sin(i / 31)))) };
    const mem3 = { source: "t", through: D[n - 1], tickers: { X: [[D[0], null]], Y: [[D[0], null]] } };
    const runTo = (cut) => { const b = FT.builder(D, mem3); for (const s of ["X", "Y"]) b.add(s, bars3[s].map((x, i) => (i > cut ? { ...x, o: x.o * 0.5, h: x.h * 0.5, l: x.l * 0.5, c: x.c * 0.5 } : x))); return FT.simulate(b.finish().ents, D, rf0, {}).rows; };
    const full = runTo(1e9), changed = runTo(500);
    H.ok(full.length === changed.length && full.filter(r => r.date <= D[500]).every((r, i) => r.r === changed[i].r && r.held === changed[i].held) && full.some((r, i) => r.r !== changed[i].r), "no look-ahead: results through day 500 are unchanged when every later price changes");

    // ───────── t18 on the real membership list, synthetic prices ─────────
    const ALL = weekdays("2016-01-04", 2850).filter(d => d <= "2026-12-01"), LAST = ALL[ALL.length - 1];
    const spy = {}, bil = {}, mk = ALL.map(() => 0.0004 + gauss() * 0.01); { let a = 200, b = 90; ALL.forEach((d, i) => { a *= 1 + mk[i]; b *= 1.00008; spy[d] = a; bil[d] = b; }); }
    const daily = { SPY: spy, BIL: bil };
    // trending: each stock spends long stretches drifting up or down on its own; random: no persistence
    const universe = (trend) => { const out = {}; for (const s of syms) { const end = T[s][T[s].length - 1][1]; let p = 20 + rnd() * 200, mu = 0; const bars = [];
      for (let i = 0; i < ALL.length; i++) { if (end && ALL[i] > end) break; if (trend && i % 250 === 0) mu = rnd() < 0.5 ? 0.0016 : -0.0012; const o = p * (1 + gauss() * 0.003); p = o * (1 + mu + 0.9 * mk[i] + gauss() * 0.013); bars.push({ date: ALL[i], o, h: Math.max(o, p) * 1.004, l: Math.min(o, p) * 0.996, c: p, v: 2e6 }); }
      out[s] = bars; } return out; };
    const UT = universe(true), rT = FT.t18(UT, daily, { asOf: LAST }), rN = FT.t18(universe(false), daily, { asOf: LAST });
    H.ok(rT.grade === "PASS" && rT.score.tier === "B" && rT.score.full.t >= 3 && rT.score.checks.cost2 === true && rT.score.checks.late === true && rT.coverage === 1 && rT.census.endedInSample === 242 && rT.trades.historyEnded > 0 && rT.avgExposure <= 1.05 && rT.from === "2017-01-03",
      "stocks that really trend -> PASS on alpha against SPY; the 242 departed tickers are in the test and some positions end with them", `alpha t ${rT.score.full.t.toFixed(2)}, ${rT.trades.n} trades, invested ${(rT.avgExposure * 100).toFixed(0)}%`);
    H.ok(rN.grade === "fail" && rN.score.full.t < 3 && rN.score.full.beta > 0.3, "stocks with no persistence -> fail: market exposure is not alpha", `alpha t ${rN.score.full.t.toFixed(2)}, beta ${rN.score.full.beta.toFixed(2)}`);
    H.ok(rT.trades.winRate > 0 && rT.trades.winRate < 1 && rT.trades.avgWin > 0 && rT.trades.avgLoss < 0 && rT.trades.topShare > 0 && Object.keys(rT.byYear).join() === "2017,2018,2019,2020,2021,2022,2023,2024,2025,2026" && rT.open.top.length === 10 && rT.rows === undefined && rT.trades.list === undefined,
      "reported: win rate, average winner and loser, how much the best 7% of trades carry, each year beside SPY, the largest holdings — and no bulky arrays in the result");
    // the survivorship guard: without the departed tickers there is NO result
    const survivors = Object.fromEntries(Object.entries(UT).filter(([s]) => T[s][T[s].length - 1][1] === null)), rS = FT.t18(survivors, daily, { asOf: LAST });
    H.ok(rS.grade === "INCOMPLETE" && rS.score === undefined && rS.stats === undefined && /covers 503 of 745 member tickers \(68%; the line needs 90%\) — no result is computed/.test(rS.note) && rS.census.missing.length === 242,
      "survivors only (prices for current members, none for the 242 that left) -> INCOMPLETE and nothing about performance is computed", rS.note);
    H.ok(FT.t18(UT, daily, { asOf: "2027-03-01" }).grade === "INCOMPLETE" && /BIL/.test(FT.t18(UT, { SPY: spy }, { asOf: LAST }).note), "stale data or a missing benchmark -> INCOMPLETE");
    const rep = FT.t18Report(rT, {}), repS = FT.t18Report(rS, {});
    H.ok(/APEX FLOW HARNESS v1\.8 — T18/.test(rep) && /^PASS {3}\(2017-01-03/m.test(rep) && /Data check: 745 tickers/.test(rep) && /242 have a price history that stops before the end/.test(rep) && /halves: 2017-20/.test(rep) && /SPY buy-and-hold +CAGR/.test(rep) && /by year \(rule \/ SPY\)/.test(rep)
      && /the paper's own Russell 3000 version before costs/.test(rep) && /T18: Trend following on individual stocks/.test(rep) && /Limits:/.test(rep) && /^INCOMPLETE — price history covers 503 of 745/m.test(repS) && !/CAGR/.test(repS.split("PRE-REGISTERED")[0]) && /no prices at all: /.test(repS),
      "report: data check first, then grade, the standard's lines, the rule beside SPY, the pass line and limits; an INCOMPLETE report shows no performance figures");

    // ───────── the background job behind ?tests=T18, with the result kept in Redis ─────────
    let hour = 17; const asked = [], redis = {}; let redisSets = 0;
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const nodeFetch = async (url, opt = {}) => {
      url = String(url);
      if (url.startsWith("http://redis.test")) {
        if (url.endsWith("/pipeline")) { const [[, k, v]] = JSON.parse(opt.body); redis[k] = v; redisSets++; return resp(200, [{ result: "OK" }]); }
        const k = decodeURIComponent(url.split("/get/")[1] || ""); return resp(200, { result: redis[k] || null });
      }
      const m = url.match(/\/stocks\/([A-Z.%0-9]+)\/bars\?/); if (!m) return resp(404, "");
      const sym = decodeURIComponent(m[1]), asof = (url.match(/[?&]asof=([\d-]+)/) || [])[1] || null;
      if (!/timeframe=1Day/.test(url) || !/adjustment=all/.test(url)) return resp(400, "");
      if (sym === "SPY" || sym === "BIL") { const ser = sym === "SPY" ? spy : bil; return resp(200, { bars: ALL.map(d => ({ t: d + "T05:00:00Z", o: ser[d], c: ser[d] })), next_page_token: null }); }
      asked.push([sym, asof]);
      if (sym === "MON" && asof) return resp(200, { bars: [], next_page_token: null });                 // the dated request finds nothing: asked again without the date
      return UT[sym] ? resp(200, { bars: UT[sym].map(b => ({ t: b.date + "T05:00:00Z", o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })), next_page_token: null }) : resp(404, "");
    };
    const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./constants" ? { ...C, REDIS_URL: "http://redis.test", REDIS_TOKEN: "t" } : mm === "./dayContext" ? { etDateStr: () => LAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 1, hour, 0));
    const call = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, o); });
    const waitDone = async () => { for (let i = 0; i < 2000; i++) { const j = (await call({ tests: "T18", format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
    delete global.__apexJobs;
    const idleJ = await call({ tests: "T18", format: "json" });
    hour = 11; const busy = await call({ tests: "T18", start: "1", pace: "0", format: "json" }); hour = 17;
    H.ok(idleJ.json.state === "idle" && idleJ.json.test === "T18" && asked.length === 0 && busy.status === 409, "T18: asking never starts it; a start during market hours is refused");
    const st = await call({ tests: "T18", start: "1", pace: "0", format: "json" }), done = await waitDone();
    const byS = Object.fromEntries(asked.filter(([s, a]) => a !== null || !asked.some(([s2, a2]) => s2 === s && a2 !== null)).map(x => x));
    H.ok(st.json.state === "running" && done.state === "done" && new Set(asked.map(x => x[0])).size === 745 && asked.length === 746, "the job asks for each of the 745 tickers once (plus one retry)", `${asked.length} requests`);
    H.ok(byS.FB === "2016-01-04" && byS.SIVB === "2018-03-19" && asked.some(([s, a]) => s === "AAPL" && a === null) && !asked.some(([s, a]) => s === "AAPL" && a) && asked.filter(([s]) => s === "MON").map(x => x[1]).join() === "2016-01-04," && asked.some(([s]) => s === "BRK.B"),
      "a ticker that has left the index is asked for as of a day it was a member; a current member is not; an empty dated answer is asked again without the date");
    H.ok(done.result.grade === rT.grade && near(done.result.score.full.t, rT.score.full.t, 1e-9) && done.result.trades.n === rT.trades.n && done.result.coverage === 1 && /745 of 745 tickers, \d+ bars; 241 read as of a past date, 1 asked again without it, 0 failed/.test(done.sources["Alpaca daily (adjusted for splits and dividends)"])
      && /prices: 745 of 745 tickers/.test(done.progress[0]) && done.progress[1] === "computed" && logs.some(l => /\[FLOW-HARNESS\] T18 ran in \d+s — PASS \(alpha t /.test(l)), "the job's result is the direct run's result; sources, progress and one log line are recorded", done.progress.join(" | "));
    // a restart: the finished result comes back from Redis, nothing is downloaded again
    H.ok(redisSets === 1 && redis["apex:harness:T18"] && JSON.parse(redis["apex:harness:T18"]).report === done.report, "the finished result is written to Redis once (30-day key apex:harness:T18)");
    delete global.__apexJobs; const before = asked.length;
    const back = await call({ tests: "T18", format: "json" }), backTxt = await call({ tests: "T18" });
    H.ok(back.json.state === "done" && back.json.restored === true && back.json.report === done.report && back.json.result.grade === done.result.grade && asked.length === before && /APEX FLOW HARNESS v1\.8/.test(backTxt.body), "after a restart the result is still there (restored from Redis); no download");
    // T17 shares the frame: its key is separate
    const t17 = await call({ tests: "T17", format: "json" });
    H.ok(t17.json.state === "idle" && t17.json.test === "T17" && !redis["apex:harness:T17"], "T17 and T18 are separate jobs with separate saved results");

    // ───────── dashboard ─────────
    const html = H.read("public/index.html");
    H.ok(/id="fbt-run-t18" onclick="runBigTest\('T18'\)"/.test(html) && /T18: \{ btn: 'fbt-run-t18'/.test(html) && /function _t18Verdict\(res\)/.test(html) && /_fbtLast = \{ report: j\.report, result: j\.result \};[^\n]*\n\s*dl\.disabled = false/.test(html) && /try \{ card = cfg\.verdict\(j\.result\); \} catch/.test(html),
      "dashboard: a T18 button on the shared job code; the report is made downloadable BEFORE the table is drawn, and a drawing error cannot hide it");
  } catch (e) { H.ok(false, "flow trend test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
