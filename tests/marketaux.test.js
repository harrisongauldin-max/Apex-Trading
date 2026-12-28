// 12/28 (Harrison: "why do i keep getting emails from marketaux about hitting my daily limit"): the free plan allows 100
// requests a day and the bot reached it by about 12:30 pm ET on every scanning day from 12/2. Nothing counted the requests.
// This file drives the real market module with a stand-in network and a stand-in clock and checks the day's budget:
// every request is counted by caller, a day stops at the budget, the per-ticker fallback has its own share and asks one
// ticker at most once an hour, a failed Alpaca read is not sent on to Marketaux, and a refusal ends the day's requests.
"use strict";
process.env.MARKETAUX_API_KEY = "test-key";
const H = require("./helpers"); H.quiet();
// 12/28 (L65): Marketaux is switched off in constants.js (tests/newsfeed.test.js checks that nothing is sent). This file
// checks the budget that applies if it is switched back on, so it turns the switch on before the module under test loads.
const _C = require(H.R("constants.js")); const SHIPPED_OFF = _C.MARKETAUX_ENABLED === false; _C.MARKETAUX_ENABLED = true;
const RealDate = Date; let NOW = RealDate.parse("2026-12-29T14:30:00Z");
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
const MIN = 60 * 1000;
// ---- a network the test sets ----
const net = { mx: [], alpaca: [], alpacaMode: "empty", mxStatus: 200, mxArticles: 3 };
const nf = require.resolve("node-fetch");
require.cache[nf] = { id: nf, filename: nf, loaded: true, exports: async (url) => { url = String(url);
  if (/api\.marketaux\.com/.test(url)) { net.mx.push(url);
    if (net.mxStatus === "throw") throw new Error("timeout");
    if (net.mxStatus !== 200) return { ok: false, status: net.mxStatus, json: async () => ({ error: { code: "usage_limit_reached" } }), text: async () => "{}" };
    const data = Array.from({ length: net.mxArticles }, (_, i) => ({ title: "headline " + i, description: "d", source: "Src", published_at: "2026-12-29T14:00:00Z", url: "u" }));
    return { ok: true, status: 200, json: async () => ({ data }), text: async () => JSON.stringify({ data }) }; }
  net.alpaca.push(url);
  if (net.alpacaMode === "drop") throw Object.assign(new Error("Premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" });
  if (net.alpacaMode === "html") return { ok: false, status: 503, text: async () => "<html>bad gateway</html>" };
  if (net.alpacaMode === "badjson") return { ok: true, status: 200, text: async () => "not json" };
  if (net.alpacaMode === "nolist") return { ok: true, status: 200, text: async () => JSON.stringify({ message: "forbidden" }) };
  if (net.alpacaMode === "news") return { ok: true, status: 200, text: async () => JSON.stringify({ news: [{ headline: "SPY rises", summary: "", created_at: "2026-12-29T14:00:00Z" }] }) };
  return { ok: true, status: 200, text: async () => JSON.stringify({ news: [] }) }; } };
const M = require(H.R("market.js")), S = require(H.R("state.js")).state;
const use = () => M.mxUsage();

(async () => {
  try {
    H.ok(SHIPPED_OFF, "as shipped, Marketaux is switched off (this file tests the budget behind the switch)");
    H.ok(M.MX_BUDGET * 2 <= 90 && M.MX_TICKER_MAX < M.MX_BUDGET && M.MX_BUDGET >= 24 + M.MX_TICKER_MAX,
      "two running copies of the bot stay under the plan's 100 requests a day, and one copy's budget covers the hourly headlines (24) plus the per-ticker share");

    // =============== the hourly headlines ===============
    let a = await M.getMarketauxNews(), b = await M.getMarketauxNews();
    H.ok(a.length === 3 && b === a && net.mx.length === 1 && use().macro === 1 && use().n === 1 && use().day === "2026-12-29", "headlines: one request, counted under 'macro'; the second call inside the hour is served from the cache");
    NOW += 59 * MIN; await M.getMarketauxNews();
    H.ok(net.mx.length === 1, "59 minutes later: still the cache");
    NOW += 2 * MIN; await M.getMarketauxNews();
    H.ok(net.mx.length === 2 && use().macro === 2, "61 minutes later: one new request");
    // an answer with no articles is an answer (it was asked again on every call)
    NOW += 61 * MIN; net.mxArticles = 0; const e1 = await M.getMarketauxNews(), n1 = net.mx.length; await M.getMarketauxNews(); await M.getMarketauxNews();
    H.ok(e1.length === 0 && net.mx.length === n1, "an answer with no articles in it is cached for the hour like any other (it was asked again on every call)");
    net.mxArticles = 3;
    // a failure waits before it is asked again, and the old headlines are served meanwhile
    NOW += 61 * MIN; await M.getMarketauxNews(); const good = net.mx.length;
    NOW += 61 * MIN; net.mxStatus = 500; const st = await M.getMarketauxNews(), f1 = net.mx.length; await M.getMarketauxNews(); NOW += 5 * MIN; await M.getMarketauxNews();
    H.ok(f1 === good + 1 && net.mx.length === f1 && st.length === 3 && use().stopped === false, "a failed request (500) serves the old headlines, is not repeated for ten minutes, and does not end the day");
    NOW += 6 * MIN; net.mxStatus = 200; await M.getMarketauxNews();
    H.ok(net.mx.length === f1 + 1, "after the ten minutes it is asked again");

    // =============== the per-ticker fallback ===============
    const t0 = net.mx.length, k0 = use().ticker;
    net.alpacaMode = "news"; const withNews = await M.getNewsForTicker("AAPL");
    H.ok(withNews.length === 1 && net.mx.length === t0, "Alpaca has news for the ticker: Marketaux is not asked");
    net.alpacaMode = "empty"; const fb = await M.getNewsForTicker("SPY");
    H.ok(fb.length === 3 && fb[0].headline === "headline 0" && net.mx.length === t0 + 1 && use().ticker === k0 + 1 && /search=S%26P%20500/.test(net.mx[net.mx.length - 1]), "Alpaca answers with an empty list: one Marketaux request (SPY is searched as 'S&P 500'), counted under 'ticker'");
    for (let i = 0; i < 5; i++) { NOW += 11 * MIN; await M.getNewsForTicker("SPY"); }                       // five more scans' worth, each past the 10-minute news cache
    H.ok(net.mx.length === t0 + 1, "the same ticker 11, 22, ... 55 minutes later: Alpaca is asked again each time, Marketaux is not (it was asked every 10 minutes)");
    NOW += 11 * MIN; await M.getNewsForTicker("SPY");
    H.ok(net.mx.length === t0 + 2 && use().ticker === k0 + 2, "after an hour it is asked once more");
    // a failed Alpaca read is not 'no news'
    for (const mode of ["html", "badjson", "nolist", "drop"]) { net.alpacaMode = mode; const r = await M.getNewsForTicker("T" + mode.toUpperCase()); H.ok(Array.isArray(r) && r.length === 0 && net.mx.length === t0 + 2, `Alpaca read fails (${mode}): no news is returned and Marketaux is NOT asked`); }
    // a ticker Marketaux has nothing for is not asked again inside the hour either
    net.alpacaMode = "empty"; net.mxArticles = 0; await M.getNewsForTicker("QQQ"); const q1 = net.mx.length; NOW += 11 * MIN; await M.getNewsForTicker("QQQ"); NOW += 11 * MIN; await M.getNewsForTicker("QQQ");
    H.ok(q1 === t0 + 3 && net.mx.length === q1, "a ticker Marketaux had nothing for is not asked again inside the hour");
    net.mxArticles = 3;
    // nor is one whose request never came back
    net.mxStatus = "throw"; const th = await M.getNewsForTicker("IWM"), w1 = net.mx.length; NOW += 11 * MIN; net.mxStatus = 200; await M.getNewsForTicker("IWM"); NOW += 11 * MIN; await M.getNewsForTicker("IWM");
    H.ok(Array.isArray(th) && th.length === 0 && net.mx.length === w1 && use().stopped === false, "a per-ticker request that never came back (timeout) is not repeated inside the hour, and does not end the day");

    // =============== the per-ticker share and the day's budget ===============
    let asked = 0; for (let i = 0; i < 40; i++) { const before = net.mx.length; await M.getNewsForTicker("ZZ" + i); if (net.mx.length > before) asked++; }
    H.ok(use().ticker === M.MX_TICKER_MAX && use().held >= 1 && net.mx.filter(u => /search=/.test(u)).length === M.MX_TICKER_MAX, `the per-ticker fallback stops at its share (${M.MX_TICKER_MAX}) however many tickers ask; the rest are counted as not sent`);
    const m0 = net.mx.length; NOW += 61 * MIN; await M.getMarketauxNews();
    H.ok(net.mx.length === m0 + 1, "the headlines still have their share after the per-ticker share is spent");
    let guard = 0; while (use().n < M.MX_BUDGET && guard++ < 200) { NOW += 61 * MIN; if (new RealDate(NOW).toISOString().slice(0, 10) !== use().day) break; await M.getMarketauxNews(); }
    // fill what is left of the day directly, then check nothing more goes out
    while (M.mxAllow("macro")) { /* spend the rest */ }
    const full = net.mx.length, dayNow = use().day; NOW = RealDate.parse(dayNow + "T23:30:00Z"); await M.getMarketauxNews(); await M.getNewsForTicker("LATE");
    H.ok(use().n === M.MX_BUDGET && net.mx.length === full && use().held > 0, `at the day's budget (${M.MX_BUDGET}) nothing more is sent by either caller, and the old headlines are served`);
    H.ok(S._mxUse && S._mxUse.n === M.MX_BUDGET && S._mxUse.day === dayNow, "the count lives in the saved state, so a restart does not start the day again from zero");

    // =============== a new day ===============
    NOW = RealDate.parse(dayNow + "T23:59:00Z") + 2 * MIN; const d2 = use();
    H.ok(d2.day !== dayNow && d2.n === 0 && d2.stopped === false && d2.held === 0, "the count starts again with the UTC day");
    NOW += 61 * MIN; await M.getMarketauxNews();
    H.ok(net.mx.length === full + 1 && use().macro === 1, "and requests go out again");

    // =============== the vendor says no ===============
    for (const code of [402, 429]) {
      NOW += 24 * 60 * MIN; use();                                                                         // a fresh day
      NOW += 61 * MIN; net.mxStatus = code; const before = net.mx.length; await M.getMarketauxNews();
      const afterFirst = net.mx.length; NOW += 61 * MIN; await M.getMarketauxNews(); net.alpacaMode = "empty"; await M.getNewsForTicker("R" + code); NOW += 3 * 61 * MIN; await M.getMarketauxNews();
      H.ok(afterFirst === before + 1 && net.mx.length === afterFirst && use().stopped === true && use().n === 1, `the vendor answers ${code}: that is the last request of the day, by either caller (it was asked again every call)`);
      net.mxStatus = 200;
    }
    NOW += 24 * 60 * MIN; const c0 = net.mx.length; await M.getMarketauxNews();
    H.ok(net.mx.length === c0 + 1 && use().stopped === false, "the next day starts clean after a refusal");
    // a refusal on the per-ticker path stops the headlines too
    NOW += 24 * 60 * MIN; use(); net.mxStatus = 402; await M.getNewsForTicker("REF"); const r0 = net.mx.length; NOW += 61 * MIN; await M.getMarketauxNews();
    H.ok(use().stopped === true && net.mx.length === r0, "a refusal met by the per-ticker fallback ends the headlines' requests for the day as well");
    net.mxStatus = 200;

    // =============== the health page carries the count ===============
    const src = require("fs").readFileSync(H.R("server.js"), "utf8"), u = M.mxUsage();
    H.ok(/marketaux:\s*\(\(\)\s*=>/.test(src) && u.budget === M.MX_BUDGET && u.per_ticker_max === M.MX_TICKER_MAX && ["day", "n", "macro", "ticker", "held", "stopped"].every(k => k in u), "/api/health reports the day's count: total, by caller, not sent, and whether the vendor refused");
    // no request leaves this module for Marketaux without passing the counter
    const msrc = require("fs").readFileSync(H.R("market.js"), "utf8"), sends = (msrc.match(/api\.marketaux\.com/g) || []).length, gates = (msrc.match(/mxAllow\("(macro|ticker)"\)/g) || []).length;
    const others = require("fs").readdirSync(H.R(".")).filter(f => /\.js$/.test(f) && f !== "market.js").filter(f => /api\.marketaux\.com/.test(require("fs").readFileSync(H.R(f), "utf8")));
    H.ok(sends === 2 && gates === 2 && others.length === 0, "the two places that call Marketaux both pass the counter, and no other file calls it (found elsewhere: " + others.join(",") + ")");
  } catch (e) { H.ok(false, "marketaux.test crashed: " + (e && e.stack || e)); }
  global.Date = RealDate;
  H.done();
})();
