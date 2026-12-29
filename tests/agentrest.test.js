// 12/18 (Harrison, on "an unfilled resting entry releases its budget after 30 minutes": "that's to long of a wait").
// On 12/17 a SPY pullback limit stood from 9:50 to 14:40, was moved up five times, never filled, and held half the budget.
//   1. An entry order that has stood REST_HOLD_MIN (10) minutes unfilled comes off the broker: it holds no budget, and code
//      watches the level instead. The clock belongs to the symbol and the side: moving the price does not restart it.
//   2. The review's count of notebook lines marked as hypotheses read 0 beside six lines written "H1 (1 day): ...".
// Same fake world as the other agent tests (tests/agentworld.js), on the build as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const C = require(H.R("constants.js"));
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, sysOf } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const trig = (watch, when, price, trade, action, stop, o) => Object.assign({ watch_symbol: watch, when, price, trade_symbol: trade, action, size_pct: 100, setup: "trend_pullback", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
// prices the test moves by hand: flat until it says otherwise
const world = (o) => { const L = Object.assign({ SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, (o && o.L) || {}), pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0(Object.assign({}, o, { pxFor })); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const rests = (w) => w.restOrders(), liveRests = (w) => rests(w).filter(o => o.status === "new");
const mkt = (w, sym, side) => w.posts.filter(b => b.symbol === sym && b.side === side && b.type !== "stop" && b.type !== "limit");
const packetAt = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet : null; };
const spyDip = (px) => trig("SPY", "below", px, "SPY", "long", px - 2);

(async () => {
  try {
    H.ok(C.AGENT_SLEEVE_REST_HOLD_MIN === 10 && A.CFG.REST_HOLD_MIN === 10 && A.CFG.REST_ORDERS === true, "setting: an unfilled entry order holds budget for 10 minutes (AGENT_SLEEVE_REST_HOLD_MIN; 0 = until it is replaced)");

    // =============== a fill inside the ten minutes: nothing changes ===============
    let w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "buy the dip" } }) });
    w.autoRest = true; await w.run(540, 584); w.L.SPY = 718.9; await w.run(584.5, 586);
    { const s = S(w), p = s.book.SPY;
      H.ok(p && p.by === "resting order" && p.entryPx === 719 && p.qty === 22 && !s.restFreed && !(w.dels || []).length && mkt(w, "SPY", "buy").length === 0,
        "an entry order that fills inside its ten minutes is the position it always was: filled at the broker, at its price", JSON.stringify([p && [p.by, p.entryPx, p.qty], s.restFreed, w.dels])); }

    // =============== ten minutes unfilled: off the broker, budget free, the level watched by code ===============
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "buy the dip" } }) });
    await w.run(540, 589.5);
    { const s = S(w), p45 = packetAt(w, "9:45"), ts = p45 && p45.triggers_standing[0];
      H.ok(liveRests(w).length === 1 && s.trig[0].oid && ts && ts.rests_at_the_broker === "limit order, 22 shares" && ts.holds_budget_until === "9:50" && p45.budget.used_pct >= 49 && p45.budget.free_pct <= 51,
        "while it rests it holds its room, and the model is shown until when (9:40 + 10 min)", JSON.stringify([ts, p45 && p45.budget])); }
    await w.run(590, 596);
    { const s = S(w), t = s.trig[0], p55 = packetAt(w, "9:55"), ts = p55 && p55.triggers_standing[0], dj = A.eodDay(s, M(w));
      H.ok(liveRests(w).length === 0 && rests(w)[0].status === "canceled" && w.dels.includes(rests(w)[0].id) && t && !t.oid && t.qty == null && t.freed === 590 && s.restFreed === 1 && !(s.restDying || []).length,
        "at ten minutes unfilled the order is cancelled at the broker; its trigger stays in the list without an order", JSON.stringify([rests(w).map(o => o.status), t, s.restFreed]));
      H.ok(ts && ts.rests_at_the_broker === false && /^unfilled since 9:40: off the broker, holds no budget, watched by code$/.test(ts.freed) && ts.holds_budget_until === undefined && p55.budget.used_pct === 0 && p55.budget.free_pct === 100,
        "the next decision sees the whole budget free and is told why the order no longer rests", JSON.stringify([ts, p55 && p55.budget]));
      H.ok(s.log.some(l => /^9:50 entry order: the limit order to go long 22 SPY at 719 stood 10 min unfilled → off the broker, its budget is free, the level is watched by code$/.test(l)) && dj.counts.entry_orders_taken_off_unfilled === 1 && dj.setup.unfilled_entry_order_holds_budget_min === 10
        && s.decs.some(r => /SPY below 719 -> long SPY 100% \(unfilled: off the broker\)/.test(r.trig || "")),
        "the day's lines, the decisions file and the day file say so", JSON.stringify([s.log.filter(l => /entry order/.test(l)), dj.counts.entry_orders_taken_off_unfilled, dj.setup.unfilled_entry_order_holds_budget_min])); }
    // the level trades later: code enters at the market, as any trigger watched by code does
    w.L.SPY = 718.9; await w.run(596.5, 597.5);
    { const s = S(w), p = s.book.SPY;
      H.ok(p && p.by === "trigger order" && p.qty === 22 && p.stop === 717 && mkt(w, "SPY", "buy").length === 1 && w.restPosts.length === 1 && !s.trig.length,
        "when the level trades after that, code buys at the market with the stop that was set; no second resting order was sent", JSON.stringify([p && [p.by, p.qty, p.stop], mkt(w, "SPY", "buy").length, w.restPosts.length])); }

    // =============== moving the price does not restart the clock (12/17: moved up five times) ===============
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" }, "9:45": { triggers: [spyDip(719.4)], triggers_keep: false, reason: "closer" },
      "9:50": { triggers: [spyDip(719.6)], triggers_keep: false, reason: "closer still" }, "9:55": { triggers: [spyDip(719.7)], triggers_keep: false, reason: "and again" } }) });
    await w.run(540, 589.5);
    { const s = S(w);
      H.ok(w.restPosts.length === 2 && liveRests(w).length === 1 && +liveRests(w)[0].limit_price === 719.4 && s.trig[0].since === 580 && s.trig[0].setM === 585,
        "inside the ten minutes a moved order is a new order at the broker, and it keeps the time the idea was first set", JSON.stringify([w.restPosts.length, s.trig[0]])); }
    await w.run(590, 597);
    { const s = S(w), t = s.trig[0], ts = packetAt(w, "9:55").triggers_standing[0];
      H.ok(w.restPosts.length === 2 && liveRests(w).length === 0 && t.price === 719.7 && !t.oid && t.since === 580 && t.freed === 590 && s.restFreed === 1 && /^unfilled since 9:40/.test(ts.freed) && ts.rests_at_the_broker === false
        && s.decs.some(r => /SPY below 719\.6 -> long SPY 100% \(unfilled: off the broker\)/.test(r.trig || "")),
        "after ten minutes from the FIRST order, the same idea at a new price is not sent to the broker again: watched by code, holding nothing, counted once", JSON.stringify([w.restPosts.length, t, s.restFreed, ts])); }

    // =============== it filled while it was coming off ===============
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" } }) });
    await w.run(540, 589.5); w.cancelStuck = true; await w.run(590, 590.5);
    { const s = S(w);
      H.ok(liveRests(w).length === 1 && (s.restDying || []).length === 1 && s.restDying[0].oid === rests(w)[0].id && !s.trig[0].oid, "the cancel is not confirmed yet: the order is remembered until the broker reports it dead");
      w.L.SPY = 718.9; await w.run(591, 591.5);
      H.ok(!s.book.SPY && mkt(w, "SPY", "buy").length === 0 && s.trig.length === 1, "the level trades meanwhile: code does NOT buy at the market while the order may have filled (no double position)", JSON.stringify([Object.keys(s.book), mkt(w, "SPY", "buy").length]));
      w.fillRest(rests(w)[0].id, 719); await w.run(592, 592.5);
      const p = s.book.SPY;
      H.ok(p && p.by === "resting order" && p.entryPx === 719 && p.qty === 22 && p.stop === 717 && mkt(w, "SPY", "buy").length === 0 && !s.trig.length && !(s.restDying || []).length,
        "it had filled: booked once, at its fill, with its stop; the level watched in its place is dropped", JSON.stringify([p && [p.by, p.entryPx, p.qty], s.trig, mkt(w, "SPY", "buy").length])); }
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" } }) });
    await w.run(540, 589.5); w.cancelStuck = true; await w.run(590, 590.5); w.L.SPY = 718.9; await w.run(591, 591.5); w.cancelStuck = false; await w.run(592, 593);
    { const s = S(w), p = s.book.SPY;
      H.ok(p && p.by === "trigger order" && p.qty === 22 && mkt(w, "SPY", "buy").length === 1 && rests(w)[0].status === "canceled" && !(s.restDying || []).length,
        "it had not filled: once the broker reports the order dead, code takes the level at the market", JSON.stringify([p && [p.by, p.qty], rests(w).map(o => o.status)])); }

    // =============== the budget it held is used by another trade ===============
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719), trig("DIA", "below", 467, "DIA", "long", 465.7)], triggers_keep: false, reason: "two dips" },
      "9:45": { orders: [order("GLD", "long", 286)], reason: "one now" }, "9:55": { orders: [order("TLT", "long", 85.9)], reason: "another" } }) });
    await w.run(540, 586);
    { const s = S(w), g = s.book.GLD, used = packetAt(w, "9:45").budget.used_pct;
      H.ok(used >= 98 && (!g || g.qty <= 1), "inside the ten minutes two resting orders hold the whole budget, and a trade decided now gets what is left (12/17's five hours)", JSON.stringify([used, g && g.qty, s.log.slice(-2)])); }
    await w.run(586.5, 596);
    { const s = S(w), t = s.book.TLT, p55 = packetAt(w, "9:55");
      H.ok(s.restFreed === 2 && liveRests(w).length === 0 && p55.budget.used_pct <= 2 && t && t.qty === 160 && s.trig.length === 2 && s.trig.every(x => !x.oid && x.freed === 590),
        "at ten minutes both come off; the next trade is sized in full from its stop ($80 over a 0.50 stop = 160 shares)", JSON.stringify([s.restFreed, p55.budget, t && t.qty])); }
    w.L.SPY = 718.9; await w.run(596.5, 597); w.L.DIA = 466.9; await w.run(597.5, 598.5);
    { const s = S(w), b = s.book, usedUsd = Object.values(b).reduce((a, p) => a + p.qty * p.entryPx, 0);
      H.ok(b.SPY && b.SPY.qty === 22 && b.SPY.by === "trigger order" && usedUsd <= 0.40 * 80000 + 1 && (!b.DIA || b.DIA.qty < 34) && !s.trig.length,
        "the freed levels still trade if they come, each sized from the budget free at that moment: the budget is never passed", JSON.stringify([Object.entries(b).map(([k, p]) => [k, p.qty, p.by]), Math.round(usedUsd)])); }

    // =============== an opening order's clock starts at the bell; an idea dropped and set again starts afresh; off = as before ===============
    A._reset();
    w = world({ planScript: () => ({ day_type: "range", playbook: "p", notebook: "", opening_orders: [trig("SPY", "above", 721, "SPY", "long", 719)] }), script: () => D({}) });
    await w.run(540, 579.5);
    { const s = S(w); H.ok(liveRests(w).length === 1 && s.trig[0].oid && s.trig[0].setM < 570, "an opening order set before the bell rests through the first ten minutes of the session", JSON.stringify(s.trig[0])); }
    await w.run(580, 580.5);
    { const s = S(w); H.ok(liveRests(w).length === 0 && !s.trig[0].oid && s.trig[0].freed === 580 && s.restFreed === 1, "and comes off at 9:40, ten minutes after the open, not ten minutes after the plan wrote it", JSON.stringify(s.trig[0])); }
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" }, "9:55": { triggers: [], triggers_keep: false, reason: "drop it" }, "10:00": { triggers: [spyDip(719)], triggers_keep: false, reason: "again" } }) });
    await w.run(540, 604);
    { const s = S(w), ts = packetAt(w, "10:05") || {};
      H.ok(w.restPosts.length === 2 && liveRests(w).length === 1 && s.trig[0].oid && s.trig[0].since === undefined && s.trig[0].freed === undefined && s.restFreed === 1,
        "an idea the model dropped and set again later is a new order with its own ten minutes", JSON.stringify([w.restPosts.length, s.trig[0]])); }
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" }, "9:55": { triggers: [spyDip(719.2), trig("SPY", "above", 721, "SPY", "long", 719.5, { setup: "breakout" })], triggers_keep: false, reason: "or the break" } }) });
    await w.run(540, 597);
    { const s = S(w), lr = liveRests(w), dip = s.trig.find(t => t.when === "below"), brk = s.trig.find(t => t.when === "above");
      H.ok(w.restPosts.length === 2 && lr.length === 1 && lr[0].type === "stop" && +lr[0].stop_price === 721 && dip && !dip.oid && dip.freed === 590 && dip.since === 580 && brk && brk.oid && brk.since === undefined && s.restFreed === 1,
        "the clock is the idea's: an old dip order that came off does not stop a NEW breakout order in the same symbol from resting at the broker", JSON.stringify([w.restPosts.length, lr.map(o => o.type), dip, brk])); }
    A._reset();
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719), trig("DIA", "below", 467, "DIA", "long", 465.7)], triggers_keep: false, reason: "two dips" }, "9:55": { orders: [order("SPY", "long", 718)], reason: "buy it here instead" } }) });
    await w.run(540, 596);
    { const s = S(w);
      H.ok(s.book.SPY && s.book.SPY.by === "strong model" && s.trig.length === 1 && s.trig[0].trade === "DIA" && s.trig[0].freed === 590,
        "the model buys the symbol itself: the order that had come off unfilled there is dropped, as a resting one would be; the other stays", JSON.stringify(s.trig.map(t => [t.trade, t.freed]))); }
    A._reset(); A.CFG.REST_HOLD_MIN = 0;
    w = world({ script: byTime({ "9:40": { triggers: [spyDip(719)], triggers_keep: false, reason: "dip" } }) });
    await w.run(540, 640);
    { const s = S(w), pk = packetAt(w, "10:35"), ts = pk.triggers_standing[0];
      H.ok(liveRests(w).length === 1 && s.trig[0].oid && !s.restFreed && !(w.dels || []).length && pk.budget.used_pct >= 49 && !("holds_budget_until" in ts) && !("freed" in ts) && A.eodDay(s, M(w)).counts.entry_orders_taken_off_unfilled === undefined,
        "switched off (0): an order rests and holds its room until it is replaced, and nothing new is shown or said", JSON.stringify([liveRests(w).length, pk.budget, ts])); }
    A.CFG.REST_HOLD_MIN = 10;

    // =============== what the model and the tab are told ===============
    A._reset();
    w = world({ script: () => D({}) }); await w.run(540, 581);
    { const sys = sysOf(w.modelCalls[0].body), html = fs.readFileSync(H.R("public/index.html"), "utf8");
      H.ok(/It holds budget for 10 minutes only, counted for that symbol, side and kind of level \(a dip or a break\) from when you first set it \(moving its price does not restart the clock; `holds_budget_until`\)\. After that it comes off the broker and holds nothing \(`freed`\)/.test(sys) && /an old unfilled order is never a reason to pass on another trade/.test(sys),
        "the decision prompt states the rule and what follows from it");
      H.ok(/holds budget until \$\{esc\(g\.holdsUntil\)\}/.test(html) && /unfilled since \$\{esc\(g\.freed\)\}: off the broker, holds no budget, watched by code/.test(html), "the Agent tab shows until when a waiting order holds budget, and when it no longer does"); }

    // =============== the hypothesis counter ===============
    { const nb = ["NOTEBOOK after 12/17. Record: 52 trades.", "", "HISTORY (2y daily): SPY gap up 1%+ fills 22% (n=23).", "", "RULES", "1. RULE (before 10:30: 16 trades, -15.6): one index position by trigger.", "2. RULE (rel_weakness shorts 13, -26.7): no stock shorts on a gap-up.",
        "3. RULE (stocks entered late 18, -24.5): no stock bought at its high.", "4. RULE (held >60 min 17, +18.1): time limit 120 min.", "5. One tape idea = one fund + one stock at most.", "HYPOTHESES", "H1 (1 day): 1%+ gap: SPY pm-high breakout trigger at open.",
        "H2 (1 day): a dead limit must not hold budget.", "H3 (replay 15): 40bp trail on the rest.", "H4 (1 day): TLT/GLD own-level break.", "H5 (1 day): a shelf-break trigger in ONE leader.", "H6 (12/16): SPY reclaims VWAP: flip by trigger."].join("\n");
      const c = A.markedLines(nb), c2 = A.markedLines("HYPOTHESIS (1 day): x\n- HYPOTHESIS (1 day): y. A RULE needs 10 trades, this is a HYPOTHESIS.\nRULE (12 trades): z\nR2 (14 trades): q\nHOLD the line\nH2O is water"), c0 = A.markedLines(""), c3 = A.markedLines("H2/H7 (3 days): a\n- H1, H4: b\nR1/R3 (12 trades): c\nH2O/H3 is not one\nHalf/H2 (x)");
      H.ok(c3.hypothesis === 2 && c3.rule === 1, "a line naming several at once counts once (H2/H7 (3 days): ...)");
      H.ok(c.rule === 4 && c.hypothesis === 6, "12/17's notebook: four lines marked RULE and six written H1..H6 are counted as 4 and 6 (it read 4 and 0)", JSON.stringify(c));
      H.ok(c2.hypothesis === 2 && c2.rule === 3 && c0.rule === 0 && c0.hypothesis === 0, "counted by line: the full word still counts, a line counts once, and words that only begin with H do not", JSON.stringify([c2, c0])); }
  } catch (e) { H.ok(false, "agentrest.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
