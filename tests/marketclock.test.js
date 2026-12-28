// 12/27: three faults in how the bot knows "the market is open" and "the session began here".
//   (1) The option book knew weekdays and the clock, not the exchange calendar: on 12/24 it scanned for three hours after the
//       1:00 pm close (41% of that day's telemetry rows), and on 12/25 it ran a whole "session" on a closed market.
//   (2) The 1-minute bar request began at 9:30:00 PLUS the current fraction of a second, so Alpaca left out the 9:30:00 bar:
//       the gap line's "open" was the 9:31 open (12/23 SPY 727.04 against a first print of 728.29; QQQ 666.53 against 668.00).
//   (3) VIXY's prior close came from prevDailyBar, which is two sessions back until today's daily bar exists (12/24 9:30:03:
//       16.67 where the right anchor gave 15.38), and a failed SPY quote became "$500".
// This file drives the real modules with a stand-in clock and a stand-in network.
"use strict";
const H = require("./helpers"); H.quiet();
const RealDate = Date; let NOW = RealDate.parse("2026-12-28T15:00:00.000Z");
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
const net = { calls: [], bars: [] };
const nf = require.resolve("node-fetch");
require.cache[nf] = { id: nf, filename: nf, loaded: true, exports: async (url) => { net.calls.push(String(url)); return { status: 200, text: async () => JSON.stringify({ bars: net.bars }) }; } };
const TT = require(H.R("tradingTime.js"));
const B = require(H.R("broker.js"));
const SG = require(H.R("signals.js"));
const VX = require(H.R("vixContext.js"));
const z = (s) => RealDate.parse(s);

(async () => {
  try {
    // =============== (1) open by the exchange calendar ===============
    const T = { "2026-12-28T14:29:59Z": false, "2026-12-28T14:30:00Z": true, "2026-12-28T20:59:59Z": true, "2026-12-28T21:00:00Z": false,   // a full Monday: 9:30:00 to 15:59:59
                "2026-12-24T14:30:00Z": true, "2026-12-24T17:59:59Z": true, "2026-12-24T18:00:00Z": false, "2026-12-24T19:30:00Z": false,   // 1:00 pm close
                "2026-11-27T17:59:00Z": true, "2026-11-27T18:00:00Z": false,                                                                // the Friday after Thanksgiving
                "2026-12-25T16:00:00Z": false, "2027-01-01T16:00:00Z": false, "2027-01-18T16:00:00Z": false,                               // closed days
                "2026-12-26T16:00:00Z": false, "2026-12-27T16:00:00Z": false,                                                               // weekend
                "2026-07-06T13:30:00Z": true, "2026-07-06T13:29:59Z": false, "2026-07-06T19:59:59Z": true, "2026-07-06T20:00:00Z": false,   // summer time: 9:30 ET = 13:30Z
                "2028-01-04T16:00:00Z": true };                                                                                              // a year the calendar does not list: weekdays
    const bad = Object.keys(T).filter(k => TT.isOpenNow(z(k)) !== T[k]);
    H.ok(bad.length === 0, "isOpenNow: 9:30:00 to 15:59:59 on a full day, to 12:59:59 on a 1:00 pm close, never on a holiday or weekend, summer and winter", bad.join(" "));
    const both = (iso) => { NOW = z(iso); return [B.isMarketHours(), SG.isMarketHours()]; };
    const bad2 = Object.keys(T).filter(k => { const r = both(k); return r[0] !== T[k] || r[1] !== T[k]; });
    H.ok(bad2.length === 0, "broker.isMarketHours and signals.isMarketHours both follow it (they were weekday + clock, and disagreed about 4:00:00 pm)", bad2.join(" "));
    H.ok(both("2026-12-24T18:00:01Z").join() === "false,false" && both("2026-12-25T15:00:00Z").join() === "false,false", "12/24 at 1:00:01 pm and 12/25 at 10:00 am: closed for the scan and for every data fetch");

    // =============== (2) the session's first bar ===============
    const open28 = z("2026-12-28T14:30:00.000Z"), openJul = z("2026-07-06T13:30:00.000Z");
    const frac = [0, 1, 412, 999].map(ms => B.sessionOpenMs(z("2026-12-28T15:10:07.000Z") + ms));
    H.ok(frac.every(v => v === open28) && B.sessionOpenMs(z("2026-12-28T14:30:00.000Z")) === open28 && B.sessionOpenMs(z("2026-12-28T20:59:59.999Z")) === open28
      && B.sessionOpenMs(z("2026-07-06T15:10:07.412Z")) === openJul && B.sessionOpenMs(z("2026-12-28T12:00:00.500Z")) === open28,
      "sessionOpenMs: exactly 9:30:00.000 ET whatever the current millisecond, winter and summer", frac.map(v => new RealDate(v).toISOString()).join(" "));
    NOW = z("2026-12-28T15:10:07.412Z"); net.calls.length = 0;
    net.bars = [0, 1, 2, 3, 4, 5].map(i => ({ t: new RealDate(open28 + i * 60000).toISOString().replace(".000Z", "Z"), o: 730 + i, h: 731 + i, l: 729 + i, c: 730.5 + i, v: 1000 }));
    const got = await B.getIntradayBars("SPY");
    const url = net.calls.find(u => /timeframe=1Min/.test(u)) || "";
    H.ok(/start=2026-12-28T14:30:00\.000Z/.test(decodeURIComponent(url)) && got.length === 6 && got[0].o === 730, "the 1-minute request starts at 14:30:00.000Z, so the 9:30 bar is in it (it started at 14:30:00.412Z, after that bar's stamp)", decodeURIComponent(url).slice(0, 160));
    NOW = z("2026-12-24T18:30:00Z"); net.calls.length = 0;
    const late = await B.getIntradayBars("QQQ");
    H.ok(Array.isArray(late) && late.length === 0 && net.calls.length === 0, "after the 1:00 pm close on 12/24 no 1-minute request is made at all");

    // =============== (3) VIXY's prior close; the SPY price when the quote fails ===============
    const bar = (d, c) => ({ t: `${d}T05:00:00Z`, c });
    const early = VX.prevFromSnap({ dailyBar: bar("2026-12-23", 17.97), prevDailyBar: bar("2026-12-22", 18.37) }, "2026-12-24");
    const later = VX.prevFromSnap({ dailyBar: bar("2026-12-24", 17.63), prevDailyBar: bar("2026-12-23", 17.97) }, "2026-12-24");
    H.ok(early.prev === 17.97 && early.date === "2026-12-23" && early.from === "dailyBar" && later.prev === 17.97 && later.date === "2026-12-23" && later.from === "prevDailyBar",
      "12/24 at 9:30:03 (no daily bar for today yet) and at 9:36 (there is one): the prior close is 12/23's 17.97 both times; it was 12/22's 18.37 at the open", JSON.stringify([early, later]));
    const ref = { asOf: "2026-12-23", vix: 15.66 };   // an illustrative Cboe close for the anchor arithmetic
    VX.setRef(ref);
    const rNew = VX.anchored(17.64, early.prev, early.date, { enabled: true }), rOld = VX.anchored(17.64, 18.37, "2026-12-22", { enabled: true });
    H.ok(rNew.source === "anchored" && Math.abs(rNew.value - 15.66 * 17.64 / 17.97) < 0.011 && rOld.source !== "anchored",
      "with the right date the estimate anchors to the latest Cboe close; with the stale one the dates do not match and it cannot", JSON.stringify([rNew.value, rNew.source, rOld.value, rOld.source]));
    VX.setRef(null);
    H.ok(VX.prevFromSnap({ prevDailyBar: bar("2026-12-23", 17.97) }, "2026-12-24").prev === 17.97 && VX.prevFromSnap({}, "2026-12-24").prev === null && VX.prevFromSnap(null, "2026-12-24").date === null
      && VX.prevFromSnap({ dailyBar: { c: 17.5 }, prevDailyBar: bar("2026-12-23", 17.97) }, "2026-12-24").prev === 17.97 && VX.prevFromSnap({ dailyBar: bar("2026-12-23", 0), prevDailyBar: bar("2026-12-22", 18.37) }, "2026-12-24").prev === 18.37,
      "a snapshot with no daily bar, an undated one or a zero close falls back to prevDailyBar; an empty snapshot gives nothing");
    H.ok(B.spyPriceOr(736.4, [{ c: 736.1 }], 735) === 736.4 && B.spyPriceOr(null, [{ c: 736.0 }, { c: 736.1 }], 735) === 736.1 && B.spyPriceOr(0, [], 735) === 735 && B.spyPriceOr(null, null, null) === null && B.spyPriceOr(undefined, [{ c: 0 }], 0) === null,
      "SPY price when the quote fails: the last 1-minute close, else the last live price, else nothing (it was $500)");
    const src = require("fs").readFileSync(H.R("scanner.js"), "utf8") + require("fs").readFileSync(H.R("market.js"), "utf8");
    H.ok(!/\|\|\s*500\b/.test(src), "no '|| 500' price is left in scanner.js or market.js");
  } catch (e) { H.ok(false, "marketclock.test crashed: " + (e && e.stack || e)); }
  global.Date = RealDate;
  H.done();
})();
