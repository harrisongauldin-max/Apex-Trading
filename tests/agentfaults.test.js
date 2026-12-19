// 12/17 (Harrison: "Two faults from yesterday remain: the decision tool is too large for strict mode, and an unconfirmed exit
// is booked at an estimate. get working on this").
//   1. A refused strict schema steps down one level at a time, for that kind of request only, and the level that worked is remembered.
//   2. An exit, trim or add that was sent and not confirmed in time is booked, once the broker shows it, at its real fill, at the
//      minute it was sent and with the reason it was sent for; what is left of the position keeps its exits.
// Same fake world as the other agent tests (tests/agentworld.js), on the build as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
Object.assign(require(H.R("constants.js")), { AGENT_SLEEVE_LADDER: false });   // 12/19: this file tests the stop, target and time limit as armed before the ladder (tests/agentladder.test.js has the ladder)
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const GRAMMAR = "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.";
const refuse = (w, when, msg) => { const m0 = w.io.model; w.refusals = []; w.io.model = async (body, t) => { if (when(body)) { w.refusals.push(body.tools.map(x => `${x.name}${x.strict ? "*" : ""}`).join("+")); return { status: 400, body: { error: { type: "invalid_request_error", message: msg || GRAMMAR } } }; } return m0(body, t); }; A._setIO(w.io); };
const strictNames = (c) => c.body.tools.filter(x => x.strict).map(x => x.name).join();
// the order the bot is still waiting on: the broker has it as "new"; the test decides what became of it
const waiting = (w) => Object.values(w.orders).filter(o => o.status === "new" && !o.type);
const fill = (o, px, qty) => { o.status = "filled"; o.filled_avg_price = String(px); o.filled_qty = String(qty); };
const sells = (w, sym) => w.posts.filter(b => b.symbol === sym && b.side === "sell").length;

(async () => {
  try {
    // =============== 1. strict tools ===============
    // the decide request carries two strict tools; together they are refused, the decide tool alone is taken
    let w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "in" } }) });
    refuse(w, (b) => b.tools.filter(x => x.strict).length > 1 && b.tools[0].name === "decide");
    await w.run(540, 592);
    { const s = S(w), mem = M(w), dc = w.modelCalls;
      H.ok(w.refusals.join() === "decide*+look_closer*" && A._strict().decide === 1 && A._strict().plan === undefined && dc.length >= 4 && strictNames(dc[1]) === "decide" && dc.slice(1).every(c => strictNames(c) === "decide" && c.body.tools.length === 2 && c.body.tools[1].name === "look_closer" && !c.body.tools[1].strict),
        "the two strict tools of a decision are refused together: ONE refusal, then the decide tool stays strict and look_closer is sent without (the documented first remedy)", JSON.stringify([w.refusals, A._strict()]));
      H.ok(w.planCalls.every(c => c.body.tools.every(x => x.strict)) && !s.halt && s.book.TLT && s.book.TLT.stop === 86 && /refused the decide request's two strict tools together \(The compiled grammar is too large.*\); decide is strict, look_closer is not/.test(s.strictOff)
        && JSON.parse(A.eodFiles(s, mem).find(x => /agent-day/.test(x.filename)).text).spend.strict_tools === s.strictOff && mem.strictKnown.key === A._toolsKey() && mem.strictKnown.lv.decide === 1,
        "the plan's tools are not touched, the day goes on and trades, the day file says what happened, and the level is remembered with the tools' fingerprint", s.strictOff);
      // a restart: the remembered level is used at once, with no refused attempt
      A._reset(); A._setIO(w.io); w.refusals.length = 0; const n0 = dc.length;
      await w.run(592.5, 601);
      H.ok(w.refusals.length === 0 && A._strict().decide === 1 && dc.length > n0 && dc.slice(n0).every(c => strictNames(c) === "decide"), "after a restart the level that worked is used from the first call: no refusal is paid for again", JSON.stringify(w.refusals));
      // the tools changed since (another fingerprint), or the memory is old: start from the top again
      A._reset(); A._setIO(w.io); mem.strictKnown.key = "another-build"; w.refusals.length = 0; await w.run(601.5, 606);
      H.ok(w.refusals.join() === "decide*+look_closer*" && A._strict().decide === 1 && mem.strictKnown.key === A._toolsKey(), "a memory from other tool schemas is not used: the full request is tried first");
      A._reset(); A._setIO(w.io); mem.strictKnown.at = w.now - 8 * 864e5; w.refusals.length = 0; await w.run(606.5, 611);
      H.ok(w.refusals.length === 1 && mem.strictKnown.at === w.now - 0 || w.refusals.length === 1, "after seven days the full request is tried again (a limit may have moved)"); }
    // the decide tool is too large on its own: two steps, then no strict tool for decisions only
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "in" } }) });
    refuse(w, (b) => b.tools[0].name === "decide" && b.tools[0].strict);
    await w.run(540, 592);
    { const s = S(w), dc = w.modelCalls;
      H.ok(w.refusals.join() === "decide*+look_closer*,decide*+look_closer" && A._strict().decide === 2 && dc.slice(2).every(c => strictNames(c) === "") && w.planCalls.every(c => c.body.tools.every(x => x.strict)) && s.book.TLT && !s.halt
        && /the API refused the strict decide tool \(The compiled grammar is too large.*\); tools are sent without strict until the next restart/.test(s.strictOff) && M(w).strictKnown.lv.decide === 2,
        "the decide tool refused even on its own: a second step, and decisions run without strict as on 12/16 (answers are checked by code either way); the plan keeps its strict tools", JSON.stringify(w.refusals)); }
    // a refusal that has nothing to do with the tools changes nothing
    A._reset();
    w = world({ script: () => D({}) });
    refuse(w, (b) => b.tools[0].name === "decide", "max_tokens: 99999 > 64000, which is the maximum allowed");
    await w.run(540, 581);
    H.ok(w.refusals.length >= 1 && w.refusals.every(x => /^decide\*/.test(x)) && A._strict().decide === undefined && !S(w).strictOff && !M(w).strictKnown, "a 400 about something else is not a schema refusal: no step down, nothing remembered", JSON.stringify(w.refusals.slice(0, 3)));
    // a schema refusal that no level cures leaves the level where it was
    A._reset();
    w = world({ script: () => D({}) });
    refuse(w, (b) => b.tools[0].name === "decide");
    await w.run(540, 577);
    H.ok(w.refusals.slice(0, 3).join() === "decide*+look_closer*,decide*+look_closer,decide+look_closer" && !A._strict().decide && !M(w).strictKnown && !S(w).strictOff, "if the request is refused at every level the cause is elsewhere: the level is put back and nothing is remembered", JSON.stringify(w.refusals.slice(0, 4)));

    // =============== 2. orders confirmed late ===============
    // a) the model's exit is not confirmed in time; the broker has filled it
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0, { target_price: 88 })], reason: "in" }, "10:00": { orders: [order("TLT", "flat")], reason: "out" } }) });
    await w.run(540, 599.5);
    { const s = S(w), q = s.book.TLT.qty, ref = s.book.TLT.entryRef;
      w.slowFill = true; await w.run(600, 601);
      const o = waiting(w)[0];
      H.ok(s.book.TLT && s.book.TLT.qty === q && s.needSync === true && s.pendX.TLT && s.pendX.TLT.kind === "out" && s.pendX.TLT.qty === q && s.pendX.TLT.reason === "agent" && s.pendX.TLT.id === o.id && w.brokers.TLT.qty === 0 && w.logs.some(l => /exit order not confirmed/.test(JSON.stringify(l))),
        "an exit the broker has not confirmed in time: the position stays in the book, and what was sent is remembered", JSON.stringify(s.pendX));
      w.slowFill = false; fill(o, 86.07, q); const nT = s.trades.length;
      await w.run(601.25, 602.5);
      const t = s.trades[s.trades.length - 1];
      H.ok(!s.book.TLT && s.trades.length === nT + 1 && t.sym === "TLT" && t.exitPx === 86.07 && t.exitM === 600 && t.reason === "agent" && !t.est && t.qty === q && Math.abs(t.pnl - q * (86.07 - t.entryPx)) < 0.02 && !Object.keys(s.pendX || {}).length && sells(w, "TLT") === 1
        && w.logs.some(l => /EXIT confirmed late: long \d+ TLT @ \$86\.07 \(decision \$[\d.]+, agent, sent 10:00\)/.test(JSON.stringify(l))) && !s.trades.some(x => /book corrected/.test(x.reason || "")),
        "once the broker shows it, the exit is booked at its real fill, at the minute it was sent, with its own reason, not as an estimate; no second order is sent", JSON.stringify([t.exitPx, t.exitM, t.reason, t.est, ref])); }
    // b) a scale-out's trim, confirmed late: the rest keeps its stop and target, and the scale-out is not sent twice
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("SPY", "long", 718, { target_price: 726, scale_out_price: 720.5, scale_out_pct: 50 })], reason: "in" } }) });
    await w.run(540, 618);
    { const s = S(w), q = s.book.SPY.qty, half = Math.round(q / 2);
      w.slowFill = true; await w.run(618.25, 622.5);                       // SPY reaches 720.50 at 10:20: the scale-out is sent and not confirmed
      const o = waiting(w)[0], n1 = sells(w, "SPY");
      H.ok(o && n1 === 1 && s.book.SPY.qty === q && s.pendX.SPY.reason === "trim: scale-out" && s.pendX.SPY.qty === half && w.brokers.SPY.qty === q - half, "a scale-out the broker fills while the bot is still waiting", JSON.stringify(s.pendX));
      w.slowFill = false; fill(o, 720.53, half);
      await w.run(622.75, 631);
      const p = s.book.SPY, t = s.trades.find(x => x.sym === "SPY");
      H.ok(p && p.qty === q - half && p.stop === 718 && p.target === 726 && p.so && p.so.done === true && p.setup === "breakout" && t && t.qty === half && t.exitPx === 720.53 && t.reason === "trim: scale-out" && !t.est && t.part === true && sells(w, "SPY") === 1 && !s.trades.some(x => /book corrected/.test(x.reason || "")),
        "the trim is booked as the scale-out it was; what is left keeps its stop, target and setup (before: the whole position was closed as an estimate and re-adopted with nothing), and the scale-out is not sent a second time", JSON.stringify([p && p.qty, p && p.stop, p && p.so, t && t.reason, sells(w, "SPY")])); }
    // c) the fill cannot be read back: booked as an estimate at the decision price, but still as the exit it was
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "in" }, "10:00": { orders: [order("TLT", "flat")], reason: "out" } }) });
    await w.run(540, 599.5);
    { const s = S(w), q = s.book.TLT.qty;
      w.slowFill = true; await w.run(600, 601); const o = waiting(w)[0], dref = s.pendX.TLT.ref; delete w.orders[o.id]; w.slowFill = false;
      await w.run(601.25, 602.5);
      const t = s.trades[s.trades.length - 1];
      H.ok(!s.book.TLT && t.exitPx === dref && t.exitM === 600 && t.reason === "agent (fill price not read)" && t.est === true && t.qty === q && w.logs.some(l => /EXIT confirmed late.*the fill price could not be read/.test(JSON.stringify(l))),
        "if the order cannot be read back the exit is booked at the decision price and marked as an estimate, with its minute and reason kept", JSON.stringify([t.exitPx, t.reason, t.est])); }
    // d) an add, confirmed late: the position grows at the real fill and keeps what it had
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0, { size_pct: 25, target_price: 88 })], reason: "in" }, "10:00": { orders: [order("TLT", "add", 0, { size_pct: 25 })], reason: "more" } }) });
    await w.run(540, 599.5);
    { const s = S(w), q0 = s.book.TLT.qty, e0 = s.book.TLT.entryPx;
      w.slowFill = true; await w.run(600, 601); const o = waiting(w)[0], aq = s.pendX.TLT ? s.pendX.TLT.qty : 0;
      H.ok(o && s.pendX.TLT && s.pendX.TLT.kind === "add" && aq >= 1 && s.book.TLT.qty === q0 && w.brokers.TLT.qty === q0 + aq, "an add the broker fills while the bot is still waiting", JSON.stringify(s.pendX));
      w.slowFill = false; fill(o, 86.9, aq);
      await w.run(601.25, 602.5);
      const p = s.book.TLT;
      H.ok(p && p.qty === q0 + aq && p.stop === 86 && p.target === 88 && p.adds === 1 && Math.abs(p.entryPx - (q0 * e0 + aq * 86.9) / (q0 + aq)) < 0.001 && !s.trades.length && w.logs.some(l => /ADD confirmed late: \d+ TLT @ \$86\.90/.test(JSON.stringify(l))),
        "the add is booked as an add at its real fill: one position, its stop and target kept, no estimated close and re-adoption", JSON.stringify([p && p.qty, p && p.entryPx, p && p.adds])); }
    // e) the broker shows something the pending exit does not explain: corrected from the broker, as before
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "in" }, "10:00": { orders: [order("TLT", "flat")], reason: "out" } }) });
    await w.run(540, 599.5);
    { const s = S(w), q = s.book.TLT.qty;
      w.slowFill = true; await w.run(600, 601); w.slowFill = false; w.brokers.TLT.qty = q + 7;      // not what an exit of q shares does
      await w.run(601.25, 602.5);
      H.ok(s.book.TLT && s.book.TLT.qty === q + 7 && s.trades.some(x => x.reason === "book corrected from the broker" && x.est) && !Object.keys(s.pendX || {}).length, "a change the pending exit cannot explain is still adopted from the broker and marked as an estimate"); }
    // f) the exit never filled (the order died): nothing is booked, and the exit can be sent again under a new id
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "in" }, "10:00": { orders: [order("TLT", "flat")], reason: "out" }, "10:05": { orders: [order("TLT", "flat")], reason: "out again" } }) });
    await w.run(540, 599.5);
    { const s = S(w), q = s.book.TLT.qty;
      w.slowFill = true; await w.run(600, 601); const o = waiting(w)[0]; o.status = "canceled"; w.brokers.TLT.qty = q; w.brokers.TLT.avg = s.book.TLT.entryPx; w.slowFill = false;
      await w.run(601.25, 606);
      const ids = w.posts.filter(b => b.symbol === "TLT" && b.side === "sell").map(b => b.client_order_id), t = s.trades[s.trades.length - 1];
      H.ok(!s.book.TLT && ids.length === 2 && ids[0] !== ids[1] && t.exitM === 605 && t.reason === "agent" && !t.est && s.trades.length === 1 && !Object.keys(s.pendX || {}).length,
        "an exit that never filled books nothing; the next decision sends it again under another id", JSON.stringify(ids)); }
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
