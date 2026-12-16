// Flow harness v1.7 (12/1): T17 — the T2 momentum rule, unchanged, on eight tickers never looked at, graded as ONE equal-weight
// portfolio on the v1.6 standard. Synthetic rows with KNOWN answers, the split guard, and the background job behind
// /api/flow-backtest?tests=T17 with Alpaca mocked.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js"));

let seed = 1717; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const TK = FB.T17_TICKERS, DAYS = weekdays("2016-01-04", 2850).filter(d => d <= "2026-12-01"), LAST = DAYS[DAYS.length - 1];
const spy = {}, bil = {}; { let a = 200, b = 90; for (const d of DAYS) { a *= 1 + 0.0004 + gauss() * 0.01; b *= 1.00008; spy[d] = a; bil[d] = b; } }
const daily = { SPY: spy, BIL: bil };
// one ticker's rows: a common part (the eight overlap) + its own noise + an edge; about one trade a day
const common = DAYS.map(() => gauss() * 0.003);
const mkRows = (edge, own = 0.004) => DAYS.slice(1).map((d, i) => { const n = rnd() < 0.9 ? 1 : 0, ret = n ? edge + common[i] + gauss() * own : 0; return { date: d, ret, n, late: n ? ret - 0.00005 : 0 }; });
const tick = (rows) => ({ days: rows.length, from: rows[0].date, to: rows[rows.length - 1].date, gaps: [], rows });
const book = (edge) => Object.fromEntries(TK.map(k => [k, tick(mkRows(edge))]));

(async () => {
  try {
    // ───────── the pass line ─────────
    const src = H.read("flowBacktest.js");
    H.ok(TK.join() === "IWM,DIA,XLK,SMH,XLF,XLE,XLV,EEM" && /written 12\/1 \(evening\), BEFORE any 5-minute bar of these eight tickers was downloaded/.test(src) && /IWM, DIA, XLK, SMH, XLF, XLE, XLV and EEM/.test(FB.PASS.T17) && /ONE trial: an equal-weight portfolio/.test(FB.PASS.T17)
      && /alpha against SPY buy-and-hold t >= 3\.0/.test(FB.PASS.T17) && /twice the cost \(4 bp a round trip\)/.test(FB.PASS.T17) && /one 5-minute bar late/.test(FB.PASS.T17) && /unchanged in every parameter/.test(FB.PASS.T17) && FB.TRIALS_TO_DATE === 46,
      "T17 pass line: the eight tickers, one equal-weight portfolio, the v1.6 standard, written before any download; 46 trials to date (45 when this test was written)");
    H.ok(!TK.includes("SPY") && !TK.includes("QQQ") && !/T17_TICKERS = \[[^\]]*(TQQQ|SQQQ|QLD)/.test(src), "the list has neither SPY nor QQQ nor a leveraged fund");

    // ───────── the portfolio ─────────
    const B = book(0.0006), r = FB.t17(B, daily, { asOf: LAST });
    H.ok(r.grade === "PASS" && r.score.tier === "B" && r.score.full.t >= 3 && r.score.checks.halves && r.score.checks.cost2 === true && r.score.checks.late === true && r.trials === 1 && r.trialsToDate === 46, "a real edge in all eight -> PASS on the portfolio", `alpha t ${r.score.full.t.toFixed(2)}`);
    const d0 = r.from, sum = TK.reduce((a, k) => a + B[k].rows.find(x => x.date === d0).ret, 0), nSum = TK.reduce((a, k) => a + B[k].rows.find(x => x.date === d0).n, 0);
    const rows = (() => { const acc = {}; for (const k of TK) for (const x of B[k].rows) (acc[x.date] = acc[x.date] || []).push(x); return acc; })();
    const direct = STD.alphaStats(DAYS.slice(1).map(d => rows[d].reduce((a, x) => a + x.ret, 0) / 8), DAYS.slice(1).map((d, i) => spy[d] / spy[DAYS[i]] - 1 - (bil[d] / bil[DAYS[i]] - 1)));
    H.ok(near(r.score.full.alpha, direct.alpha, 1e-12) && near(r.score.full.t, direct.t, 1e-9) && near(r.perDay.mean, direct.alpha * 1e4 + direct.beta * 0, 5) && r.n === DAYS.length - 1 && sum !== 0 && nSum >= 0,
      "each day = the eight tickers' net returns added and divided by eight; the benchmark is SPY less BIL");
    const c2 = FB.t17(B, daily, { asOf: LAST }).score.cost2, tpd = r.tradesPerDay;
    H.ok(near(r.score.full.alpha - c2.alpha, tpd / 8 * 2e-4, 3e-6) && tpd > 6.5 && tpd < 7.9, "twice the cost: another 2 bp on every trade, divided by eight like the returns", `${tpd.toFixed(2)} trades a day across the eight`);
    H.ok(r.avgPairCorr > 0.2 && r.avgPairCorr < 0.6, "the overlap between tickers is measured (average pairwise correlation) — and the portfolio's t already allows for it", r.avgPairCorr.toFixed(2));
    // overlap is not extra evidence: eight copies of ONE series grade exactly like that one series
    const one = mkRows(0.00025, 0.005), clones = Object.fromEntries(TK.map(k => [k, tick(one)])), rc = FB.t17(clones, daily, { asOf: LAST }), solo = STD.alphaStats(one.map(x => x.ret), one.map(x => { const i = DAYS.indexOf(x.date); return spy[x.date] / spy[DAYS[i - 1]] - 1 - (bil[x.date] / bil[DAYS[i - 1]] - 1); }));
    H.ok(near(rc.score.full.t, solo.t, 1e-9) && near(rc.avgPairCorr, 1, 1e-9), "eight identical tickers give the same t as one — counting the same bet eight times adds nothing", `t ${rc.score.full.t.toFixed(2)} vs ${solo.t.toFixed(2)}`);
    const noise = FB.t17(book(0), daily, { asOf: LAST });
    H.ok(noise.grade === "fail" && noise.score.full.t < 3, "no edge -> fail", `alpha t ${noise.score.full.t.toFixed(2)}`);
    // an edge that the trading cost eats: passes at 1 bp a side, not at twice the cost
    const thin = FB.t17(book(0.00033), daily, { asOf: LAST });
    H.ok(thin.score.checks.tier && thin.score.checks.cost2 === false && thin.grade === "fail", "a thin edge: clears t 3.0 at the assumed cost, fails at twice the cost -> fail", `t ${thin.score.full.t.toFixed(2)} → ${thin.score.cost2.t.toFixed(2)}`);
    // one strong ticker among eight flat ones does not carry the portfolio; it is reported, not graded
    const lone = book(0); lone.SMH = tick(mkRows(0.0012)); const rl = FB.t17(lone, daily, { asOf: LAST });
    H.ok(rl.grade === "fail" && rl.each.SMH.alpha.t >= 3 && rl.passAlone.includes("SMH") && rl.each.IWM.alpha.t < 3, "one ticker with an edge among eight: the portfolio fails; the ticker shows in the not-graded table", `SMH alone t ${rl.each.SMH.alpha.t.toFixed(2)}, portfolio t ${rl.score.full.t.toFixed(2)}`);
    // without XLK and SMH
    const tech = book(0); tech.XLK = tick(mkRows(0.002)); tech.SMH = tick(mkRows(0.002)); const rt = FB.t17(tech, daily, { asOf: LAST });
    H.ok(rt.six.alpha.t < 2 && rt.score.full.t > rt.six.alpha.t + 2, "an edge only in XLK and SMH shows as a gap between the eight and the six without them", `eight t ${rt.score.full.t.toFixed(2)}, six t ${rt.six.alpha.t.toFixed(2)}`);

    // ───────── data rules ─────────
    const short = book(0.0006); short.EEM = tick(mkRows(0.0006).slice(-1500)); const stale = book(0.0006); stale.XLV = tick(mkRows(0.0006).filter(x => x.date < "2026-10-01"));
    const rs = FB.t17(short, daily, { asOf: LAST }), rst = FB.t17(stale, daily, { asOf: LAST });
    H.ok(rs.grade === "INCOMPLETE" && !rs.each.EEM.ok && rs.each.IWM.ok && rst.grade === "INCOMPLETE" && !rst.each.XLV.ok && rst.each.XLV.staleDays > 10, "a ticker with fewer than 2,000 days, or ending more than 10 days before the run -> INCOMPLETE, never PASS");
    const gone = book(0.0006); delete gone.XLE; const rg = FB.t17(gone, daily, { asOf: LAST }), nb = FB.t17(B, { SPY: spy }, { asOf: LAST });
    H.ok(rg.grade === "INCOMPLETE" && /XLE/.test(rg.note) && nb.grade === "INCOMPLETE" && /BIL \(daily\)/.test(nb.note), "a missing ticker or a missing benchmark is named");
    // a ticker that cannot trade on a day earns 0 that day (its eighth sits in cash)
    const holes = book(0.0006); holes.DIA = tick(holes.DIA.rows.filter((_, i) => i % 2 === 0)); const rh = FB.t17(holes, daily, { asOf: "2026-12-01" });
    H.ok(rh.n === r.n && rh.each.DIA.days === holes.DIA.rows.length, "a day one ticker has no session still counts for the other seven (divided by eight)");

    // ───────── t17Rows: from 5-minute bars, with the split guard ─────────
    const D3 = weekdays("2025-06-02", 330), bars = []; let px = 400;
    for (const day of D3) { let p = px * (1 + gauss() * 0.003); const drift = gauss() * 0.0004; for (let m = 570; m < 960; m += 5) { const o = p; p = o * (1 + drift + gauss() * 0.0006); bars.push({ t: iso(day, m), o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 1000 }); } px = p; }
    const tr = FB.t17Rows(bars), t2 = FB.t2(FB.groupDays(bars));
    H.ok(tr.days === 330 && tr.rows.length === t2.rows.length && tr.rows.every((x, i) => x.date === t2.rows[i].date && x.ret === t2.rows[i].ret && x.n === t2.rows[i].n && x.late === t2.rows[i].late) && tr.gaps.length === 0 && tr.to === D3[329] && Object.keys(tr.rows[0]).join() === "date,ret,n,late",
      "t17Rows = the T2 rule's own daily rows (date, return, trades, one-bar-late return) and nothing else — the bars can be dropped");
    // an unadjusted 2-for-1 split half way: that one day earns 0 and is listed
    const cut = D3[200], split = bars.map(b => (FB.etParts(b.t).day >= cut ? { ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 } : b)), ts = FB.t17Rows(split);
    const sr = ts.rows.find(x => x.date === cut), same = ts.rows.filter(x => x.date < cut).every((x, i) => x.ret === tr.rows[i].ret);
    H.ok(ts.gaps.join() === cut && sr.ret === 0 && sr.n === 0 && sr.late === 0 && same, "a 50% overnight gap (an unadjusted split) is not traded: that day earns 0 and is listed; earlier days are untouched");

    // ───────── report ─────────
    const rep = FB.t17Report(r, { IWM: "x bars" });
    H.ok(/APEX FLOW HARNESS v1\.7 — T17/.test(rep) && /^PASS {3}\(/m.test(rep) && /v1\.6 standard, tier B \(alpha t >= 3\.0\): PASS/.test(rep) && /one 5-minute bar late/.test(rep) && /without XLK and SMH \(six tickers\)/.test(rep) && TK.every(k => new RegExp(`\\n {6}${k} +Sharpe`).test(rep))
      && /QQQ Sharpe \+0\.91, alpha t \+3\.06; SPY \+0\.27, t \+1\.05/.test(rep) && /eight separate looks would be eight trials/.test(rep) && /T17: Out-of-sample check/.test(rep) && /STD: The v1\.6 standard/.test(rep) && /Limits:/.test(rep),
      "report: grade, the standard's four lines, each ticker alone beside QQQ and SPY, the six without XLK/SMH, the pass line");
    H.ok(/not run — no data for IWM, DIA/.test(FB.t17Report(FB.t17({}, {}, {}), {})), "nothing fetched: the report says what is missing");

    // ───────── the background job behind ?tests=T17 ─────────
    let hour = 17; const asked = { five: [], daily: [], adj: new Set() }; let slow = 0;
    const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
    const nodeFetch = async (url) => {
      url = String(url);
      const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
      if (/timeframe=5Min/.test(url)) { asked.five.push(m[1]); asked.adj.add((url.match(/adjustment=(\w+)/) || [])[1]); if (slow) await new Promise(z => setTimeout(z, slow)); return resp(200, { bars: m[1] === "EEM" ? bars.slice(0, 5000) : bars, next_page_token: null }); }
      asked.daily.push(m[1]); const ser = m[1] === "SPY" ? spy : m[1] === "BIL" ? bil : null;
      return ser ? resp(200, { bars: Object.keys(ser).map(d => ({ t: d + "T05:00:00Z", o: ser[d], c: ser[d] })), next_page_token: null }) : resp(404, "");
    };
    const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
    const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
    const logs = [];
    const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => LAST } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
    const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, (t, m) => logs.push(m), () => new Date(2026, 11, 1, hour, 0));
    const call = (query) => new Promise((resolve) => { const o = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, o); });
    const waitDone = async () => { for (let i = 0; i < 400; i++) { const j = (await call({ tests: "T17", format: "json" })).json; if (j.state !== "running") return j; await H.sleep(25); } throw new Error("job did not finish"); };
    delete global.__apexJobs;
    const idle = await call({ tests: "T17", format: "json" }), idleTxt = await call({ tests: "t17" });
    H.ok(idle.status === 200 && idle.json.state === "idle" && idle.json.tickers.join() === TK.join() && asked.five.length === 0 && /T17 has not been run/.test(idleTxt.body), "asking for T17 without &start=1 never starts it");
    hour = 11; const busy = await call({ tests: "T17", start: "1", format: "json" });
    H.ok(busy.status === 409 && asked.five.length === 0 && (await call({ tests: "T17", format: "json" })).json.state === "idle", "start during market hours is refused (409); the status call still works mid-session");
    hour = 17; slow = 20;
    const st = await call({ tests: "T17", start: "1", format: "json" });
    const again = await call({ tests: "T17", start: "1", format: "json" }), mid = await call({ tests: "T17" });
    H.ok(st.status === 200 && st.json.state === "running" && st.json.result === null && again.json.state === "running" && again.json.startedAt === st.json.startedAt && /T17 is running/.test(mid.body), "start returns at once with state 'running'; a second start while it runs does not restart it");
    const done = await waitDone();
    H.ok(done.state === "done" && asked.five.join() === TK.join() && [...asked.adj].join() === "split" && asked.daily.sort().join() === "BIL,SPY" && done.progress.length === 8 && /^IWM: \d+ bars, 330 days to /.test(done.progress[0]) && /^EEM: not enough history \(5000 bars\)/.test(done.progress[7]),
      "the job downloads the eight tickers one after another (split-adjusted bars), then SPY and BIL daily; progress has a line per ticker", done.progress[0]);
    H.ok(done.result.grade === "INCOMPLETE" && /EEM/.test(done.result.note) && /not run — no data for EEM/.test(done.report) && done.finishedAt >= done.startedAt && logs.some(l => /\[FLOW-HARNESS\] T17 ran in \d+s — INCOMPLETE/.test(l)), "a ticker without enough history makes the result INCOMPLETE and says which; one log line with the verdict");
    const txt = await call({ tests: "T17" });
    H.ok(typeof txt.body === "string" && /APEX FLOW HARNESS v1\.7/.test(txt.body) && (await call({ tests: "T17", format: "json" })).json.state === "done" && asked.five.length === 8, "the finished result stays available (text or JSON) without downloading again");

    // ───────── dashboard ─────────
    const html = H.read("public/index.html");
    H.ok(/id="fbt-run-t17" onclick="runBigTest\('T17'\)"/.test(html) && /tests=' \+ name \+ \(start \? '&start=1' : ''\)/.test(html) && /setInterval\(async \(\) =>/.test(html) && /function _t17Verdict\(res\)/.test(html) && /T13F The same split on sessions after 12\/1\/2026/.test(html),
      "dashboard: a T17 button that starts the job and polls it, its verdict table, and a T13F row in the main grid");
    // 12/1 bug: the T17 button wrote its result to an element that does not exist ('fbt-out'); the run finished and the page
    // threw. Every element the two harness functions look up must be in the page.
    for (const fn of ["async function runBigTest(", "async function runFlowHarnessTab("]) {
      const i = html.indexOf(fn), body = html.slice(i, html.indexOf("\n}\n", i)), ids = [...new Set([...body.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]))];
      const missing = ids.filter(id => !new RegExp(`id="${id}"`).test(html));
      // ids taken from a table (cfg.btn) are checked through the table
      for (const m of html.matchAll(/btn: '([^']+)'/g)) if (!new RegExp(`id="${m[1]}"`).test(html)) missing.push(m[1]);
      H.ok(i > 0 && ids.length >= 3 && missing.length === 0, `${fn.replace("async function ", "").replace("(", "")}: every element it looks up exists in the page (${ids.join(", ")})`, "missing: " + missing.join(", "));
    }
  } catch (e) { H.ok(false, "flow T17 test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
