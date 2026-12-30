// 12/15 (Harrison: "get coding on 1-4 bug check then deploy", the day-trader list). The agent sleeve AS DEPLOYED:
//   1. a share position is sized from its stop (0.1% of the account at risk), and the day stops opening at -4 units
//   2. up to four alarms; trigger orders that open a new position rest at the broker; no fast model
//   3. a closer look (one-minute bars and levels) before a decision
//   4. stocks in play from the other sleeve's morning scan
// Same fake world as agentsleeve.test.js (tests/agentworld.js); that file keeps testing everything else on the old switches.
"use strict";
const H = require("./helpers"); H.quiet();
require(H.R("constants.js")).AGENT_SLEEVE_CONVICTION = false;          // 12/30: this file tests sizing at one unit at most; tests/agentexpress.test.js has the larger size
// These sections were written when the plan came at 9:36 and the first decision at 9:40; they keep that clock (it is a switch).
// The deployed clock (the plan before the open, opening orders, the first decision at 9:35) is tested in agentopen.test.js.
Object.assign(require(H.R("constants.js")), { AGENT_SLEEVE_FIRST_MIN: 580, AGENT_SLEEVE_PLAN_FROM: 576, AGENT_SLEEVE_DAY_LOSS_R: 4, AGENT_SLEEVE_RUN: false, AGENT_SLEEVE_REST_HOLD_MIN: 0, AGENT_SLEEVE_LADDER: false });   // 12/16: as deployed the day's loss limit is off and every row and entry carries how far the move has run; these tests keep the 12/15 build (both are switches; tests/agententry.test.js has the new one)
const A = require(H.R("agentSleeve.js")), C = require(H.R("constants.js")), SIP = require(H.R("stocksInPlay.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at, packetOf } = require("./agentworld")(A, DAY);
// the other sleeve's morning scan has run and picked nothing of ours, so the twelve stocks are open (a test that needs otherwise sets w.state._sip itself)
const world = (o) => { const w = world0(o); w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
// a script from a table of times: { "9:40": {...}, ... }; anything else holds
const byTime = (t) => (p) => (p.woken_by && t.woken ? D(t.woken(p)) : t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
const trig = (watch, when, price, trade, action, stop, o) => Object.assign({ watch_symbol: watch, when, price, trade_symbol: trade, action, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
const lineAt = (w, t) => S(w).log.filter(l => l.startsWith(t + " ")).join(" || ");
const readCsv = (text) => { const rows = text.split("\n").map(r => r.split(",")); return rows; };

(async () => {
  try {
    // ---------- 1. the build ----------
    const tp = A.TOOL.input_schema.properties, oi = tp.orders.items.properties;
    H.ok(C.AGENT_SLEEVE_NOTIONAL_PCT === 0.40 && C.AGENT_SLEEVE_FAST === false && A.CFG.NOTIONAL_PCT === 0.40 && A.CFG.RISK_SIZING === true && A.CFG.RISK_PCT === 0.001 && A.CFG.DAY_LOSS_R === 4 && A.CFG.OPT_MAX_LOSS_R === 4 && A.CFG.POS_MAX_PCT === 50 && A.CFG.FAST_ENABLED === false && A.CFG.REST_ORDERS === true && A.CFG.MAX_ALARMS === 4 && A.CFG.LOOK_ENABLED === true && A.CFG.PLAY_ENABLED === true,
      "settings: budget 40% of the account, 0.1% at risk a trade, a day limit of 4 units, one option position at most 4 units, half the budget in one position; no fast model; resting orders, 4 alarms, a closer look, stocks in play");
    H.ok(A.TOOL.input_schema.required.join() === "orders,options_open,option_exits,options_close,triggers,option_triggers,exits,triggers_keep,reason,passed,overnight,alarms,notebook" && !("guidance" in tp) && !("wake_above" in tp) && Object.keys(oi).join() === "symbol,target,size_pct,setup,thesis,wrong_if,stop_price,target_price,time_stop_min,scale_out_price,scale_out_pct,confidence_pct" && !oi.symbol.enum && oi.symbol.type === "string" && /REQUIRED/.test(oi.stop_price.description) && Object.keys(tp.triggers.items.properties).includes("size_pct") && tp.alarms.items.required.join() === "symbol,above,below" && A.TOOL.strict === true,
      "the decide tool: size_pct in place of budget_pct, a stop that is required, a list of alarms, no guidance for a fast model; a symbol is a plain string checked by code", A.TOOL.input_schema.required.join());
    H.ok(/SIZE COMES FROM THE STOP/.test(A.SYSTEM.decide) && /THE DAY'S LOSS LIMIT/.test(A.SYSTEM.decide) && /RESTING ORDERS\. A trigger order that opens a NEW position/.test(A.SYSTEM.decide) && /ALARMS\. `alarms` holds up to 4/.test(A.SYSTEM.decide) && /A CLOSER LOOK\. Before you decide you may call `look_closer` once/.test(A.SYSTEM.decide) && /STOCKS IN PLAY\. `stocks_in_play`/.test(A.SYSTEM.decide) && !/THE FAST MODEL/.test(A.SYSTEM.decide) && !/write guidance/.test(A.SYSTEM.decide) && !/Sizes are fixed by the system/.test(A.SYSTEM.decide) && !/budget_pct/.test(A.SYSTEM.decide.replace(/positions\[\]\.budget_pct/g, "")),
      "instructions: size from the stop, the day's loss limit, resting orders, alarms, the closer look and stocks in play are explained; the fast model and budget_pct are gone");
    H.ok(A.TOOLS.look.name === "look_closer" && A.TOOLS.look.strict === true && A.TOOLS.look.input_schema.required.join() === "charts,option_prices,my_trades,base_rates", "the look tool takes a list of symbols, a stock whose option prices are wanted (12/30), questions to its own record (12/28) and a list of questions to the history");

    // ---------- 2. the size, worked out from the stop (pure) ----------
    { const s = { day: DAY, eq: 80000, book: {}, trig: [] }, z = (ref, dir, stop, pct, pos) => A.sizeFromStop(s, 80000, ref, dir, stop, pct, pos);
      H.ok(A.riskUnit(s) === 80 && A.dayLossLimit(s) === 320 && A.optMaxLoss(s) === 320 && s.unit === undefined && A.riskUnit({ eq: 90000, unit: 80 }) === 80, "one unit is 0.1% of the account: $80 on $80,000, kept as first read for the day; the day's limit and one option position's limit are four of them ($320); reading it writes nothing");
      const a = z(100, 1, 99.26, 100), b = z(100, -1, 100.5, 50), c = z(100, 1, 99.9, 100), d = z(400, 1, 300, 100);
      H.ok(a.qty === 108 && a.risk === 79.92 && a.cut === null && b.qty === 80 && b.risk === 40 && c.qty === 160 && c.cut === "the position cap" && c.risk === 16 && /under one share/.test(d.none), "shares = risk / distance to the stop: 74 bp away is 108 shares of a $100 stock; half a unit is half the risk; a tight stop is cut to half the budget in one position; a stop too far for one share is refused", JSON.stringify([a, b, c, d]));
      H.ok(/needs a stop_price below the price \(100\.00\)/.test(z(100, 1, 0, 100).none) && /needs a stop_price below/.test(z(100, 1, 101, 100).none) && /needs a stop_price above/.test(z(100, -1, 99, 100).none), "no stop, or a stop on the wrong side of the price: refused, and the reason says which side");
      s.book = { AAA: { dir: 1, qty: 250, entryPx: 100 } };            // $25,000 of the $32,000 in use
      const e = z(100, 1, 99, 100);
      H.ok(e.qty === 70 && e.cut === "the free budget" && e.risk === 70, "what the budget has free limits the size, and the result says so", JSON.stringify(e));
      s.book = { AAA: { dir: 1, qty: 320, entryPx: 100 } };
      H.ok(/budget is used up/.test(z(100, 1, 99, 100).none), "nothing free: refused");
      s.book = { BBB: { dir: 1, qty: 100, entryPx: 100, stop: 99 } };
      const f = z(101, 1, 99, 100, s.book.BBB), g = z(101, 1, null, 100, s.book.BBB);
      H.ok(f.qty === 40 && f.risk === 80 && f.cut === null && /has no stop below the price to size the add from/.test(g.none), "an add is sized the same way against the position's own stop; a position with no stop cannot be added to", JSON.stringify([f, g]));
      s.book = { BBB: { dir: 1, qty: 150, entryPx: 100, stop: 99 } };
      H.ok(z(101, 1, 100.5, 100, s.book.BBB).qty === 9 && z(101, 1, 100.5, 100, s.book.BBB).cut === "the position cap", "an add may not take the position past half the budget");
      H.ok(A.cleanOrders([{ symbol: "SPY", target: "long", size_pct: 5 }])[0].pct === 25 && A.cleanOrders([{ symbol: "SPY", target: "long", size_pct: 400 }])[0].pct === 100 && A.cleanOrders([{ symbol: "SPY", target: "long" }])[0].pct === 100 && A.cleanOrders([{ symbol: "SPY", target: "long", budget_pct: 50 }])[0].pct === 50 && A.cleanOrders([{ symbol: "SPY", target: "trim", size_pct: 95 }])[0].pct === 90, "size_pct is kept between 25 and 100 (none given = the full unit); the old field name is still read; a trim is a percent of the position"); }

    // ---------- 3. a session: entries sized from their stops ----------
    let w = world({ script: byTime({
      "9:40": { orders: [order("SPY", "long", 715.10, { target_price: 730 })], reason: "long the index" },
      "9:45": { orders: [order("AAPL", "long", 718.15, { size_pct: 50 })], reason: "half size" },
      "9:50": { orders: [order("MSFT", "long", 719.70)], reason: "tight stop" },
      "9:55": { orders: [order("NVDA", "long", 0), order("AMZN", "short", 700)], reason: "no stop, wrong side" } }) });
    await w.run(540, 596);
    { const s = S(w), b = s.book, p0 = w.modelCalls[0].packet, p1 = w.modelCalls[1].packet;
      H.ok(w.posts.length === 3 && w.posts[0].qty === "16" && w.posts[0].symbol === "SPY" && w.posts[0].type === "market" && b.SPY.qty === 16 && b.SPY.risk === 80 && b.SPY.stop === 715.1 && b.SPY.target === 730, "long SPY at 720.10 with the stop 5.00 away: 16 shares, $80 at risk", JSON.stringify([w.posts.map(x => [x.symbol, x.qty]), b.SPY]));
      H.ok(w.posts[1].qty === "20" && b.AAPL.qty === 20 && b.AAPL.risk === 40 && w.posts[2].qty === "8" && b.MSFT.qty === 8 && b.MSFT.risk === 4, "half a unit: 20 shares with the stop 2.00 away ($40); a tight stop is cut to what the budget has free (8 shares, $4 at risk)", JSON.stringify([b.AAPL, b.MSFT]));
      H.ok(/9:40 long SPY 16 sh, risk \$80 \[breakout\] \{stop 715\.1, target 730\}: long the index/.test(lineAt(w, "9:40")) && /9:50 long MSFT 8 sh, risk \$4 \(cut to the free budget\)/.test(lineAt(w, "9:50")), "the decision line says the shares and the dollars at risk, and when the size was cut", lineAt(w, "9:40") + " || " + lineAt(w, "9:50"));
      H.ok(/long NVDA \(not done: it needs a stop_price below the price \(720\.25\): the size is worked out from the stop\)/.test(lineAt(w, "9:55")) && /short AMZN \(not done: it needs a stop_price above the price/.test(lineAt(w, "9:55")) && !b.NVDA && !b.AMZN && w.posts.length === 3, "an entry with no stop, or a stop on the wrong side, is refused and nothing is sent", lineAt(w, "9:55"));
      H.ok(p0.budget.is_pct_of_account === 40 && p0.budget.risk_per_trade_usd === 80 && p0.budget.one_position_at_most_pct_of_budget === 50 && p0.today.loss_limit.limit_usd === -320 && p0.today.loss_limit.reached_at === null && p0.today.new_entries_allowed === true && p0.today.options.max_loss_per_position_usd === 320 && p1.positions[0].risk_usd === 80 && typeof p1.positions[0].open_result_in_risk_units === "number" && p1.budget.used_pct === 36,
        "the model is shown the unit, the cap on one position, the day's limit and where today stands, each position's dollars at risk and its result in units", JSON.stringify([p0.budget, p0.today.loss_limit, p1.positions[0]]));
      H.ok(p0.today.fast_model === null && w.fastCalls.length === 0 && w.planCalls[0].packet.limits.risk_per_share_trade_usd === 80 && w.planCalls[0].packet.limits.day_loss_limit_usd === -320 && w.planCalls[0].packet.limits.options.max_loss_per_position_usd === 320, "no fast model is called; the plan is told the unit and the limits");
      const dash = A.dashboard(w.state, w.now).day;
      H.ok(dash.riskUnitUsd === 80 && dash.lossLimitUsd === 320 && typeof dash.resultUsd === "number" && dash.lossStop === null && dash.positions.find(x => x.symbol === "SPY").riskUsd === 80 && A.dashboard(w.state, w.now).trades.riskPct === 0.001 && A.dashboard(w.state, w.now).trades.optionMaxLossUsd === 320 && A.dashboard(w.state, w.now).models.fast === null, "the Agent tab's route carries the unit, the limit, today's result and each position's risk"); }

    // an add, a trim, the close: the risk follows the shares, and the record is kept in units
    w = world({ script: byTime({ "9:40": { orders: [order("SPY", "long", 715.10)], reason: "in" }, "9:45": { orders: [order("SPY", "add", 0)], reason: "more" }, "9:50": { orders: [order("SPY", "trim", 0, { size_pct: 50 })], reason: "bank half" }, "9:55": { orders: [order("SPY", "flat", 0)], reason: "out" } }) });
    await w.run(540, 596);
    { const s = S(w), ts = s.trades, pt = A.posTrades(s)[0], rec = A.breakdown(s.trades.length ? [Object.assign({ day: DAY }, (() => { const t = pt; return { sym: t.sym, dir: t.dir, refBp: t.refBp, rk: t.risk, usd: t.pnl }; })())] : []);
      H.ok(w.posts.map(x => x.qty).join() === "16,6,11,11" && /add SPY risk \$30 \(cut to the position cap\)/.test(lineAt(w, "9:45")) && ts.length === 2 && ts[0].part === true && Math.abs(ts[0].risk - 55.15) < 0.02 && Math.abs(ts[1].risk - 55.15) < 0.02 && Math.abs(pt.risk - 110.3) < 0.03,
        "an add is sized against the position's stop and stops at half the budget (6 more shares, $30 more at risk); a trim takes its share of the risk with it; the closed position carries the whole", JSON.stringify([w.posts.map(x => x.qty), ts.map(t => t.risk), pt.risk, lineAt(w, "9:45")]));
      const rt = A.riskTable(A.posTrades(s).map(t => ({ rk: t.risk, usd: t.pnl })));
      H.ok(rt.trades_sized_from_their_stop === 1 && Math.abs(rt.mean_result_in_risk_units - pt.pnl / pt.risk) < 0.006 && rec.in_risk_units.trades_sized_from_their_stop === 1 && A.riskTable([{ refBp: 3 }]) === null, "the record in risk units: dollars made over dollars risked; absent until a trade was sized from its stop", JSON.stringify(rt));
      const hd = A.eodCSV(s).split("\n")[0].split(","), row = A.eodCSV(s).split("\n")[2].split(",");
      /* 12/29: three columns were added after these nine (move 30 min after the entry, thesis, wrong_if) */
      H.ok(hd.slice(-12, -3).join() === "riskUsd,resultInRiskUnits,spreadAtEntryBp,enteredOn,nightsHeld,alreadyRunBp,alreadyRunVsAvgRange,placeInDayRangeItsWay,minSinceThatExtreme" && hd.slice(-3).join() === "after30minFromEntryBp,thesis,wrongIf" && Math.abs(+row[row.length - 12] - ts[1].risk) < 0.01 && Math.abs(+row[row.length - 11] - ts[1].pnl / ts[1].risk) < 0.006 && row[row.length - 10] === "1" && row[row.length - 8] === "0" && row.slice(-7, -3).join("") === "", "the trades file carries the dollars risked, the result in units and the spread it was opened at (the 12/16 entry columns follow, empty on this build)", row.slice(-9).join()); }

    // ---------- 4. the day's loss limit ----------
    w = world({ pxFor: { SPY: (sm) => (sm >= 598 ? 690 : 720), TLT: () => 86, GLD: () => 288 }, script: byTime({
      "9:40": { orders: [order("SPY", "long", 715), order("TLT", "long", 85)], triggers: [trig("GLD", "above", 300, "GLD", "long", 290), trig("QQQM", "below", 100, "QQQM", "flat", 0)], triggers_keep: false, reason: "two longs" },
      "10:00": { orders: [order("TLT", "short", 90), order("AAPL", "long", 680)], options_open: [{ structure: "long_call", underlying: "SPY", expiry: "near", width: "narrow", setup: "other", close_above: 0, close_below: 0, time_stop_min: 0 }], triggers: [trig("GLD", "above", 300, "GLD", "long", 290), trig("QQQM", "below", 100, "QQQM", "flat", 0)], triggers_keep: false, reason: "try everything" } }) });
    await w.run(540, 632);
    { const s = S(w), calls = w.modelCalls.length, p10 = w.modelCalls.find(c => c.packet.time_et === "10:00").packet, r10 = s.decs.find(r => r.m === 600 && /strong model/.test(r.who)), l10 = r10.act, spy = s.trades.find(t => t.sym === "SPY");
      H.ok(w.posts[0].qty === "16" && w.posts[1].qty === "80" && spy && /attached stop/.test(spy.reason) && spy.pnl < -320 && Math.abs(spy.risk - 80) < 0.01 && s.lossStop && Math.floor(s.lossStop.m) === 598 && s.lossStop.limit === 320 && s.lossStop.usd < -320 && w.restOrders().length === 1 && w.restOrders()[0].symbol === "GLD" && w.restOrders()[0].status === "canceled" && w.dels.length >= 1,
        "a position gaps through its stop to a loss past four units: the limit is reached at that look, and the entry order resting at the broker is cancelled", JSON.stringify([s.lossStop, spy && spy.pnl, w.restOrders().map(o => [o.symbol, o.status])]));
      H.ok(p10.today.loss_limit.reached_at === "9:58" && p10.today.loss_limit.result_so_far_usd < -320 && p10.today.new_entries_allowed === false && p10.today.options.new_entry_allowed === false && p10.triggers_standing.length === 1 && /flat QQQM/.test(p10.triggers_standing[0].then) && p10.positions.length === 1 && p10.positions[0].symbol === "TLT", "the next decision is told so; the standing entry order is gone, the exit order and the other position stay", JSON.stringify([p10.today.loss_limit, p10.triggers_standing]));
      H.ok(/flat TLT \(closed, not reversed: the day's loss limit is reached\)/.test(l10) && /long AAPL \(not done: today's loss limit was reached at 9:58 \(-\$\d+\.\d\d against a limit of -\$320\): nothing new is opened today\)/.test(l10) && /SPY long call \(not done: today's loss limit was reached/.test(l10) && r10.trig === "QQQM below 100 -> flat QQQM" && s.trig.length === 1 && s.trig[0].action === "flat" && !s.book.TLT && !s.book.AAPL && s.obook.length === 0 && w.optPosts.length === 0 && w.restOrders().length === 1,
        "after the limit: a reversal only closes, a new position and a new option are refused with the reason, a new entry trigger is dropped, an exit trigger is kept", l10);
      H.ok(calls === 5 && s.done[605] === "stopped" && s.done[630] === "stopped" && s.log.some(l => /10:05 no more decisions today: the loss limit is reached and nothing is open/.test(l)) && s.decs.some(r => r.who === "loss limit" && /reached the limit of -\$320 \(4 risk units\)/.test(r.why)), "at the limit with nothing open no more decisions are bought; the decisions file has the moment", `${calls} calls`);
      await w.run(632.5, 963);
      const dj = A.eodDay(S(w), M(w)), rv = w.reviewCalls[0];
      H.ok(w.modelCalls.length === 5 && S(w).final && rv && rv.packet.risk.loss_limit_reached_at === "9:58" && rv.packet.risk.day_loss_limit_usd === -320 && rv.packet.risk.day_result_usd < -320 && rv.packet.risk.today_in_risk_units.lost_more_than_one_unit === 1 && dj.status.loss_limit_reached.at === "9:58" && dj.setup.risk_per_share_trade_usd === 80 && dj.setup.day_loss_limit_usd === -320 && dj.results.day_result_usd < -320 && A.dashboard(w.state, w.now).day.lossStop.at === "9:58",
        "the rest of the day costs nothing; the review, the day file and the tab are told the limit was reached, and the record shows a stop that did not hold", JSON.stringify(dj.status.loss_limit_reached)); }

    // ---------- 5. orders that rest at the broker ----------
    w = world({ script: byTime({
      "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720, { target_price: 728, time_stop_min: 60, confidence_pct: 65 }), trig("MSFT", "below", 718, "MSFT", "long", 716, { setup: "fade_extreme" }),
                           trig("NVDA", "below", 700, "NVDA", "short", 705), trig("SPY", "above", 725, "TLT", "long", 80), trig("SPY", "below", 700, "SPY", "flat", 0)], triggers_keep: false, reason: "orders at levels" },
      "9:50": { orders: [order("MSFT", "long", 715)], triggers_keep: true, reason: "take MSFT now" },
      "9:55": { triggers: [], triggers_keep: false, reason: "clear" } }) });
    await w.run(540, 586);
    { const s = S(w), ro = w.restOrders(), p945 = w.modelCalls[1].packet;
      H.ok(w.restPosts.length === 2 && ro.length === 2 && w.restPosts[0].symbol === "AAPL" && w.restPosts[0].type === "stop" && w.restPosts[0].stop_price === "722" && w.restPosts[0].side === "buy" && w.restPosts[0].qty === "22" && w.restPosts[0].time_in_force === "day" && w.restPosts[0].client_order_id === "ag-20261211-580-rest1-AAPL" && w.restPosts[1].symbol === "MSFT" && w.restPosts[1].type === "limit" && w.restPosts[1].limit_price === "718" && w.restPosts[1].qty === "22" && A.isRestOrder(ro[0]) && !A.isRestOrder({ client_order_id: "ag-20261211-580-in-AAPL" }),
        "a break above the level rests as a stop order, a fade back to it as a limit order; each is sized from its stop at the level (here cut to half the budget)", JSON.stringify(w.restPosts));
      H.ok(s.trig.length === 5 && s.trig[0].oid === ro[0].id && s.trig[0].okind === "stop" && s.trig[0].qty === 22 && s.trig[1].okind === "limit" && !s.trig[2].oid && !s.trig[3].oid && !s.trig[4].oid && w.posts.length === 2,
        "the third has no budget left to reserve, the fourth watches another symbol and the fifth is an exit: those are watched by code", JSON.stringify(s.trig.map(t => [t.trade, t.oid || null])));
      H.ok(p945.budget.used_pct === 99 && p945.triggers_standing[0].rests_at_the_broker === "stop order, 22 shares" && p945.triggers_standing[1].rests_at_the_broker === "limit order, 22 shares" && p945.triggers_standing[2].rests_at_the_broker === false && p945.triggers_standing[0].size_pct === 100 && /AAPL above 722 → long AAPL \(resting\), MSFT below 718 → long MSFT \(resting\), NVDA below 700 → short NVDA,/.test(lineAt(w, "9:40")),
        "an order that rests holds its part of the budget, and the model is shown which of its orders rest", JSON.stringify([p945.budget, p945.triggers_standing.map(t => t.rests_at_the_broker), lineAt(w, "9:40")]));
      const dt = A.dashboard(w.state, w.now).day;
      H.ok(dt.triggers[0].resting === "stop" && dt.triggers[0].shares === 22 && dt.triggers[2].resting === null && dt.restingUsd === 22 * 722 + 22 * 718, "the tab's route marks them");
      // the stop order fills at the broker between two looks
      w.fillRest(ro[0].id, 722.05);
      await w.run(586.5, 588);
      const b = S(w).book.AAPL, row = S(w).decs.find(r => r.who === "resting order");
      H.ok(b && b.dir === 1 && b.qty === 22 && b.entryPx === 722.05 && b.entryRef === 722.05 && b.stop === 720 && b.target === 728 && b.until === b.entryM + 60 && b.by === "resting order" && b.setup === "breakout" && b.conf === 65 && Math.abs(b.risk - 45.1) < 0.01 && S(w).trig.length === 4 && !S(w).trig.some(t => t.trade === "AAPL") && S(w).changes === 1 && S(w).trigFired === 1,
        "a fill is booked at the next look, at the fill price, with the stop, target, time limit, setup and confidence decided when the order was set", JSON.stringify(b));
      H.ok(row && /^long AAPL 22 sh, risk \$45 \[breakout\] \{stop 720, target 728, until/.test(row.act) && /the stop order at 722 \(set 9:40\) filled at 722\.05/.test(row.why) && S(w).log.some(l => /resting order: the stop order at 722/.test(l)) && !w.logs.some(l => /adopting the broker/.test(l)), "the decisions file has a row for it, and the position is never 'adopted' as an unknown one", row && row.act + " | " + row.why);
      // the model trades MSFT itself while its limit order rests: the order comes down first
      await w.run(588.5, 591);
      const mo = w.restOrders().find(o => o.symbol === "MSFT");
      H.ok(mo.status === "canceled" && w.dels.includes(mo.id) && S(w).book.MSFT && S(w).book.MSFT.by === "strong model" && !S(w).trig.some(t => t.trade === "MSFT") && S(w).trig.length === 3 && (S(w).restDying || []).length === 0 && w.posts.filter(x => x.symbol === "MSFT" && x.type === "market").length === 1,
        "the model's own order in a symbol cancels the order resting there before it goes out; the other standing orders stay", JSON.stringify([mo.status, S(w).trig.map(t => t.trade)]));
      await w.run(591.5, 596);
      H.ok(S(w).trig.length === 0 && w.restOrders().every(o => o.status !== "new"), "a decision that replaces the list leaves nothing resting"); }

    // the broker refuses the order: the level is watched by code, as before
    w = world({ pxFor: { AAPL: (sm) => (sm >= 588 ? 723 : 720.5) }, script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720)], triggers_keep: false, reason: "level" } }) });
    w.rejectRest = "stop orders are not accepted for this asset";
    await w.run(540, 591);
    { const s = S(w), tr = s.trades, b = s.book.AAPL;
      H.ok(w.restPosts.length === 1 && w.restOrders().length === 0 && w.logs.some(l => /the broker did not take a resting stop order \(long 22 AAPL at 722: stop orders are not accepted/.test(l)) && b && b.by === "trigger order" && b.qty === 22 && b.stop === 720 && Math.abs(b.risk - 66) < 0.01 && s.decs.some(r => r.who === "trigger order" && /long AAPL 22 sh, risk \$66 \(cut to the position cap\)/.test(r.act)),
        "an order the broker refuses stays a code-watched trigger and is carried out at the level like before, sized from its stop", JSON.stringify([b, w.logs.filter(l => /resting/.test(l))])); }

    // a cancel that does not take, and the order fills first: it is a position, with its stop
    w = world({ script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720, { target_price: 730 })], triggers_keep: false, reason: "level" }, "9:45": { triggers: [], triggers_keep: false, reason: "changed my mind" } }) });
    await w.run(540, 584); w.cancelStuck = true;
    await w.run(584.5, 586);
    { const id = w.restOrders()[0].id;
      H.ok(S(w).trig.length === 0 && (S(w).restDying || []).length === 1 && w.dels.filter(x => x === id).length >= 2 && w.orders[id].status === "new", "a cancelled order that is still alive at the broker is kept in view and cancelled again");
      w.fillRest(id, 722.1);
      await w.run(586.5, 588);
      const b = S(w).book.AAPL;
      H.ok(b && b.qty === 22 && b.stop === 720 && b.target === 730 && b.by === "resting order" && (S(w).restDying || []).length === 0 && !w.logs.some(l => /adopting the broker/.test(l)), "if it fills before the cancel takes, it is booked as the position it is, with its stop and target", JSON.stringify(b)); }

    // while the order cannot be read, a broker position in its symbol is not adopted as a stranger
    w = world({ script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720)], triggers_keep: false, reason: "level" } }) });
    await w.run(540, 582);
    { const id = w.restOrders()[0].id, t0 = w.io.trade; w.io.trade = async (p) => (w.orderReadDown && p === `/orders/${id}` ? { status: 500, body: {} } : t0(p));
      w.orderReadDown = true; w.fillRest(id, 722.02);
      await w.run(582.5, 586);
      H.ok(!S(w).book.AAPL && S(w).trig.length === 1 && !w.logs.some(l => /adopting the broker/.test(l)) && w.modelCalls.length === 2, "the order's state cannot be read: the decision goes ahead and the position waits to be booked properly");
      w.orderReadDown = false;
      await w.run(586.5, 587.5);
      H.ok(S(w).book.AAPL && S(w).book.AAPL.stop === 720 && S(w).book.AAPL.by === "resting order", "once it can be read it is booked with its stop"); }

    // partly filled: the rest is cancelled at once and what filled is booked with its stop
    w = world({ script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720)], triggers_keep: false, reason: "level" } }) });
    await w.run(540, 582);
    { const id = w.restOrders()[0].id; w.fillRest(id, 722.03, 9); w.orders[id].type = "limit";
      const d0 = w.io.del; w.io.del = async (p) => { const o = w.orders[p.split("/").pop()]; (w.dels || (w.dels = [])).push(o.id); if (o.status === "partially_filled" || o.status === "new") o.status = "canceled"; return { status: 204, body: null }; };
      await w.run(582.5, 584);
      H.ok(S(w).book.AAPL && S(w).book.AAPL.qty === 9 && S(w).book.AAPL.stop === 720 && S(w).book.AAPL.entryM === Math.floor(S(w).book.AAPL.entryM) && S(w).trig.length === 0 && w.dels.includes(id) && w.orders[id].status === "canceled" && S(w).decs.some(r => r.who === "resting order" && /9 of 22 shares/.test(r.why)) && !w.logs.some(l => /adopting the broker/.test(l)),
        "a partly filled order is not left open: the rest is cancelled and the shares that filled are booked with their stop", JSON.stringify(S(w).book.AAPL)); w.io.del = d0; }
    // a trigger watching another symbol opens a symbol where an order rests: that order comes down first
    w = world({ pxFor: { TLT: (sm) => (sm >= 583 ? 87 : 86) }, script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720), trig("TLT", "above", 86.5, "AAPL", "long", 718)], triggers_keep: false, reason: "two ways in" } }) });
    await w.run(540, 585);
    { const ro = w.restOrders()[0];
      H.ok(ro.status === "canceled" && S(w).book.AAPL && S(w).book.AAPL.by === "trigger order" && S(w).book.AAPL.stop === 718 && S(w).trig.length === 0 && !w.logs.some(l => /adopting the broker|while the book already holds/.test(l)), "one position, not two: the resting order in that symbol is cancelled before the other order is sent", JSON.stringify([ro.status, S(w).book.AAPL && S(w).book.AAPL.qty])); }

    // an order that dies at the broker with nothing filled goes back to being watched by code
    w = world({ pxFor: { AAPL: (sm) => (sm >= 588 ? 723 : 720.5) }, script: byTime({ "9:40": { triggers: [trig("AAPL", "above", 722, "AAPL", "long", 720)], triggers_keep: false, reason: "level" } }) });
    await w.run(540, 582);
    { const id = w.restOrders()[0].id; w.orders[id].status = "canceled";
      await w.run(582.5, 584);
      H.ok(S(w).trig.length === 1 && !S(w).trig[0].oid && /canceled/.test(S(w).trig[0].restErr) && w.logs.some(l => /is canceled at the broker — the level is watched by code instead/.test(l)), "cancelled from outside (a restart cancels open orders): the trigger stays, watched by code");
      await w.run(584.5, 590);
      H.ok(S(w).book.AAPL && S(w).book.AAPL.by === "trigger order", "and it still fires at its level"); }

    // no entry order rests past the last entry time; one the book does not know is swept at the start
    w = world({ script: byTime({ "15:40": { triggers: [trig("AAPL", "above", 760, "AAPL", "long", 750)], triggers_keep: false, reason: "late level" } }) });
    w.strayOrders = [{ id: "x9", client_order_id: "ag-20261211-575-rest7-AAPL", status: "new", symbol: "AAPL", side: "buy", qty: "5" }, { id: "x10", client_order_id: "ag-20261211-575-in-AAPL", status: "new", symbol: "AAPL", side: "buy", qty: "5" }, { id: "x11", client_order_id: "sip-20261211-ZZZ-stop", status: "new", symbol: "ZZZ", side: "sell", qty: "5" }];
    await w.run(540, 581);
    H.ok(w.dels.join() === "x9" && w.logs.some(l => /cancelled a resting order the book does not know \(buy 5 AAPL\)/.test(l)), "at the first look after a start, a resting order of this sleeve that its book does not know is cancelled; no other order is touched", JSON.stringify(w.dels));
    w.strayOrders = [];
    await w.run(939, 944.5);
    { const id = w.restOrders()[0] && w.restOrders()[0].id;
      H.ok(id && w.orders[id].status === "new" && S(w).trig.length === 1, "an entry order set at 15:40 rests");
      await w.run(945, 946);
      H.ok(w.orders[id].status === "canceled" && S(w).trig.length === 0, "from 15:45 it is cancelled: no new position is opened after that time"); }
    H.ok(A.restKind({ mode: "live", book: {} }, { action: "long", watch: "SPY", trade: "SPY", when: "above" }) === "stop" && A.restKind({ mode: "live", book: {} }, { action: "short", watch: "SPY", trade: "SPY", when: "above" }) === "limit" && A.restKind({ mode: "live", book: {} }, { action: "short", watch: "SPY", trade: "SPY", when: "below" }) === "stop" && A.restKind({ mode: "live", book: {} }, { action: "long", watch: "SPY", trade: "SPY", when: "below" }) === "limit"
      && A.restKind({ mode: "shadow", book: {} }, { action: "long", watch: "SPY", trade: "SPY", when: "above" }) === null && A.restKind({ mode: "live", book: { SPY: { dir: 1, qty: 1 } } }, { action: "short", watch: "SPY", trade: "SPY", when: "below" }) === null && A.restKind({ mode: "live", book: {} }, { action: "add", watch: "SPY", trade: "SPY", when: "above" }) === null && A.restKind({ mode: "live", book: {} }, { action: "long", watch: "QQQM", trade: "SPY", when: "above" }) === null,
      "which orders rest: long above and short below as stop orders, long below and short above as limit orders; never in shadow mode, never where a position is held, never an add, never across symbols");

    // ---------- 6. alarms ----------
    w = world({ pxFor: { AAPL: (sm) => (sm >= 582.5 ? 721.5 : 720.5) }, script: byTime({
      "9:40": { alarms: [{ symbol: "SPY", above: 722, below: 0 }, { symbol: "DIA", above: 100, below: 0 }, { symbol: "AAPL", above: 721, below: 715 }, { symbol: "GLD", above: 300, below: 0 }, { symbol: "IWM", above: 300, below: 0 }, { symbol: "SPY", above: 999, below: 0 }], reason: "four names" },
      woken: () => ({ orders: [order("AAPL", "long", 719)], reason: "the break" }) }) });
    await w.run(540, 581.5);
    { const s = S(w);
      H.ok(s.alarms.length === 3 && s.alarms.map(a => a.sym).join() === "SPY,AAPL,GLD" && s.alarms[0].above === 999 && s.alarms[1].below === 715 && s.wake.sym === "SPY" && /\[wake SPY – \/ 999, AAPL 715 \/ 721, GLD – \/ 300\]/.test(lineAt(w, "9:40")) && A.dashboard(w.state, w.now).day.alarms.length === 3,
        "up to four alarms, one per symbol (a second for the same symbol replaces the first; a fifth symbol is ignored); one already passed is dropped", JSON.stringify(s.alarms));
      await w.run(582, 584.5);
      const wk = w.modelCalls[1], reads = w.liveReads.filter(r => r.at < at(582.5)).pop();
      H.ok(wk && /AAPL traded 721\.50, reached your alarm at or above 721/.test(wk.packet.woken_by) && wk.packet.alarms_set.length === 3 && S(w).book.AAPL && S(w).book.AAPL.by === "alarm (strong model)" && S(w).alarms.length === 0 && S(w).wake === null && S(w).wakes === 1 && ["SPY", "AAPL", "GLD"].every(k => reads.syms.includes(k)),
        "every alarm's symbol is read at each look; the one that trades calls the model early with the reason, and the alarms are spent", wk && wk.packet.woken_by);
      H.ok(A.cleanAlarms({ alarms: [{ symbol: "NOPE", above: 5, below: 0 }, { symbol: "SPY", above: 0, below: 0 }, null] }).length === 0 && A.cleanAlarms({ wake_symbol: "TLT", wake_above: 90, wake_below: 0 })[0].sym === "TLT" && A.alarmsOf({ wake: { sym: "SPY", above: 1 } }).length === 1, "a symbol it cannot hold or an alarm with no level is ignored; the one-alarm fields of the earlier builds are still read"); }

    // ---------- 7. a closer look ----------
    w = world({ script: byTime({ "9:45": { orders: [order("AAPL", "long", 718)], reason: "after a look" } }) });
    w.lookScript = (p) => (p.time_et === "9:45" ? ["aapl", "XLK", "NOPE", "MSFT"] : p.time_et === "9:55" ? ["NOPE"] : null);
    await w.run(540, 586);
    { const s = S(w), r1 = w.modelCalls[1], r2 = w.lookRounds[0], res = JSON.parse(r2.body.messages[2].content[0].content), ch = res.charts[0], row = s.decs.filter(r => /strong model/.test(r.who))[1];
      H.ok(w.modelCalls.length === 3 && w.lookRounds.length === 1 && r1.body.tools.map(t => t.name).join() === "decide,look_closer" && /You may first call `look_closer` once\. Then answer by calling the `decide` tool/.test(r1.body.messages[0].content.slice(-1)[0].text) && r2.body.messages.length === 3 && r2.body.messages[1].role === "assistant" && r2.body.messages[1].content[0].type === "thinking" && r2.body.messages[2].content[0].type === "tool_result" && r2.body.messages[2].content[0].tool_use_id === "look1" && /Do not ask for another look/.test(r2.body.messages[2].content[1].text) && JSON.stringify(r2.body.messages[0]) === JSON.stringify(r1.body.messages[0]),
        "the look is one extra round: the model's own turn goes back unchanged, then the answer, then the instruction to decide", JSON.stringify(r1.body.tools.map(t => t.name)));
      H.ok(res.charts.length === 2 && ch.symbol === "AAPL" && res.charts[1].symbol === "XLK" && ch.as_of === "9:45" && ch.bars_1min.columns.join() === "time,open,high,low,close,volume,vwap" && ch.bars_1min.rows.length === 15 && ch.bars_1min.rows[14][0] === "9:45" && ch.closes_5min_today.rows.length === 3 && ch.levels.rows.some(r => r[0] === "day_high") && ch.levels.rows.some(r => r[0] === "prior_close") && ch.levels.rows.some(r => r[0] === "opening_range_high") && ch.levels.rows.every((r, i, a) => i === 0 || a[i - 1][1] >= r[1]) && typeof ch.vs_vwap_pct === "number" && ch.last === ch.bars_1min.rows[14][4],
        "the answer: up to two symbols it is shown (case ignored, unknown names dropped); one-minute bars since the open with VWAP and volume, the day's 5-minute closes, and the levels sorted by price with their distance", JSON.stringify([res.charts.map(c => c.symbol), ch.levels.rows.slice(0, 3), ch.bars_1min.rows.length]));
      H.ok(s.looks === 1 && s.book.AAPL && row.look === "AAPL XLK" && Math.abs(row.usd - 2 * r1AndCost(w)) < 1e-9 && row.tin === 4000 && w.modelCalls[0].packet.today.closer_looks_left === 8 && w.modelCalls[1].packet.today.closer_looks_left === 8 && w.logs.some(l => /9:45 a closer look at AAPL, XLK \(1 of 8 today\)/.test(l)) && A.eodDecisionsCSV(s).split("\n")[2].endsWith(",AAPL XLK,") && A.dashboard(w.state, w.now).day.looks === 1,
        "the decision that follows is carried out; its row has what was looked at and the cost of both rounds", JSON.stringify([row.look, row.usd, row.tin]));
      await w.run(586.5, 596);
      const r3 = w.lookRounds[1], res3 = JSON.parse(r3.body.messages[2].content[0].content);
      H.ok(/nothing you are shown was named/.test(res3.error) && S(w).looks === 2 && w.modelCalls.find(c => c.packet.time_et === "9:55").packet.today.closer_looks_left === 7, "a look that names nothing it is shown is answered with the reason and still counts");
      S(w).looks = A.CFG.LOOK_MAX_PER_DAY; w.lookScript = () => ["AAPL"];
      await w.run(596.5, 601);
      const last = w.modelCalls[w.modelCalls.length - 1];
      H.ok(last.body.tools.length === 1 && last.packet.today.closer_looks_left === 0 && w.lookRounds.length === 2, "at the day's limit the tool is no longer offered");
      S(w).looks = 0; S(w).thrift = true;
      await w.run(601.5, 606);
      H.ok(w.modelCalls[w.modelCalls.length - 1].body.model === A.CFG.FALLBACK_MODEL && w.modelCalls[w.modelCalls.length - 1].body.tools.length === 1, "nor on the cheaper model"); }
    { const d1 = A.buildDay([570, 571, 572].map((m, i) => ({ t: new Date(at(m)).toISOString(), o: 100 + i, h: 101 + i, l: 99.5 + i, c: 100.5 + i, v: 100 * (i + 1) })), DAY, 1), ch = A.chartOf("ZZ", d1, null, { prevClose: 98, prevHigh: 99, prevLow: 97 }, 573, {});
      H.ok(ch.last === 102.5 && ch.day_pct === 4.592 && ch.bars_1min.rows.length === 3 && ch.levels.rows[0][0] === "day_high" && ch.levels.rows[0][1] === 103 && ch.levels.rows.find(r => r[0] === "prior_day_low")[2] === Math.round((97 / 102.5 - 1) * 1e4) && ch.closes_5min_today.rows.length === 0 && A.chartOf("ZZ", null, null, null, 573, {}).error === "no bars for this symbol today" && A.cleanLook({ charts: ["spy", "SPY", 5, null, "XLF"] }).join() === "SPY,XLF" && A.cleanLook(null).length === 0,
        "the chart, from bars alone: last price, the levels around it in basis points; no bars is said, not guessed", JSON.stringify(ch.levels.rows)); }

    // ---------- 8. stocks in play ----------
    { const uni = { AAA: { ovAvg: 1000, prevClose: 20, atr: 1, avgVol: 3e6, etb: true, shortable: true }, BBB: { ovAvg: 1000, prevClose: 50, atr: 2, avgVol: 5e6, etb: false, shortable: true }, CCC: { ovAvg: 1000, prevClose: 30, atr: 1, avgVol: 4e6, etb: true, shortable: true }, DDD: { ovAvg: 0, prevClose: 30, atr: 1, avgVol: 4e6 }, EEE: { ovAvg: 1000, prevClose: 4, atr: 1, avgVol: 4e6 } };
      const first = { AAA: { o: 21, h: 22, l: 20.5, c: 21.5, v: 3000 }, BBB: { o: 49, h: 50, l: 48, c: 48.5, v: 9000 }, CCC: { o: 30, h: 31, l: 29, c: 30, v: 500 }, DDD: { o: 30, h: 31, l: 29, c: 30, v: 9000 }, EEE: { o: 4.2, h: 5, l: 4, c: 4.5, v: 9000 } };
      const al = SIP.alsoRan(uni, first, [{ sym: "BBB" }]), al2 = SIP.alsoRan(uni, first, []);
      H.ok(al.length === 1 && al[0].sym === "AAA" && al[0].rvol === 3 && al[0].gapPct === 5 && al[0].atrPct === 4.76 && al[0].etb === true && al2.map(x => x.sym).join() === "BBB,AAA" && al2[0].etb === false, "the other sleeve's scan keeps the names below its own cut: same ranking, its own picks left out, under-volume and penny names left out", JSON.stringify(al2)); }
    const also = [{ sym: "PLAYA", rvol: 6.1, o: 50, c: 51, gapPct: 4.2, atrPct: 3.1, avgVol: 5e6, etb: true, shortable: true }, { sym: "TOPA", rvol: 6, o: 50, c: 51, gapPct: 1, atrPct: 3, avgVol: 5e6, etb: true, shortable: true }, { sym: "AAPL", rvol: 5.9, o: 270, c: 271, gapPct: 1, atrPct: 2, avgVol: 5e7, etb: true, shortable: true },
                  { sym: "CHEAP", rvol: 5.8, o: 8, c: 8.1, gapPct: 1, atrPct: 5, avgVol: 5e6, etb: true, shortable: true }, { sym: "THIN", rvol: 5.7, o: 40, c: 41, gapPct: 1, atrPct: 3, avgVol: 1e6, etb: true, shortable: true }, { sym: "NOBRW", rvol: 5.6, o: 40, c: 39, gapPct: -2, atrPct: 4, avgVol: 3e6, etb: false, shortable: true },
                  ...[1, 2, 3, 4, 5, 6].map(i => ({ sym: "PL" + "ABCDEF"[i - 1], rvol: 5 - i * 0.1, o: 30, c: 30, gapPct: 0.5, atrPct: 2, avgVol: 3e6, etb: true, shortable: true }))];
    H.ok(A.playList({ _sip: { day: DAY, scanned: false, also } }, DAY) === null && A.playList({ _sip: { day: "2026-12-10", scanned: true, also } }, DAY) === null && A.playList({}, DAY) === null && A.playList({ _sip: { day: DAY, scanned: true } }, DAY).length === 0, "before the other sleeve's scan today's list is not known; a scan with nothing below its cut gives an empty list");
    w = world({ script: byTime({ "9:45": { orders: [order("PLAYA", "long", 715), order("NOBRW", "short", 730), order("TOPA", "long", 700)], alarms: [{ symbol: "PLB", above: 800, below: 0 }], reason: "in play" } }) });
    w.state._sip = { day: DAY, scanned: false, cands: [], carry: [] };
    await w.run(540, 581);
    H.ok(!S(w).play && w.modelCalls[0].packet.stocks_in_play === undefined && A.TRADABLE().length === 18, "until the scan has run there are no stocks in play");
    w.state._sip = { day: DAY, scanned: true, cands: [{ sym: "TOPA" }], carry: [], also };
    await w.run(581.5, 586);
    { const s = S(w), p = w.modelCalls[1].packet, tb = p.stocks_in_play, l = lineAt(w, "9:45");
      H.ok(s.play.map(x => x.sym).join() === "PLAYA,NOBRW,PLA,PLB,PLC,PLD" && s.play[0].rvol === 6.1 && s.play[0].etb === true && s.play[1].etb === false && s.play[0].first === "up" && A.TRADABLE().length === 24 && A.NAMES().includes("PLAYA") && w.logs.some(l => /stocks in play today: PLAYA \(6\.1x opening volume, gap 4\.2%\), NOBRW \(5\.6x opening volume, gap -2%, long only\)/.test(l)),
        "today's list: the next names in the scan's ranking, at most six; the other sleeve's own picks, the fixed names, cheap and thin stocks are left out", JSON.stringify(s.play.map(x => x.sym)));
      H.ok(tb && tb.for_today_only === true && tb.columns.join() === "symbol,last,day_pct,from_open_pct,vs_vwap_pct,last_30min_pct,place_in_day_range_0_to_1,opening_rel_volume,gap_pct,avg_day_range_pct,can_be_shorted" && tb.rows.length === 6 && tb.rows[0][0] === "PLAYA" && tb.rows[0][1] > 0 && tb.rows[0][7] === 6.1 && tb.rows[0][8] === 4.2 && typeof tb.rows[0][9] === "number" && tb.rows[1][10] === false && s.ctx.PLAYA && s.ctx.PLAYA.prevClose > 0,
        "the model is shown them as a table: the tape now, and what the scan measured at the open", JSON.stringify(tb && tb.rows[0]));
      H.ok(s.book.PLAYA && s.book.PLAYA.dir === 1 && s.book.PLAYA.stop === 715 && /short NOBRW \(not done: NOBRW is not on the broker's easy-to-borrow list today: long only\)/.test(l) && /TOPA \(not done: not a symbol you can hold today\)/.test(l) && !s.book.TOPA && s.alarms.length === 1 && s.alarms[0].sym === "PLB",
        "it can trade and watch them like any stock; one that cannot be borrowed is long only; a name the other sleeve is trading is refused, and the decision line says so", l);
      H.ok(w.newsCalls.some(q => /PLAYA/.test(q)) && A.eodDecisionsCSV(s).split("\n")[0].includes(",LLY,PLAYA,NOBRW,PLA,PLB,PLC,PLD,tokensIn") && A.dashboard(w.state, w.now).day.play.length === 6 && A.dashboard(w.state, w.now).day.play[0].symbol === "PLAYA" && A.eodDay(s, M(w)).setup.stocks_in_play_today[1].can_be_shorted === false,
        "their headlines are read, and their prices are in the decisions file; the tab's route and the day file list them");
      w.brokers.PLC = { qty: 7, avg: 30 }; S(w).needSync = true;
      await w.run(586.5, 591);
      H.ok(S(w).book.PLC && S(w).book.PLC.qty === 7 && S(w).book.PLC.note === "adopted", "a position in one of today's names at the broker is this sleeve's, like any of its symbols");
      const sip2 = JSON.parse(JSON.stringify(w.state._sip)); sip2.also = also.slice(6); w.state._sip = sip2;
      await w.run(591.5, 596);
      H.ok(S(w).play.map(x => x.sym).join() === "PLAYA,NOBRW,PLA,PLB,PLC,PLD", "the list is fixed for the day once set");
    }
    // the morning after: a share position is still at the broker in one of YESTERDAY's names (its close failed). It is still read as ours, and closed.
    w = world({ script: () => D({ orders: [order("PLC", "long", 700)], reason: "more of it" }) });
    w.state._agentSleeve = Object.assign(A.freshDay("2026-12-10"), { mode: "live", book: { PLC: { dir: 1, qty: 7, entryPx: 715, entryRef: 715, entryM: 700 } }, play: [{ sym: "PLC", rvol: 3, gap: 1, atr: 2, etb: true }] });
    w.brokers.PLC = { qty: 7, avg: 715 };
    await w.run(540, 581);
    { const s2 = S(w), r1 = s2.decs.find(r => /strong model/.test(r.who));
      H.ok(s2.day === DAY && s2.playLeft.join() === "PLC" && A.TRADABLE().includes("PLC") && !s2.book.PLC && w.brokers.PLC.qty === 0 && s2.trades.some(t => t.sym === "PLC" && /left from yesterday's stocks in play/.test(t.reason)) && w.logs.some(l => /still holding PLC from yesterday's stocks in play/.test(l)) && /long PLC \(not done: PLC was one of yesterday's stocks in play: it can only be closed\)/.test(r1.act),
        "a position left in one of yesterday's names is closed at the next day's first decision, not orphaned; the name cannot be opened again", JSON.stringify([s2.playLeft, s2.trades.map(t => [t.sym, t.reason]), r1 && r1.act])); }

    A.CFG.MODE = "shadow";
  } catch (e) { H.ok(false, "agent desk test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
// the cost of one of the world's default answers (2,000 tokens in, 60 or 150 out), for the two-round check
function r1AndCost(w) { const p = A.CFG.PRICE[A.CFG.MODEL]; return ((2000 * p[0] + 60 * p[1]) + (2000 * p[0] + 150 * p[1])) / 2e6; }
