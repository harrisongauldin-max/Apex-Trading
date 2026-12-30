// 12/29 evening, THE DESK, PHASE 1 (L75). Harrison: "I worry we are to boxed in here, we have all the knowledge we need but are
// trading in rigid patterns" ... "It needs to think like how a hedge fund trader would at his desk" ... "this is why we want
// the agent". How it thinks: a thesis on every entry, its own names for its ideas, no daily count, and notebook rules that
// lapse unless a test stands behind them.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js")), TT = require(H.R("tradingTime.js"));
const DAY = "2026-12-11";
const { world } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const TH = "Rates fell after the weak claims print and long bonds have not caught up with the move in the two-year.";
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "rate_move", stop_price: stop, target_price: 0, time_stop_min: 0, confidence_pct: 60, thesis: TH, wrong_if: "the two-year reverses its fall inside the hour" }, o || {});
const sessionsAfter = (d, n) => { let t = Date.parse(d + "T12:00:00Z"), k = 0; while (k < n) { t += 864e5; const x = new Date(t).toISOString().slice(0, 10); if (TT.sessionMinutes(x) > 0) k++; } return new Date(t).toISOString().slice(0, 10); };

(async () => {
  try {
    // ── defaults: the build is on ──
    H.ok(A.CFG.DESK_MODE === true && A.CFG.FREE_LABELS === true && A.CFG.PACE === false && A.CFG.RULE_LIFE === 10 && A.CFG.THESIS_MIN === 20, "desk mode is on: free labels, no pace shown, rules last ten sessions, a thesis is at least twenty characters");

    // ── labels ──
    H.ok(A._setup("breakout") === "breakout" && A._setup("Earnings Drift") === "earnings_drift" && A._setup("rate-move / 2yr") === "rate_move_2yr" && A._setup("") === "other" && A._setup("x") === "other" && A._setup(null) === "other" && A._setup("a".repeat(60)).length === 24 && A.cleanTradeQ({ my_trades: [{ symbol: "tlt", setup: "Rate Move", side: "long" }, { symbol: "", setup: "", side: "any" }] }).map(q => q.setup).join("|") === "rate_move|" && A._setup("  __sector   rotation__ ") === "sector_rotation",
      "a label is one of the old names or the agent's own, tidied to lowercase words; nothing usable becomes other; a question to its own record by its own label asks for that label");
    const tool = JSON.stringify(A.TOOLS);
    H.ok(/"thesis":\{"type":"string","description":"When this opens a position: REQUIRED\. Your thesis in one or two sentences/.test(tool) && /"wrong_if":\{"type":"string"/.test(tool) && /A chart pattern alone is not a thesis/.test(tool) && /Your own short name for the idea, one to three lowercase words/.test(tool) && !/"setup":\{"type":"string","enum"/.test(tool),
      "the tools ask for a thesis and what would prove it wrong on an entry, and take the agent's own name for the idea (no fixed list)");

    // ── an entry needs a thesis ──
    H.ok(A.needThesis(null) && A.needThesis({ th: "too short" }) && A.needThesis({ th: TH }) === null && /a new position needs a thesis in words/.test(A.needThesis({})), "the check: no thesis, or one under twenty characters, is refused; a real one passes");
    let w = world({ thesis: true, script: (p) => (p.time_et === "10:00" ? D({ orders: [order("TLT", "long", 78, { thesis: "", wrong_if: "" })] }) : p.time_et === "10:05" ? D({ orders: [order("TLT", "long", 78)] }) : D({})) });
    await w.run(540, 611);
    { const s = S(w), l = s.log.join(" || "), pos = s.book.TLT;
      H.ok(/10:00[^|]*long TLT \(not done: a new position needs a thesis in words: what you believe and why the price does not show it yet\)/.test(l), "an order with no thesis is refused and the decision line says why", l.slice(0, 400));
      H.ok(pos && pos.dir === 1 && pos.th === TH && pos.wi === "the two-year reverses its fall inside the hour" && pos.setup === "rate_move", "with a thesis the position opens and carries the thesis, what would prove it wrong, and the agent's own label", JSON.stringify(pos && { th: pos.th, wi: pos.wi, setup: pos.setup })); }
    { const pk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "10:10")[0], pv = pk && pk.packet.positions.find(x => x.symbol === "TLT"), dash = A.dashboard(w.state, w.now).day, dp = dash && (dash.positions || []).find(x => x.symbol === "TLT");
      H.ok(pv && pv.thesis === TH && /two-year reverses/.test(pv.wrong_if), "at the next decision the position is shown with its thesis and what would prove it wrong (it is told to close when the thesis has ended)", JSON.stringify(pv && { thesis: pv.thesis, wrong_if: pv.wrong_if }));
      H.ok(dp && dp.thesis === TH && /two-year reverses/.test(dp.wrongIf), "the AGENT tab's position carries them too", JSON.stringify(dp && { thesis: dp.thesis })); }
    await w.run(611.2, 966);
    { const dt = (A.dashboard(w.state, w.now).day.trades || []).find(x => x.symbol === "TLT"); H.ok(dt && dt.thesis === TH, "and the tab's closed trade keeps the thesis"); }
    { const mem = M(w), row = mem.trades.find(t => t.day === DAY && t.sym === "TLT"), csv = A.eodFiles(S(w), mem).find(x => /agentsleeve-/.test(x.filename)).text.split("\n"), hd = csv[0].split(",");
      H.ok(row && row.th === TH && row.wi && row.setup === "rate_move", "the closed trade's record row keeps them");
      H.ok(hd.includes("thesis") && hd.includes("wrongIf") && hd.includes("after30minFromEntryBp") && csv[1].includes(TH.slice(0, 40)) && hd.slice(-3).join() === "after30minFromEntryBp,thesis,wrongIf", "and the trade file has the columns, at the end as the file's rule says");
      const tt = w.reviewCalls && w.reviewCalls[0] && w.reviewCalls[0].packet.theses_today;
      H.ok(tt && tt.length === 1 && tt[0].symbol === "TLT" && tt[0].side === "long" && tt[0].label === "rate_move" && tt[0].thesis === TH && /two-year reverses/.test(tt[0].wrong_if) && typeof tt[0].result_bp === "number" && tt[0].how_it_ended, "the evening review is shown each trade's thesis, what would have proved it wrong, and how it ended", JSON.stringify(tt)); }
    { const pk = w.modelCalls[w.modelCalls.length - 1].packet;
      H.ok(!(pk.today && pk.today.pace) && !JSON.stringify(pk).includes("expected_by_the_close") && !(w.planCalls[0].packet.limits && w.planCalls[0].packet.limits.expected_share_trades_per_day), "no pace is shown at a decision or at the plan"); }
    // with the requirement off (the older test files), a bare order still opens
    w = world({ script: (p) => (p.time_et === "10:00" ? D({ orders: [order("TLT", "long", 78, { thesis: "", wrong_if: "" })] }) : D({})) });
    await w.run(540, 606);
    H.ok(S(w).book.TLT && !S(w).book.TLT.th, "(switch off: a bare order opens, with no thesis recorded)");

    // ── the other ways a position opens: an order left at a level, and an order left for the open ──
    { const trig = (stop, o) => Object.assign({ watch_symbol: "SPY", when: "below", price: 719, trade_symbol: "SPY", action: "long", size_pct: 100, setup: "failed_breakdown", stop_price: stop, target_price: 0, time_stop_min: 0, confidence_pct: 60, thesis: TH, wrong_if: "it closes under the level" }, o || {});
      const flat = () => { const L = { SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k]; return { L, pxFor }; };
      A._reset(); let f = flat();
      w = world({ thesis: true, pxFor: f.pxFor, script: (p) => (p.time_et === "9:40" ? D({ triggers: [trig(717)], triggers_keep: false }) : D({})) });
      w.preBars = true; w.autoRest = true; await w.run(540, 584); f.L.SPY = 718.9; await w.run(584.5, 586);
      H.ok(S(w).book.SPY && S(w).book.SPY.th === TH && S(w).book.SPY.setup === "failed_breakdown" && S(w).book.SPY.wi === "it closes under the level", "an order left at a level carries its thesis to the position it opens", JSON.stringify(S(w).book.SPY && S(w).book.SPY.th));
      A._reset(); f = flat();
      w = world({ thesis: true, pxFor: f.pxFor, script: (p) => (p.time_et === "9:40" ? D({ triggers: [trig(717, { thesis: "dip" })], triggers_keep: false }) : D({})) });
      w.preBars = true; w.autoRest = true; await w.run(540, 584); const restsSent = w.restOrders().length; f.L.SPY = 718.9; await w.run(584.5, 591);
      H.ok(!S(w).book.SPY && restsSent === 0 && S(w).trades.length === 0 && /not done: a new position needs a thesis in words/.test(S(w).log.join(" || ")), "one left with no thesis is not sent to the broker, opens nothing when its level trades, and the line says why", S(w).log.join(" || ").slice(0, 500));
      A._reset(); f = flat();
      w = world({ thesis: true, pxFor: f.pxFor, planScript: () => ({ day_type: "range", playbook: "p", notebook: "", opening_orders: [trig(717, { when: "above", price: 721.5, stop_price: 719, thesis: "" })] }) });
      w.preBars = true; await w.run(540, 570.9);
      H.ok(w.restOrders().length === 0, "an opening order with no thesis is not sent either");
      A._reset(); }

    // ── rules that lapse ──
    const nb = ["What I know:", "RULE (stock shorts entered late: 14 trades, -40 bp): no stock shorts after 11:00.", "R2 (12 trades): one stock a day at most.", "HYPOTHESIS (1 day): bonds lead on claims days.", "- RULE: never buy a leader near its high (see D2).", "RULE: trade the range only with H7 behind it."].join("\n");
    H.ok(A.ruleLines(nb).length === 4 && A.ruleKey("RULE (stock shorts entered late: 14 trades, -40 bp): no stock shorts after 11:00.") === A.ruleKey("R9 (16 trades, -38 bp): No stock shorts after 11:00") && A.ruleKey("R2 (12 trades): one stock a day at most.") !== A.ruleKey("RULE: never buy a leader near its high (see D2)."),
      "rule lines are the ones marked RULE or R<n>; the same rule with a new count or number is the same rule");
    const mem = { notebook: nb, cards: [{ id: "H7", test: {}, status: "open" }, { id: "H8", test: {}, status: "history against" }], desk: { cards: [{ id: "D2", test: {}, result: { standing: "history against" } }] } };
    const d0 = "2026-12-01", r0 = A.liveNotebook(mem, d0);
    H.ok(r0.text === nb && r0.lapsed.length === 0 && r0.rules === 4 && Object.keys(mem.rules).length === 4 && Object.values(mem.rules).every(x => x.first === d0), "the first time a rule is seen it is dated; nothing lapses yet");
    const d9 = sessionsAfter(d0, 9), d10 = sessionsAfter(d0, 10);
    H.ok(A.liveNotebook(mem, d9).lapsed.length === 0, "nine sessions on, still nothing");
    const r10 = A.liveNotebook(mem, d10);
    H.ok(r10.lapsed.length === 3 && r10.rules === 1 && !/no stock shorts after 11:00/.test(r10.text) && !/one stock a day/.test(r10.text) && !/never buy a leader/.test(r10.text) && /RULE: trade the range only with H7 behind it\./.test(r10.text) && /HYPOTHESIS \(1 day\)/.test(r10.text) && /What I know:/.test(r10.text),
      "ten sessions on, a rule is no longer shown unless it names a test that exists and is not standing against (a count in brackets is not a test; D2 stands against; H7 is open)", JSON.stringify(r10.lapsed));
    H.ok(mem.notebook === nb, "the notebook as the agent wrote it is not altered: only what is shown");
    { const c0 = A.liveNotebook({ notebook: nb, rules: {} }, d0).clock, c10 = r10.clock;
      H.ok(c0.length === 4 && c0.every(x => x.sessions_left === 10 && x.first_written === d0) && !/14 trades/.test(c0[0].rule) && c10.length === 1 && c10[0].sessions_left === "kept while its test stands", "each rule shown carries its clock: ten sessions left on the day it is written; a rule with a live test is kept while the test stands", JSON.stringify([c0[0], c10])); }
    mem.cards[0].status = "forward against"; H.ok(A.liveNotebook(mem, d10).lapsed.length === 4, "when its test turns against it, that rule lapses too");
    mem.cards[0].status = "candidate"; mem.notebook = nb + "\nRULE: stand aside on half days.";
    { const r = A.liveNotebook(mem, d10); H.ok(r.lapsed.length === 3 && /stand aside on half days/.test(r.text) && mem.rules[A.ruleKey("RULE: stand aside on half days.")].first === d10, "a rule written today starts its own ten sessions"); }
    mem.notebook = nb.replace("R2 (12 trades): one stock a day at most.", "R2 (19 trades, -31 bp): one stock a day at most.");
    H.ok(A.liveNotebook(mem, d10).lapsed.some(l => /one stock a day/.test(l)), "writing a lapsed rule again with a new count does not bring it back");
    // a rule reworded in the evening rewrite keeps the age of the line it came from; a different rule does not
    { const m2 = { notebook: "RULE: one stock a day at most.", rules: {} }; A.liveNotebook(m2, d0);
      m2.notebook = "RULE: at most one single stock per day.\nRULE: no entries in the first five minutes.";
      const r = A.liveNotebook(m2, d10);
      H.ok(r.lapsed.length === 1 && /single stock per day/.test(r.lapsed[0]) && /first five minutes/.test(r.text) && m2.rules[A.ruleKey("RULE: no entries in the first five minutes.")].first === d10, "a reworded rule keeps its age (it lapses on the first rule's clock); a new rule beside it starts today", JSON.stringify(m2.rules)); }
    H.ok(A.liveNotebook({ notebook: nb }, null).text === nb && A.liveNotebook(null, d0).text === "" && A.liveNotebook({ notebook: "" }, d0).lapsed.length === 0, "no day, no memory or an empty notebook: shown as it is");
    // in the packets
    w = world({ script: () => D({}) });
    await w.run(540, 541);
    Object.assign(M(w), { notebook: nb, rules: Object.fromEntries(A.ruleLines(nb).map(l => [A.ruleKey(l), { first: "2026-11-20" }])), cards: [{ id: "H7", test: {}, status: "open", day: "2026-12-01", claim: "x", rule: "y", pass_line: "z" }] });
    await w.run(541.1, 606);
    { const plan = w.planCalls[0].packet, dec = w.modelCalls[w.modelCalls.length - 1].packet;
      H.ok(plan.rules_lapsed && plan.rules_lapsed.length === 3 && !/one stock a day/.test(plan.notebook) && /H7 behind it/.test(plan.notebook), "the plan is shown the notebook without the lapsed rules, and the list of what lapsed", JSON.stringify(plan.rules_lapsed));
      H.ok(typeof dec.notebook === "string" && !/no stock shorts after 11:00/.test(dec.notebook) && /H7 behind it/.test(dec.notebook) && dec.rules_lapsed === undefined, "a decision is shown the live notebook only"); }

    // ── what the models are told ──
    const d = A.SYSTEM.decide, pl = A.SYSTEM.plan, rv = A.SYSTEM.review;
    H.ok(/HOW YOU WORK\. You are a trader at a desk, not a pattern scanner\./.test(d) && /every position starts from a THESIS in words/.test(d) && /The chart tells you when to get in and where you are wrong; it is not the reason\. A share\nentry with no thesis is refused; for an option position say the thesis in `reason`\./.test(d) && /Reason only from what you are shown: do not invent a figure or a\npiece of news\./.test(d) && !/the dollar/.test(d.slice(d.indexOf("HOW YOU WORK"), d.indexOf("HOW YOU WORK") + 900)) && /There is no number of trades expected of you\./.test(d) && /a day without a trade is a good day when nothing\ndeserved one, and a poor day when you saw something and did not act/.test(d),
      "the strong model is told how to work: a thesis first, the chart for timing, no count of trades");
    H.ok(!/failed day/.test(d) && !/behind the pace/.test(d) && !/RECORD NEEDS TRADES/.test(d) && !/take now or stop watching/.test(d) && !/Plan to meet the pace/.test(pl) && !/today\.pace/.test(d), "the pace, the failed day and take-it-now are gone from the instructions");
    H.ok(/an idea you have named \d+ times without taking is one to drop, unless something has CHANGED since you first named it/.test(d), "an idea named three times is dropped unless something changed");
    H.ok(/Plan around theses, not a count\./.test(pl) && /a plan to stand aside is a plan/.test(pl) && /Start from what you can read: results due among your names/.test(pl) && /what bonds \(TLT\) and gold \(GLD\) are doing against stocks/.test(pl), "the plan starts from what can be read and may stand aside");
    H.ok(/JUDGE THE THESIS, NOT THE RESULT\. `theses_today` lists each closed trade/.test(rv) && /A trade that made money on a wrong thesis is a lucky trade: say so\./.test(rv) && /RULES LAPSE\. A line marked RULE in your notebook lasts 10 sessions/.test(rv) && /write it as a card with a test so code can check it; do not write it again as a rule/.test(rv),
      "the review judges each thesis and is told that rules lapse and what to do about one it still believes");
    H.ok(/LABELS\. When you open a position, give the idea a short name of your own in `setup`/.test(d) && /How you are judged: each closed SHARE trade is scored in basis points/.test(d) && /beat 95% of the twins/.test(d), "labels are the agent's own; how it is judged (the twins, 200 trades) is unchanged");
  } catch (e) { H.ok(false, "agentthesis.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
