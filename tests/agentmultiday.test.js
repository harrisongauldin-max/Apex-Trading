// 12/30, THE DESK, PHASE 3 (L77): longer holds. A thesis about a company can take days. With AGENT_SLEEVE_MULTIDAY on, the
// twelve stocks as well as the six funds may be kept past the close: 4 positions, together 50% of the budget, no one above
// 25%, 5 sessions at most, never through the stock's own report. The limits are Harrison's to set; the switch ships off.
"use strict";
const H = require("./helpers"); H.quiet();
require(H.R("constants.js")).AGENT_SLEEVE_MULTIDAY = true;            // this file tests the build with the switch on
const A = require(H.R("agentSleeve.js")), SIP = require(H.R("stocksInPlay.js"));
const DAY = "2026-12-11", NEXT = "2026-12-14";                          // a Friday, then the Monday
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(Object.assign({ thesis: true }, o)); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve;
const at2 = (min, sec = 0) => Date.parse(`${NEXT}T00:00:00Z`) + ((min + 300) * 60 + sec) * 1000;
const run2 = async (w, fromMin, toMin, stepSec = 30) => { for (let t = at2(fromMin); t <= at2(toMin); t += stepSec * 1000) { w.now = t; await A.tick({ state: w.state, logEvent: w.log, now: () => w.now }); } };
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const TH = "Results last week beat and guidance was raised; the stock gave the gap back on a market day and analysts are still lifting numbers.";

(async () => {
  try {
    H.ok(A.CFG.MULTIDAY === true && A.CFG.MD_MAX === 5 && A.CFG.MD_BUDGET_PCT === 100 && A.CFG.MD_ONE_PCT === 100 && A.CFG.MD_MAX_SESSIONS === 5 && A.CFG.MD_THROUGH_REPORT === true, "the limits as Harrison set them 12/30: 5 positions, 5 sessions, no dollar limit of the night's own; a stock may be held through its report when that is the thesis");
    const d = A.SYSTEM.decide, pl = A.SYSTEM.plan;
    H.ok(/HOLDING FOR DAYS\. A thesis about a company or a market can take more than one session, and you may hold for it\./.test(d) && /Any share position may be kept: a fund, one of your stocks, a stock in play, a wide-screen name/.test(d) && /At most 5 positions, each with a stop, for at most 5 sessions in all, and only into a full session\. A stock that reports tonight or before tomorrow's close/.test(d) && /may be kept only when holding through the report IS the thesis: say so in `reason`/.test(d) && !/never through the stock's own report/.test(d) && !/OVERNIGHT\. Everything is closed/.test(d) && /A day trade that did not work is not a thesis\./.test(d) && /whether the thesis is still alive this morning/.test(pl) &&
         /at most 5, any share position, each with a stop/.test(JSON.stringify(A.TOOLS.decide)), "the instructions and the tool say the wider rules");

    // ── what may be kept ──
    const base = (o) => Object.assign(A.freshDay(DAY), { eq: 80000, lastPx: { TLT: 86.5, SPY: 721, AAPL: 250, NVDA: 180, MSFT: 480, GLD: 288, IWM: 216, ZZZZ: 20, AMD: 150 } }, o);
    const pos = (qty, px, stop, o) => Object.assign({ dir: 1, qty, entryPx: px, stop }, o);
    const file = (date, hour) => ({ sym: "X", at: 1, company: { name: "X" }, next: date ? { date, hour: hour || null } : { none: true } });
    { const s = base({ overnight: ["AAPL", "TLT", "ZZZZ", "NVDA", "MSFT", "IWM", "AMD"], book: { AAPL: pos(4, 250, 245), TLT: pos(10, 86.5, 85.5), ZZZZ: pos(10, 20, 19), NVDA: pos(50, 180, 176), MSFT: pos(2, 480, 470), IWM: pos(3, 216, 214), AMD: pos(2, 150, 147) },
                       res: { by: { AAPL: file(null), NVDA: file("2027-01-20", "amc"), MSFT: file(null), AMD: file(null) }, off: {} } });
      const oc = A.overnightCheck(s, s.lastPx);
      H.ok(oc.keep.join() === "AAPL,TLT,ZZZZ,NVDA,MSFT" && oc.why.IWM === "at most 5 positions are kept" && oc.why.AMD === "at most 5 positions are kept",
           "anything it holds with a stop may be kept: a stock, a fund, a name in play, a large position; five at most", JSON.stringify(oc)); }
    { const s = base({ overnight: ["AAPL", "MSFT", "NVDA"], book: { AAPL: pos(30, 250, 245), MSFT: pos(15, 480, 470), NVDA: pos(40, 180, 176) }, res: { by: { AAPL: file(null), MSFT: file(null), NVDA: file(null) }, off: {} } });
      const oc = A.overnightCheck(s, s.lastPx);
      H.ok(oc.keep.join() === "AAPL,MSFT,NVDA" && Object.keys(oc.why).length === 0, "no dollar limit of the night's own: $21,900 of a $32,000 budget is kept", JSON.stringify(oc)); }
    // a stock that reports while held: kept (12/30, Harrison: "letting the agent hold if it supports the thesis"), and named so the agent knows
    { const mk = (f, earn) => base({ overnight: ["AAPL"], book: { AAPL: pos(4, 250, 245) }, res: f ? { by: { AAPL: f }, off: {} } : undefined, earn });
      const chk = (f, earn) => { const s = mk(f, earn); return A.overnightCheck(s, s.lastPx); }, note = (f, earn) => A.reportNote(mk(f, earn), "AAPL", NEXT);
      H.ok(chk(file(DAY, "amc")).keep.join() === "AAPL" && chk(file(DAY, "amc")).reports.AAPL === "it reports tonight" && chk(file(NEXT, "bmo")).reports.AAPL === "it reports before or during the next session" && chk(file(NEXT, "amc")).keep.join() === "AAPL" && !chk(file(NEXT, "amc")).reports.AAPL &&
           !chk(file(DAY, "bmo")).reports.AAPL && !chk(file("2026-12-18", "amc")).reports.AAPL && !chk(file(null)).reports.AAPL && chk(file("2026-12-12", "bmo")).reports.AAPL === "it reports before the next session",
           "a stock that reports tonight, or before or during the next session, may be kept, and is named as reporting while held; one that reported this morning or reports after the next close is not named");
      H.ok(note(null, undefined) === null && /it reports tonight/.test(note(null, { known: true, syms: ["AAPL"], by: { AAPL: "reports today after the close" } })) && chk(null, { known: true, syms: ["AAPL"], by: { AAPL: "reports today after the close" } }).reports.AAPL === "it reports tonight" && note(null, { known: true, syms: ["AAPL"], by: { AAPL: "reports today before the open (it is out: today's move is the reaction)" } }) === null,
           "with no report date on file the day's earnings list still names one that reports tonight");
      A.CFG.MD_THROUGH_REPORT = false; const strict = chk(file(DAY, "amc")); A.CFG.MD_THROUGH_REPORT = true;
      H.ok(/it reports tonight: a position is not kept through its own report/.test(strict.why.AAPL) && strict.keep.length === 0, "with the switch off the stock is closed with the day, as first proposed");
      const s = base({ overnight: ["TLT"], book: { TLT: pos(10, 86.5, 85.5) } });
      H.ok(A.overnightCheck(s, s.lastPx).keep.join() === "TLT" && Object.keys(A.overnightCheck(s, s.lastPx).reports).length === 0, "a fund has no report"); }
    // how long
    { const s = base({ overnight: ["AAPL", "TLT"], book: { AAPL: pos(4, 250, 245, { nights: 4 }), TLT: pos(10, 86.5, 85.5, { nights: 3 }) }, res: { by: { AAPL: file(null) }, off: {} } });
      const oc = A.overnightCheck(s, s.lastPx);
      H.ok(oc.keep.join() === "TLT" && oc.why.AAPL === "it has been held 5 sessions, the most a position is held", "five sessions in all: after four nights it is closed with the day", JSON.stringify(oc)); }
    // unchanged rules still hold
    { const s = base({ overnight: ["AAPL", "MSFT"], lossStop: true, book: { AAPL: pos(4, 250, 245), MSFT: pos(2, 480, 0) }, res: { by: { AAPL: file(null), MSFT: file(null) }, off: {} } });
      const oc = A.overnightCheck(s, s.lastPx); s.lossStop = false; const oc2 = A.overnightCheck(s, s.lastPx);
      const h = Object.assign(A.freshDay("2026-12-23"), { eq: 80000, lastPx: { AAPL: 250 }, overnight: ["AAPL"], book: { AAPL: pos(4, 250, 245) }, res: { by: { AAPL: file(null) }, off: {} } });
      H.ok(oc.why.AAPL === "the day's loss limit was reached" && oc2.why.MSFT === "it has no stop" && oc2.keep.join() === "AAPL" && A.overnightCheck(h, h.lastPx).why.AAPL === "the next session is not a full one", "a stop on each, never after the day's loss limit, only into a full session: as before"); }

    // ── the record by how long a trade was held ──
    { const t = A.holdingTable([{ refBp: 10 }, { refBp: -4 }, { refBp: 30, nights: 1 }, { retBp: -12, refBp: 5, nights: 3 }, { nights: 2 }]);
      H.ok(t.columns.join() === "held,trades,mean_bp,win_rate" && JSON.stringify(t.rows) === '[["same day",2,3,0.5],["one night",1,30,1],["two nights or more",1,-12,0]]', "the record by holding period: same day, one night, two or more", JSON.stringify(t.rows)); }

    // ── the other sleeve does not pick a stock this one holds ──
    { const r = SIP._t.notAgentHeld([{ sym: "AAPL", rvol: 3 }, { sym: "ENPH", rvol: 2 }, { sym: "MSFT", rvol: 2 }], { _agentSleeve: { book: { AAPL: { qty: 4, dir: 1 }, MSFT: { qty: 0, dir: 1 }, TLT: { qty: 10, dir: 1 } } } });
      H.ok(r.kept.map(c => c.sym).join() === "ENPH,MSFT" && r.dropped.map(c => c.sym).join() === "AAPL" && SIP._t.notAgentHeld([{ sym: "AAPL" }], null).kept.length === 1 && SIP._t.notAgentHeld(null, {}).kept.length === 0,
           "the stocks-in-play sleeve leaves out a stock the agent holds (the broker nets one ticker); with no agent book nothing is left out"); }

    // ── a day, the close, the next morning ──
    A._reset();
    const L = { SPY: 720, AAPL: 250, TLT: 86.4, DIA: 468, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
    let w = world({ pxFor, script: (p) => (p.time_et === "10:05" ? D({ orders: [{ symbol: "AAPL", target: "long", size_pct: 100, setup: "post_earnings_drift", stop_price: 245, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60, thesis: TH, wrong_if: "it closes under last week's gap low" }], reason: "open it" })
                                             : D({ overnight: p.minutes_to_close <= 60 ? ["AAPL"] : [], reason: "hold: the drift should continue into next week" })) });
    w.state._agentSleeve = undefined;
    await w.run(540, 606);
    { const p = S(w).book.AAPL;
      H.ok(p && p.th === TH && p.stop === 245, "a stock is bought on a thesis", JSON.stringify(p && { qty: p.qty, stop: p.stop })); }
    S(w).res = { by: { AAPL: { sym: "AAPL", at: 1, company: { name: "Apple" }, next: { none: true } } }, off: {} };   // its file says no report inside 30 days
    await w.run(606.5, 961);
    { const s = S(w), pk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "15:30")[0], ov = pk && pk.packet.today.overnight;
      H.ok(ov && ov.will_be_kept.join() === "AAPL" && ov.at_most_positions === 5 && ov.at_most_pct_of_budget === 100 && ov.at_most_sessions_held === 5, "at each decision it is shown what will be kept and the limits", JSON.stringify(ov));
      H.ok(s.book.AAPL && s.kept && s.kept.join() === "AAPL" && s.book.AAPL.nights === 1 && s.trades.length === 0 && s.log.some(l => /kept overnight: long \d+ AAPL \(stop 245\)/.test(l)), "at the close the stock is kept, not sold", s.log.slice(-2).join(" || ")); }
    H.ok(/"by_holding_period":\{"columns":\["held","trades","mean_bp","win_rate"\]/.test(w.modelCalls[w.modelCalls.length - 1].body.messages[0].content[0].text), "the holding-period table is in the cached part of a decision");
    // the next session: the stock is in the book as the trade it is; the plan is shown its thesis; the stop works before the other sleeve's scan
    { const qty = S(w).book.AAPL.qty;
      w.state._sip = { day: NEXT, scanned: false, cands: [], carry: [] };
      w.planScript = () => ({ day_type: "range", playbook: "AAPL thesis alive", notebook: "", premarket_orders: [], opening_orders: [] });
      await run2(w, 540, 566);
      const n = S(w), c = n.book.AAPL, pp = w.planCalls[w.planCalls.length - 1].packet.positions_kept_overnight;
      H.ok(n.day === NEXT && c && c.qty === qty && c.nights === 1 && c.th === TH && c.stop === 245 && pp && pp[0].symbol === "AAPL" && pp[0].thesis === TH && /gap low/.test(pp[0].wrong_if) && pp[0].nights_held === 1 && pp[0].sessions_left_after_today === 3,
           "the next morning the stock is in the book with its thesis, and the plan is shown the thesis, what would prove it wrong and how long it may still be held", JSON.stringify(pp));
      L.AAPL = 244.5; await run2(w, 571, 573);
      const t = n.trades.find(x => x.sym === "AAPL");
      H.ok(!n.book.AAPL && t && t.nights === 1 && /stop/.test(t.reason) && t.th === TH, "its stop is acted on from the bell, before the other sleeve has scanned (the stock is closed to new entries then, not to exits)", JSON.stringify(t && { reason: t.reason, nights: t.nights })); }
    // a stock in play kept overnight: the next day it is priced and held (close-only), not closed at the first decision
    A._reset();
    { const L2 = { SPY: 720, ZZZZ: 20, TLT: 86.4, DIA: 468, IWM: 216, GLD: 288, QQQM: 266.4 }, pf = {}; for (const k of Object.keys(L2)) pf[k] = () => L2[k];
      const w2 = world({ pxFor: pf, script: (p) => (p.time_et === "10:05" ? D({ orders: [{ symbol: "ZZZZ", target: "long", size_pct: 100, setup: "trial_readout", stop_price: 19, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60, thesis: TH, wrong_if: "the readout slips" }], reason: "open" })
                                                      : D({ overnight: ["ZZZZ"], reason: "hold" })) });
      w2.state._sip = { day: DAY, scanned: true, cands: [], carry: [], also: [{ sym: "ZZZZ", o: 20, c: 20, avgVol: 5e6, rvol: 3.1, gapPct: 4, atrPct: 3, etb: true, shortable: true }] };
      await w2.run(540, 961);
      const s1 = S(w2), had = s1.book.ZZZZ && s1.book.ZZZZ.qty;
      H.ok(had > 0 && s1.kept && s1.kept.join() === "ZZZZ", "a stock in play is kept at the close when it is named", (s1.log || []).slice(-2).join(" || "));
      w2.state._sip = { day: NEXT, scanned: false, cands: [], carry: [] }; w2.planScript = () => ({ day_type: "range", playbook: "p", notebook: "", premarket_orders: [], opening_orders: [] });
      await run2(w2, 540, 581);
      const s2 = S(w2);
      H.ok(s2.day === NEXT && s2.book.ZZZZ && s2.book.ZZZZ.qty === had && (s2.keptNames || []).join() === "ZZZZ" && !s2.trades.some(t => t.sym === "ZZZZ") && w2.logs.some(l => /ZZZZ kept from yesterday's names in play: held and priced today, close-only/.test(l)) &&
           w2.modelCalls.filter(c => c.packet && c.packet.positions && c.packet.positions.some(x => x.symbol === "ZZZZ")).length > 0, "the next day it is still held after the first decision, priced, and shown as a position", JSON.stringify({ book: Object.keys(s2.book), trades: s2.trades.map(t => t.sym + " " + t.reason) })); }
    A._reset();
  } catch (e) { H.ok(false, "agentmultiday.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
