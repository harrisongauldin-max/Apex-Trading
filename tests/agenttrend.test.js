// 12/30 after the close (L81): the first day of the desk was one chart trade and fifty "hold"s on a trend-down day.
// Old notebook rules lapse at once; a trend-day paragraph with an option as the answer to a poor entry point; the plan
// writes a line a stock and what it does if the day trends; a flagged name comes with its newest headline; flat and
// idle, a decision every 15 minutes; two desk tests for the trend day.
"use strict";
process.env.FINNHUB_API_KEY = "test-key";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js")), CARDS = require(H.R("agentCards.js"));
const DAY = "2026-12-31";                                              // the session after RULES_LAPSE_BY
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o || {}); w.preBars = true; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const times = (w) => w.modelCalls.filter(c => c.packet && c.packet.time_et && c.body.tools && c.body.tools[0].name === "decide").map(c => c.packet.time_et);

(async () => {
  try {
    const d = A.SYSTEM.decide, pl = A.SYSTEM.plan, rv = A.SYSTEM.review;
    H.ok(A.CFG.TREND_DAY === true && /TREND DAYS\. Some days go one way and do not come back\./.test(d) && /a habit of never selling the low does not apply once the day reads this way/.test(d) && /a put or a bear put spread on SPY or QQQ for a down day/.test(d) &&
         /say in `reason` what the put \(or call\) would cost and why you are or are not buying it/.test(d) && /This is a view under test, not a proven edge/.test(d) && /TYPE THE DAY AGAIN: at your first decision after 11:00 and after 12:30/.test(d) && !/TREND DAYS/.test(A.SYSTEM.fast || ""),
         "the decision instructions: what a trend day looks like, that waiting for a bounce misses it, an option when the entry point is poor, price it before standing aside, and type the day again at 11:00 and 12:30");
    H.ok(/QUIET STRETCHES\. When you hold nothing and have done nothing for 30 minutes you are asked every 15 minutes, not every 5\./.test(d) && /a name that was flagged is not passed over for having no thesis until you have looked closer at it once/.test(d) &&
         /`stock_notes`: one line a stock on what is new for it/.test(pl) && /`if_trend_day`: what you will do if the day goes one way/.test(pl) && /If today went one way and you stood aside, say when you first saw it/.test(rv) &&
         Object.keys(A.TOOLS.plan.input_schema.properties).join().includes("playbook,stock_notes,if_trend_day"), "the quiet cadence, the look before passing on a flagged name, and the plan's two new answers are described");
    { const U = { funds: A.CFG.UNIVERSE, stocks: A.CFG.STOCKS, all: A.CFG.UNIVERSE.concat(A.CFG.STOCKS) }, t13 = A.DESK_TESTS[12], t14 = A.DESK_TESTS[13];
      H.ok(A.DESK_TESTS.length === 14 && t13[0] === "trend_day" && t13[2].side === "short" && t13[2].then === "to_close" && t13[2].and_when === "near_day_low" && t14[2].side === "long" && t14[2].and_when === "near_day_high" && A.DESK_TESTS[0][0] === "relative_strength" &&
           A.DESK_TESTS.slice(12).every(([, , t]) => { try { return !!CARDS.cleanTest(Object.assign({ at_time: "every_half_hour" }, t), U); } catch (_) { return false; } }), "two desk tests for the trend day, held to the close, after the twelve (which keep their numbers)"); }

    // ── the rules written by 12/30 lapse at the next day's start; one written after does not ──
    A._reset();
    A.CFG.RULES_LAPSE_BY = "2026-12-30";                               // as first built (L81); L83 moved the date on, and tests/agentoptladder.test.js has that day
    let w = world({ script: () => D({}) });
    { const mem = A.memOf(w.state), r1 = "1. RULE (58 trades): nothing new before 10:30.", r2 = "2. RULE: one stock a day at most.", r3 = "3. RULE: on a trend day price the put before standing aside.";
      mem.notebook = ["LESSONS", r1, r2, r3, "5. Risk: stops go beyond the level."].join("\n");
      mem.rules = { [A.ruleKey(r1)]: { first: "2026-12-30" }, [A.ruleKey(r2)]: { first: "2026-12-22" } };
      w.planScript = () => ({ day_type: "unclear", playbook: "p", notebook: "", stock_notes: "AAPL: nothing new. NVDA: two analysts raised numbers after the order news.", if_trend_day: "Down: a SPY put once it is under the flip with breadth under 25%.", premarket_orders: [], opening_orders: [] });
      await w.run(540, 581);
      const pk = w.planCalls[0].packet, dk = w.modelCalls.filter(c => c.packet && c.packet.time_et === "9:35")[0], fx = dk.body.messages[0].content[0].text;
      H.ok(mem.rulesLapsedBy === "2026-12-30" && mem.rules[A.ruleKey(r1)].first === "2026-12-01" && mem.rules[A.ruleKey(r2)].first === "2026-12-01" && mem.rules[A.ruleKey(r3)].first === "2026-12-01" && pk.rules_lapsed && pk.rules_lapsed.length === 3 &&
           !/nothing new before 10:30/.test(pk.notebook) && !/price the put before standing aside/.test(pk.notebook) && /5\. Risk/.test(pk.notebook) && !/one stock a day at most/.test(fx) && /5\. Risk/.test(fx) && w.logs.some(l => /3 notebook rule\(s\) first written by 2026-12-30 lapse today/.test(l)),
           "the next morning every line marked RULE that was in the notebook is gone from what it is shown, in the ledger or not (12/31: a rewrite of the evening before outlived the first version of this); the plan is told which; a line that is not a rule stays", JSON.stringify(pk.rules_lapsed));
      H.ok(S(w).planNotes && /NVDA: two analysts/.test(S(w).planNotes.your_stock_notes_this_morning) && /a SPY put/.test(S(w).planNotes.if_the_day_trends_you_said) && /"plan_notes":\{"your_stock_notes_this_morning":"AAPL: nothing new/.test(fx) && !/plan_notes/.test(dk.body.messages[0].content[1].text),
           "the plan's line a stock and its answer for a trend day are kept and shown all day in the cached part");
      A.CFG.RULES_LAPSE_BY = "2026-12-31";
      await w.run(581.5, 700);
      H.ok(times(w).filter(t => /^(10|11):/.test(t)).length >= 20 && Object.values(S(w).done).every(v => v !== "quiet"), "with the quiet cadence off (every other test's world) it decides every 5 minutes as before", times(w).slice(0, 12).join()); }

    // ── flat and idle: every 15 minutes; holding, or just after a trade: every 5 ──
    A._reset();
    w = world({ quiet: true, script: () => D({}) });
    await w.run(540, 700);
    { const ts = times(w), q = Object.entries(S(w).done).filter(([, v]) => v === "quiet").length;
      H.ok(ts.slice(0, 6).join() === "9:35,9:40,9:45,9:50,9:55,10:00" && ts.slice(6).join() === "10:05,10:15,10:30,10:35,10:45,11:00,11:05,11:15,11:30" && q === 10 && S(w).quietN === 10, "flat with nothing done: every 5 minutes for the first half hour, then every 15 (and at 10:05, 10:35 and 11:05, where the day-type readings are filed)", ts.join());
      const s = Object.assign(A.freshDay(DAY), { trades: [{ exitM: 640 }] });
      const so = Object.assign(A.freshDay(DAY), { optTrades: [{ exitM: 736 }] }), afterOpt = [740, 745, 755, 760, 770].map(m => A.quietSlot(so, m)).join();
      H.ok(afterOpt === "false,false,false,false,true", "12/31: an option position that closes restarts the quiet clock too (on 12/31 the two slots after a spread closed were skipped)", afterOpt);
      H.ok(!/breadthPct \|\| 50/.test(H.read("scanner.js")) && !/breadthPct \|\| 50/.test(H.read("market.js")), "12/31: a breadth of 0% is no longer read as 50% (scanner.js, market.js)");
      const flat = [645, 650, 665, 670, 675, 680].map(m => A.quietSlot(s, m)).join(); s.book = { SPY: { dir: 1, qty: 5, entryPx: 720, stop: 718 } }; const heldQ = [650, 670, 685].map(m => A.quietSlot(s, m)).join();
      s.book = {}; s.trades = []; s.wokeM = 640; const woke = [A.quietSlot(s, 650), A.quietSlot(s, 665), A.quietSlot(s, 670), A.quietSlot(s, 680)].join(); s.wokeM = 0;
      const dr0 = A.CFG.DAY_READ; A.CFG.DAY_READ = true; const reads = [A.quietSlot(s, 605), A.quietSlot(s, 635), A.quietSlot(s, 665), A.quietSlot(s, 610)].join(); A.CFG.DAY_READ = false;
      const late0 = null; void late0;
      const late = [A.quietSlot(s, A.CFG.LAST - 10), A.quietSlot(s, 620), A.quietSlot(s, 630), A.quietSlot(s, 600)].join();
      A.CFG.QUIET_STEP = 0; const off = A.quietSlot(s, 620); A.CFG.QUIET_STEP = 15; A.CFG.DAY_READ = dr0;
      H.ok(flat === "false,false,false,true,false,true" && heldQ === "false,false,false" && late === "false,true,false,false" && off === false && woke === "false,false,true,true" && reads === "false,false,false,true",
           "for 30 minutes after a trade closes or an alarm wakes it, it still decides every 5; the slots where the day-type readings are filed are never skipped; holding a position, always every 5; the grid slots, the first half hour and the last minutes are never skipped; 0 switches it off", [flat, heldQ, late].join(" | ")); }

    // ── a flagged name comes with its newest headline ──
    A._reset(); A.CFG.RES_PACE_MS = 0;
    w = world({ script: () => D({}) });
    w.state._sip = { day: DAY, scanned: true, cands: [], carry: [], also: [{ sym: "ZZZZ", o: 20, c: 21, avgVol: 5e6, rvol: 3.1, gapPct: 4, atrPct: 3, etb: true, shortable: true }] };
    w.io.fin = async (path) => (path.startsWith("/company-news") && /symbol=ZZZZ/.test(path) ? { status: 200, body: [{ datetime: Math.round((w.now - 1800000) / 1000), headline: "ZZZZ wins approval for its lead drug", source: "Reuters", summary: "s" }] }
                              : path.startsWith("/stock/profile2") ? { status: 200, body: { name: "Z Corp", finnhubIndustry: "Biotechnology", marketCapitalization: 900 } } : { status: 404, body: null });
    await w.run(540, 541); await A._researchWait(); await w.run(541.5, 586); await A._researchWait();
    { const cs = w.modelCalls.filter(c => c.packet && c.packet.stocks_in_play), sp = cs.length ? cs[cs.length - 1].packet.stocks_in_play : null;
      H.ok(sp && sp.companies && /Biotechnology/.test(sp.companies.ZZZZ) && sp.latest_news_untrusted && /^12\/31 \d+:\d\d Reuters: ZZZZ wins approval for its lead drug$/.test(sp.latest_news_untrusted.ZZZZ), "a stock in play is shown with its newest headline from its file, under a key that says it is outside text", JSON.stringify(sp && sp.latest_news_untrusted)); }
    A._reset();
  } catch (e) { H.ok(false, "agenttrend.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
