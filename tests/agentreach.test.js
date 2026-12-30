// 12/15 (Harrison: "get coding on 8-10 bug check then deploy", the day-trader list). The agent sleeve as deployed:
//   8. quotes and borrow: an entry is refused on a wide or one-sided quote, a short in a stock that cannot be borrowed
//   9. scale-out: a first target at which part of a position is sold
//  10. longer reach: option structures that expire today, share positions kept overnight, orders before the open
// Same fake world as the other agent tests (tests/agentworld.js), on the clock as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
require(H.R("constants.js")).AGENT_SLEEVE_MULTIDAY = false;           // 12/30: this file tests the 12/15 overnight rules (funds only); tests/agentmultiday.test.js has the wider ones
Object.assign(require(H.R("constants.js")), { AGENT_SLEEVE_LADDER: false, AGENT_SLEEVE_DAY_READ: false });   // 12/19 and 12/21 (the plan's tool as it was): this file tests the stop, target and time limit as armed before the ladder (tests/agentladder.test.js has the ladder)
const A = require(H.R("agentSleeve.js")), TT = require(H.R("tradingTime.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11", NEXT = "2026-12-14";                          // a Friday, then the Monday
const { world: world0, at } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D(t.always ? t.always(p) : {}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const trig = (watch, when, price, trade, action, stop, o) => Object.assign({ watch_symbol: watch, when, price, trade_symbol: trade, action, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const rowAt = (w, t) => S(w).decs.filter(r => /strong model/.test(r.who) && A.pricesAt && r.m != null && `${Math.floor(r.m / 60)}:${String(Math.floor(r.m % 60)).padStart(2, "0")}` === t).pop();
const at2 = (min, sec = 0) => Date.parse(`${NEXT}T00:00:00Z`) + ((min + 300) * 60 + sec) * 1000;
const run2 = async (w, fromMin, toMin, stepSec = 30) => { for (let t = at2(fromMin); t <= at2(toMin); t += stepSec * 1000) { w.now = t; await A.tick({ state: w.state, logEvent: w.log, now: () => w.now }); } };

(async () => {
  try {
    // ---------- 1. the build ----------
    const oi = A.TOOL.input_schema.properties.orders.items.properties;
    H.ok(A.CFG.QUOTES_ENABLED && A.CFG.SPREAD_MAX_BP === 30 && A.CFG.SCALE_ENABLED && A.CFG.REACH_ENABLED && A.CFG.OPT_0DTE_NO_ENTRY_FROM === 900 && A.CFG.OPT_0DTE_FLAT_MIN === 915 && A.CFG.OVERNIGHT_MAX === 2 && A.CFG.OVERNIGHT_BUDGET_PCT === 25 && A.CFG.PRE_ORDERS_MAX === 2 && A.EXPIRIES.join() === "today,near,far" && "scale_out_price" in oi && "scale_out_pct" in oi && A.TOOL.input_schema.properties.overnight.items.type === "string" && A.TOOL.input_schema.properties.options_open.items.properties.expiry.enum.join() === "today,near,far" && "scale_out_price" in A.TOOL.input_schema.properties.exits.items.properties && A.TOOLS.plan.input_schema.required.join() === "day_type,playbook,stock_notes,if_trend_day,premarket_orders,opening_orders,notebook" && A.TOOL.strict === true,
      "settings and tools: a 30 bp spread limit for entries, scale-out fields, an overnight list, today's expiry, pre-market orders in the plan");
    H.ok(require(H.R("constants.js")).AGENT_SLEEVE_DAY_LOSS_R === 0 && A.CFG.DAY_LOSS_R === 0 && /THERE IS NO DAILY LOSS LIMIT/.test(A.SYSTEM.decide) && !/THE DAY'S LOSS LIMIT/.test(A.SYSTEM.decide) && !/never after the day's loss limit/.test(A.SYSTEM.decide) && /only into a full session/.test(A.SYSTEM.decide),
      "12/16: no daily loss limit as deployed: the setting is 0 and the instructions say so");
    H.ok(/QUOTES\. `quotes` shows the bid, the ask and the spread/.test(A.SYSTEM.decide) && /SCALE-OUT\. `scale_out_price` is a first target/.test(A.SYSTEM.decide) && /OVERNIGHT\. Everything is closed at 15:55 unless you name it in `overnight`/.test(A.SYSTEM.decide) && /Its stop is NOT watched while the market is closed/.test(A.SYSTEM.decide) && /`expiry`: today \(contracts that expire at today's close/.test(A.SYSTEM.decide) && /BEFORE THE OPEN\. `premarket_orders` may hold up to 2 orders/.test(A.SYSTEM.plan) && !/never today's/.test(A.SYSTEM.decide),
      "instructions: quotes, scale-out, overnight (and that the stop is not watched at night), today's expiry, orders before the open");

    // ---------- 2. quotes ----------
    H.ok(A.quoteBlock("X", null) === null && A.quoteBlock("X", { bid: 10, ask: 10.01, bp: 10 }) === null && /45 bp wide \(100 \/ 100\.45\): over the 30 bp limit/.test(A.quoteBlock("X", { bid: 100, ask: 100.45, bp: 45 })) && /no two-sided quote for X/.test(A.quoteBlock("X", { bid: null, ask: 5, bp: null })), "the entry check: no reading is no objection; a spread over 30 bp or a one-sided quote is refused with the figures");
    let w = world({ script: byTime({
      "9:40": { orders: [order("AAPL", "long", 716), order("NVDA", "long", 716), order("AMD", "short", 725)], reason: "three entries" },
      "9:45": { orders: [order("AAPL", "short", 724)], triggers: [trig("TLT", "above", 86.42, "MSFT", "long", 716)], triggers_keep: false, reason: "reverse, and a level" } }) });
    w.spreadBp = { NVDA: 45 }; w.noQuote = { AMD: true };
    await w.run(540, 581);
    { const s = S(w), r = s.decs.filter(x => /strong model/.test(x.who)).pop(), pk = w.modelCalls[1].packet, q = pk.quotes;
      H.ok(s.book.AAPL && s.book.AAPL.spread === 1 && !s.book.NVDA && !s.book.AMD && /long NVDA \(not done: the quote for NVDA is 45 bp wide \(\d+\.\d+ \/ \d+\.\d+\): over the 30 bp limit for a market order\)/.test(r.act) && /short AMD \(not done: there is no two-sided quote for AMD right now\)/.test(r.act) && w.posts.length === 1,
        "an entry at a 1 bp quote goes out and keeps the spread it was opened at; one at a 45 bp quote and one with no two-sided quote are refused, and the line says why", r.act);
      H.ok(q && q.columns.join() === "symbol,bid,ask,spread_bp" && q.rows.some(x => x[0] === "NVDA" && x[3] === 45) && q.rows.some(x => x[0] === "AMD" && x[1] === null && x[3] === null) && !q.rows.some(x => x[0] === "AAPL") && !q.rows.some(x => x[0] === "SPY") && q.entries_refused_over_bp === 30 && w.quoteReads[0].syms.length === 18,
        "a decision is shown the quotes that matter: anything wide or one-sided (and, once held, its own positions); tight symbols are left out", JSON.stringify(q && q.rows));
      w.spreadBp.AAPL = 60; w.spreadBp.MSFT = 50;
      await w.run(581.5, 586);
      const r2 = S(w).decs.filter(x => /strong model/.test(x.who)).pop(), q2 = w.modelCalls[2].packet.quotes;
      H.ok(!S(w).book.AAPL && S(w).trades.length === 1 && /flat AAPL \(closed, not reversed: the quote for AAPL is 60 bp wide/.test(r2.act) && q2.rows.some(x => x[0] === "AAPL" && x[3] === 60) && S(w).trades[0].spread === 1,
        "closing is never refused: a reversal at a wide quote closes the position and does not open the other side; a held position's quote is shown", r2.act);
      w.pxFor.TLT = () => 86.5;
      await w.run(586.5, 588);
      const tr = S(w).decs.find(x => x.who === "trigger order");
      H.ok(tr && /long MSFT \(not done: the quote for MSFT is 50 bp wide/.test(tr.act) && !S(w).book.MSFT, "a trigger order that fires is checked against the quote at that moment too", tr && tr.act); }
    w = world({ script: byTime({ "9:40": { orders: [order("NVDA", "long", 716)], reason: "in" } }) }); w.quotesDown = true; w.spreadBp = { NVDA: 90 };
    await w.run(540, 581);
    H.ok(S(w).book.NVDA && S(w).book.NVDA.spread === undefined && w.modelCalls[1].packet.quotes === undefined && !S(w).halt, "quotes cannot be read: nothing is refused on a reading that was not taken, and the day goes on");

    // ---------- 3. borrow ----------
    w = world({ script: byTime({ "9:40": { orders: [order("XOM", "short", 725), order("JPM", "short", 725), order("LLY", "long", 716), order("TSLA", "short", 725), order("AMZN", "short", 725)], triggers: [trig("XOM", "below", 700, "XOM", "short", 705)], triggers_keep: false, reason: "shorts" }, "9:45": { orders: [order("XOM", "long", 716)], reason: "long is fine" } }) });
    w.assets = { XOM: { shortable: false }, JPM: { easy_to_borrow: false }, LLY: { tradable: false }, TSLA: { easy_to_borrow: undefined, borrow_status: "hard_to_borrow" } };
    await w.run(540, 586);
    { const s = S(w), r = s.decs.filter(x => /strong model/.test(x.who))[1], pk = w.modelCalls[2].packet;
      H.ok(/short XOM \(not done: XOM cannot be sold short today \(the broker's borrow list\): long only\)/.test(r.act) && /short JPM \(not done: JPM cannot be sold short today/.test(r.act) && /long LLY \(not done: LLY is not tradable at the broker today\)/.test(r.act) && /short TSLA \(not done: TSLA cannot be sold short today/.test(r.act) && s.book.AMZN && s.book.AMZN.dir === -1 && s.book.XOM && s.book.XOM.dir === 1 && w.restOrders().length === 0,
        "a short is refused where the broker will not lend (not shortable, not easy to borrow, or its newer borrow status says hard), any entry where the symbol is not tradable; the long side stays open; such a short is never rested at the broker", r.act);
      H.ok(pk.cannot_be_shorted_today.slice().sort().join() === "JPM,TSLA,XOM" && s.asset.AAPL.short === true && w.assetReads.filter(k => k === "XOM").length === 1 && w.assetReads.length === 18 && A.assetBlock({ asset: {} }, "ZZ", -1) === null, "the model is told which symbols cannot be shorted; each symbol's record is read once a day; no record is no objection", JSON.stringify(pk.cannot_be_shorted_today)); }

    // ---------- 4. scale-out ----------
    w = world({ pxFor: { SPY: (sm) => (sm >= 600 ? 730.5 : sm >= 585 ? 721.2 : 720 + (sm - 570) * 0.01) }, script: byTime({
      "9:40": { orders: [order("SPY", "long", 715.1, { target_price: 730, scale_out_price: 721, scale_out_pct: 50 }), order("TLT", "long", 85, { target_price: 88, scale_out_price: 89 }), order("GLD", "long", 286, { scale_out_price: 287 })], reason: "with first targets" },
      "9:50": { exits: [{ symbol: "GLD", stop_price: 0, target_price: 0, time_stop_min: 0, scale_out_price: 290, scale_out_pct: 30 }, { symbol: "TLT", stop_price: 0, target_price: 0, time_stop_min: 0, scale_out_price: 80, scale_out_pct: 0 }], reason: "set one later" } }) });
    await w.run(540, 584.5);
    { const s = S(w);
      H.ok(s.book.SPY.qty === 16 && s.book.SPY.so.px === 721 && s.book.SPY.so.pct === 50 && !s.book.TLT.so && !s.book.GLD.so && /\{stop 715\.1, sells 50% at 721, target 730\}/.test(s.decs.filter(x => /strong model/.test(x.who))[1].act) && A.positionsView(s, {}, 584).find(x => x.symbol === "SPY").attached_exits.scale_out.price === 721,
        "an entry carries its first target; one past the target, or on the wrong side of the entry, is left out", JSON.stringify([s.book.SPY.so, s.book.TLT.so, s.book.GLD.so]));
      await w.run(585, 586);
      const t = S(w).trades[0], p = S(w).book.SPY, row = S(w).decs.find(x => x.who === "scale-out");
      H.ok(S(w).trades.length === 1 && t.qty === 8 && t.part === true && t.reason === "trim: scale-out" && A.exitKind(t.reason) === "scale" && p && p.qty === 8 && p.so.done === true && p.stop === 715.1 && p.target === 730 && Math.abs(p.risk - 40) < 0.01 && row && /^trim SPY 8 of 16 sh$/.test(row.act) && /SPY traded 721\.20 \(scale-out 721\)/.test(row.why) && S(w).exitsFired === 1,
        "when the first target trades, half is sold and the rest stays with the same stop and target; nothing else moves", JSON.stringify([t.qty, t.reason, p && p.qty, p && p.stop]));
      await w.run(586.5, 591);
      const g = S(w).book.GLD, rx = S(w).decs.filter(x => /strong model/.test(x.who)).pop();
      H.ok(g.so && g.so.px === 290 && g.so.pct === 30 && !S(w).book.TLT.so && /exits GLD: sells 30% at 290/.test(rx.act) && /exits TLT: scale-out 80 refused: the price is already past it/.test(rx.act) && w.modelCalls[w.modelCalls.length - 1].packet.positions.find(x => x.symbol === "SPY").attached_exits.scale_out === "done", "a first target can be set later through `exits`; one the price has already passed is refused", rx.act);
      await w.run(591.5, 601);
      const pt = A.posTrades(S(w)).find(x => x.sym === "SPY"), rec = A.exitRecord([1, 2, 3, 4, 5].map(i => ({ refBp: 5, sd: -70, td: 130, so: i < 3 ? 1 : 0, why: "target", best: 20 })));
      H.ok(pt && pt.pieces === 2 && pt.soSet && pt.soHit && /attached target/.test(pt.reason) && Math.abs(pt.risk - 80) < 0.02 && rec.scale_outs_set === 5 && rec.scale_outs_reached === 2 && A.eodCSV(S(w)).split("\n").filter(r => /,SPY,/.test(r)).map(r => r.split(",")[32]).join() === "scale,target",
        "the position is one trade of two pieces (the first target, then the target); the record counts scale-outs set and reached", JSON.stringify(pt && [pt.pieces, pt.reason])); }
    H.ok(A.cleanOrders([order("SPY", "long", 715, { scale_out_price: 721, scale_out_pct: 5 })])[0].x.scalePct === 10 && A.cleanOrders([order("SPY", "long", 715, { scale_out_price: 721 })])[0].x.scalePct === 50 && !("scale" in A.cleanOrders([order("SPY", "long", 715)])[0].x), "the share to sell is kept between 10 and 90 percent, half when not given; no first target means none");
    { const s = A.freshDay(DAY); A.applyEntry(s, 1, 1, 100, 100, 600, null, "SPY", "strong model", "other", { stop: 99, scale: 101, scalePct: 50 }); H.ok(!s.book.SPY.so, "one share cannot be sold in part: no first target is attached"); }

    // ---------- 5. option structures that expire today ----------
    w = world({ script: byTime({
      "10:00": { options_open: [{ structure: "bull_call_spread", underlying: "SPY", expiry: "today", width: "narrow", setup: "breakout", close_above: 0, close_below: 0, time_stop_min: 360 }, { structure: "long_put", underlying: "QQQ", expiry: "near", width: "narrow", setup: "hedge", close_above: 0, close_below: 0, time_stop_min: 0 }], reason: "one for today, one for tomorrow" },
      "15:05": { options_open: [{ structure: "long_call", underlying: "SPY", expiry: "today", width: "narrow", setup: "other", close_above: 0, close_below: 0, time_stop_min: 0 }], reason: "late" } }) });
    w.dte0 = true;
    await w.run(540, 606);
    { const s = S(w), o1 = s.obook.find(p => p.und === "SPY"), o2 = s.obook.find(p => p.und === "QQQ"), pv = w.modelCalls[w.modelCalls.length - 1].packet.options_pricing;
      H.ok(o1 && o1.dte === 0 && o1.exp === DAY && o1.until === 915 && o1.maxLoss <= 320 && o2 && o2.dte === 1 && o2.exp === "2026-12-12" && pv.rows.some(r => r[0] === "SPY" && r[1] === "today" && r[3] === 0) && pv.rows.some(r => r[0] === "SPY" && r[1] === "near" && r[3] === 1),
        "a structure may use today's expiry; 'near' is still the first expiry after today; its time limit cannot pass 15:15; the pricing view shows today's expiry too", JSON.stringify([o1 && [o1.exp, o1.dte, o1.until], o2 && o2.exp, pv.rows.map(r => r.slice(0, 4))]));
      delete o1.until;
      await w.run(606.5, 916);
      const t1 = S(w).optTrades.find(t => t.und === "SPY"), late = S(w).decs.find(r => /strong model/.test(r.who) && Math.floor(r.m) === 905);
      H.ok(t1 && t1.reason === "15:15 close (expires today)" && t1.exitM === 915 && S(w).obook.length === 1 && S(w).obook[0].und === "QQQ" && /SPY long call \(not done: no new option expiring today from 15:00\)/.test(late.act), "a position in contracts that expire today is closed by code at 15:15, ahead of the broker's own cut-off; none is opened from 15:00; other expiries are left until 15:45", JSON.stringify([t1 && [t1.reason, t1.exitM], late && late.act])); }
    H.ok(/no contracts expiring today are quoted/.test(A.buildStructure(w.rows("SPY", 720).filter(r => r.dte > 0), { structure: "long_call", underlying: "SPY", expiry: "today", width: "narrow" }, 720).none) && A.buildStructure(w.rows("SPY", 720), { structure: "long_call", underlying: "SPY", expiry: "near", width: "narrow" }, 720).dte === 1, "no same-day contracts quoted: said so; and today's contracts are never used unless asked for");

    // ---------- 6. kept overnight ----------
    { const s = Object.assign(A.freshDay(DAY), { eq: 80000, lastPx: { TLT: 86.5, SPY: 721, AAPL: 720, GLD: 288, IWM: 216 }, overnight: ["TLT", "SPY", "AAPL", "GLD", "IWM", "DIA"],
        book: { TLT: { dir: 1, qty: 50, entryPx: 86, stop: 85 }, SPY: { dir: 1, qty: 16, entryPx: 720, stop: 715 }, AAPL: { dir: 1, qty: 5, entryPx: 720, stop: 715 }, GLD: { dir: -1, qty: 10, entryPx: 288 }, IWM: { dir: 1, qty: 10, entryPx: 216, stop: 214 } } });
      const oc = A.overnightCheck(s, s.lastPx);
      H.ok(oc.keep.join() === "TLT,IWM" && /past 25% of the budget \(\$8,000\): trim it first/.test(oc.why.SPY) && oc.why.AAPL === "only the six funds can be kept overnight" && oc.why.GLD === "it has no stop" && oc.why.DIA === "not held",
        "what may be kept overnight: funds only, each with a stop, together at most a quarter of the budget, and the reason is given for each one refused", JSON.stringify(oc));
      s.book.DIA = { dir: 1, qty: 1, entryPx: 468, stop: 460 }; s.overnight = ["TLT", "IWM", "DIA"];
      H.ok(/at most 2 positions are kept/.test(A.overnightCheck(s, s.lastPx).why.DIA), "at most two positions");
      s.book.TLT.pid = 4; s.trades = [{ pid: 4, sym: "TLT", qty: 10 }]; s.overnight = ["TLT"];
      H.ok(/part of it was sold today/.test(A.overnightCheck(s, s.lastPx).why.TLT), "a position already trimmed today is closed with the day: it is scored once");
      s.trades = []; s.overnight = ["TLT", "IWM", "DIA"];
      s.lossStop = { m: 700, usd: -400, limit: 320 };
      H.ok(A.overnightCheck(s, s.lastPx).keep.length === 0 && /loss limit/.test(A.overnightCheck(s, s.lastPx).why.TLT), "nothing is kept after the day's loss limit");
      const h = Object.assign(A.freshDay("2026-12-23"), { eq: 80000, lastPx: { TLT: 86 }, overnight: ["TLT"], book: { TLT: { dir: 1, qty: 10, entryPx: 86, stop: 85 } } });
      H.ok(TT.sessionMinutes("2026-12-24") !== 390 && /next session is not a full one/.test(A.overnightCheck(h, h.lastPx).why.TLT), "nothing is kept into a half day (the sleeve does not trade it, so nothing would watch the position)"); }
    w = world({ pxFor: { TLT: (sm) => 86 + (sm - 570) * 0.001 }, script: byTime({
      "14:00": { orders: [order("TLT", "long", 85, { target_price: 89, time_stop_min: 240 }), order("AAPL", "long", 716)], reason: "two longs" },
      always: (p) => (p.minutes_to_close <= 30 ? { overnight: ["TLT", "AAPL"], reason: "keep the bonds" } : {}) }) });
    await w.run(540, 963);
    { const s = S(w), tl = s.book.TLT, r = s.decs.filter(x => /strong model/.test(x.who)).pop(), rv = w.reviewCalls[0], pk = w.modelCalls[w.modelCalls.length - 1].packet;
      H.ok(/kept overnight: TLT yes, AAPL no \(only the six funds can be kept overnight\)/.test(r.act) && pk.today.overnight.will_be_kept.join() === "TLT" && pk.today.overnight.will_not.AAPL && s.closed && s.final && Object.keys(s.book).join() === "TLT" && s.kept.join() === "TLT" && tl.nights === 1 && tl.dayRef > 86 && tl.until === undefined && tl.stop === 85 && tl.target === 89 && s.trades.some(t => t.sym === "AAPL" && t.reason === "close") && !s.trades.some(t => t.sym === "TLT"),
        "the close: what it named and may keep stays open with its stop and target (its time limit is dropped); everything else is closed as usual; the decision line said which and why", JSON.stringify([r.act, Object.keys(s.book), s.kept]));
      H.ok(w.brokers.TLT.qty === tl.qty && rv.packet.kept_overnight[0].symbol === "TLT" && rv.packet.kept_overnight[0].stop === 85 && s.log.some(l => /15:55 kept overnight: long \d+ TLT \(stop 85\)/.test(l)) && s.decs.some(x => x.who === "overnight") && A.eodDay(s, M(w)).results.still_open.shares.length === 1 && A.dashboard(w.state, w.now).day.positions[0].keepOvernight === "yes",
        "the review, the day file and the tab's route show what was kept; the shares are still at the broker");
      // the next session: the same trade goes on
      const qty = tl.qty, risk = tl.risk, entryM = tl.entryM, pid = tl.pid;
      w.state._sip = { day: NEXT, scanned: true, cands: [], carry: [] };
      w.planScript = () => ({ day_type: "range", playbook: "p", notebook: "", premarket_orders: [], opening_orders: [] });
      await run2(w, 540, 541);
      const n = S(w), c = n.book.TLT;
      H.ok(n.day === NEXT && c && c.qty === qty && c.entryDay === DAY && c.entryM0 === entryM && c.entryM === 570 && c.heldBefore === 960 - entryM && c.nights === 1 && c.stop === 85 && c.target === 89 && c.risk === risk && c.pid === pid && n.pseq === pid && c.until === undefined && n.needSync === true && n.sym === "TLT" && w.logs.some(l => /carried from the last session: long \d+ TLT \(stop 85\)/.test(l)),
        "the next morning it is in the new day's book as the trade it is: same entry price, stop, target and risk, entered on the day it was entered", JSON.stringify(c));
      const pv = A.positionsView(n, { TLT: 86.9 }, 600)[0], res = A.dayResultUsd(n, { TLT: c.dayRef - 0.5 });
      H.ok(pv.entered === `${DAY} 14:00` && pv.nights_held === 1 && pv.minutes_held === 30 + (960 - entryM) && pv.last_close === +c.dayRef.toFixed(2) && Math.abs(res - (-0.5 * qty)) < 0.01, "the model is shown when it was entered and that it was held a night; today's result counts it from last night's close, not from its entry", JSON.stringify([pv.entered, pv.minutes_held, res]));
      const t = A.applyExit(n, "TLT", c.dayRef + 0.2, c.dayRef + 0.2, 600, "agent"), rec = A.posTrades(n)[0], rr = A.eodCSV(n).split("\n"), hd = rr[0].split(","), row = rr[1].split(",");
      H.ok(t.entryDay === DAY && t.nights === 1 && Math.abs(t.dpnl - 0.2 * qty) < 0.01 && Math.abs(t.pnl - (c.dayRef + 0.2 - t.entryPx) * qty) < 0.01 && rec.nights === 1 && rec.heldBefore === 960 - entryM && row[hd.indexOf("enteredOn")] === `${DAY} 14:00` && row[hd.indexOf("nightsHeld")] === "1" && +row[hd.indexOf("minutesHeld")] === 30 + (960 - entryM) && Math.abs(A.dayResultUsd(n, {}) - 0.2 * qty) < 0.01,
        "when it is closed it is one trade from its entry to its exit, with the night in the result; the trades file says when it was entered and how many nights it was held", JSON.stringify([t.pnl, t.dpnl, row[hd.indexOf("enteredOn")]])); }
    // carried into a day the sleeve does not trade: closed, not left alone
    w = world({});
    w.state._agentSleeve = Object.assign(A.freshDay(DAY), { mode: "live", skip: "monthly budget reached ($90.00 of $90)", book: { TLT: { dir: 1, qty: 10, entryPx: 86, entryRef: 86, entryM: 570, stop: 85, pid: 1, entryDay: "2026-12-10", entryM0: 800 } } });
    w.brokers.TLT = { qty: 10, avg: 86 };
    await w.run(571, 573);
    H.ok(!S(w).book.TLT && w.brokers.TLT.qty === 0 && S(w).trades[0].reason === "carried into a day it does not trade" && w.modelCalls.length === 0, "a position carried into a day the sleeve does not run is closed at the open instead of sitting unwatched");

    // ---------- 7. orders before the open ----------
    w = world({ planScript: () => ({ day_type: "trend_up", playbook: "the gap holds", notebook: "", opening_orders: [],
      premarket_orders: [order("SPY", "long", 715, { target_price: 726 }), order("AAPL", "long", 700), order("TLT", "flat", 0), order("GLD", "long", 0)] }) });
    await w.run(540, 569.5);
    { const s = S(w), b = s.book.SPY, x = w.extPosts[0], line = s.log.find(l => /plan: before the open/.test(l)) || "";
      H.ok(w.extPosts.length === 1 && x.symbol === "SPY" && x.type === "limit" && x.extended_hours === true && x.time_in_force === "day" && x.side === "buy" && +x.limit_price === +(719.91 * 1.0015).toFixed(2) && x.qty === "16" && x.client_order_id === "ag-20261211-561-pxin" && b && b.qty === 16 && b.entryM === 561 && b.entryRef === 719.91 && b.stop === 715 && b.target === 726 && b.by === "plan (before the open)" && Math.abs(b.risk - 16 * 4.91) < 0.02,
        "the plan's order before the open goes out at once as a limit order in extended hours, a little through the last trade, sized from its stop", JSON.stringify([x, b]));
      H.ok(/long SPY 16 sh at \d+\.\d+, risk \$79 \{stop 715, target 726\}; long AAPL \(not done: only the six funds can be traded before the open\)$/.test(line) && !/GLD|TLT/.test(line) && w.planCalls[0].packet.positions_kept_overnight === undefined, "a stock is refused this early, and at most two orders are taken", line);
      await w.run(570, 576);
      H.ok(w.modelCalls[0].packet.positions[0].symbol === "SPY" && w.modelCalls[0].packet.positions[0].minutes_held === 14 && w.modelCalls[0].packet.today.last_decisions.some(l => /plan: before the open: long SPY/.test(l)), "the first decision sees the position and how it was opened"); }
    w = world({ planScript: () => ({ day_type: "range", playbook: "p", notebook: "", opening_orders: [], premarket_orders: [order("SPY", "short", 725)] }) }); w.extNoFill = true;
    await w.run(540, 569.5);
    { const s = S(w), id = w.restOrders()[0].id;
      H.ok(!s.book.SPY && w.orders[id].status === "canceled" && w.dels.includes(id) && s.pend.SPY.dir === -1 && s.needSync === true && s.log.some(l => /short SPY \(not done: not filled at \d+\.\d+ in the pre-market \(cancelled\)\)/.test(l)), "an order that does not fill within seconds before the open is cancelled, and the line says so", s.log.join(" | ")); }
    // a position kept overnight is closed before the open by the next morning's plan
    w = world({ planScript: (p) => ({ day_type: "range", playbook: "p", notebook: "", opening_orders: [], premarket_orders: (p.positions_kept_overnight || []).map(x => order(x.symbol, "flat", 0)) }) });
    w.state._agentSleeve = Object.assign(A.freshDay("2026-12-10"), { mode: "live", closed: true, final: true, kept: ["TLT"], pseq: 3, book: { TLT: { dir: 1, qty: 40, entryPx: 86, entryRef: 86, entryM: 800, stop: 85, pid: 3, setup: "trend_pullback", by: "strong model", risk: 40, nights: 1, dayRef: 86.3, best: 40, worst: -5, adds: 0 } } });
    w.brokers.TLT = { qty: 40, avg: 86 };
    await w.run(540, 569.5);
    { const s = S(w), t = s.trades[0], pk = w.planCalls[0].packet;
      H.ok(pk.positions_kept_overnight.length === 1 && pk.positions_kept_overnight[0].symbol === "TLT" && pk.positions_kept_overnight[0].entered === "2026-12-10 13:20" && pk.positions_kept_overnight[0].last_close === 86.3 && typeof pk.positions_kept_overnight[0].premarket_last === "number" && t && t.sym === "TLT" && t.reason === "plan (before the open)" && t.entryDay === "2026-12-10" && t.nights === 1 && t.exitM === 561 && !s.book.TLT && w.brokers.TLT.qty === 0 && w.extPosts[0].side === "sell" && w.extPosts[0].qty === "40",
        "the morning plan is shown what was kept overnight and can close it before the open", JSON.stringify([pk.positions_kept_overnight, t && [t.reason, t.exitM]])); }

    A.CFG.MODE = "shadow";
  } catch (e) { H.ok(false, "agent reach test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
