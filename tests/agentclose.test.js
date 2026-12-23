// 12/23 (Harrison: "fix these").
// 1. The 15:55 closing orders took their reference ("decision") price from the close of the newest 5-minute bar: one print. On
//    12/22 that was $387.17 for AVGO; the order filled at $388.742 eleven seconds later. The position was filed at +44.39 bp where
//    its two pieces made +64.73, and its held-to-end, ladder and own-distance replays ended at the same price. The reference is now
//    the last trade, the middle of the quote where the last trade is far from it, and the bar only when neither can be read. The
//    filed row is restated once.
// 2. Under the ladder nothing times a position out, yet the agent closed five positions by hand at exactly the minutes it had
//    stated (12/21, 12/22), and the move went on after each. The prompt now forbids that, and its exit record counts such closes
//    against the ladder left alone.
// Same fake world as the other agent tests (tests/agentworld.js), on the build as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, sysOf } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const world = (script) => { const L = { SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0({ script, pxFor }); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 0.011 : tol);
const longAt940 = (p) => (p.time_et === "9:40" ? D({ orders: [order("SPY", "long", 712.8)], reason: "long" }) : D({}));
// the day of 12/22 in small: the last 5-minute bar closes on a print 40 bp under the market; the last trade, the quote and the fill are at the market
const lastBarOff = (w, sym, off) => { const d0 = w.io.data; w.io.data = async (p) => { const r = await d0(p);
  if (/timeframe=5Min/.test(p) && r && r.body && r.body.bars && !/end=/.test(p.split("start=")[0])) { const bs = Array.isArray(r.body.bars) ? r.body.bars : r.body.bars[sym]; if (bs && bs.length && w.now >= w.offFrom) bs[bs.length - 1] = Object.assign({}, bs[bs.length - 1], { c: off }); }
  return r; }; };
const closeTrade = (w) => S(w).trades.filter(t => /close/.test(t.reason)).pop();

(async () => {
  try {
    // =============== 1. the reference price of the closing orders ===============
    H.ok(A.CFG.CLOSE_REF_MAX_BP === 20, "setting: a last trade more than 20 bp outside the quote is not taken as the closing reference");
    let w = world(longAt940);
    await w.run(540, 950); w.L.SPY = 723.6; w.offFrom = w.now; lastBarOff(w, "SPY", 720.7);
    await w.run(950, 961);
    { const t = closeTrade(w), bp = (723.6 / 720 - 1) * 1e4;
      H.ok(t && t.exitM === 955 && near(t.exitRef, 723.6) && near(t.refBp, bp, 0.2) && !near(t.exitRef, 720.7, 1), "the last bar closes on a print 40 bp under the market: the closing order's reference is the last trade (723.60), not the bar (720.70), and the position is booked at what it made", JSON.stringify(t && [t.exitRef, t.refBp, t.exitM])); }
    // the last trade is the stray print: the middle of the quote is taken
    A._reset(); w = world(longAt940);
    await w.run(540, 950); w.L.SPY = 723.6;
    { const d0 = w.io.data; let on = false; w.strayOn = () => { on = true; };
      w.io.data = async (p) => { const r = await d0(p); if (on && /trades\/latest/.test(p) && r.body) { if (r.body.trade) r.body.trade.p = 720.7; if (r.body.trades && r.body.trades.SPY) r.body.trades.SPY.p = 720.7; } return r; }; }
    // (the stray print is served only to the closing read, so the watch before 15:55 does not act on it)
    { const refs0 = await A.closeRefs(["SPY"], { SPY: 720.7 }, w.now); H.ok(near(refs0.SPY, 723.6), "closeRefs: last trade and quote agree, and the bar is ignored", JSON.stringify(refs0)); }
    w.strayOn();
    { const now = w.now + 30000, refs = await A.closeRefs(["SPY", "DIA"], { SPY: 720.0, DIA: 460 }, now);
      H.ok(near(refs.SPY, 723.6, 0.02) && near(refs.DIA, 468), "closeRefs: a last trade 40 bp from the middle of the quote is set aside for the middle; a symbol whose last trade is near its quote keeps the last trade", JSON.stringify(refs)); }
    // 19 bp is inside the limit, 21 bp is outside
    A._reset(); w = world(longAt940); await w.run(540, 600);
    { const d0 = w.io.data; let px = null; w.io.data = async (p) => { const r = await d0(p); if (px && /trades\/latest/.test(p) && r.body && r.body.trades && r.body.trades.SPY) r.body.trades.SPY.p = px; if (px && /trades\/latest/.test(p) && r.body && r.body.trade) r.body.trade.p = px; return r; };
      px = +(720 * (1 - 19 / 1e4)).toFixed(2); const a = await A.closeRefs(["SPY", "DIA"], {}, w.now + 60000);
      px = +(720 * (1 - 21 / 1e4)).toFixed(2); const b = await A.closeRefs(["SPY", "DIA"], {}, w.now + 120000);
      // a wide quote: a trade inside it stands (measured from the middle it would have been set aside)
      w.spreadBp = { SPY: 300 }; px = +(720 * (1 - 120 / 1e4)).toFixed(2); const c = await A.closeRefs(["SPY", "DIA"], {}, w.now + 180000);
      px = +(720 * (1 - 190 / 1e4)).toFixed(2); const d = await A.closeRefs(["SPY", "DIA"], {}, w.now + 240000);
      w.spreadBp = null; px = null;
      H.ok(near(a.SPY, 720 * (1 - 19 / 1e4)) && near(b.SPY, 720, 0.02), "closeRefs: a last trade 19 bp from the quote stands; at 21 bp the middle of the quote is taken", JSON.stringify([a.SPY, b.SPY]));
      H.ok(near(c.SPY, 720 * (1 - 120 / 1e4)) && near(d.SPY, 720, 0.02), "closeRefs: with a quote 300 bp wide a trade inside it stands; one 40 bp under the bid gives way to the middle", JSON.stringify([c.SPY, d.SPY])); }
    // what is left when a source cannot be read
    { w.tradeDown = true; const a = await A.closeRefs(["SPY", "DIA"], { SPY: 700, DIA: 400 }, w.now + 380000);
      w.quotesDown = true; const b = await A.closeRefs(["SPY", "DIA"], { SPY: 700, DIA: 400 }, w.now + 440000);
      w.tradeDown = false; const c = await A.closeRefs(["SPY", "DIA"], { SPY: 700, DIA: 400 }, w.now + 500000);
      const d = await A.closeRefs([], { SPY: 700 }, w.now), e = await A.closeRefs(["SPY", "DIA"], null, w.now + 500000);
      w.tradeDown = true; const f = await A.closeRefs(["SPY", "DIA"], {}, w.now + 560000);
      H.ok(near(a.SPY, 720, 0.02) && near(a.DIA, 468, 0.02) && b.SPY === 700 && b.DIA === 400 && near(c.SPY, 720) && near(c.DIA, 468) && Object.keys(d).length === 0 && near(e.SPY, 720) && f.SPY === null && f.DIA === null,
        "closeRefs: no last trade -> the middle of the quote; neither -> the bar; no quote -> the last trade; nothing at all -> null (the exit then falls back as before); it never throws", JSON.stringify([a, b, c, d, e, f])); }
    // the whole close with both live sources down: as it was before, on the bar
    A._reset(); w = world(longAt940);
    await w.run(540, 950); w.L.SPY = 723.6; await w.run(950, 954.4); w.tradeDown = true; w.quotesDown = true; await w.run(954.5, 961);
    { const t = closeTrade(w); H.ok(t && S(w).pos === 0 && w.broker.qty === 0 && t.exitRef > 0, "last trades and quotes both down at 15:55: the position is still closed and booked, on the bar's price as before", JSON.stringify(t && [t.exitRef, t.refBp])); }
    // an ordinary close: nothing else moved
    A._reset(); w = world(longAt940); await w.run(540, 961);
    { const t = closeTrade(w); H.ok(t && near(t.exitRef, 720) && near(t.refBp, 0, 0.05) && S(w).pos === 0 && !S(w).halt, "an ordinary day: the close is booked at the market, flat at the broker and in the book", JSON.stringify(t && [t.exitRef, t.refBp])); }

    // =============== the filed AVGO row of 12/22 ===============
    A._reset();
    { const K = A.REPLAY_KEYS(), V = { hold: 20.45, lad: 20.45, own: 20.45, old: 28.47, a40: 29.36, o40: 29.36, a20: 49.36, o20: 49.36, a80: 20.45, o80: 20.45 }, rx = K.map(k => (V[k] != null ? V[k] : null));
      const row = { day: "2026-12-22", sym: "AVGO", dir: 1, mins: 155, refBp: 44.39, retBp: 66.5, em: 800, why: "close", sd: -60, ld: 1, tl: 120, aC: 42.88, rx: rx.slice(), rxT: 1 };
      const other = { day: "2026-12-22", sym: "NVDA", dir: 1, mins: 120, refBp: -30.1, em: 700, why: "model", sd: -50, ld: 1, tl: 120, aC: 12, rx: rx.slice(), rxT: 1 };
      const sameSymOtherDay = { day: "2026-12-21", sym: "AVGO", dir: 1, mins: 50, refBp: 44.39, em: 700, why: "model", sd: -50, ld: 1, rx: rx.slice(), rxT: 1 };
      const mem = { trades: [sameSymOtherDay, other, row] }, logs = [], log = (k, m) => logs.push(m);
      await A.ladderPrep(mem, log);
      const i = (k) => K.indexOf(k);
      H.ok(row.refBp === 64.73 && row.aC === 2.27 && row.rx[i("hold")] === 61.13 && row.rx[i("lad")] === 61.13 && row.rx[i("own")] === 61.13 && row.rx[i("old")] === 28.47 && row.rx[i("a40")] === 29.36 && row.rx[i("o40")] === 29.36 && row.rx[i("a20")] === 49.36 && row.rx[i("a80")] === 61.13 && row.rx[i("o80")] === 61.13 && /40 bp under the fill/.test(row.fx) && row.retBp === 66.5,
        "12/22's AVGO row is restated: +44.39 -> +64.73 bp, every replay that ran to the 15:55 price -> +61.13, the move after the exit -> +2.27; the stated-exits replay (ended 15:21), the trails that were hit and the fill result stand", JSON.stringify(row));
      { const r2 = { day: "2026-12-22", sym: "AVGO", dir: 1, refBp: 44.39, aC: 10, rx: null }; await A.ladderPrep({ trades: [r2] }, () => {}); H.ok(r2.refBp === 64.73 && r2.aC === 10 && r2.rx === null && r2.fx, "a row without replays, or with another after-move figure: the result is restated and the rest left as found", JSON.stringify(r2)); }
      H.ok(other.refBp === -30.1 && other.aC === 12 && !other.fx && sameSymOtherDay.refBp === 44.39 && !sameSymOtherDay.fx && logs.filter(m => /AVGO of 12\/22 restated from \+44\.39 to \+64\.73 bp/.test(m)).length === 1, "no other row is touched, and the restatement is logged once", JSON.stringify(logs));
      const snap = JSON.stringify(row); await A.ladderPrep(mem, log);
      H.ok(JSON.stringify(row) === snap && logs.filter(m => /AVGO of 12\/22 restated/.test(m)).length === 1, "a second pass changes nothing");
      // the arithmetic, from the day's trade file: entry reference 386.3799, piece 1 out at 389.02, piece 2 filled at 388.742
      const p1 = (389.02 / 386.3799 - 1) * 1e4, p2 = (388.742 / 386.3799 - 1) * 1e4, cl = 387.17 * (1 + 42.88 / 1e4);
      H.ok(near(p1, 68.33, 0.01) && near(p2, 61.13, 0.01) && near((p1 + p2) / 2, 64.73, 0.01) && near((cl / 388.742 - 1) * 1e4, 2.27, 0.05), "the restated figures are the trade file's own: (68.33 + 61.13) / 2 = 64.73, and the close 388.83 is +2.27 bp from the fill", JSON.stringify([p1, p2, cl])); }

    // =============== 2. closing by hand at the stated time ===============
    { const sys = sysOf(w.modelCalls.find(c => c.packet && c.packet.time_et === "9:40").body);
      H.ok(/do NOT close a position because the\s+minutes you stated have passed/.test(sys) && /`time_stop_min` is a figure that is scored against the ladder, not a plan to act on/.test(sys) && /A close of your own\s+needs a reason other than the clock, named in `reason`: what has changed since you entered/.test(sys) && /or the trade it makes room for in the same decision\. That it has had its time is not one: the stop and the ladder decide\./.test(sys) && !/a trade that is going nowhere is yours to close/.test(sys),
        "the decision prompt: a position is not closed because its stated minutes have passed; a close by hand needs a reason other than the clock, named"); }
    { const K = A.REPLAY_KEYS(), iL = K.indexOf("lad"), rx = (lad) => K.map((k, i) => (i === iL ? lad : null));
      const T = (o) => Object.assign({ day: "2026-12-22", sym: "X", dir: 1, sd: -50, ld: 1, why: "model", tl: 120, mins: 120, refBp: -10 }, o);
      const five = [T({ sym: "TLT", refBp: -40.2, rx: rx(-30), aC: 25 }), T({ sym: "NVDA", refBp: -36.6, mins: 121, rx: rx(-31.1), aC: 14 }), T({ sym: "XOM", refBp: -30, mins: 118, rx: rx(-20), aC: 9 }), T({ sym: "IWM", refBp: 12, mins: 126, aC: -4 }), T({ sym: "GLD", refBp: 5, mins: 114 })];
      const not = [T({ sym: "A", mins: 60 }), T({ sym: "B", mins: 127 }), T({ sym: "C", why: "ladder" }), T({ sym: "D", why: "close" }), T({ sym: "E", tl: undefined }), T({ sym: "F", ld: undefined }), T({ sym: "G", why: "stop" })];
      const h = A.handCloses(five.concat(not)), xr = A.exitRecord(five.concat(not));
      H.ok(h && h.positions === 5 && near(h.what_they_made_mean_bp, (-40.2 - 36.6 - 30 + 12 + 5) / 5) && near(h.the_ladder_left_alone_mean_bp, (-30 - 31.1 - 20) / 3) && h.after_the_close_by_hand.measured === 4 && h.after_the_close_by_hand.went_on_your_way_to_the_close === 3 && near(h.after_the_close_by_hand.mean_bp, (25 + 14 + 9 - 4) / 4),
        "the count: positions under the ladder that the model closed itself within 6 minutes of its stated time; what they made, the ladder left alone on those that have a replay, and how many went on its way afterwards", JSON.stringify(h));
      H.ok(xr && JSON.stringify(xr.closed_by_hand_at_the_stated_time) === JSON.stringify(h), "the model is shown it in your_exits", JSON.stringify(xr && Object.keys(xr)));
      H.ok(A.handCloses(not) === undefined && A.handCloses([]) === undefined && A.handCloses(null) === undefined && A.handCloses([T({ rx: undefined, aC: undefined })]).the_ladder_left_alone_mean_bp === null && A.handCloses([T({})]).after_the_close_by_hand === null,
        "none such -> the line is absent; no replay or no after-move yet -> null, not a zero");
      const lad0 = A.CFG.LADDER; A.CFG.LADDER = false; const off = A.handCloses(five); A.CFG.LADDER = lad0;
      H.ok(off === undefined, "ladder off: no such line"); }
  } catch (e) { H.ok(false, "no exception", e && e.stack); }
  H.done();
})();
