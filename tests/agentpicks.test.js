// 12/29 (L72). Harrison, declining a block on a losing afternoon: "Lets thing bigger here. what was prompting the agent to enter
// there? why was it incorrectly informed" ... on the taken-against-passed figures: "it looks like it is just taking the wrong
// trades here no?" ... "yes" to building both of these for the next open:
//   A. PICKS AGAINST PASSES: the next 30 minutes for the trades it took (from the entry) against the ideas it named and
//      passed (each once), by side and kind and by setup. Shown at every decision, to the plan and to the review.
//   B. THE DESK'S SETUP TESTS: its own setups as fixed rules, run by code on a year of bars and forward. The card language
//      gains the words those setups need (a leader, a pullback, the tape).
// Neither is a rule: nothing is refused.
"use strict";
const H = require("./helpers"); H.quiet();
const CARDS = require(H.R("agentCards.js")), A = require(H.R("agentSleeve.js")), TT = require(H.R("tradingTime.js"));
const DAY = "2026-12-11";
const { world } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const U = { stocks: ["AAPL", "MSFT"], funds: ["SPY", "TLT"] };
const sess = (d, pc, path) => { const bs = []; for (let m = 585; m <= 960; m += 15) { const c = path(m), o = path(m - 15); bs.push({ m, o, h: Math.max(o, c), l: Math.min(o, c), c }); } return { d, o: path(570), pc, bs }; };
const days = (from, n) => { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const d = new Date(t).toISOString().slice(0, 10); if (TT.sessionMinutes(d) === 390) out.push(d); t += 864e5; } return out; };
const T = (o) => Object.assign({ symbols: "AAPL", at_time: "10:00", when: "any_day", value: 0, and_when: "none", and_value: 0, side: "long", then: "next_60min" }, o);
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
A.CFG.CARD_PACE_MS = 0;

(async () => {
  try {
    // =============== B1. the new words of the card language ===============
    const lin = (a, b) => (m) => (m <= 570 ? 100 : m <= 600 ? 100 + a * (m - 570) / 30 : 100 + a + b * (m - 600) / 60);          // +a% by 10:00, then +b% over the next hour
    const d0 = "2026-06-01", flatSpy = sess(d0, 100, () => 100), upSpy = sess(d0, 100, lin(0.4, 0.2)), lead = sess(d0, 100, lin(1.0, 0.5)), lag = sess(d0, 100, lin(-1.0, -0.5));
    const r = (S0, M0, t = 600) => CARDS.rowAt(S0, t, "next_60min", M0);
    H.ok(Math.abs(r(lead, flatSpy).vsSpy - 1.0) < 1e-9 && Math.abs(r(lead, upSpy).vsSpy - 0.6) < 1e-9 && Math.abs(r(lag, upSpy).vsSpy + 1.4) < 1e-9 && r(lead, null).vsSpy === null, "vs SPY is the symbol's move from the open minus SPY's; without the market's session there is none");
    H.ok(CARDS.holds(r(lead, upSpy), "stronger_than_spy", 0.5) && !CARDS.holds(r(lead, upSpy), "stronger_than_spy", 0.7) && CARDS.holds(r(lag, upSpy), "weaker_than_spy", 1) && !CARDS.holds(r(lead, upSpy), "weaker_than_spy", 0) && !CARDS.holds(r(lead, null), "stronger_than_spy", 0),
      "stronger_than_spy / weaker_than_spy hold by that margin and never without a market session");
    H.ok(r(upSpy, upSpy).vsSpy === null && !CARDS.holds(r(upSpy, upSpy), "stronger_than_spy", 0) && Math.abs(r(upSpy, upSpy).spy30 - 0.4) < 1e-9, "SPY is never stronger or weaker than itself; for SPY the tape is its own last 30 minutes");
    H.ok(Math.abs(r(lead, upSpy).last30 - 1.0) < 1e-9 && Math.abs(r(lead, upSpy).spy30 - 0.4) < 1e-9 && CARDS.holds(r(lead, upSpy), "up_last_30min", 0.9) && CARDS.holds(r(lag, upSpy), "down_last_30min", 0.9) && CARDS.holds(r(lead, upSpy), "spy_up_last_30min", 0.3) && !CARDS.holds(r(lead, flatSpy), "spy_up_last_30min", 0) && !CARDS.holds(r(lead, upSpy), "spy_down_last_30min", 0),
      "the last 30 minutes, for the symbol and for the tape (at 10:00 that is since the open)");
    { const pb = sess(d0, 100, (m) => (m <= 570 ? 100 : m <= 600 ? 102 : m <= 630 ? 101 : 101.5)), rr = CARDS.rowAt(pb, 630, "next_60min", null), lo = sess(d0, 100, (m) => (m <= 570 ? 100 : m <= 600 ? 98 : 99)), rl = CARDS.rowAt(lo, 630, "next_60min", null);
      H.ok(Math.abs(rr.offHigh - (102 / 101 - 1) * 100) < 1e-9 && CARDS.holds(rr, "below_day_high", 0.9) && !CARDS.holds(rr, "below_day_high", 1.1) && Math.abs(rr.last30 - (101 / 102 - 1) * 100) < 1e-9 && CARDS.holds(rl, "above_day_low", 1) && !CARDS.holds(rl, "above_day_low", 1.1),
        "below_day_high / above_day_low: at least that far off the day's extreme (a pullback, a bounce)"); }
    const tL = CARDS.cleanTest(T({ symbols: "all_stocks", at_time: "every_half_hour", when: "stronger_than_spy", value: 0.5, and_when: "below_day_high", and_value: 0.5 }), U);
    H.ok(tL && CARDS.needsMarket(tL) && !CARDS.needsMarket(CARDS.cleanTest(T(), U)) && CARDS.label(tL) === "all stocks at the first half-hour check from 10:00 to 15:00: stronger than spy 0.5%+ and below day high 0.5%+ -> go long, next 60min" && CARDS.WHEN.length === 19, "a test in the new words is accepted, reads back in words, and says it needs the market");
    { const ds = days("2026-06-01", 30), tabs = { AAPL: ds.map(d => sess(d, 100, lin(1.0, 0.5))), MSFT: ds.map(d => sess(d, 100, lin(0.2, 0.5))), SPY: ds.slice(0, 20).map(d => sess(d, 100, lin(0.4, 0.2))) };
      const tt = CARDS.trades(CARDS.cleanTest(T({ symbols: "all_stocks", when: "stronger_than_spy", value: 0.5 }), U), tabs, U);
      H.ok(tt.length === 20 && tt.every(x => x.sym === "AAPL" && x.m === 600 && Math.abs(x.bp - (100.5 * 1.0 / 101 * 0 + (101.5 / 101 - 1) * 1e4)) < 0.6), "a test about the market trades only the days the market's session exists and only the symbols the condition holds for", `${tt.length} ${tt[0] && tt[0].bp}`);
      const ts = CARDS.trades(CARDS.cleanTest(T({ symbols: "SPY", when: "spy_up_last_30min", value: 0.3 }), U), tabs, U);
      H.ok(ts.length === 20 && ts[0].sym === "SPY", "the tape test on SPY itself uses SPY's own bars"); }

    // =============== A. picks against passes ===============
    const mk = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const trades = [...mk(6, i => ({ day: "2026-12-0" + (1 + i % 3), sym: "NVDA", dir: -1, setup: "relative_weakness", em: 600 + i, e30: i < 2 ? 10 : -30 })), ...mk(6, i => ({ day: "2026-12-01", sym: "SPY", dir: 1, setup: "trend_pullback", em: 700 + i, e30: i % 2 ? 8 : -4 })), { day: "2026-12-01", sym: "SPY", dir: 1, setup: "other", em: 800 }];
    const passed = [...mk(6, i => ({ day: "2026-12-0" + (1 + i % 3), sym: ["AMD", "TSLA"][i % 2], dir: -1, setup: "relative_weakness", m: 610 + i, bp30: i < 5 ? 25 : -5 })),
      { day: "2026-12-01", sym: "AMD", dir: -1, setup: "relative_weakness", m: 900, bp30: -500 },                                   // a later naming of the same idea: not counted
      ...mk(5, i => ({ day: "2026-12-02", sym: ["SPY", "TLT", "GLD", "IWM", "DIA"][i], dir: 1, setup: "trend_pullback", m: 650, bp30: 2 })), { day: "2026-12-02", sym: "QQQM", dir: 1, setup: "x", m: 650, bp30: null }];
    const pv = A.pickView(trades, passed), row = (k) => pv.rows.find(x => x[0] === k);
    H.ok(pv && pv.columns.join() === A.PICK_COLS.join() && row("all")[1] === 12 && row("all")[4] === 11 && A.firstNamings(passed).length === 11, "the table counts the trades that have the figure and each passed idea once, at its first naming (a later naming and an unmeasured one are left out)");
    H.ok(row("short stocks").join() === ["short stocks", 6, -16.67, 0.33, 6, 20, 0.83].join() && row("long funds").join() === ["long funds", 6, 2, 0.5, 5, 2, 1].join() && !row("long stocks") && !row("short funds"),
      "by side and kind: taken (count, mean, share that went its way) beside passed; a row needs five of each", JSON.stringify(pv.rows));
    H.ok(row("setup relative_weakness")[2] === -16.67 && row("setup relative_weakness")[5] === 20 && row("setup trend_pullback") && /choosing has been backwards/.test(pv.read_it_as) && /it does not rule/.test(pv.read_it_as), "and by setup; the note says what a wide gap means and that it is a description");
    H.ok(A.pickView(trades.slice(0, 9), passed) === null && A.pickView(trades, passed.slice(0, 5)) === null && A.pickView([], []) === null, "with fewer than ten of either there is no table");

    // =============== the entry figure: measured after the close, kept on the record ===============
    let w = world({ script: (p) => (p.time_et === "10:00" ? D({ orders: [{ symbol: "SPY", target: "long", size_pct: 50, setup: "trend_pullback", stop_price: 715, target_price: 0, time_stop_min: 0, confidence_pct: 60 }] }) : p.time_et === "10:20" ? D({ orders: [{ symbol: "SPY", target: "flat", size_pct: 0, setup: "other", stop_price: 0, target_price: 0, time_stop_min: 0, confidence_pct: 50 }] }) : D({})) });
    await w.run(540, 966);
    { const rows = M(w).trades.filter(t => t.day === DAY), t0 = rows[0];
      H.ok(rows.length >= 1 && typeof t0.e30 === "number" && t0.a30 !== undefined && Math.abs(t0.e30) < 60, "a closed trade's record row carries e30 (30 minutes after the ENTRY) beside a30 (30 minutes after the exit)", JSON.stringify(t0 && { e30: t0.e30, a30: t0.a30, em: t0.em }));
      // the same figure by the backfill, from 5-minute bars at the entry minute: close to the live one
      const copy = JSON.parse(JSON.stringify(M(w))), live = copy.trades[copy.trades.length - 1].e30; for (const t of copy.trades) delete t.e30;
      copy.trades.push({ day: "2026-12-10", sym: "ZZZZ", dir: 1, em: 600 }, { day: DAY, sym: "SPY", dir: 1, em: 955 }, { day: DAY, sym: "SPY", dir: 1, em: 650, nights: 1 });
      const lg = [], n = await A.backfillE30(copy, (t, l) => lg.push(l)), back = copy.trades.find(t => t.day === DAY && t.sym === "SPY" && t.em === t0.em);
      H.ok(n >= 1 && typeof back.e30 === "number" && Math.abs(back.e30 - live) < 6 && lg.some(l => /picks against passes: the move 30 minutes after entry measured for \d+ earlier trade\(s\) on 5-minute bars/.test(l)), "rows filed before the figure existed get it once from 5-minute bars", `${back.e30} vs ${live}`);
      const late = copy.trades.find(t => t.em === 955), over = copy.trades.find(t => t.nights === 1);
      H.ok(late.e30 == null && late.e30x === 1 && over.e30 == null && !over.e30x && (await A.backfillE30(copy, null)) === 0, "an entry with no bar 30 minutes on is marked and not asked for again; a position held over a night is left out"); }

    // =============== B2. the desk's tests ===============
    const U2 = A.deskUniverse(), WS = require(H.R("wideScreen.js"));
    H.ok(U2.stocks.length === A.CFG.STOCKS.length + WS.SYMS.length && U2.stocks.includes("GS") && U2.stocks.includes("AAPL") && U2.funds.join() === A.CFG.UNIVERSE.join() && A.cardUniverse().stocks.length === A.CFG.STOCKS.length,
      "the desk's stock rules run on the twelve stocks and the wide screen's list (Harrison: 'ok no that sounds greate'); the agent's own cards keep its own symbols");
    { const was = A.CFG.DESK_WIDE; A.CFG.DESK_WIDE = false; H.ok(A.deskUniverse().stocks.length === A.CFG.STOCKS.length, "switched off, the desk uses the agent's own symbols"); A.CFG.DESK_WIDE = was; }
    { const ds = days("2026-06-01", 30), lin2 = (m) => (m <= 570 ? 100 : m <= 600 ? 100 + (m - 570) / 30 : 101.3), tabs = { AAPL: ds.map((d, i) => sess(d, 100, i % 2 ? lin2 : () => 100)), MSFT: ds.map(d => sess(d, 100, lin2)) }, card = { day: ds[19], test: CARDS.cleanTest(T({ symbols: "all_stocks", when: "up_from_open", value: 0.5 }), U) };
      const whole = CARDS.evaluate(card, tabs, U, { costBp: 2 }), parts = [], cov = { from: null, to: null, symbols: 0, fwd: new Set() };
      for (const k of ["MSFT", "AAPL"]) { cov.symbols++; for (const S0 of tabs[k]) { if (!cov.from || S0.d < cov.from) cov.from = S0.d; if (!cov.to || S0.d > cov.to) cov.to = S0.d; if (S0.d > card.day) cov.fwd.add(S0.d); } parts.push(...CARDS.trades(card.test, { [k]: tabs[k] }, { stocks: [k], funds: [] })); }
      H.ok(JSON.stringify(CARDS.judge(card, parts, { from: cov.from, to: cov.to, symbols: cov.symbols, fwdSessions: cov.fwd.size }, { costBp: 2 })) === JSON.stringify(whole) && whole.history_before_filing.trades === 30 && whole.since_filed.days === 10,
        "trades gathered one symbol at a time give exactly the verdict of the whole table at once"); }
    H.ok(A.DESK_TESTS.length === 14 && A.DESK_TESTS.every(([setup, what, t]) => setup && what && CARDS.cleanTest(Object.assign({ at_time: "every_half_hour" }, t), U2)) && new Set(A.DESK_TESTS.map(x => JSON.stringify(x[2]))).size === 14, "fourteen rules (12/30: two for the trend day), each a valid test in the card language, none twice");
    { const mem = {}, cs = A.deskCards(mem, DAY);
      H.ok(cs.length === 14 && cs[0].id === "D1" && cs[11].id === "D12" && cs[13].id === "D14" && cs.every(c => c.day === DAY && c.test && c.setup) && mem.desk.ver === A.CFG.DESK_VER && A.deskCards(mem, "2026-12-14") === cs && cs[0].day === DAY && A.deskView(mem) === null,
        "the desk's cards are filed once, on the day they are first run (so the year before is history and the rest forward); with no result there is no table"); }
    // a year of 15-minute bars for every symbol: the stocks lead (+1% by 10:00, +0.3% more over the next hour), the funds are flat
    const HD = days("2026-07-01", 100).filter(d => d < DAY);
    const leadPath = (m) => (m <= 570 ? 100 : m <= 600 ? 100 + (m - 570) / 30 : m <= 660 ? 101 + 0.3 * (m - 600) / 60 : 101.3);
    const barsOf = (path) => { const out = []; for (const d of HD.concat([DAY])) for (let m = 570; m < 960; m += 15) { const o = path(m), c = path(m + 15); out.push({ t: new Date(Date.parse(d + "T00:00:00Z") + (m + (d >= "2026-11-02" ? 300 : 240)) * 60000).toISOString(), o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1000 }); } return out; };
    const intra = (k) => barsOf(A.CFG.STOCKS.includes(k) || k === "GS" ? leadPath : () => 100);            // GS, a wide-screen name, leads too
    w = world({ script: () => D({}) }); w.intra = intra;
    await w.run(540, 966);
    { const t0 = Date.now(); while (Date.now() - t0 < 6000 && !(M(w).cardsEvalDay === DAY && M(w).cardsEvalVer === A.CARD_EVAL_VER)) await new Promise(r => setTimeout(r, 20)); await new Promise(r => setTimeout(r, 40)); }
    { const mem = M(w), dv = A.deskView(mem), line = w.logs.find(l => /card tests: \d+ card\(s\) run/.test(l)) || "";
      H.ok(mem.cardsEvalDay === DAY && mem.cardsEvalVer === A.CARD_EVAL_VER && mem.desk && mem.desk.cards.every(c => c.result && c.result.as_of === DAY && c.result.cards_tested >= 12) && /card tests: 1[2-9] card\(s\) run on 15-minute history for \d+ of \d+ symbol\(s\) through 2026-12-11: .*D1 \[/.test(line),
        "the evening run covers the desk's rules even when the agent has no card of its own with a test", line.slice(0, 200));
      const one = (w.intraReqs || []).filter(x => x.split(",").length === 1), d1 = mem.desk.cards[0].result, d5 = mem.desk.cards[4].result;
      const cnt = {}; for (const x of one) cnt[x] = (cnt[x] || 0) + 1;   // (one other reader in the loop asks for a single symbol's 15-minute bars during the day)
      H.ok(Object.keys(cnt).length === A.CFG.STOCKS.length + WS.SYMS.length + A.CFG.UNIVERSE.length && cnt.GS === 1 && cnt.WMT === 1 && cnt.AAPL === 1 && cnt.TLT === 1 && one.length <= Object.keys(cnt).length + 1, "it reads each symbol's year once, one at a time: the twelve, the wide list, the funds (SPY once, though the market rules and the fund rules both use it)", `${one.length}`);
      H.ok(d1.covers.symbols === A.CFG.STOCKS.length + WS.SYMS.length && d1.history_before_filing.trades === 13 * d1.history_before_filing.days && d5.covers.symbols === A.CFG.UNIVERSE.length, "a stock rule covers all 91 stocks (here the twelve and GS lead, so thirteen trade a day); a fund rule the six funds", JSON.stringify([d1.covers, d1.history_before_filing.trades, d1.history_before_filing.days]));
      H.ok(dv && dv.columns.join() === A.DESK_COLS.join() && dv.rows.length === 14 && dv.rows[0][0] === "D1" && dv.rows[0][1] === "relative_strength" && dv.rows[0][2] === "long a stock leading SPY by 0.5% from the open" && /stronger than spy 0\.5%\+ -> go long, next 60min/.test(M(w).desk.cards[0].result.tested) && dv.rows.every(x => x[8] === 0) && dv.rows[0][3] >= 20 && Math.abs(dv.rows[0][5] - ((101.3 / 101 - 1) * 1e4 - 2)) < 0.6 && dv.rows[0][7] === null && dv.rows[2][5] === null && JSON.stringify(dv).length < 3100 && /on 15-minute bars of 91 stocks \(your 12 and the wide screen's list\) and your 6 funds/.test(dv.read_it_as) && /base rate of the BARE setup/.test(dv.read_it_as) && /14 rules were run, so the best t among them by chance alone is about 2\.3/.test(dv.read_it_as) && dv.as_of === DAY,
        "the table: one row a rule with its history and forward figures, and what chance alone gives among twelve", JSON.stringify(dv && dv.rows[0])); }
    // the evening already run by the build before: run again by this one
    { const mem = M(w); const n0 = w.logs.filter(l => /card tests: \d+ card/.test(l)).length; mem.cardsEvalVer = 1; delete mem.cardsEvalTry;
      const kicked = A.cardsKick(mem, DAY, (t, l) => w.logs.push(l), async () => {}); const t0 = Date.now(); while (Date.now() - t0 < 6000 && mem.cardsEvalVer !== A.CARD_EVAL_VER) await new Promise(r => setTimeout(r, 20));
      H.ok(kicked === true && mem.cardsEvalVer === A.CARD_EVAL_VER && w.logs.filter(l => /card tests: \d+ card/.test(l)).length === n0 + 1 && A.cardsKick(mem, DAY, null, null) === false, "an evening the earlier build had already marked as done is run once more by this build, then left alone"); }
    // shown the next morning: at the plan and at every decision
    { const desk = JSON.parse(JSON.stringify(M(w).desk));
      const w2 = world({ script: () => D({}) });
      await w2.run(540, 541);
      Object.assign(w2.state._agentSleeveMem, { desk, passed: passed.slice() }); w2.state._agentSleeveMem.trades = trades.map(t => Object.assign({ refBp: t.e30 != null ? t.e30 : 1, mins: 30 }, t));
      await w2.run(541.1, 606);
      const plan = w2.planCalls && w2.planCalls[0], dec = w2.modelCalls[w2.modelCalls.length - 1], kn = dec && dec.packet.knowledge, rec = dec && dec.packet.record;
      H.ok(plan && plan.packet.setup_tests && plan.packet.setup_tests.rows.length === 14 && plan.packet.picks_vs_passes && plan.packet.picks_vs_passes.rows.some(x => x[0] === "short stocks"), "the plan is shown both tables");
      H.ok(kn && kn.setup_tests && kn.setup_tests.rows.length === 14 && rec && rec.picks_vs_passes && rec.picks_vs_passes.rows.find(x => x[0] === "short stocks")[5] === 20, "every decision is shown both: the setup tests in the standing knowledge, the picks table in the record");
      const a = JSON.stringify(w2.modelCalls[w2.modelCalls.length - 1].packet.knowledge.setup_tests), b = JSON.stringify(w2.modelCalls[w2.modelCalls.length - 2].packet.knowledge.setup_tests);
      H.ok(JSON.stringify(rec.picks_vs_passes).length < 1300, "the picks table is about a thousand characters");
      H.ok(a === b && JSON.stringify(w2.modelCalls[w2.modelCalls.length - 1].packet.record.picks_vs_passes) === JSON.stringify(w2.modelCalls[w2.modelCalls.length - 2].packet.record.picks_vs_passes), "neither table changes during the day (they sit in the part of the request that is cached)"); }
    // with no desk result and a thin record, nothing is added
    { const w3 = world({ script: () => D({}) }); await w3.run(540, 601);
      const pk = w3.modelCalls[w3.modelCalls.length - 1].packet;
      H.ok(!(pk.knowledge && pk.knowledge.setup_tests) && !(pk.record && pk.record.picks_vs_passes), "before the first evening run and with a thin record the packet carries neither table"); }

    // =============== what the models are told ===============
    H.ok(/`knowledge\.setup_tests`, when present: your setups as fixed rules/.test(A.SYSTEM.decide) && /It is the base rate of the bare setup\. Where a row is at or below zero the label is not a reason: say what you see beyond it\./.test(A.SYSTEM.decide)
      && /`record\.picks_vs_passes`, when present: the next 30 minutes for the trades you took against the ideas you named and passed\./.test(A.SYSTEM.decide) && !/setup_tests|picks_vs_passes/.test(A.SYSTEM.fast || ""),
      "the strong model is told what each table is and how to use it; the fast model's instructions are unchanged");
    H.ok(/`picks_vs_passes`, when present, answers that like for like/.test(A.SYSTEM.review) && /A card of your own may now use the same words \(a leader, a pullback, the tape\)\./.test(A.SYSTEM.review) && /`setup_tests`, when present, is the base rate of each of your setups as a bare rule/.test(A.SYSTEM.plan),
      "the review and the plan are told too, and the review that a card may use the new words");
    H.ok(!/refus|not allowed|must not/.test(A.pickView(trades, passed).read_it_as) && !/chaseBlock|refuse/.test(String(A.pickView) + String(A.deskView)), "neither table refuses anything: they inform");
  } catch (e) { H.ok(false, "agentpicks.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
