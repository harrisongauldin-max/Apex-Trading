// Flow harness v1.6 (12/1): the alpha standard (flowStd.js) and the T2 re-score.
// Synthetic series with KNOWN alpha and beta: the standard must find real alpha, and must NOT pass "long stocks in disguise".
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js")), STD = require(H.R("flowStd.js"));

let seed = 4242; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
const DAYS = weekdays("2016-01-04", 2740);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
// market: +4.5 bp a day over T-bills, 1% daily vol (Sharpe about 0.7)
const M = DAYS.map(() => 0.00045 + gauss() * 0.01);
const rows = (f) => DAYS.map((d, i) => ({ date: d, m: M[i], ...f(i) }));

try {
  // ───────── the pass lines ─────────
  const src = H.read("flowBacktest.js");
  H.ok(/written 12\/1, BEFORE T14, T15 or T16 were ever computed, and before either re-score was computed/.test(src) && FB.PASS.STD && FB.PASS.T2R && FB.PASS.T11R && FB.PASS.T14 && FB.PASS.T15 && FB.PASS.T16,
    "v1.6 pass lines are in the file, marked as written before any run");
  H.ok(/alpha t >= 2\.5/.test(FB.PASS.STD) && /alpha t >= 3\.0/.test(FB.PASS.STD) && /deflated Sharpe ratio >= 0\.95/.test(FB.PASS.STD) && /TWICE the assumed trading cost/.test(FB.PASS.STD) && /one period late/.test(FB.PASS.STD) && /both halves/.test(FB.PASS.STD),
    "standard: tier A 2.5, tier B 3.0, tier C deflated Sharpe 0.95; both halves; twice the cost; one period late");
  H.ok(/not a new trial/.test(FB.PASS.T2R) && /not a blind test/.test(FB.PASS.T2R) && /not a new trial/.test(FB.PASS.T11R), "the re-scores say they are not new trials, and T2's says it is not blind");
  H.ok(STD.TIER_T.A === 2.5 && STD.TIER_T.B === 3.0 && STD.DSR_MIN === 0.95 && STD.COST2_T === 2.0 && FB.TRIALS_TO_DATE === 45, "the numbers in the code match the lines (2.5 / 3.0 / 0.95 / 2.0; 45 trials to date)");
  // the old lines are untouched
  H.ok(/Annualised Sharpe >= 0\.5 net of 1 bp per side/.test(FB.PASS.T2) && /The T8 line: annualised Sharpe >= SPY buy-and-hold/.test(FB.PASS.T11), "the old T2 and T11 lines are unchanged");

  // ───────── alphaStats ─────────
  const xa = M.map(m => 0.0003 + 0.5 * m + gauss() * 0.004), A = STD.alphaStats(xa, M);
  H.ok(near(A.alpha, 0.0003, 0.00012) && near(A.beta, 0.5, 0.03) && A.t > 3 && near(A.alphaAnn, A.alpha * 252, 1e-12) && A.n === DAYS.length, "planted alpha 3 bp a day and beta 0.5 are recovered", `alpha ${(A.alpha * 1e4).toFixed(2)} bp, beta ${A.beta.toFixed(3)}, t ${A.t.toFixed(2)}`);
  const xb = M.map(m => 0.8 * m + gauss() * 0.002), B = STD.alphaStats(xb, M);
  H.ok(Math.abs(B.t) < 2 && near(B.beta, 0.8, 0.02) && FB.sharpe(xb) > 0.5, "0.8 x the market plus noise: a Sharpe above 0.5 but NO alpha", `Sharpe ${FB.sharpe(xb).toFixed(2)}, alpha t ${B.t.toFixed(2)}`);
  // robust standard error: against a hand calculation on five points
  const hx = [0.01, -0.02, 0.03, 0.00, 0.015], hm = [0.02, -0.01, 0.01, -0.02, 0.03], hn = 5, short = STD.alphaStats(hx, hm);
  H.ok(short.t === null && short.alpha === null, "fewer than 30 days: no statistic");
  const big = [], bigM = []; for (let k = 0; k < 8; k++) { big.push(...hx); bigM.push(...hm); }
  const mm = hm.reduce((a, b) => a + b, 0) / hn, mx = hx.reduce((a, b) => a + b, 0) / hn;
  const smm = hm.reduce((a, b) => a + (b - mm) ** 2, 0), beta = hm.reduce((a, b, i) => a + (b - mm) * (hx[i] - mx), 0) / smm, alpha = mx - beta * mm;
  let v = 0; for (let k = 0; k < 8; k++) for (let i = 0; i < hn; i++) { const e = hx[i] - alpha - beta * hm[i], c = 1 / 40 - mm * (hm[i] - mm) / (8 * smm); v += c * c * e * e; }
  const G = STD.alphaStats(big, bigM);
  H.ok(near(G.alpha, alpha, 1e-12) && near(G.beta, beta, 1e-12) && near(G.se, Math.sqrt(v * 40 / 38), 1e-12), "intercept, slope and White standard error match a hand calculation");

  // ───────── deflatedSharpe ─────────
  const d1 = STD.deflatedSharpe(xa, 1), d42 = STD.deflatedSharpe(xa, 42), d400 = STD.deflatedSharpe(xa, 400);
  H.ok(d1.noiseBest === 0 && d42.noiseBest > 0.55 && d42.noiseBest < 0.8 && d400.noiseBest > d42.noiseBest && d1.dsr > d42.dsr && d42.dsr > d400.dsr && near(d1.sharpe, FB.sharpe(xa), 0.01),
    "more trials -> a higher bar and a lower deflated Sharpe; 42 trials over ~11 years of noise shows about 0.66", `noise best ${d42.noiseBest.toFixed(2)}`);
  const noise = DAYS.map(() => gauss() * 0.01), dn = STD.deflatedSharpe(noise, 42);
  H.ok(dn.dsr < 0.9, "pure noise does not reach 0.95", `dsr ${dn.dsr.toFixed(2)}`);

  // ───────── stdScore ─────────
  const good = STD.stdScore(rows(i => { const x = 0.0004 + 0.2 * M[i] + gauss() * 0.004; return { x, x2: x - 0.00005, xd: x - 0.0001 }; }), { tier: "B", trials: 42 });
  H.ok(good.grade === "PASS" && good.checks.tier && good.checks.halves && good.checks.cost2 === true && good.checks.late === true && good.full.t >= 3, "real alpha, survives twice the cost and a late trade -> PASS", `t ${good.full.t.toFixed(2)}`);
  const disguised = STD.stdScore(rows(i => ({ x: 0.9 * M[i] + gauss() * 0.002 })), { tier: "B" });
  H.ok(disguised.grade === "fail" && !disguised.checks.tier && disguised.checks.cost2 === null && disguised.checks.late === null, "long stocks in disguise -> fail; with no cost / delay series those checks read 'does not apply'");
  const costly = STD.stdScore(rows(i => { const x = 0.0004 + gauss() * 0.004; return { x, x2: x - 0.00035, xd: x }; }), { tier: "B" });
  H.ok(costly.grade === "fail" && costly.checks.tier && costly.checks.cost2 === false, "passes at the assumed cost but not at twice the cost -> fail", `t ${costly.full.t.toFixed(2)} → ${costly.cost2.t.toFixed(2)}`);
  const fragile = STD.stdScore(rows(i => { const x = 0.0004 + gauss() * 0.004; return { x, x2: x, xd: -0.0001 + gauss() * 0.004 }; }), { tier: "B" });
  H.ok(fragile.grade === "fail" && fragile.checks.late === false, "gone when every trade is one period late -> fail");
  const oneHalf = STD.stdScore(rows(i => ({ x: (DAYS[i] < "2021-01-01" ? 0.0014 : -0.0004) + gauss() * 0.004 })), { tier: "B" });
  H.ok(oneHalf.grade === "fail" && oneHalf.checks.tier && !oneHalf.checks.halves && oneHalf.h2.alpha < 0, "all of it in 2016-2020 -> fail on the halves");
  // tiers: a t between 2.5 and 3.0 passes A and fails B
  let mid = null; for (let k = 0; k < 40 && !mid; k++) { const r = rows(() => ({ x: 0.00021 + gauss() * 0.004 })), s = STD.stdScore(r, { tier: "A" }); if (s.full.t > 2.55 && s.full.t < 2.95 && s.checks.halves) mid = r; }
  H.ok(mid && STD.stdScore(mid, { tier: "A" }).grade === "PASS" && STD.stdScore(mid, { tier: "B" }).grade === "fail" && STD.stdScore(mid, {}).tier === "B", "t between 2.5 and 3.0: tier A passes, tier B fails; no tier given = B");
  const c = STD.stdScore(rows(() => ({ x: 0.0006 + gauss() * 0.004 })), { tier: "C", trials: 42 }), cn = STD.stdScore(rows(() => ({ x: 0.00012 + gauss() * 0.004 })), { tier: "C", trials: 42 });
  H.ok(c.grade === "PASS" && c.dsr.dsr >= 0.95 && cn.grade === "fail" && /deflated Sharpe/.test(c.need), "tier C is graded on the deflated Sharpe ratio", `${c.dsr.dsr.toFixed(3)} / ${cn.dsr.dsr.toFixed(3)}`);
  const stale = STD.stdScore(rows(() => ({ x: 0.0006 + gauss() * 0.004 })), { tier: "B", complete: false });
  const shortS = STD.stdScore(rows(() => ({ x: 0.0006 + gauss() * 0.004 })).filter(r => r.date >= "2020-06-01"), { tier: "B" });
  H.ok(stale.grade === "INCOMPLETE" && !stale.pass && shortS.grade === "INCOMPLETE", "stale data, or fewer than 250 days in a half -> INCOMPLETE, never PASS");
  const lines = STD.stdLines(disguised).join("\n");
  H.ok(STD.stdLines(good).length === 4 && /tier B \(alpha t >= 3\.0\): fail/.test(lines) && /no trading cost to double \[does not apply\]/.test(lines) && /no trade to delay \[does not apply\]/.test(lines) && /NOT met/.test(lines) && /noise trials/.test(lines),
    "report lines: grade, alpha with t, each check marked met / NOT met / does not apply");

  // ───────── T2: the one-bar-late return, and the re-score ─────────
  const bars = []; let px = 400; const D2 = weekdays("2019-06-03", 800);
  for (const day of D2) { let p = px * (1 + gauss() * 0.003); const drift = gauss() * 0.00035; for (let m = 570; m < 960; m += 5) { const o = p; p = o * (1 + drift + gauss() * 0.0006); bars.push({ t: iso(day, m), o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 1000 }); } px = p; }
  const days = FB.groupDays(bars), traded = [];
  for (let i = 0; i < days.length; i++) { const r = FB.t2Day(days, i); if (r && r.n) traded.push([i, r]); }
  const [ti, tr] = traded.find(([, r]) => r.trades.some(t => t.to < 960)) || traded[0];
  const z = days[ti].bars[days[ti].bars.length - 1];
  const manual = tr.trades.reduce((s, t) => { const e = FB.pxAt(days[ti], t.from + 5), x = t.to >= 960 ? z : FB.pxAt(days[ti], t.to + 5); return s + t.dir * (x.c / e.c - 1) - 2 * FB.COST_BP / 1e4; }, 0);
  H.ok(traded.length > 100 && near(tr.late, manual, 1e-12) && tr.late !== tr.ret, "t2Day: `late` = the same trades entered and exited one 5-minute bar later (a close exit stays at the close)", `${traded.length} trade days`);
  const D2last = D2[D2.length - 1], spy = {}, bil = {}; let s1 = 300, b1 = 90; for (const d of weekdays("2019-05-01", 840)) { s1 *= 1 + 0.0004 + gauss() * 0.01; b1 *= 1.00008; spy[d] = s1; bil[d] = b1; }
  const before = FB.run({ QQQ: bars }, {}, null, { asOf: D2last }), after = FB.run({ QQQ: bars }, {}, null, { asOf: D2last, daily: { SPY: spy, BIL: bil } });
  const R = after.tickers.QQQ.T2R;
  H.ok(!before.tickers.QQQ.T2R && R && R.rescore && R.tier === "B" && R.cost2 && R.late && ["PASS", "fail"].includes(R.grade) && after.trials === before.trials && after.tickers.QQQ.T2.grade === before.tickers.QQQ.T2.grade && after.tickers.QQQ.T2.sharpe === before.tickers.QQQ.T2.sharpe,
    "run(): with daily SPY and BIL the T2 re-score is added; T2's own grade and the trial count do not change", R && R.grade);
  const t2rows = FB.t2(days).rows, direct = FB.t2Rescore(t2rows, { SPY: spy, BIL: bil }, { asOf: D2last });
  H.ok(direct.n === t2rows.length && direct.from === t2rows[0].date && direct.to === t2rows[t2rows.length - 1].date, "t2Rescore scores every T2 day that has a SPY and BIL return");
  const noCost = t2rows.reduce((s, r) => s + r.ret, 0) / t2rows.length, dblCost = t2rows.reduce((s, r) => s + r.ret - r.n * 2 * FB.COST_BP / 1e4, 0) / t2rows.length;
  const meanM = (() => { const ds = Object.keys(spy).sort(), prev = {}; ds.forEach((d, i) => { if (i) prev[d] = ds[i - 1]; }); return t2rows.reduce((s, r) => s + (spy[r.date] / spy[prev[r.date]] - 1 - (bil[r.date] / bil[prev[r.date]] - 1)), 0) / t2rows.length; })();
  H.ok(near(direct.full.alpha, noCost - direct.full.beta * meanM, 1e-12) && near(direct.cost2.alpha, dblCost - direct.cost2.beta * meanM, 1e-12) && dblCost < noCost,
    "re-score: x = T2's net return, the benchmark is SPY less BIL, and 'twice the cost' takes another 2 bp per trade");
  H.ok(FB.t2Rescore(t2rows, { SPY: spy }, { asOf: D2last }).grade === "INCOMPLETE" && /BIL/.test(FB.t2Rescore(t2rows, { SPY: spy }, {}).note) && FB.t2Rescore(t2rows, { SPY: spy, BIL: bil }, { asOf: "2027-06-01" }).grade === "INCOMPLETE",
    "no T-bill series, or stale daily data -> INCOMPLETE");
  const rep = FB.textReport(after, {});
  H.ok(/T2 re-scored on the v1\.6 standard \(same rule, same trades; not a new trial\)/.test(rep) && /one 5-minute bar late/.test(rep) && /STD: The v1\.6 standard/.test(rep) && !/T2 re-scored/.test(FB.textReport(before, {})), "the text report prints the re-score under T2, and the standard with the pass lines");

  // ───────── the full route feeds the re-score: SPY daily (as for T8) plus one BIL download ─────────
  const resp = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
  const hits = { five: 0, daily: [] };
  const nodeFetch = async (url) => {
    url = String(url);
    const m = url.match(/\/stocks\/([A-Z]+)\/bars\?/); if (!m) return resp(404, "");
    if (/timeframe=5Min/.test(url)) { hits.five++; return resp(200, { bars: m[1] === "QQQ" ? bars : [], next_page_token: null }); }
    hits.daily.push(m[1]); const ser = m[1] === "SPY" ? spy : m[1] === "BIL" ? bil : null;
    return ser ? resp(200, { bars: Object.keys(ser).map(d => ({ t: d + "T05:00:00Z", o: ser[d], c: ser[d] })), next_page_token: null }) : resp(404, "");
  };
  const broker = require(H.R("broker.js")), fakeBroker = { ...broker, alpacaHeaders: () => ({}), alpacaGet: async () => { throw new Error("alpacaGet must not be used"); } };
  const sv = H.read("server.js"), from = sv.indexOf('app.get("/api/flow-backtest"'), blk = H.extractBlock(sv, "async (req, res) =>", { includeHead: true, fromIndex: from });
  const req2 = (mm) => mm === "node-fetch" ? nodeFetch : mm === "./broker" ? fakeBroker : mm === "./dayContext" ? { etDateStr: () => D2last } : require(H.R(mm.replace("./", "") + (mm.endsWith(".js") ? "" : ".js")));
  const handler = new Function("require", "logEvent", "getETTime", "return (" + blk + ");")(req2, () => {}, () => new Date(2026, 11, 1, 17, 0));
  const call = (query) => new Promise((resolve) => { const r = { _s: 200, status(x) { this._s = x; return this; }, type() { return this; }, send(b) { resolve({ status: this._s, body: b }); }, json(b) { resolve({ status: this._s, json: b }); } }; handler({ query }, r); });
  call({ tickers: "QQQ", format: "json" }).then((q) => {
    const T = q.json && q.json.result && q.json.result.tickers.QQQ;
    H.ok(q.status === 200 && hits.five === 1 && hits.daily.sort().join() === "BIL,SPY" && T && T.T2R && T.T2R.rescore && T.T2R.grade === R.grade && T.T2R.full.t === R.full.t && /T2 re-scored on the v1\.6 standard/.test(q.json.report),
      "full harness route: one extra daily download (BIL); the re-score in the result and the report matches the direct run", JSON.stringify({ status: q.status, daily: hits.daily, body: String(q.body || "").slice(0, 120) }));
    H.done();
  }).catch((e) => { H.ok(false, "full route crashed", String(e && e.stack).split("\n").slice(0, 4).join(" | ")); H.done(); });
} catch (e) { H.ok(false, "flow standard test crashed", e.stack.split("\n").slice(0, 5).join(" | ")); H.done(); }
