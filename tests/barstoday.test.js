// 12/22: a daily series fetched at the open ends at the prior session (Alpaca has no bar for today yet), and it used to be
// cached for 60 minutes. Readers that take the last bar as today and the one before it as yesterday were a day off:
//   12/18  the macro-reversal rule closed a fresh fade put eight times in nine minutes on the PRIOR day's +3.3%;
//   12/21  "Yesterday SPY moved +3.3%" and "strong pre-market +1.8%" on a +0.73% gap, 9:30-10:17.
// This file drives the real broker module with a stand-in network and a stand-in clock.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
// ---- a clock the test sets (ET times on Monday 2026-12-21, EST = UTC-5) ----
const RealDate = Date; let NOW = RealDate.parse("2026-12-21T14:30:05Z");
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
const et = (hh, mm, ss = 0, day = "2026-12-21") => RealDate.parse(`${day}T${String(hh + 5).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}Z`);
// ---- a network the test sets ----
const net = { calls: [], bars: [], mode: "ok" };
const nf = require.resolve("node-fetch");
require.cache[nf] = { id: nf, filename: nf, loaded: true, exports: async (url) => { net.calls.push(String(url));
  if (net.mode === "drop") throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  if (net.mode === "html") return { status: 503, text: async () => "<html>bad gateway</html>" };
  return { status: 200, text: async () => JSON.stringify({ bars: net.bars }) }; } };
const B = require(H.R("broker.js"));
const day = (d, c, o) => ({ t: `${d}T05:00:00Z`, o: o || c - 1, h: c + 2, l: c - 3, c, v: 1e6 });
const PRIOR = [day("2026-12-15", 700), day("2026-12-16", 696.2), day("2026-12-17", 719.14), day("2026-12-18", 727.39)];   // 12/17 was +3.3% on 12/16
const TODAY = day("2026-12-21", 731.5, 732.68);
const dailyCalls = () => net.calls.filter(u => /timeframe=1Day/.test(u)).length;

(async () => {
  try {
    // =============== the three helpers ===============
    NOW = et(9, 31);
    H.ok(B.barsEndToday(PRIOR.concat([TODAY])) === true && B.barsEndToday(PRIOR) === false && B.barsEndToday([]) === false && B.barsEndToday(null) === false && B.barsEndToday([{ c: 1 }]) === false
      && B.barsEndToday([{ t: "2026-07-06T04:00:00Z", c: 1 }], RealDate.parse("2026-07-06T15:00:00Z")) === true && B.barsEndToday([{ timestamp: "2026-12-21T05:00:00Z", c: 1 }]) === true,
      "barsEndToday: by the newest bar's own date in New York, summer or winter; an empty or undated series does not end today");
    H.ok(B.closeBefore(PRIOR, 1) === 727.39 && B.closeBefore(PRIOR, 2) === 719.14 && B.closeBefore(PRIOR.concat([TODAY]), 1) === 727.39 && B.closeBefore(PRIOR.concat([TODAY]), 2) === 719.14 && B.closeBefore([TODAY], 1) === null && B.closeBefore(null) === null,
      "closeBefore: the last completed session's close is Friday's whether or not today's bar has arrived (by position it was Thursday's until it did)");
    { const m1 = [{ o: 732.68, h: 733.3, l: 732.1, c: 732.9, v: 100 }, { o: 732.9, h: 733.1, l: 731.2, c: 731.4, v: 200 }], a = B.withToday(PRIOR, 731.4, m1), b = B.withToday(PRIOR, 731.4, []), c = B.withToday(PRIOR, 500, []), d = B.withToday(PRIOR.concat([TODAY]), 731.4, m1);
      H.ok(a.length === 5 && PRIOR.length === 4 && a[4].o === 732.68 && a[4].h === 733.3 && a[4].l === 731.2 && a[4].c === 731.4 && a[4].v === 300 && a[4].forming === true && B.barsEndToday(a) && a[3].c === 727.39
        && b.length === 5 && b[4].c === 731.4 && b[4].o === 731.4 && B.barsEndToday(b) && c === PRIOR && d.length === 5 && d[4] === TODAY,
        "withToday: today's bar is added from the 1-minute bars, or from the live price when there are none; a made-up price (500 against 727) adds nothing; a series that already ends today, and the series passed in, are left alone", JSON.stringify(a[4]));
      NOW = et(8, 50);
      H.ok(B.withToday(PRIOR, 731.4, m1) === PRIOR, "before the open nothing is added: the last bar IS the prior session then"); }

    // =============== the fetch at the open ===============
    NOW = et(9, 30, 5); net.bars = PRIOR;
    const a1 = await B.getStockBars("SPY", 5);
    H.ok(a1.length === 4 && a1[3].c === 727.39 && !B.barsEndToday(a1) && dailyCalls() === 1, "9:30:05: Alpaca has no bar for today yet; the series ends at Friday", JSON.stringify(a1.map(b => b.t.slice(5, 10))));
    NOW = et(9, 31, 30); net.bars = PRIOR.concat([TODAY]);
    const a2 = await B.getStockBars("SPY", 5);
    H.ok(a2 === a1 && dailyCalls() === 1, "9:31:30: inside two minutes the held series is still served (no burst of requests in the first minutes)");
    NOW = et(9, 32, 10);
    const a3 = await B.getStockBars("SPY", 5);
    H.ok(a3.length === 5 && B.barsEndToday(a3) && a3[4].c === 731.5 && a3[3].c === 727.39 && dailyCalls() === 2, "9:32:10: after two minutes it is fetched again and now ends today (it used to be held until 10:30)", JSON.stringify(a3.map(b => b.t.slice(5, 10))));
    NOW = et(10, 20); net.bars = [];
    H.ok((await B.getStockBars("SPY", 5)) === a3 && dailyCalls() === 2, "a series that ends today is held for the hour, as before");
    NOW = et(10, 33); net.bars = PRIOR.concat([day("2026-12-21", 729.1, 732.68)]);
    { const a4 = await B.getStockBars("SPY", 5); H.ok(a4 !== a3 && a4[4].c === 729.1 && dailyCalls() === 3, "and refreshed after it"); }

    // =============== a fetch that fails must not lose the series held ===============
    NOW = et(9, 30, 5); net.bars = PRIOR; const q1 = await B.getStockBars("QQQ", 5), c0 = dailyCalls();
    NOW = et(9, 33); net.mode = "drop";
    const q2 = await B.getStockBars("QQQ", 5);
    H.ok(q1.length === 4 && q2 === q1 && dailyCalls() > c0, "the connection drops on the second try: the series held is returned, not an empty one");
    net.mode = "html"; NOW = et(9, 36);
    H.ok((await B.getStockBars("QQQ", 5)) === q1, "an error page from every feed: the same");
    net.mode = "ok"; net.bars = PRIOR.concat([TODAY]); NOW = et(9, 39);
    H.ok(B.barsEndToday(await B.getStockBars("QQQ", 5)), "and it heals at the next good read");
    NOW = et(16, 30); const cA = dailyCalls();
    H.ok((await B.getStockBars("IWM", 5)).length === 0 && dailyCalls() === cA, "after the close nothing is fetched, as before");

    // =============== the readers ===============
    { const sc = fs.readFileSync(H.R("scanner.js"), "utf8"), rk = fs.readFileSync(H.R("risk.js"), "utf8"), ag = fs.readFileSync(H.R("agent.js"), "utf8");
      H.ok(/const spyBars = withToday\(_spyBarsRaw, spyPrice, spyIntraday\);/.test(sc) && /if \(!dryRunMode && spyBars\.length >= 2 && barsEndToday\(spyBars\)\) \{/.test(sc),
        "the scanner's SPY series gets today's bar before anything reads it, and the macro-reversal rule runs only on a series that ends today");
      H.ok(/const priceYest = closeBefore\(_pmBars, 1\)/.test(rk) && /const prevClose= closeBefore\(spyBars, 1\);/.test(ag), "the pre-market move and the agent tool's day change take the prior close by date");
      // the two days, with the figures from the logs: by position the rule saw +3.3%; by date it sees today's move
      NOW = et(9, 46, 0, "2026-12-18");
      const s18 = [day("2026-12-15", 700), day("2026-12-16", 696.2), day("2026-12-17", 719.14)], byPos = (s18[2].c - s18[1].c) / s18[1].c, fixed = B.withToday(s18, 721.6, []);
      const byDate = (fixed[fixed.length - 1].c - fixed[fixed.length - 2].c) / fixed[fixed.length - 2].c;
      H.ok(byPos > 0.025 && Math.abs(byPos - 0.033) < 0.001 && B.barsEndToday(s18) === false && B.barsEndToday(fixed) && byDate < 0.025 && Math.abs(byDate - 0.0034) < 0.0005,
        "12/18 at 9:46: by position the series said +3.3% (over the 2.5% line, so every put was closed); with today's bar it says +0.3%, and without one the rule does not run", JSON.stringify([+(byPos * 100).toFixed(2), +(byDate * 100).toFixed(2)])); }
  } catch (e) { H.ok(false, "barstoday.test crashed: " + (e && e.stack || e)); }
  global.Date = RealDate;
  H.done();
})();
