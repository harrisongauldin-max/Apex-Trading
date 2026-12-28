// Flow harness v1.9 (12/16): T19 — after a stock has already run from the open, does following it for an hour pay, or
// does it come back? Hand-built 15-minute days with KNOWN answers, synthetic portfolios for each reading of the pass
// line, the copy the agent sleeve is shown, and the background job behind /api/flow-backtest?tests=T19 with Alpaca mocked.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js")), FC = require(H.R("flowChase.js"));
FB.DL.PACE_MS = 0;   // 12/27: the live pace is one request every 0.4 s; the tests that page through hundreds of pages run without it
const CFG = FC.CFG;

let seed = 1919; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
// one session of 15-minute bars from a function: minute -> price at that minute (the bar starting at m opens at f(m), closes at f(m + 15))
const dayBars = (day, f, o = {}) => { const out = []; for (let m = 570; m < (o.until || 960); m += 15) out.push({ t: iso(day, m), o: f(m), h: Math.max(f(m), f(m + 15)), l: Math.min(f(m), f(m + 15)), c: f(m + 15), v: 1000 }); return out; };
// a path that is `open` at 9:30, reaches open x (1 + a) at 10:00 and stays there; then optional steps { minute: level-as-a-fraction-from-the-open }
const path = (open, a, steps = {}) => (m) => { let lvl = m <= 570 ? 0 : m >= 600 ? a : a * (m - 570) / 30; for (const k of Object.keys(steps).map(Number).sort((x, y) => x - y)) if (m >= k) lvl = steps[k]; return open * (1 + lvl); };

(async () => {
  try {
    // ───────── the pass line ─────────
    const src = H.read("flowBacktest.js"), P = FB.PASS.T19;
    H.ok(/Written 12\/16, before any 15-minute bar was downloaded/.test(P) && CFG.STOCKS.every(k => P.includes(k)) && CFG.STOCKS.length === 12 && CFG.FUNDS.join() === "SPY,QQQ,IWM,DIA,TLT,GLD" && /ONE trial: an equal-weight portfolio/.test(P)
      && /alpha against SPY buy-and-hold t >= 3\.0/.test(P) && /twice the cost \(4 bp a round trip\)/.test(P) && /one 15-minute bar late/.test(P) && /REVERSAL .* t <= -3\.0 and below 0 in both halves/.test(P) && /does not make a fade a tradable rule/.test(P)
      && /survivors and past winners/.test(P) && /My expectation, stated before the run/.test(P) && /1 in v1\.9 \(T19\)/.test(src) && FB.TRIALS_TO_DATE === 47,
      "T19 pass line: the twelve stocks, one portfolio, the v1.6 standard, the reversal reading fixed in advance, the survivor tilt and the expectation; 46 trials to date");
    H.ok(CFG.TF === 15 && CFG.CHECKS.join() === "600,630,660,690,720,750,780,810,840,870" && CFG.HOLD === 60 && CFG.NOISE_DAYS === 14 && CFG.K === 1 && CFG.COST_BP === 1 && CFG.MIN_DAYS === 2000 && CFG.MAX_GAP === 0.25 && CFG.REV_T === -3
      && /at least 1\.0 times that average/.test(P) && /previous 14 sessions/.test(P) && /10:00 to 14:30/.test(P) && /leave 60 minutes later/.test(P) && /1 bp per side/.test(P) && /fewer than 2,000 days/.test(P),
      "the numbers in the code match the line");

    // ───────── one symbol's bars -> rows, on days whose answer is known ─────────
    const D = weekdays("2026-03-02", 22);
    let bars = [];
    for (let i = 0; i < 14; i++) bars = bars.concat(dayBars(D[i], path(100, i % 2 ? 0.005 : -0.005)));          // 14 days: +/-0.5% by 10:00, flat after -> the average absolute move is 0.5% at every check
    bars = bars.concat(dayBars(D[14], path(100, 0.002, { 630: 0.006, 690: 0.010, 705: 0.011 })));               // day 15: +0.2% at 10:00 (0.4x), +0.6% at 10:30 (1.2x: extended), +1.0% at 11:30
    bars = bars.concat(dayBars(D[15], path(101, -0.001, { 720: -0.012, 780: -0.006 })));                         // day 16: quiet, then -1.2% at 12:00 (extended), back to -0.6% at 13:00: a reversal
    bars = bars.concat(dayBars(D[16], path(101, 0.02), { until: 780 }));                                         // a half day (it ends at 13:00): not a session
    bars = bars.concat(dayBars(D[17], path(160, 0.02)));                                                         // opens more than 50% above the last close: a data break
    bars = bars.concat(dayBars(D[18], path(160, 0.0)));                                                          // nothing moves: no trade, nothing in the table
    const R1 = FC.rowsOf(bars), r15 = R1.rows.find(r => r.date === D[14]), r16 = R1.rows.find(r => r.date === D[15]);
    H.ok(R1.days === 17 && R1.rows.length === 17 && R1.from === D[0] && R1.to === D[18] && !R1.rows.some(r => r.date === D[16] || r.date === D[17]) && R1.gaps.join() === D[17] && R1.rows.slice(0, 14).every(r => r.n === 0 && r.b.every(c => c[1] === 0)),
      "full sessions only: the half day is skipped, the 50% open is dropped as a data break, and the first 14 days only build the average", JSON.stringify([R1.days, R1.gaps]));
    H.ok(r15.n === 1 && r15.T === 630 && r15.dir === 1 && near(r15.mult, 1.2, 0.011) && near(r15.ret, 1.010 / 1.006 - 1, 1e-9) && near(r15.late, 1.011 / 1.006 - 1, 1e-9),
      "an up move: not extended at 10:00 (0.4x its average), extended at 10:30 (1.2x) -> long at that close, out 60 minutes later; the late copy enters and leaves one bar later", JSON.stringify(r15));
    // day 15's table: 10:00 is 0.4x (bucket 0, next hour +0.2% -> +0.6%), 10:30 and 11:00 are 1.2x (bucket 2), 11:30 on are 2x+ (bucket 4)
    H.ok(r15.b[0][1] === 1 && near(r15.b[0][0], 1.006 / 1.002 - 1, 1e-9) && r15.b[2][1] === 2 && near(r15.b[2][0], (1.010 / 1.006 - 1) + (1.011 / 1.006 - 1), 1e-9) && r15.b[4][1] === 7 && r15.b[1][1] === 0 && r15.b[3][1] === 0,
      "the table counts every check of the day in the bucket of its move, with the next 60 minutes in the direction of that move", JSON.stringify(r15.b));
    H.ok(r16.n === 1 && r16.T === 720 && r16.dir === -1 && near(r16.ret, -(0.994 / 0.988 - 1), 1e-9) && r16.ret < 0 && near(r16.mult, 0.012 / ((0.005 * 13 + 0.011) / 14), 0.011),
      "a down move that comes back: short at the first extended check, a loss; the average it is measured against holds the 14 sessions before it, yesterday (+1.1% by noon) included and today not", JSON.stringify(r16));
    const r19 = R1.rows.find(r => r.date === D[18]);
    H.ok(r19.n === 0 && r19.b.every(c => c[1] === 0) && FC.rowsOf([]).rows.length === 0 && FC.bucketOf(0.49) === 0 && FC.bucketOf(1) === 2 && FC.bucketOf(9) === 4 && FC.bucketName(4) === "2x or more" && FC.bucketName(1) === "0.5x to 1x",
      "a day with no move from the open: no trade and nothing counted; buckets by lower edge");

    // ───────── the portfolio and its three readings ─────────
    const DAYS = weekdays("2016-01-04", 2850).filter(d => d <= "2026-12-16"), LAST = DAYS[DAYS.length - 1];
    const spy = {}, bil = {}; { let a = 200, b = 90; for (const d of DAYS) { a *= 1 + 0.0004 + gauss() * 0.01; b *= 1.00008; spy[d] = a; bil[d] = b; } }
    const daily = { SPY: spy, BIL: bil };
    const mk = (edge, sd = 0.006) => { const rows = DAYS.slice(1).map((d) => { const n = rnd() < 0.7 ? 1 : 0, ret = n ? edge + gauss() * sd : 0, dir = rnd() < 0.5 ? 1 : -1; return { date: d, n, T: n ? 600 + 30 * Math.floor(rnd() * 10) : null, dir: n ? dir : 0, mult: n ? 1.3 : null, ret, late: n ? ret - 0.00003 : 0, b: CFG.BUCKETS.map((_, i) => [(i >= 2 ? edge : 0) + gauss() * 0.001, 1]) }; }); return { days: rows.length, from: rows[0].date, to: rows[rows.length - 1].date, gaps: [], rows }; };
    const book = (edgeS, edgeF = 0) => Object.fromEntries(CFG.STOCKS.map(k => [k, mk(edgeS)]).concat(CFG.FUNDS.map(k => [k, mk(edgeF)])));
    const good = FC.t19(book(0.0012), daily, { asOf: LAST });
    H.ok(good.grade === "PASS" && good.pass && good.score.tier === "B" && good.score.full.t >= 3 && good.score.checks.halves && good.score.checks.cost2 === true && good.score.checks.late === true && good.reversal === false && good.trials === 1 && good.trialsToDate === 47
      && near(good.tradesPerDay, 12 * 0.7, 0.3) && /PASS/.test(FC.verdict(good)), "following pays: the portfolio of twelve passes on all four checks", JSON.stringify([good.grade, good.score.full.t, good.score.checks]));
    H.ok(near(good.perDay.mean, good.gross.mean - 2 * good.tradesPerDay / 12, 0.02) && good.n === DAYS.length - 1 && Object.keys(good.each).length === 18 && good.each.AAPL.trades > 1500 && near(good.perTrade.all.mean, 12, 1.5),
      "net is gross less 2 bp a trade, spread over twelve; every symbol is reported alone", JSON.stringify([good.perDay.mean, good.gross.mean, good.perTrade.all.mean]));
    const bad = FC.t19(book(-0.0012), daily, { asOf: LAST });
    H.ok(bad.grade === "fail" && bad.reversal === true && bad.gross.t <= -3 && bad.grossHalves.h1.mean < 0 && bad.grossHalves.h2.mean < 0 && /LOST over the next hour even before costs/.test(FC.verdict(bad)),
      "an extended stock comes back: the grade is a fail and the reversal reading, fixed in the pass line, is met", JSON.stringify([bad.grade, bad.gross.t]));
    const flat = FC.t19(book(0), daily, { asOf: LAST });
    H.ok(flat.grade === "fail" && flat.reversal === false && Math.abs(flat.gross.t) < 3 && /no evidence either way/.test(FC.verdict(flat)), "nothing there: a fail with no reversal reads as no evidence either way", JSON.stringify([flat.gross.t]));
    const fundsOnly = FC.t19(book(0, 0.003), daily, { asOf: LAST });
    H.ok(fundsOnly.grade === "fail" && fundsOnly.fundPort.alpha.t > 3 && fundsOnly.fundPort.perTrade.mean > 20, "the six funds are reported, never graded: an edge in the funds alone does not pass the test");
    const short = book(0.0012); short.NVDA = Object.assign({}, short.NVDA, { days: 1500 });
    const stale = book(0.0012); stale.JPM = Object.assign({}, stale.JPM, { to: DAYS[DAYS.length - 30] });
    const fundShort = book(0.0012); fundShort.GLD = Object.assign({}, fundShort.GLD, { days: 500 });
    H.ok(FC.t19(short, daily, { asOf: LAST }).grade === "INCOMPLETE" && FC.t19(stale, daily, { asOf: LAST }).grade === "INCOMPLETE" && FC.t19(fundShort, daily, { asOf: LAST }).grade === "PASS" && FC.t19(short, daily, { asOf: LAST }).reversal === false,
      "INCOMPLETE if one of the twelve has under 2,000 days or stale data; a thin fund (not graded) does not stop the grade");
    const miss = book(0); delete miss.TSLA;
    H.ok(/no data for TSLA/.test(FC.t19(miss, daily, {}).note) && FC.t19(miss, daily, {}).grade === "INCOMPLETE" && /no data for .*SPY \(daily\)/.test(FC.t19(book(0), {}, {}).note) && FC.agentTable(FC.t19(miss, daily, {})) === null && /not run or incomplete/.test(FC.verdict(FC.t19(miss, daily, {}))),
      "a symbol or the benchmark missing: not run, and the agent is shown nothing");
    // identical symbols are one bet: twelve copies of one stock grade like that stock alone
    const one = mk(0.0006), same = Object.fromEntries(FC.ALL().map(k => [k, one])), solo = STD.alphaStats(one.rows.filter(r => spy[r.date]).map(r => r.ret - (r.n ? 0.0002 : 0)), DAYS.slice(1).map((d, i) => spy[d] / spy[DAYS[i]] - 1 - (bil[d] / bil[DAYS[i]] - 1)));
    H.ok(near(FC.t19(same, daily, { asOf: LAST }).score.full.t, solo.t, 0.02), "graded as one portfolio, so overlap is not counted as evidence: twelve identical stocks give the t of one", JSON.stringify([FC.t19(same, daily, { asOf: LAST }).score.full.t, solo.t]));

    // ───────── the table, the report, and the copy the agent is shown ─────────
    const tb = good.table.stocks, at = FC.agentTable(good);
    H.ok(tb.length === 5 && tb[0].bucket === "0x to 0.5x" && tb[4].bucket === "2x or more" && Math.abs(tb[0].mean) < 1 && near(tb[3].mean, 12, 1) && tb[3].t > 10 && tb[3].n === DAYS.length - 1 && tb[3].obs === 12 * (DAYS.length - 1) && tb[2].h1.n > 1000 && tb[2].h2.n > 1000,
      "the table: day-level means by bucket for the twelve (and the six), with both halves", JSON.stringify(tb.map(t => [t.bucket, t.mean, t.t])));
    H.ok(at && at.rows.length === 10 && at.columns.length === 5 && at.rows[0][0] === "your 12 stocks" && at.rows[9][0] === "your 6 funds" && at.rows[3][1] === "1.5x to 2x" && near(at.rows[3][3], 12, 1) && /PASS/.test(at.test_result) && /not a rule and not a test of your trades/.test(at.read_it_as) && /15-minute bars/.test(at.history) && JSON.stringify(at).length < 1800,
      "the agent's copy: ten short rows, the test's reading in words, and what it is not", JSON.stringify(at).length);
    const rep = FC.t19Report(good, { "Alpaca 15-minute bars (split-adjusted)": "18 symbols" }), repB = FC.t19Report(bad, {});
    H.ok(/APEX FLOW HARNESS v1\.9 — T19/.test(rep) && /^PASS {3}\(/m.test(rep) && /v1\.6 standard, tier B \(alpha t >= 3\.0\): PASS/.test(rep) && /one 15-minute bar late/.test(rep) && /BEFORE costs, per day/.test(rep) && /the reversal reading .*: not met/.test(rep) && /: MET — an extended stock tended to come back/.test(repB)
      && FC.ALL().every(k => new RegExp(`\\n {6}${k} +[+-]`).test(rep)) && /THE TABLE \(not graded; this is what the agent is shown\)/.test(rep) && /the twelve stocks:/.test(rep) && /the six funds:/.test(rep) && /T19: After a stock has already run/.test(rep) && /STD: The v1\.6 standard/.test(rep) && /survivors and past winners/.test(rep) && !/undefined|NaN/.test(rep + repB),
      "report: grade, the standard's lines, before costs and the reversal reading, each symbol, the table, the pass line, the limits");
    H.ok(/not run — no data for AAPL, MSFT/.test(FC.t19Report(FC.t19({}, {}, {}), {})), "nothing fetched: the report says what is missing");

    // ───────── 12/27: "full sessions only" for a busy symbol ─────────
    // On an early close a busy symbol's after-hours prints fill the afternoon's bars, so the day had 26 bars and passed for a
    // full session: the run of 12/27 kept all of SPY's half days (2,761 days where T20's re-run has 2,738). The rule that
    // worked for T20 and T21: a day with under 20% of its volume from 1:15 pm is an early close.
    { const HD = weekdays("2026-03-02", 20), thin = (day, f) => dayBars(day, f).map(b => { const m = FB.etParts(b.t).m; return m >= 780 ? { ...b, v: 12 } : b; });   // 13 bars of 1,000, then 13 of 12: 1.2% of the volume after 1:00 pm
      let hb = []; for (let i = 0; i < 14; i++) hb = hb.concat(dayBars(HD[i], path(100, i % 2 ? 0.005 : -0.005)));
      hb = hb.concat(thin(HD[14], path(100, 0.012, { 780: 0.30 })));          // an early close: extended at 10:00, and an after-hours print 30% above the open
      hb = hb.concat(dayBars(HD[15], path(101.5, 0.0)));                       // the next day opens 0.3% above the 1:00 pm close (101.2), 22% below the after-hours print
      hb = hb.concat(dayBars(HD[16], path(101.5, 0.02), { until: 780 }));     // a clean early close: 13 bars
      hb = hb.concat(dayBars(HD[17], path(103.6, 0.0)));                       // opens near that day's close
      const RH = FC.rowsOf(hb), noVol = FC.rowsOf(hb.map(b => ({ t: b.t, o: b.o, c: b.c })));
      H.ok(FC.CFG.REV === 2 && FC.CFG.HALF_DAY_VOL === 0.20 && FC.CFG.HALF_DAY_FROM === 795 && RH.halfDays === 2 && RH.days === 16 && !RH.rows.some(r => r.date === HD[14] || r.date === HD[16]),
        "an early close whose afternoon is after-hours prints is left out and counted, as a clean 13-bar one is (2 half days, 16 sessions)", JSON.stringify([RH.halfDays, RH.days]));
      H.ok(RH.gaps.length === 0 && RH.rows.some(r => r.date === HD[15]) && RH.rows.some(r => r.date === HD[17]), "the day after each takes the 1:00 pm close as its prior close (no data break from the after-hours print, none after the clean one)", JSON.stringify(RH.gaps));
      H.ok(noVol.halfDays === 1 && noVol.days === 17 && noVol.rows.some(r => r.date === HD[14]), "bars with no volume are judged by the bar count alone, as before (only the clean early close is seen)", JSON.stringify([noVol.halfDays, noVol.days]));
      let full = []; for (let i = 0; i < 16; i++) full = full.concat(dayBars(HD[i], path(100, 0.004)));
      H.ok(FC.rowsOf(full).halfDays === 0 && FC.rowsOf(full).days === 16, "an ordinary day (42% of its volume from 1:15 pm here) is never taken for an early close");
      const svT = H.read("server.js");
      H.ok(/_revOf = \{ T19: "\.\/flowChase", T20: "\.\/flowDayType", T21: "\.\/flowDaySize", T22: "\.\/flowFade" \}/.test(svT) && /: \{ t: b\.t, o: b\.o, c: b\.c, v: b\.v \}/.test(svT), "the harness keeps T19's bar volume and holds a stored T19 result to the same revision rule as T20 and T21"); }

    // ───────── the background job behind ?tests=T19 ─────────
    const JD = weekdays("2025-09-01", 300), jb = []; for (const d of JD) for (const b of dayBars(d, path(100, gauss() * 0.006, { 690: gauss() * 0.008, 780: gauss() * 0.008 }))) jb.push(b);
    let hour = 17; const asked = { m15: [], daily: [], adj: new Set(), paged: 0, pages: {}, at: [], inFlight: 0, maxInFlight: 0, slow: 0 };
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const jspy = {}, jbil = {}; { let a = 200, b = 90; for (const d of weekdays("2025-01-01", 520)) { a *= 1.0003; b *= 1.00008; jspy[d] = a; jbil[d] = b; } }
    const nodeFetch = async (url) => {
      url = String(url);
      const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
      if (/timeframe=15Min/.test(url)) {
        asked.at.push(Date.now()); asked.inFlight++; asked.maxInFlight = Math.max(asked.maxInFlight, asked.inFlight);
        await new Promise(z => asked.slow ? setTimeout(z, asked.slow) : setImmediate(z)); asked.inFlight--;
        if (asked.paged) { const pg = +((url.match(/page_token=(\d+)/) || [])[1] || 0), per = asked.paged; asked.pages[m[1]] = (asked.pages[m[1]] || 0) + 1; if (!pg) asked.m15.push(m[1]);   // 12/27: a history that comes in pages
          return resp(200, { bars: jb.slice(pg * per, pg * per + per), next_page_token: (pg + 1) * per < jb.length ? String(pg + 1) : null }); }
        asked.m15.push(m[1]); asked.adj.add((url.match(/adjustment=(\w+)/) || [])[1]); return resp(200, { bars: m[1] === "LLY" ? jb.slice(0, 2000) : jb, next_page_token: null }); }
      asked.daily.push(m[1]); const ser = m[1] === "SPY" ? jspy : m[1] === "BIL" ? jbil : null;
      return ser ? resp(200, { bars: Object.keys(ser).map(d => ({ t: d + "T05:00:00Z", o: ser[d], c: ser[d] })), next_page_token: null }) : resp(404, "");
    };
    const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [], JLAST = JD[JD.length - 1];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => JLAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 16, hour, 0));
    const call = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, o); });
    const waitDone = async () => { for (let i = 0; i < 2000; i++) { const j = (await call({ tests: "T19", format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
    delete global.__apexJobs;
    const idle = await call({ tests: "t19" });
    H.ok(/T19 has not been run/.test(idle.body) && asked.m15.length === 0, "before a run: says so, downloads nothing");
    hour = 11; const busy = await call({ tests: "T19", start: "1", format: "json" });
    H.ok(busy.status === 409 && asked.m15.length === 0, "a start during market hours is refused");
    hour = 17; const st = await call({ tests: "T19", start: "1", format: "json" }), fin = await waitDone();
    H.ok(st.json.state === "running" && fin.state === "done" && asked.m15.join() === FC.ALL().join() && [...asked.adj].join() === "split" && asked.daily.sort().join() === "BIL,SPY" && fin.progress.length === 18 && /^AAPL: 7800 bars, \d+ days to /.test(fin.progress[0]) && /^LLY: not enough history \(2000 bars\)/.test(fin.progress[11]),
      "the job: 18 symbols of split-adjusted 15-minute bars, then the benchmark, one progress line a symbol in the test's own order; a symbol with too little history is named", JSON.stringify(fin.progress.slice(0, 2)));
    H.ok(fin.result && fin.result.grade === "INCOMPLETE" && /no data for LLY/.test(fin.result.note) && /APEX FLOW HARNESS v1\.9 — T19/.test(fin.report) && /not run — no data for LLY/.test(fin.report) && logs.some(l => /\[FLOW-HARNESS\] T19 ran in \d+s — INCOMPLETE — no data for LLY/.test(l)),
      "a missing stock makes the run INCOMPLETE and the log line says why", JSON.stringify(logs.slice(-1)));
    // ───────── 12/27: the whole history, three symbols at a time ─────────
    // T19's first live run kept the 150-page cap that cut T20: a page holds about 13 sessions of a busy symbol, so 150 pages
    // ended in 2023. Each symbol is now read to its end, three at a time, all on one pace, and a page is a heartbeat.
    asked.paged = 26; asked.pages = {}; asked.m15.length = 0; asked.maxInFlight = 0;
    await call({ tests: "T19", start: "1", format: "json" }); const finP = await waitDone();
    H.ok(FC.ALL().every(k => asked.pages[k] === 300) && finP.progress.length === 18 && FC.ALL().every((k, i) => new RegExp(`^${k}: 7800 bars, 300 days to `).test(finP.progress[i])) && !Object.keys(global.__apexJobs.T19.sources).some(k => / note$/.test(k))
      && !/no data for/.test(String(finP.result.note || "")) && !/not enough history/.test(finP.progress.join(" ")),
      "a history of 300 pages a symbol is read to its end for all eighteen (the old limit was 150 pages), with no note and no symbol missing", JSON.stringify([asked.pages.AAPL, finP.result.grade, finP.result.note || null]));
    H.ok(asked.maxInFlight === 3 && asked.m15.slice(0, 3).join() === FC.ALL().slice(0, 3).join(), "three downloads run at once, never more, taking the symbols in order", String(asked.maxInFlight));
    asked.paged = 0;
    // the pace: one request every PACE_MS across all three workers
    FB.DL.PACE_MS = 25; asked.at.length = 0; asked.slow = 1; const t0 = Date.now();
    await call({ tests: "T19", start: "1", format: "json" }); await waitDone(); FB.DL.PACE_MS = 0; asked.slow = 0;
    { const gaps = asked.at.slice(1).map((t, i) => t - asked.at[i]), minGap = Math.min(...gaps);
      H.ok(asked.at.length === 18 && minGap >= 24 && asked.at[17] - asked.at[0] >= 17 * 25 - 2, "with a pace of 25 ms no two of the eighteen requests are closer than that, whatever the three workers want and however long a symbol takes to reduce (live: 0.4 s, 150 a minute)", JSON.stringify([minGap, asked.at[17] - asked.at[0], Date.now() - t0, asked.at.length, gaps.join(" ")])); }
    // "stuck" is 45 minutes without a page, not 45 minutes since the start
    { const J = global.__apexJobs.T19, keep = { ...J };
      Object.assign(J, { state: "running", startedAt: Date.now() - 70 * 60000, beatAt: Date.now() - 60000 }); const n0 = asked.at.length;
      const a = (await call({ tests: "T19", start: "1", format: "json" })).json;
      const sameRun = a.state === "running" && a.startedAt === J.startedAt && asked.at.length === n0;
      J.beatAt = Date.now() - 46 * 60000; const was = J.startedAt;
      const b = (await call({ tests: "T19", start: "1", format: "json" })).json; const finS = await waitDone();
      H.ok(sameRun && b.state === "running" && b.startedAt !== was && finS.state === "done", "a run 70 minutes old whose last page came a minute ago is left to work; one silent for 46 minutes is replaced by a new run", JSON.stringify([sameRun, b.startedAt !== was]));
      void keep; }
    H.ok(/it takes 20-75 minutes/.test((delete global.__apexJobs.T19, (await call({ tests: "T19" })).body)), "the idle text gives T19's new length");
    // the other long tests are still reachable through the same route
    H.ok(/T18 has not been run/.test((await call({ tests: "T18" })).body) && /T17 has not been run/.test((await call({ tests: "T17" })).body), "T17 and T18 are untouched by the new test");
    // the dashboard: the button, the verdict card, and every element they write to exists
    const page = H.read("public/index.html");
    H.ok(/id="fbt-run-t19" onclick="runBigTest\('T19'\)"/.test(page) && /T19: \{ btn: 'fbt-run-t19'/.test(page) && /function _t19Verdict\(res\)/.test(page), "dashboard: the RUN T19 button is wired to the same background-job runner as T17 and T18");
    const vf = new Function(H.extractBlock(page, "function _t19Verdict(res)", { includeHead: true }) + "; return _t19Verdict;")();
    const card = vf(JSON.parse(JSON.stringify(bad))), cardI = vf(fin.result);
    H.ok(/T19 — FOLLOW A STOCK THAT HAS ALREADY RUN/.test(card) && />fail</.test(card) && /Reversal reading[^<]*<b>MET/.test(card) && (card.match(/<tr style="border-top/g) || []).length === 5 && /INCOMPLETE<\/b> — no data for LLY/.test(cardI) && !/undefined|NaN/.test(card + cardI) && vf(null) === "",
      "dashboard: the verdict card shows the grade, the reversal reading and the five-row table; an incomplete run says why");
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
