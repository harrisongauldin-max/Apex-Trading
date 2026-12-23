// 12/23: the options pricing view was missing at the 10:05 decision on 12/18, 12/21 and 12/22. The view is read again every 30 minutes;
// the read at 10:05 is the first after 10:00, so it also fetches the day's volatility forecast for both underlyings, and it ran past the
// 10 seconds a decision waits. The decision then got no view at all, although the 9:35 one was still held. It now gets the held view.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world } = require("./agentworld")(A, DAY);
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const mk = () => { const w = world({ script: () => hold }); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; w.fc = 0.16; return w; };
const at = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet.options_pricing : undefined; };
const slow = (w, ms) => { const f0 = w.optIO.forecast; w.optIO.forecast = async (...a) => { await new Promise(r => setTimeout(r, ms)); return f0(...a); }; };

(async () => {
  const wait0 = A.CFG.OPT_VIEW_WAIT_MS;
  try {
    // as it was meant to go: a forecast that answers in time
    let w = mk(); await w.run(540, 611);
    H.ok(at(w, "9:35").read_at.SPY === "9:35" && at(w, "10:00").read_at.SPY === "9:35" && at(w, "10:05").read_at.SPY === "10:05" && at(w, "10:05").forecast_realized_vol_today_pct.SPY === 16 && at(w, "10:05").rows.every(r => r[8] > 0),
      "a refresh that answers in time: the 10:05 decision gets the new view with the day's forecast, as before", JSON.stringify(at(w, "10:05").read_at));
    // the three days: the 10:05 refresh takes longer than a decision waits
    A._reset(); A.CFG.OPT_VIEW_WAIT_MS = 30;
    w = mk(); slow(w, 150); await w.run(540, 606); await H.sleep(500); await w.run(606.5, 611);   // the test's clock jumps; the slow read needs real time to finish, as it has between two decisions
    { const s = w.state._agentSleeve, v05 = at(w, "10:05"), v10 = at(w, "10:10"), row = s.decs.find(r => r.t === 605 || r.time === "10:05" || r.et === "10:05") || s.decs.filter(r => /strong/.test(r.who))[6];
      H.ok(v05 && v05.rows.length === 4 && v05.read_at.SPY === "9:35" && v05.read_at.QQQ === "9:35" && v05.forecast_realized_vol_today_pct === null && v05.rows.every(r => r[8] === null),
        "the refresh is slow: the 10:05 decision is sent the view it held from 9:35, marked with that time (it used to be sent none)", JSON.stringify(v05 && v05.read_at));
      H.ok(v10 && v10.read_at.SPY === "10:05" && v10.forecast_realized_vol_today_pct.SPY === 16 && v10.rows.every(r => r[8] > 0) && w.fcCalls.join() === "SPY,QQQ",
        "the slow read finishes on its own: the next decision has the 10:05 view with the forecast, and the forecast was fetched once", JSON.stringify([v10 && v10.read_at, w.fcCalls]));
      H.ok(w.modelCalls.filter(c => c.packet && /^(9:3|9:4|9:5|10:0|10:1)/.test(c.packet.time_et)).every(c => c.packet.options_pricing && c.packet.options_pricing.rows.length === 4) && !s.halt, "no decision of the morning went without a view"); }
    // nothing held yet: the first read of the day is the slow one
    A._reset(); A.CFG.OPT_VIEW_WAIT_MS = 30;
    w = mk(); { const r0 = w.optIO.rows; w.optIO.rows = async (...a) => { await new Promise(r => setTimeout(r, 150)); return r0(...a); }; }
    await w.run(540, 576);
    H.ok(at(w, "9:35") === null, "when the very first read is the slow one there is nothing held to send, and the decision goes ahead without a view, as before");
    A.CFG.OPT_VIEW_WAIT_MS = wait0;
    { const s = { day: DAY, thrift: true }; H.ok(A.pricingHeld(s) === null && A.pricingHeld({ day: "2026-12-10" }) === null, "nothing is sent in thrift mode, and another day's view is never used"); }
    // the cell in the decisions file
    H.ok(A.opxText({ rows: [["SPY", "today", "2026-12-23", 0, 729, null, 180, 0.25, null], ["SPY", "near", "2026-12-24", 1, 729, 14.2, 310, 0.43, 1.1]], read_at: { SPY: "9:35" } }) === "SPY today iv n/a move 0.25%; SPY near iv 14.2% move 0.43% implied/forecast 1.1 (read SPY 9:35)" && A.opxText(null) === "",
      "a same-day expiry has no implied vol from the broker: the cell says 'iv n/a' (it read 'iv null%' on about 70 rows a day)");
  } catch (e) { H.ok(false, "agentpricing.test crashed: " + (e && e.stack || e)); }
  A.CFG.OPT_VIEW_WAIT_MS = wait0;
  H.done();
})();
