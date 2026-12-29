// 12/28 (L68, Harrison: "get to work on all of this"): the research desk and the shadow book, the two dated faults, the QQQ +5.
//   A. A hypothesis card may carry a TEST. Code runs it on about a year of 15-minute sessions before the card was filed
//      (history: a description) and on the sessions since (the shadow book: the count that matters). A card is not a rule.
//   B. The stale-daily-bar checks count sessions, not calendar days (false alarm on Monday 12/28 after a four-day gap).
//   C. QQQ momentum's prior close on the session after a half day is the 13:00 close, not an after-hours print.
//   D. The index funds carry no company-headline news modifier; the per-ticker word count matches whole words.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const CARDS = require(H.R("agentCards.js")), A = require(H.R("agentSleeve.js")), K = require(H.R("agentKnow.js")), TT = require(H.R("tradingTime.js")), C = require(H.R("constants.js"));
const DAY = "2026-12-11";
const { world } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const near = (a, b, e = 0.011) => Math.abs(a - b) <= e;
const U = { stocks: ["AAPL", "MSFT"], funds: ["SPY", "TLT"] };
// a full session of 15-minute bars. path(m) -> the close at minute m (m = 585 ... 960); the open is path(570)
const sess = (d, pc, path) => { const bs = []; for (let m = 585; m <= 960; m += 15) { const c = path(m), o = path(m - 15); bs.push({ m, o, h: Math.max(o, c), l: Math.min(o, c), c }); } return { d, o: path(570), pc, bs }; };
const days = (from, n) => { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const d = new Date(t).toISOString().slice(0, 10); if (TT.sessionMinutes(d) === 390) out.push(d); t += 864e5; } return out; };
A.CFG.CARD_PACE_MS = 0;                                                                   // no pause between symbols in a test
A.CFG.DESK = false;                                                                       // 12/29: this file is about the agent's OWN cards; the desk's rules (tests/agentpicks.test.js) would add twelve cards to every evening run here
const settle = async (w, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms && !(M(w) && M(w).cardsEvalDay === DAY)) await new Promise(r => setTimeout(r, 20)); await new Promise(r => setTimeout(r, 30)); };
const T = (o) => Object.assign({ symbols: "AAPL", at_time: "10:00", when: "up_from_open", value: 0.5, and_when: "none", and_value: 0, side: "short", then: "next_60min" }, o);

(async () => {
  try {
    // =============== A1. a test as the model writes it ===============
    const t0 = CARDS.cleanTest(T(), U);
    H.ok(t0 && t0.symbols === "AAPL" && t0.at === 600 && t0.when === "up_from_open" && t0.value === 0.5 && t0.and === "none" && t0.side === "short" && t0.then === "next_60min"
      && CARDS.label(t0) === "AAPL at 10:00: up from open 0.5%+ -> go short, next 60min", "a test is cleaned to symbols, a time, a condition, a side and a holding time, and reads back in words");
    H.ok(CARDS.cleanTest(T({ symbols: "all_stocks", at_time: "every_half_hour" }), U).at === CARDS.EVERY && CARDS.symbolsOf(CARDS.cleanTest(T({ symbols: "everything" }), U), U).join() === "SPY,TLT,AAPL,MSFT" && CARDS.symbolsOf(CARDS.cleanTest(T({ symbols: "all_funds" }), U), U).join() === "SPY,TLT"
      && CARDS.cleanTest(T({ symbols: "aapl", at_time: "10:07" }), U).at === 600 && CARDS.cleanTest(T({ at_time: "09:30" }), U).at === 585 && CARDS.cleanTest(T({ at_time: "nonsense" }), U).at === CARDS.EVERY,
      "symbols may be one symbol or a set; a time is rounded down to its quarter hour and kept inside the session; no usable time means every half hour");
    H.ok(CARDS.cleanTest(null, U) === null && CARDS.cleanTest(T({ symbols: "none" }), U) === null && CARDS.cleanTest(T({ symbols: "ZZZZ" }), U) === null && CARDS.cleanTest(T({ when: "moon_phase" }), U) === null && CARDS.cleanTest(T({ side: "both" }), U) === null
      && CARDS.cleanTest(T({ then: "next_5_days" }), U) === null && CARDS.cleanTest(T({ at_time: "15:30", then: "next_60min" }), U) === null && CARDS.cleanTest(T({ at_time: "09:45", when: "above_opening_range" }), U) === null && CARDS.cleanTest(T({ at_time: "15:30", then: "next_30min" }), U).at === 930,
      "no test: none, an unknown symbol, condition, side or holding time, a hold that would end after the close, the opening range asked about inside the opening range");

    // =============== A2. the trades it would have made ===============
    // AAPL: up 1% by 10:00 and gives back 0.3% of the price over the next hour; flat otherwise
    const upThenBack = (m) => (m <= 570 ? 100 : m <= 600 ? 101 : m <= 660 ? 101 - 0.303 * (m - 600) / 60 : 100.697);
    const flat = () => 100, D = days("2026-06-01", 40);
    let tab = { AAPL: D.map((d, i) => sess(d, 100, i % 2 === 0 ? upThenBack : flat)) };
    let tr = CARDS.trades(t0, tab, U);
    H.ok(tr.length === 20 && tr.every(x => x.sym === "AAPL" && x.m === 600 && near(x.bp, 30, 0.2)) && tr[0].d === D[0] && tr[1].d === D[2], "one trade on each day the condition held, entered at the check and left 60 minutes later: a short after +1% that came back 0.3% made 30 bp", JSON.stringify(tr[0]));
    H.ok(CARDS.trades(CARDS.cleanTest(T({ side: "long" }), U), tab, U).every(x => near(x.bp, -30, 0.2)) && CARDS.trades(CARDS.cleanTest(T({ value: 2 }), U), tab, U).length === 0 && CARDS.trades(CARDS.cleanTest(T({ symbols: "MSFT" }), U), tab, U).length === 0,
      "the other side loses what this side made; a condition never met makes no trade; a symbol with no history makes none");
    { const ev = CARDS.trades(CARDS.cleanTest(T({ at_time: "every_half_hour", value: 0.5 }), U), tab, U);
      H.ok(ev.length === 20 && ev.every(x => x.m === 600), "checked every half hour: the FIRST check at which it holds is the day's one trade (10:00 here, though it still holds at 10:30)"); }
    { const tc = CARDS.trades(CARDS.cleanTest(T({ then: "to_close", side: "long", when: "any_day", value: 0, at_time: "15:45" }), U), tab, U);
      H.ok(tc.length === 40 && tc.every(x => x.m === 945), "held to the close: measured to the 16:00 bar, on every day for 'any day'"); }
    { const gap = { AAPL: D.map((d, i) => sess(d, i % 4 === 0 ? 99 : 100, (m) => 100 + (m > 570 ? 0.1 : 0))) }, g = CARDS.trades(CARDS.cleanTest(T({ when: "gap_up", value: 0.5, and_when: "up_from_open", and_value: 0, side: "long", then: "next_30min" }), U), gap, U);
      H.ok(g.length === 10 && g.every(x => near(x.bp, 0, 0.01)), "two conditions together: a gap up of 0.5%+ and above the open (10 of 40 days here)"); }

    // =============== A3. the figures, and t over days ===============
    { const two = { AAPL: tab.AAPL, MSFT: tab.AAPL.map(s => Object.assign({}, s)) }, all = CARDS.trades(CARDS.cleanTest(T({ symbols: "all_stocks" }), U), two, U), sm = CARDS.summary(all, 2);
      H.ok(all.length === 40 && sm.trades === 40 && sm.days === 20 && near(sm.mean_bp, 30, 0.2) && near(sm.after_cost_bp, 28, 0.2) && sm.win_pct === 100, "two stocks that move together on the same 20 days: 40 trades but 20 days, and the cost comes off the mean");
      const mixed = D.map((d, i) => ({ d, sym: "AAPL", m: 600, bp: i % 2 ? 12 : -8 })), s2 = CARDS.summary(mixed, 2);
      const dm = mixed.map(x => x.bp), mu = dm.reduce((a, b) => a + b, 0) / 40, sd = Math.sqrt(dm.reduce((a, b) => a + (b - mu) * (b - mu), 0) / 39), tt = +(mu / (sd / Math.sqrt(40))).toFixed(1);
      H.ok(s2.days === 40 && near(s2.mean_bp, 2) && near(s2.after_cost_bp, 0) && s2.win_pct === 50 && s2.t_over_days === tt && CARDS.summary([], 2).trades === 0 && CARDS.summary(mixed.slice(0, 3), 2).t_over_days === null,
        "t is the mean of the daily results over its standard error (" + tt + " here); nothing for fewer than five days"); }

    // =============== A4. history before filing, the shadow book since, and a standing ===============
    const D60 = days("2026-06-01", 60), filed = D60[29];                                     // 30 sessions before and on the filing day, 30 after
    const mk = (fnBefore, fnAfter) => ({ AAPL: D60.map((d, i) => sess(d, 100, d <= filed ? fnBefore(i) : fnAfter(i))) });
    const noisy = (amp) => (i) => (m) => (m <= 570 ? 100 : m <= 600 ? 101 : m <= 660 ? 101 - (0.303 + (i % 3 - 1) * amp) * (m - 600) / 60 : 101 - (0.303 + (i % 3 - 1) * amp));
    const against = (i) => (m) => (m <= 570 ? 100 : m <= 600 ? 101 : m <= 660 ? 101 + (0.2 + (i % 3 - 1) * 0.05) * (m - 600) / 60 : 101.2);
    const card = (o) => Object.assign({ id: "H9", day: filed, status: "open", claim: "a 1% run by 10:00 comes back", rule: "short AAPL at 10:00 when up 0.5%+", pass_line: "20 bp", test: t0 }, o);
    let r = CARDS.evaluate(card(), mk(noisy(0.05), noisy(0.05)), U, { costBp: 2 });
    H.ok(r.tested === CARDS.label(t0) && r.covers.from === D60[0] && r.covers.to === D60[59] && r.covers.symbols === 1 && r.assumed_cost_bp === 2 && r.history_before_filing.days === 30 && r.since_filed.days === 30 && r.since_filed.sessions === 30
      && near(r.history_before_filing.after_cost_bp, 28, 0.6) && r.since_filed.t_over_days >= 2 && r.standing === "candidate" && /a candidate for a harness test\. Nothing changes until that test passes\./.test(r.reading),
      "a card whose rule paid before filing AND on 30 sessions after it: the sessions on or before the filing day are history, the later ones the forward count, and it becomes a candidate (for a harness test, not a rule)", JSON.stringify([r.history_before_filing, r.since_filed, r.standing]));
    r = CARDS.evaluate(card(), mk(noisy(0.05), against), U, { costBp: 2 });
    H.ok(r.history_before_filing.after_cost_bp > 20 && r.since_filed.after_cost_bp < 0 && r.standing === "forward against" && /the forward count is against it/.test(r.reading), "paid in the history, lost on the sessions after: the forward count is against it, whatever the history said");
    r = CARDS.evaluate(card(), mk(against, noisy(0.05)), U, { costBp: 2 });
    H.ok(r.standing === "candidate" && r.history_before_filing.after_cost_bp < 0, "the forward count decides the other way too");
    { const short = { AAPL: D60.slice(0, 40).map((d, i) => sess(d, 100, noisy(0.05)(i))) }, r2 = CARDS.evaluate(card(), short, U, { costBp: 2 });
      H.ok(r2.since_filed.days === 10 && r2.standing === "open" && /The forward count decides: 10 of 20 days so far\./.test(r2.reading) && /the history before filing agrees/.test(r2.reading) && /a description of bars you had already seen/.test(r2.reading),
        "ten forward days: still open, and the reading says the history is a description and the forward count decides", r2.reading); }
    { const bad = { AAPL: D60.slice(0, 40).map((d, i) => sess(d, 100, against(i))) }, r3 = CARDS.evaluate(card(), bad, U, { costBp: 2 });
      H.ok(r3.standing === "history against" && /did not pay after costs/.test(r3.reading) && /still running/.test(r3.reading), "the history against and too few forward days: said, and the forward count keeps running"); }
    { const few = { AAPL: D60.slice(0, 30).map((d, i) => sess(d, 100, i < 5 ? upThenBack : flat)) }, r4 = CARDS.evaluate(card(), few, U, { costBp: 2 });
      H.ok(r4.history_before_filing.days === 5 && r4.standing === "open" && /too few to say anything/.test(r4.reading), "five days in the history: too few to say anything");
      H.ok(CARDS.evaluate(card(), {}, U).error === "no history could be read for its symbols" && CARDS.evaluate({ id: "H1", day: filed }, few, U) === null, "no history: an error, not a result; a card without a test: nothing"); }
    H.ok(CARDS.bestByChance(1) === null && CARDS.bestByChance(2) === 1.2 && CARDS.bestByChance(10) === 2.1 && CARDS.bestByChance(50) === 2.8, "what chance gives: among 10 cards with no edge the best t is about 2.1, among 50 about 2.8");

    // =============== A5. in the agent: filed by the review, run in the evening, shown the next day ===============
    const hyp = { claim: "A stock up half a percent by ten o'clock gives some back in the next hour", rule: "At 10:00 ET, any of the twelve stocks up 0.5% or more from the open: go short at that bar's close, exit 60 minutes later", measure: "bp over the next 60 minutes, after 2 bp", pass_line: "at least 10 bp a trade after costs, t 3",
                  test: { symbols: "all_stocks", at_time: "10:00", when: "up_from_open", value: 0.5, and_when: "none", and_value: 0, side: "short", then: "next_60min" } };
    const freeText = { claim: "Dips in the leaders that never fill are a tell", rule: "When a limit below the leader does not fill by 11:00 the leader closes higher", measure: "close against 11:00", pass_line: "60% of days", test: { symbols: "none", at_time: "", when: "any_day", value: 0, and_when: "none", and_value: 0, side: "long", then: "to_close" } };
    // 15-minute history for every symbol: 100 sessions before DAY, the stocks up 1% by 10:00 and back 0.3% on even days
    const HD = days("2026-07-01", 100).filter(d => d < DAY);
    const barsOf = (path) => { const out = []; for (const d of HD.concat([DAY])) for (let m = 570; m < 960; m += 15) { const o = path(m, d), c = path(m + 15, d); out.push({ t: new Date(Date.parse(d + "T00:00:00Z") + (m + (d >= "2026-11-02" ? 300 : 240)) * 60000).toISOString(), o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1000 }); } return out; };
    const stockPath = (m, d) => (HD.indexOf(d) % 2 === 0 || d === DAY ? upThenBack(m) : 100);
    let w = world({ reviewScript: (p) => ({ notebook: "n", lesson: "l", hypotheses: [hyp, freeText] }) });
    w.intra = (k) => barsOf(A.CFG.STOCKS.includes(k) ? stockPath : () => 100);
    await w.run(540, 962); await settle(w);                                                  // the loop starts the evening run by itself; let it finish
    let mem = M(w), c1 = mem.cards.find(c => /half a percent/.test(c.claim)), c2 = mem.cards.find(c => /never fill/.test(c.claim));
    H.ok(mem.cards.length === 2 && c1.test && c1.test.symbols === "all_stocks" && c1.test.at === 600 && c1.test_reads === "all stocks at 10:00: up from open 0.5%+ -> go short, next 60min" && c2 && !("test" in c2) && !c2.test_reads && S(w).cardsFiled.length === 2,
      "the review files two cards: one with a test (kept clean, with its reading), one that says none (kept as before, untested)", JSON.stringify(c1 && c1.test_reads));
    w.intraReqs = [];
    const done = await A.cardsEvaluate(mem, DAY, (t, l) => w.logs.push(l));
    c1 = mem.cards.find(c => c.test);
    H.ok(done && done.cards === 1 && done.symbols_read === 12 && w.intraReqs.length === 12 && w.intraReqs.every(x => x.split(",").length === 1) && mem.cardsEvalDay === DAY && c1.result && c1.result.as_of === DAY && c1.result.cards_tested === 1 && !("best_t_by_chance" in c1.result) && !c2.result,
      "the evening run reads the year once for each symbol the cards name (twelve stocks, one at a time), tests the one card that has a test, and leaves the other alone");
    const h = c1.result.history_before_filing, f = c1.result.since_filed;
    H.ok(h.days === Math.ceil(HD.length / 2) + 1 && h.trades === h.days * 12 && near(h.after_cost_bp, 28, 0.6) && f.sessions === 0 && f.trades === 0 && c1.result.standing === "open" && c1.status === "open" && /The forward count decides: 0 of 20 days so far\./.test(c1.result.reading),
      "its history: every other session and the filing day itself, twelve stocks each, about 28 bp after costs; the forward count starts at nothing", JSON.stringify([h, f]));
    H.ok(w.logs.some(l => /card tests: 1 card\(s\) run on 15-minute history for 12 of 12 symbol\(s\) through 2026-12-11: H\d+ \[open\] history \d+d 2[78](\.\d+)? bp after costs( t [\d.]+)?; since filed 0d$/.test(l)), "one log line carries the result");
    { const view = K.cardsView(mem), v1 = view.find(x => x.result);
      H.ok(v1.test === c1.test_reads && v1.result.standing === "open" && view.find(x => !x.result).test === undefined && JSON.parse(A.eodFiles(S(w), mem).find(x => /agent-day/.test(x.filename)).text).hypothesis_cards.some(x => x.result && x.result.history_before_filing.days === h.days),
        "the card list shown to the review and written to the day file carries the test in words and the result"); }
    // the next session: the plan is shown the tested card; the forward count has one session after the evening run
    { const NEXT = "2026-12-14", { world: world2 } = require("./agentworld")(A, NEXT), w2 = world2({});
      w2.state._agentSleeveMem = JSON.parse(JSON.stringify(mem));
      w2.intra = (k) => { const b = w.intra(k); const o = 100; for (let m = 570; m < 960; m += 15) { const p0 = A.CFG.STOCKS.includes(k) ? upThenBack(m) : o, p1 = A.CFG.STOCKS.includes(k) ? upThenBack(m + 15) : o; b.push({ t: new Date(Date.parse(NEXT + "T00:00:00Z") + (m + 300) * 60000).toISOString(), o: p0, h: Math.max(p0, p1), l: Math.min(p0, p1), c: p1, v: 1000 }); } return b; };
      await w2.run(540, 576);
      const pk = w2.planCalls[0].packet, sysP = A.SYSTEM.plan.replace(/\s+/g, " ");
      H.ok(pk.hypothesis_cards_tested && pk.hypothesis_cards_tested.length === 1 && pk.hypothesis_cards_tested[0].test === c1.test_reads && pk.hypothesis_cards_tested[0].result.history_before_filing.days === h.days && /`hypothesis_cards_tested`, when present, lists your cards that code has run/.test(sysP) && /A card is not a rule, whatever its standing/.test(sysP),
        "the next morning's plan is shown the tested card with its result, and is told a card is not a rule");
      const m2 = w2.state._agentSleeveMem; await A.cardsEvaluate(m2, NEXT, () => {});
      const f2 = m2.cards.find(c => c.test).result.since_filed;
      H.ok(f2.sessions === 1 && f2.days === 1 && f2.trades === 12 && near(f2.mean_bp, 30, 0.6) && m2.cards.find(c => c.test).result.history_before_filing.days === h.days, "after the next session the shadow book has its first day: twelve trades, no order sent, and the history has not moved", JSON.stringify(f2)); }
    // the loop starts the run by itself after the review, once
    { const w3 = world({ reviewScript: () => ({ notebook: "n", lesson: "l", hypotheses: [hyp] }) }); w3.intra = w.intra;
      await w3.run(540, 966); await settle(w3);
      const m3 = M(w3);
      H.ok(m3.cardsEvalDay === DAY && m3.cards[0].result && m3.cardsEvalTry.n === 1 && w3.posts.length === w3.posts.filter(x => x).length && w3.logs.filter(l => /card tests: 1 card/.test(l)).length === 1, "after the review the loop runs the card tests once, in the background, and does not run them again that day"); }
    { const m5 = JSON.parse(JSON.stringify(mem)), was = JSON.stringify(m5.cards.find(c => c.test).result), w5 = world({}); w5.intraDown = true; delete m5.cardsEvalDay; const lg = [];
      const r5 = await A.cardsEvaluate(m5, "2026-12-14", (t, l) => lg.push(l));
      H.ok(r5 === null && JSON.stringify(m5.cards.find(c => c.test).result) === was && m5.cardsEvalDay === undefined && lg.some(l => /no 15-minute history could be read for 12 symbol\(s\); the results on file are unchanged/.test(l)), "when the history cannot be read the results on file stay as they were and the day is left open for another try"); }
    { const w4 = world({}); await w4.run(540, 966); await new Promise(r => setTimeout(r, 50));
      H.ok(M(w4).cardsEvalDay === DAY && (w4.intraReqs || []).filter(x => x.split(",").length === 1).length <= 1 && !w4.logs.some(l => /card tests/.test(l)) && !M(w4).cardsEvalTry, "with no card that has a test the year is not read for the twelve stocks and nothing is logged"); }
    const sysR = A.SYSTEM.review.replace(/\s+/g, " ");
    H.ok(/A card's `test` puts the rule in terms code can run tonight/.test(sysR) && /`since_filed` is the count that matters/.test(sysR) && /a candidate is still not a rule: it is a request for a harness test/.test(sysR) && /some will look good by chance/.test(sysR),
      "the review's instructions say what the history is, what the forward count is, and that a candidate is not a rule");
    H.ok(A.CFG.CARD_TESTS === true && A.cardUniverse().stocks.length === 12 && A.cardUniverse().funds.length === 6, "the symbols a test may name: the twelve stocks and the six funds");

    // =============== B. stale daily bars are counted in sessions ===============
    H.ok(TT.sessionsBetween("2026-12-24", "2026-12-28") === 0 && TT.sessionsBetween("2026-12-31", "2027-01-04") === 0 && TT.sessionsBetween("2026-12-23", "2026-12-28") === 1 && TT.sessionsBetween("2026-12-18", "2026-12-28") === 4 && TT.sessionsBetween("2026-12-28", "2026-12-28") === 0 && TT.sessionsBetween("x", "2026-12-28") === 0,
      "sessions strictly between two dates: none between Thursday 12/24 and Monday 12/28 (a holiday and a weekend), none between 12/31 and 1/4, four between 12/18 and 12/28");
    H.ok(TT.dailyBarBehind("2026-12-24T05:00:00Z", Date.parse("2026-12-28T11:00:00Z")) === 0 && TT.dailyBarBehind("2026-12-24", Date.parse("2026-12-28T14:31:00Z")) === 0 && TT.dailyBarBehind("2026-12-17", Date.parse("2026-12-28T14:31:00Z")) === 5 && TT.STALE_SESSIONS === 2
      && TT.dailyBarBehind("2026-12-22", Date.parse("2026-12-28T14:31:00Z")) === 2 && TT.dailyBarBehind("2026-12-23", Date.parse("2026-12-28T14:31:00Z")) === 1,
      "the bar of 12/24 read on 12/28 is 0 sessions behind (it was called '4 days old' 44 times); a bar two or more sessions behind is the fault the check exists for");
    { const bs = fs.readFileSync(H.R("broker.js"), "utf8"), ss = fs.readFileSync(H.R("scanner.js"), "utf8");
      H.ok(/_behind >= _TT\.STALE_SESSIONS/.test(bs) && !/_ageDays > 4/.test(bs) && /_barBehind >= 1\) \{/.test(ss) && !/_barAgeDays > 4/.test(ss), "both checks use the session count: the daily series tolerates one missing session, the opening gap none (it needs the previous session's close exactly)"); }

    // =============== C. QQQ momentum's prior close after a half day ===============
    { const Q = require(H.R("qqqMomentum.js"))._t, bar = (d, m, c) => ({ t: new Date(Date.parse(d + "T00:00:00Z") + (m + 300) * 60000).toISOString(), o: c, h: c, l: c, c, v: 1 });
      const half = [bar("2026-12-23", 955, 678), bar("2026-12-24", 570, 680), bar("2026-12-24", 775, 680.84), bar("2026-12-24", 780, 680.5), bar("2026-12-24", 955, 679.4), bar("2026-12-28", 570, 676.19)];
      const full = [bar("2026-12-22", 955, 677), bar("2026-12-23", 780, 678.5), bar("2026-12-23", 955, 678), bar("2026-12-24", 570, 680)];
      H.ok(TT.sessionMinutes("2026-12-24") === 210 && Q.priorCloseOf(half, "2026-12-28") === 680.84 && Q.priorCloseOf(full, "2026-12-24") === 678 && Q.priorCloseOf([], "2026-12-28") === null && Q.priorCloseOf(half, "2026-12-24") === 678,
        "the prior close after the half day of 12/24 is its last bar before 13:00 ($680.84), not the 15:55 print ($679.40); after a full day it is still the 15:55 bar"); }

    // =============== D. the QQQ +5 ===============
    { const MK = require(H.R("market.js")), ss = fs.readFileSync(H.R("scanner.js"), "utf8");
      H.ok(C.INDEX_NEWS_MODIFIER === false && /stock\.isIndex && !INDEX_NEWS_MODIFIER \? \{ modifier: 0, signal: "neutral", headlines: \[\] \} : analyzeNews\(newsArticles\)/.test(ss), "an index fund's news reading is neutral: SPY and QQQ score without a word count over company headlines");
      const a = (h) => MK.analyzeNews([{ headline: h, summary: "" }]);
      H.ok(a("Acme Announces $2 Billion Buyback").modifier === 0 && a("Russell Reconstitution Adds Acme").modifier === 0 && a("Acme To Execute Plan").modifier === 0 && a("Analysts Say Buy Acme").modifier === 5 && a("Acme Beats Estimates").modifier === 5 && a("Acme Cuts Outlook, Shares Fall On Weak Sales").modifier === -8,
        "the per-ticker word count matches whole words: 'buyback' is not 'buy', 'Russell' is not 'sell', 'execute' is not 'cut'; real ones still count"); }
  } catch (e) { H.ok(false, "agentcards.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
