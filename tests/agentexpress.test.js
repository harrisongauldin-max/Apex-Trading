// 12/30, THE DESK, PHASE 4 (L78): more ways to express a view. Pairs (two legs, one view), options on the twelve stocks
// (the four structures that pay a premium and cannot lose more than it), and conviction sizing (behind its switch: off).
"use strict";
const H = require("./helpers"); H.quiet();
require(H.R("constants.js")).AGENT_SLEEVE_CONVICTION = false;          // this file tests the switch off, then turns it on itself for the sizing checks
const A = require(H.R("agentSleeve.js"));
const DAY = "2026-12-11";
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(Object.assign({ thesis: true }, o)); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const TH = "Chip makers have run on the same order news; NVDA has the orders and AMD has only the sympathy move, which should come out.";
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 50, setup: "pair_nvda_amd", stop_price: stop, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60, thesis: TH, wrong_if: "AMD wins a named order" }, o || {});
const dec = (input) => A.parseDecision({ content: [{ type: "tool_use", name: "decide", input: Object.assign({ orders: [], reason: "r", notebook: "" }, input) }] });

(async () => {
  try {
    const d = A.SYSTEM.decide;
    H.ok(A.CFG.PAIRS === true && A.CFG.OPT_STOCKS === true && A.CFG.CONVICTION === false && /PAIRS\. One view can be two positions/.test(d) && /with the same `setup` name beginning `pair_`/.test(d) && /Each leg is still a trade of its own in your record/.test(d) &&
         /STOCK OPTIONS\. An option position may also be on one of your twelve stocks/.test(d) && /long call, long put, bull call spread, bear put spread/.test(d) && /nothing is held through a report/.test(d) && !/CONVICTION\. `size_pct` may go above 100/.test(d) && /25 to 100 \(100 = the full unit/.test(JSON.stringify(A.TOOLS.decide)),
         "as shipped: pairs and stock options are on and described; conviction sizing is off and not mentioned");

    // ── pairs ──
    A._reset();
    const L = { SPY: 720, NVDA: 180, AMD: 150, TLT: 86.4, AAPL: 250, DIA: 468, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
    let w = world({ pxFor, script: (p) => (p.time_et === "10:05" ? D({ orders: [order("NVDA", "long", 177), order("AMD", "short", 152.5)], reason: "the pair" })
                                             : p.time_et === "10:10" ? D({ orders: [order("AAPL", "long", 247, { setup: "pair_alone" })], reason: "one leg is not a pair" })
                                             : p.time_et === "11:00" ? D({ orders: [{ symbol: "NVDA", target: "flat", size_pct: 0, setup: "", stop_price: 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 0, thesis: "", wrong_if: "" }, { symbol: "AMD", target: "flat", size_pct: 0, setup: "", stop_price: 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 0, thesis: "", wrong_if: "" }], reason: "the view ended" }) : D({})) });
    await w.run(540, 606);
    { const b = S(w).book, id = b.NVDA && b.NVDA.pair;
      H.ok(b.NVDA && b.AMD && id === `pair_nvda_amd@${DAY} 10:05` && b.AMD.pair === id && b.NVDA.dir === 1 && b.AMD.dir === -1 && S(w).log.some(l => /pair pair_nvda_amd: long NVDA, short AMD \(one view; each leg keeps its own stop\)/.test(l)),
           "two orders in one decision, one long and one short, with the same pair_ name are tied together, and the decision line says so", S(w).log.slice(-1)[0]); }
    L.NVDA = 182; L.AMD = 149;
    await w.run(606.5, 616);
    { const pk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "10:15")[0].packet, po = pk.pairs_open, b = S(w).book, usd = (182 - b.NVDA.entryPx) * b.NVDA.qty + (b.AMD.entryPx - 149) * b.AMD.qty;
      H.ok(po && po.length === 1 && po[0].pair === "pair_nvda_amd" && po[0].legs.length === 2 && Math.abs(po[0].result_usd - usd) < 0.02 && po[0].result_bp_on_gross > 0 && pk.positions.filter(x => x.pair === "pair_nvda_amd").length === 2 && !b.AAPL.pair && !pk.positions.find(x => x.symbol === "AAPL").pair,
           "the pair is shown with its combined result in dollars and against its gross size; a single leg named pair_ is not a pair", JSON.stringify(po)); }
    await w.run(616.5, 661);
    { const ts = S(w).trades.filter(t => t.pair), tab = A.pairTable(A.posTrades(S(w)).map(t => Object.assign({}, t, { retBp: t.refBp })));
      H.ok(ts.length === 2 && ts.every(t => t.pair === `pair_nvda_amd@${DAY} 10:05`) && !S(w).book.NVDA && !S(w).book.AMD && tab && tab.pairs === 1 && tab.mean_bp_per_leg > 0 && tab.share_that_made_money === 1,
           "closed together, both trades carry the pair, and the pairs table counts it once with the mean of its legs", JSON.stringify(tab)); }
    H.ok(A.pairTable([{ pair: "a@x", dir: 1, refBp: 10 }, { pair: "a@x", dir: -1, refBp: -30 }, { pair: "b@x", dir: 1, refBp: 50 }, { dir: 1, refBp: 5 }]).mean_bp_per_leg === -10 && A.pairTable([{ dir: 1, refBp: 5 }]) === undefined && A.pairTable([{ pair: "b@x", dir: 1, refBp: 50 }]) === undefined,
         "a pair with one leg closed is not counted; with no pairs there is no table");
    { const s = Object.assign(A.freshDay(DAY), { book: { NVDA: { dir: 1, qty: 10, entryPx: 180, pair: "pair_x@d 10:05" } }, lastPx: { NVDA: 181 } }), po = A.pairsOpen(s, {});
      H.ok(po[0].legs.length === 1 && /the other leg is closed/.test(po[0].note) && po[0].result_usd === 10, "a pair whose other leg is gone is shown as what it now is: a single position"); }

    // ── options on the twelve stocks ──
    { const on = A.optOn(), sch = JSON.stringify(A.TOOLS.decide.input_schema.properties.options_open);
      H.ok(on.length === 14 && on.slice(0, 2).join() === "SPY,QQQ" && on.includes("NVDA") && /"enum":\["SPY","QQQ","AAPL"/.test(sch) && A.optOk("NVDA", "long_call") && A.optOk("NVDA", "bear_put_spread") && !A.optOk("NVDA", "iron_condor") && !A.optOk("NVDA", "bull_put_spread") && !A.optOk("NVDA", "long_straddle") && A.optOk("SPY", "iron_condor") && !A.optOk("ZZZZ", "long_call"),
           "an option may be on SPY, QQQ or one of the twelve stocks; on a stock only the four structures that pay a premium");
      const oo = (structure, underlying) => ({ structure, underlying, expiry: "near", width: "narrow", setup: "other", close_above: 0, close_below: 0, time_stop_min: 0 });
      const r = dec({ options_open: [oo("long_call", "NVDA"), oo("iron_condor", "NVDA"), oo("iron_condor", "SPY"), oo("long_put", "ZZZZ")] });
      H.ok(r.optOpen.map(o => `${o.underlying}:${o.structure}`).join() === "NVDA:long_call,SPY:iron_condor", "the answer is cleaned the same way: a structure that sells premium on a stock is dropped", JSON.stringify(r.optOpen.map(o => o.underlying + ":" + o.structure))); }
    A._reset();
    w = world({ pxFor, script: (p) => (p.time_et === "10:05" ? D({ options_open: [{ structure: "bull_call_spread", underlying: "NVDA", expiry: "near", width: "narrow", setup: "other", close_above: 0, close_below: 0, time_stop_min: 0 }], reason: "a call spread on NVDA" }) : D({})) });
    w.lookScript = (p) => (p.time_et === "10:00" ? { charts: ["NVDA"], base_rates: [], option_prices: "nvda" } : p.time_et === "10:20" ? { charts: [], base_rates: [], option_prices: "AMD" } : p.time_et === "10:25" ? { charts: [], base_rates: [], option_prices: "MSFT" } : p.time_et === "10:30" ? { charts: [], base_rates: [], option_prices: "TLT" } : null);
    await w.run(540, 606);
    { const lk = JSON.stringify((w.lookRounds || [])[0].body.messages[2]), pk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "10:05")[0].packet, ob = S(w).obook || [];
      H.ok(/option_prices/.test(lk) && /\\"underlying\\":\\"NVDA\\"/.test(lk) && S(w).optAsk.join() === "NVDA" && (w.viewCalls || []).some(c => c.und === "NVDA") && pk.options_pricing && pk.options_pricing.rows.some(r => r[0] === "NVDA") && pk.options_pricing.rows.some(r => r[0] === "SPY"),
           "its option prices are read when a closer look asks for them, come back with the look, and stay in the pricing table for the rest of the day", lk.slice(0, 200));
      H.ok(ob.length === 1 && ob[0].und === "NVDA" && ob[0].kind === "bull_call_spread" && ob[0].legs.length === 2 && ob[0].maxLoss > 0 && ob[0].maxLoss <= A.CFG.OPT_MAX_LOSS_R * S(w).unit + 1 && !(w.viewCalls || []).some(c => c.und === "AAPL"),
           "a call spread on a stock opens inside the same loss limit as one on SPY; no other stock's chain is read", JSON.stringify(ob.map(p => ({ und: p.und, kind: p.kind, maxLoss: p.maxLoss })))); }
    await w.run(606.5, 631);
    { const rs = (w.lookRounds || []).map(r => JSON.stringify(r.body.messages[2]));
      H.ok(S(w).optAsk.join() === "NVDA,AMD" && /option prices were asked for 2 stocks today already \(NVDA, AMD\)/.test(rs[2]) && /only one of your twelve stocks can be asked for/.test(rs[3]), "two stocks a day; a third is refused and told why; a fund is not a stock", S(w).optAsk.join()); }
    { const s = Object.assign(A.freshDay(DAY), { eq: 80000, unit: 80, mode: "shadow" }), no = await A.openOption(s, { structure: "iron_condor", underlying: "NVDA", expiry: "near", width: "narrow" }, 600, { NVDA: 180 }, () => {}, "", {});
      A._setBlocks({ AAPL: "the stocks-in-play sleeve is trading it today" });
      const no2 = await A.openOption(s, { structure: "long_call", underlying: "AAPL", expiry: "near", width: "narrow" }, 600, { AAPL: 250 }, () => {}, "", {}), no3 = await A.openOption(s, { structure: "long_call", underlying: "MSFT", expiry: "near", width: "narrow" }, 600, {}, () => {}, "", {});
      A._setBlocks({});
      H.ok(/not done: on a single stock only long call, long put, bull call spread, bear put spread/.test(no) && /not done: the stocks-in-play sleeve is trading it today/.test(no2) && /not done: no price for the stock/.test(no3), "the open itself refuses what the cleaner would: a selling structure, a stock closed today, a stock with no price", [no, no2, no3].join(" | ")); }

    // ── conviction sizing (the switch is off as shipped; turned on here to test the build) ──
    { const s = Object.assign(A.freshDay(DAY), { eq: 80000, unit: 80 });
      const off = A.sizeFromStop(s, 80000, 100, 1, 99, 150), offClean = dec({ orders: [order("NVDA", "long", 177, { size_pct: 150 })] }).orders[0].pct;
      A.CFG.CONVICTION = true;
      const on = A.sizeFromStop(s, 80000, 100, 1, 99, 150), onClean = dec({ orders: [order("NVDA", "long", 177, { size_pct: 400 })] }).orders[0].pct, add = A.sizeFromStop(s, 80000, 100, 1, 99, 150, { qty: 10, entryPx: 100, stop: 99, dir: 1 });
      s.big = 2; const capped = A.sizeFromStop(s, 80000, 100, 1, 99, 150); s.big = 0;
      A.applyEntry(s, 1, on.qty, 100, 100, 600, null, "NVDA", null, "x", { stop: 99 }); A.applyEntry(s, 1, 80, 100, 100, 600, null, "AMD", null, "x", { stop: 99 });
      const tab = A.convictionTable([{ refBp: 10 }, { refBp: -20, big: true }, { refBp: 40, big: true }]);
      A.CFG.CONVICTION = false;
      H.ok(off.qty === 80 && offClean === 100 && on.qty === 120 && on.risk === 120 && onClean === 150 && add.qty === 80 && capped.qty === 80 && s.book.NVDA.big === true && !s.book.AMD.big && s.big === 1 &&
           JSON.stringify(tab.rows) === '[["one unit or less",1,10,1],["larger",2,10,0.5]]' && A.convictionTable([{ refBp: 10 }]) === undefined,
           "off: 150 is sized as 100. On: up to one and a half units for a new position (not for an add), twice a day, each one counted, and the record is split by size", JSON.stringify([off.qty, on.qty, add.qty, capped.qty, s.big])); }
    A._reset();
  } catch (e) { H.ok(false, "agentexpress.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
