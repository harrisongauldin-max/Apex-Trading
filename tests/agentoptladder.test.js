// 12/31 after the close (L83): the option ladder. Harrison, with a SPY put spread up $50 and nothing in code to keep it:
// "does it have a profit lock?" ... "yes, I want it to be the same as what the code has". The agent's option positions get
// the option book's own trail floor (exitEngine, Schedule A). Also here: every rule in the notebook lapses at the next
// day's start whatever its wording, and the plan's notes are on the page.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js"));
const DAY = "2027-01-04";                                              // the session after RULES_LAPSE_BY (1/1 is a holiday)
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o || {}); w.preBars = true; return w; };
const S = (w) => w.state._agentSleeve;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);

(async () => {
  try {
    // ── Schedule A, as the option book has it ──
    H.ok([0.049, 0.05, 0.099, 0.10, 0.124, 0.125, 0.15, 0.175, 0.199, 0.20, 0.40, 0.412].map(A.schedA).join() === ",0,0,0.05,0.05,0.1,0.125,0.15,0.15,0.175,0.375,0.375",
         "the floor for a confirmed best gain: +5% breakeven, +10% +5%, from +12.5% the best on the 2.5-point grid less 2.5 points", [0.05, 0.10, 0.125, 0.15, 0.40].map(A.schedA).join());
    const pos = () => ({ id: 1, und: "SPY", kind: "bear_put_spread", legs: [{ sym: "L", side: 1 }, { sym: "S", side: -1 }], entryValue: 1.43, maxLoss: 143 });
    const qt = (val, sp = 0.002) => { const l = val + 1.5, s = 1.5; return { L: { mid: l, bid: +(l * (1 - sp)).toFixed(4), ask: +(l * (1 + sp)).toFixed(4) }, S: { mid: s, bid: +(s * (1 - sp)).toFixed(4), ask: +(s * (1 + sp)).toFixed(4) } }; };
    { const o = pos();
      const a = A.optLadderStep(o, qt(1.53)), sg1 = o.sg, b = A.optLadderStep(o, qt(1.53));
      H.ok(a.floor === null && !a.raised && sg1 > 0.06 && !a.wide && b.raised && b.floor === 0 && o.cg > 0.069 && !b.exit && b.priced === "bid", "a best of +7% counts when the next look still has it; then the floor is breakeven", JSON.stringify([a, b]));
      const c = A.optLadderStep(o, qt(1.95)), d = A.optLadderStep(o, qt(1.55));
      H.ok(!c.raised && c.floor === 0 && o.cg < 0.08 && d.floor === 0 && Math.abs(o.sg - 0.0839) < 0.001, "a spike seen once (+36%) and gone a minute later moves nothing (the lower point it fell back to is what waits to be confirmed)");
      const e0 = A.optLadderStep(o, qt(2.02)), e = A.optLadderStep(o, qt(2.03));
      H.ok(e0.raised && e0.floor === 0.375 && o.cg > 0.41 && e.floor === 0.375 && !e.raised && !e.exit, "a best of +41% that holds: the floor is +37.5%", JSON.stringify([e0, e]));
      const f = A.optLadderStep(o, qt(2.045)), g = A.optLadderStep(o, qt(2.00));
      H.ok(!f.exit && f.raised && f.floor === 0.4 && g.exit && g.floor === 0.4 && g.sell <= 0.4 && g.gain < 0.41, "it is closed when what it could be sold for is at or under the floor (long leg at the bid, short leg at the ask), not when the mid is", JSON.stringify(g));
      const h = A.optLadderStep(o, qt(1.60));
      H.ok(h.floor === 0.4 && h.exit, "the floor only rises"); }
    { const o = pos(), w1 = A.optLadderStep(o, qt(1.60, 0.04)), w2 = A.optLadderStep(o, qt(1.60, 0.04));
      H.ok(w1.wide && w2.wide && o.cg === 0 && w2.floor === null && w2.gain > 0.11 && w2.sell < 0.05, "when the sale price is well under the mid (2.5 points of what was paid, or a bid and ask 15% apart) the best is what it could be sold for: a +12% mid that sells for under +5% arms nothing", JSON.stringify(w2));
      const o2 = pos(), n1 = A.optLadderStep(o2, { L: { mid: 3.1 }, S: { mid: 1.5 } }), n2 = A.optLadderStep(o2, { L: { mid: 3.1 }, S: { mid: 1.5 } });
      H.ok(n2.priced === "mid" && n2.floor === 0.05 && n1 && A.optLadderStep(pos(), { L: { mid: 3 } }) === null && A.optLadderStep(pos(), null) === null, "with no bid and ask the mid is used; a leg with no quote is no look");
      const o3 = pos(), z = A.optLadderStep(o3, { L: { mid: 3.2, bid: 3.19, ask: 3.21 }, S: { mid: 0.02, bid: 0, ask: 0.04 } });
      H.ok(z && z.priced === "bid" && Math.abs(z.sell - (3.19 - 0.04 - 1.43) / 1.43) < 1e-3, "a short leg with no bid left is still priced at its ask (the sale price is used, not the mid)", JSON.stringify(z));
      const cr = { id: 2, und: "SPY", kind: "bull_put_spread", legs: [{ sym: "L", side: 1 }, { sym: "S", side: -1 }], entryValue: -0.80, maxLoss: 320 };
      A.optLadderStep(cr, { L: { mid: 1.0 }, S: { mid: 1.48 } }); const c2 = A.optLadderStep(cr, { L: { mid: 1.0 }, S: { mid: 1.48 } });
      H.ok(Math.abs(o && c2.gain - 0.1) < 1e-9 && c2.floor === 0.05, "a position opened for a credit is measured on its maximum loss: $32 back of $320 at risk is +10%", JSON.stringify(c2)); }
    H.ok(/THE OPTION LADDER\. Code protects an open gain on an option position the way the option book does/.test(A.SYSTEM.decide) && /checked every minute against what the position could be SOLD for/.test(A.SYSTEM.decide) && A.CFG.OPT_LADDER === true, "the agent is told the ladder exists and how it steps");

    // ── in the agent: a put spread that gains and gives it back is closed at its floor ──
    A._reset();
    const L = { SPY: 720, QQQ: 600, TLT: 86.4, DIA: 468, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
    let w = world({ pxFor, script: (p) => (p.time_et === "10:05" ? D({ options_open: [{ structure: "bear_put_spread", underlying: "SPY", expiry: "near", width: "wide", setup: "other", close_above: 0, close_below: 0, time_stop_min: 0 }], reason: "down day" }) : D({})) });
    await w.run(540, 606);
    const o0 = (S(w).obook || [])[0];
    H.ok(o0 && o0.kind === "bear_put_spread" && o0.entryValue > 0 && o0.fl == null, "a put spread is opened; nothing is locked yet", JSON.stringify(o0 && { ev: o0.entryValue, legs: o0.legs.map(l => l.sym + ":" + l.side) }));
    L.SPY = 716.5; await w.run(606.5, 611);
    { const o = (S(w).obook || [])[0];
      H.ok(o && o.cg > 0.125 && o.fl >= 0.1 && w.logs.some(l => /option #\d+ \(SPY bear put spread\): confirmed best \+[\d.]+% of what was paid — floor raised to \+[\d.]+%/.test(l)), "SPY falls: within two minutes the best is confirmed and the floor is raised", JSON.stringify(o && { cg: o.cg, fl: o.fl }));
      const pk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "10:10")[0];
      H.ok(pk && pk.packet.option_positions && /of what was paid \(best confirmed \+/.test(pk.packet.option_positions[0].floor_set_by_code || ""), "the position is shown with the floor code has set", JSON.stringify((pk && { keys: Object.keys(pk.packet).filter(k => /option/.test(k)), first: pk.packet.option_positions && pk.packet.option_positions[0] }) || null).slice(0, 500)); }
    L.SPY = 719.6; await w.run(611.5, 615);
    H.ok((S(w).obook || []).length === 0 && S(w).log.some(l => /trail floor: option #\d+ \(SPY bear put spread\) could be sold for [+-][\d.]+% \(bid\), at or under its floor \+[\d.]+% \(best \+[\d.]+%\) → option #\d+ closed/.test(l)) && S(w).exitsFired === 1,
         "SPY comes back: the position is closed at its floor by code, between decisions, and the line says why", S(w).log.slice(-2).join(" || "));

    // ── every rule in the notebook at the day's start lapses, whatever its wording ──
    A._reset();
    w = world({ script: () => D({}) });
    { const mem = A.memOf(w.state), r1 = "1. RULE (before 10:30: 23, -13.6; resting orders 19, -12.8): no entry before 10:30; no resting limits or stops at OR/pm edges; entries by trigger after a pullback has held.";
      mem.notebook = ["pm 12/31", r1, "2. RULE: one stock a day."].join("\n"); mem.rules = { "nothing new first hour": { first: "2026-12-30" } }; mem.rulesLapsedBy = "2026-12-30";
      w.planScript = () => ({ day_type: "unclear", playbook: "p", notebook: "", stock_notes: "AAPL: nothing new.", if_trend_day: "Down: a SPY put spread.", premarket_orders: [], opening_orders: [] });
      await w.run(540, 581);
      const pk = w.planCalls[0].packet, fx = w.modelCalls.filter(c => c.packet && c.packet.time_et === "9:35")[0].body.messages[0].content[0].text, dash = A.dashboard(w.state, w.now).day;
      H.ok(mem.rulesLapsedBy === "2026-12-31" && mem.rules[A.ruleKey(r1)].first === "2026-12-01" && pk.rules_lapsed && pk.rules_lapsed.length === 2 && !/no entry before 10:30/.test(pk.notebook) && !/no entry before 10:30|one stock a day/.test(fx) && /pm 12\/31/.test(fx) && w.logs.some(l => /3 notebook rule\(s\) first written by 2026-12-31 lapse today/.test(l)),
           "a rule rewritten the evening before in new words lapses with the rest: nothing marked RULE in the notebook at the day's start is shown at decisions", JSON.stringify(pk.rules_lapsed));
      H.ok(dash.planNotes && /AAPL: nothing new/.test(dash.planNotes.your_stock_notes_this_morning) && /SPY put spread/.test(dash.planNotes.if_the_day_trends_you_said), "the plan's notes are on the page the tab reads"); }
    // a reworded rule is matched on its content words
    { const m2 = { notebook: "RULE: no entry before 10:30.", rules: {} }, d0 = "2027-01-04", d10 = "2027-01-19"; A.liveNotebook(m2, d0);
      m2.notebook = "RULE (23 trades, -13.6): entries only after 10:30; no resting limits at the edges.\nRULE: on a trend day price the put first.";
      const r = A.liveNotebook(m2, d10);
      H.ok(r.lapsed.length === 1 && /entries only after 10:30/.test(r.lapsed[0]) && /price the put first/.test(r.text), "a rule rewritten with more in it keeps the age of the line it came from; a different rule beside it starts its own clock", JSON.stringify(m2.rules)); }
    A._reset();
  } catch (e) { H.ok(false, "agentoptladder.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
