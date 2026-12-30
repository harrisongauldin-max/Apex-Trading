// 12/15 (Harrison: "get to work on 5-7 bug check then deploy", the day-trader list). The agent sleeve on the clock AS DEPLOYED:
//   5. intraday base rates: questions to about a year of 15-minute bars, asked in the same round as the closer look
//   6. the open: the plan is written before the bell, may leave opening orders, and the first decision is at 9:35
//   7. the event clock: scheduled releases with their times, and which of its stocks report today
// and one whole session of the build as deployed. Same fake world as the other agent tests (tests/agentworld.js).
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js")), TT = require(H.R("tradingTime.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
const trig = (watch, when, price, trade, action, stop, o) => Object.assign({ watch_symbol: watch, when, price, trade_symbol: trade, action, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
// New York's clock for any date (the history runs across the change of the clocks)
const _f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
const etMin = (ms) => { const p = {}; for (const x of _f.formatToParts(new Date(ms))) p[x.type] = x.value; return (+p.hour % 24) * 60 + +p.minute; };
const etAt = (day, min) => { let t = Date.parse(day + "T00:00:00Z") + (min + 240) * 60000; if (etMin(t) !== min) t += 3600000; return t; };
// 15-minute history: `n` full sessions before DAY. Even sessions gap up 0.5% and fall all day; odd ones gap down 0.5% and rise.
function intraHist(n, base = 100) {
  const out = []; let k = 0, pc = base;
  const days = []; for (let i = 1; days.length < n && i < 400; i++) { const d = new Date(Date.parse(DAY + "T12:00:00Z") - i * 86400000).toISOString().slice(0, 10); if (TT.sessionMinutes(d) === 390) days.push(d); }
  for (const d of days.reverse()) {
    const up = k % 2 === 0, o = pc * (up ? 1.005 : 0.995), step = o * 0.0004 * (up ? -1 : 1);
    for (let j = 0; j < 26; j++) { const a = o + step * j, c = o + step * (j + 1); out.push({ t: new Date(etAt(d, 570 + 15 * j)).toISOString(), o: a, h: Math.max(a, c) + 0.001, l: Math.min(a, c) - 0.001, c, v: 1000 }); }
    pc = o + step * 26; k++;
  }
  return out;
}

(async () => {
  try {
    // ---------- 1. the clock ----------
    H.ok(A.CFG.FIRST === 575 && A.CFG.PLAN_FROM === 560 && A.CHECKS.length === 76 && A.CHECKS[0] === 575 && A.CHECKS[75] === 950 && A.PRE_OPEN() === true && A.watchFrom() === 570.5 && A.CFG.OPEN_ORDERS_MAX === 3 && A.CFG.INTRA_ENABLED === true && A.CFG.EVENTS_ENABLED === true,
      "the clock: the plan from 9:20, standing orders watched from 9:30:30, 76 decisions from 9:35 to 15:50");
    H.ok(/written a few minutes BEFORE the open/.test(A.SYSTEM.plan) && /OPENING ORDERS\. `opening_orders` may hold up to 3 trigger orders/.test(A.SYSTEM.plan) && !/the opening bars, your record/.test(A.SYSTEM.plan) && A.TOOLS.plan.input_schema.required.join() === "day_type,trend_up_above,trend_down_below,playbook,stock_notes,if_trend_day,premarket_orders,opening_orders,notebook" && /do NOT guess the kind of day at this hour/.test(A.SYSTEM.plan) && /THE KIND OF DAY\. Nothing you are shown tells you whether today will trend or stay in a range/.test(A.SYSTEM.decide) && !/THE OPENING READ\./.test(A.SYSTEM.decide) && /BASE RATES\. In the same call you may put up to 2 questions/.test(A.SYSTEM.decide) && /THE CLOCK\. `events` is present when there is something on it/.test(A.SYSTEM.decide),
      "instructions: the plan is told it is written before the open and may leave opening orders; a decision is told about base rates and the clock");

    // ---------- 2. the plan before the open, its opening orders, the first decision at 9:35 ----------
    let w = world({ pxFor: { GLD: (sm) => (sm >= 572 ? 289 : 288) },
      planScript: () => ({ day_type: "trend_up", playbook: "buy the first break of the pre-market high", notebook: "",
        opening_orders: [trig("SPY", "above", 721.5, "SPY", "long", 719, { target_price: 726, time_stop_min: 45 }), trig("AAPL", "above", 725, "AAPL", "long", 722), trig("TLT", "below", 90, "TLT", "short", 91), trig("GLD", "above", 288.5, "TLT", "long", 85), trig("IWM", "above", 300, "IWM", "long", 290), trig("DIA", "above", 500, "DIA", "long", 490)] }),
      script: byTime({ "9:35": { triggers_keep: true, reason: "keep the opening order" } }) });
    await w.run(540, 569.5);
    { const s = S(w), pc = w.planCalls[0], pk = pc.packet, pre = pk.premarket, row = pre && pre.rows.find(r => r[0] === "SPY");
      H.ok(w.planCalls.length === 1 && pc.at >= at(561) && pc.at <= at(561, 48) && pk.time_et === "9:21" && pk.minutes_to_the_open === 9 && pk.the_open === undefined && pk.SPY.today_open === null && pk.SPY.first_bars_5min.length === 0 && pk.limits.first_decision_at === "9:35" && pk.limits.opening_orders === 3 && pk.limits.risk_per_share_trade_usd === 80,
        "the plan is written at 9:21, nine minutes before the open: no opening bars, and it is told when its first decision is", JSON.stringify([pk.time_et, pk.minutes_to_the_open, pk.limits.first_decision_at]));
      H.ok(pre && pre.columns.join() === "symbol,high,low,last_trade,volume,last_vs_prior_close_pct" && row[1] === 721 && row[2] === 718 && row[3] === 720.2 && row[4] === 500 && typeof row[5] === "number" && pre.rows.some(r => r[0] === "AAPL") && pre.rows.length === 18,
        "it is shown the pre-market of everything it can hold: high, low, last trade, volume, and the last trade against yesterday's close", JSON.stringify(row));
      H.ok(s.planDone && s.dayType === "trend_up" && s.trig.length === 3 && s.trig[0].watch === "SPY" && s.trig[0].oid && s.trig[0].okind === "stop" && s.trig[0].qty === 22 && s.trig[0].setM === 561 && s.trig[1].watch === "GLD" && !s.trig[1].oid && s.trig[2].watch === "IWM" && s.trig[2].oid && w.restPosts.length === 2 && w.restPosts[0].stop_price === "721.5" && w.restPosts[0].client_order_id === "ag-20261211-561-rest1",
        "its opening orders stand from 9:21: the one that opens a position in the fund it watches rests at the broker, sized from its stop; the one that watches another fund is watched by code; a fourth is ignored", JSON.stringify(s.trig.map(t => [t.watch, t.trade, t.oid || null])));
      H.ok(s.log.some(l => /^9:21 plan: opening orders: SPY above 721\.5 → long SPY \(resting\), GLD above 288\.5 → long TLT, IWM above 300 → long IWM \(resting\), AAPL above 725 → long AAPL \(not set: only the funds can be traded before 9:40\), TLT below 90 → short TLT \(not set: already true at the last pre-market trade 86\.\d+\), DIA above 500/.test(l)) && s.decs.some(r => r.who === "plan" && /opening orders/.test(r.act) && /DIA above 500 → long DIA \(not set: at most 3 opening orders\)/.test(r.act) && /SPY above 721\.5 -> long SPY \(resting stop, 22 sh\)/.test(r.trig)),
        "a stock (closed this early), an order already true before the open and a fourth order are not set, and the line says why", s.log.join(" || "));
      // the bell: the stop order fills at the broker at 9:31; the code-watched order fires at 9:32
      await w.run(570, 571); w.fillRest(w.restOrders()[0].id, 721.55);
      await w.run(571.5, 574.5);
      const b = S(w).book.SPY, t2 = S(w).book.TLT;
      H.ok(b && b.qty === 22 && b.entryPx === 721.55 && b.stop === 719 && b.r0 === 35.34 && b.tgtSaid === 726 && b.target === undefined && b.entryM === 571 && b.untilSaid === 616 && b.until === undefined && b.by === "resting order" && t2 && t2.by === "trigger order" && t2.entryM === 572 && t2.stop === 85 && w.posts.some(x => x.client_order_id === "ag-20261211-572-t2in-TLT") && w.modelCalls.length === 0 && S(w).trig.length === 1 && S(w).trig[0].watch === "IWM",
        "before any decision: the fill is booked at 9:31 with its stop on the ladder (12/19: the target and time limit are recorded, not armed), and the other order is carried out when its level trades at 9:32", JSON.stringify([b, t2 && t2.entryM]));
      await w.run(575, 581);
      const d1 = w.modelCalls[0], d2 = w.modelCalls[1];
      H.ok(w.modelCalls.length === 2 && d1.packet.time_et === "9:35" && d1.at >= at(575, 12) && d1.packet.positions.length === 2 && d1.packet.today.last_decisions.some(l => /plan: opening orders/.test(l)) && d1.packet.today.last_decisions.some(l => /resting order: the stop order at 721\.5/.test(l)) && d1.packet.today.day_type_you_called === "trend_up" && d2.packet.time_et === "9:40" && d1.packet.SPY.closes_5min_today.length === 1,
        "the first decision is at 9:35, on the first bar, and sees what the opening orders did", JSON.stringify(d1.packet.today.last_decisions)); }

    // an attached stop is watched from the bell too; no plan answer means no orders and the day goes on
    w = world({ pxFor: { SPY: (sm) => (sm >= 573 ? 718.5 : sm >= 571 ? 721.6 : 720) }, planScript: () => ({ day_type: "range", playbook: "p", notebook: "", opening_orders: [trig("SPY", "above", 721.5, "SPY", "long", 719)] }) });
    await w.run(540, 570.9); w.fillRest(w.restOrders()[0].id, 721.55);
    await w.run(571, 574.5);
    H.ok(!S(w).book.SPY && S(w).trades.length === 1 && S(w).trades[0].reason === "attached stop" && S(w).trades[0].exitM === 573 && S(w).trades[0].by === "resting order" && w.modelCalls.length === 0, "a position opened at the bell has its stop watched from the bell: stopped at 9:33, before the first decision", JSON.stringify(S(w).trades.map(t => [t.reason, t.exitM])));
    w = world({ planScript: () => null });
    await w.run(540, 576);
    H.ok(w.planCalls.length === 3 && S(w).planDone && S(w).playbook === "" && S(w).trig.length === 0 && w.modelCalls.length === 1 && w.modelCalls[0].packet.time_et === "9:35", "no plan after three tries (9:21, 9:26, 9:31): no opening orders, and the first decision still comes at 9:35");

    // ---------- 3. intraday base rates ----------
    { const tab = A.intraTable(intraHist(90), DAY), q = (o) => A.cleanIntra({ base_rates: [Object.assign({ symbol: "SPY", at_time: "10:00", when: "any_day", value: 0, and_when: "none", and_value: 0, then: "to_close" }, o)] }, 607)[0];
      H.ok(tab.length === 90 && tab[0].bs.length === 26 && tab[0].bs[0].m === 585 && tab[0].bs[25].m === 960 && tab[0].pc === null && tab[1].pc > 0 && tab.every(S => TT.sessionMinutes(S.d) === 390) && A.intraTable(intraHist(90).filter(b => !/T1[34]:30:00/.test(b.t)), DAY).length === 0,
        "the history is kept as full sessions of 26 quarter-hour bars with the prior session's close; a session without its first bar is left out", JSON.stringify([tab.length, tab[0].d, tab[89].d]));
      const a1 = A.intraAnswer(tab, q({ when: "gap_up", value: 0.3, and_when: "down_from_open", then: "to_close" })), a2 = A.intraAnswer(tab, q({ when: "gap_down", then: "day_low_already_made" })), a3 = A.intraAnswer(tab, q({})), a4 = A.intraAnswer(tab, q({ when: "gap_up", value: 5 }));
      H.ok(a1.question === "SPY at 10:00: gap up 0.3%+ and down from open -> to_close" && a1.n === 44 && a1.mean_pct < -0.9 && a1.pct_of_cases_up === 0 && a1.all_days.n === 90 && Math.abs(a1.all_days.mean_pct) < 0.05 && a1.all_days.pct_up === 50 && a1.std_errors_from_all_days < -10 && a1.most_recent.length === 3 && a1.covers.sessions === 90,
        "a question with two conditions: the days that gapped up and were below the open at 10:00 fell to the close every time, against a flat base rate", JSON.stringify(a1));
      H.ok(a2.n === 45 && a2.pct_of_cases === 100 && a2.all_days.pct_of_cases === 50 && a3.n === 90 && a3.std_errors_from_all_days === null && a4.n === 0 && /never happened/.test(a4.caution) && /not enough history/.test(A.intraAnswer(tab.slice(0, 30), q({})).error) && /opening range is the first 15 minutes/.test(A.intraAnswer(tab, q({ when: "above_opening_range", at_time: "09:45" })).error),
        "how often the day's low was already in; every day is its own base rate; a condition that never held says so; too little history and an impossible question are refused with the reason", JSON.stringify([a2, a4]));
      const n30 = A.intraAnswer(tab, q({ when: "down_from_open", value: 0.05, then: "next_30min" })), hi = A.intraAnswer(tab, q({ when: "near_day_high", value: 0.1, then: "to_close", at_time: "15:45" })), late = A.intraAnswer(tab, q({ then: "next_60min", at_time: "15:30" }));
      H.ok(n30.n === 45 && Math.abs(n30.mean_pct + 0.08) < 0.02 && hi.n === 45 && hi.question === "SPY at 15:45: within 0.1% of the day's high -> to_close" && late.n === 0, "the next 30 minutes from a time of day; near the day's high; a window that runs past the close has no cases", JSON.stringify([n30.mean_pct, hi.n, late.n]));
      const c = A.cleanIntra({ base_rates: [{ symbol: "spy", at_time: "now", when: "gap_up", value: -0.5, and_when: "gap_up", and_value: 1, then: "to_close" }, { symbol: "NOPE", at_time: "10:00", when: "gap_up", value: 1, and_when: "none", and_value: 0, then: "to_close" }, { symbol: "QQQ", at_time: "9:31", when: "near_day_low", value: 0, and_when: "any_day", and_value: 3, then: "next_60min" }, { symbol: "IWM", at_time: "16:30", when: "any_day", value: 9, and_when: "none", and_value: 0, then: "to_close" }] }, 607);
      H.ok(c.length === 2 && c[0].symbol === "SPY" && c[0].T === 600 && c[0].value === 0.5 && c[0].and === "none" && c[1].symbol === "QQQ" && c[1].T === 585 && c[1].value === 0.1 && c[1].and === "none" && A.cleanIntra({ base_rates: [{ symbol: "IWM", at_time: "16:30", when: "any_day", value: 9, and_when: "none", and_value: 0, then: "to_close" }] }, 607)[0].T === 945 && A.cleanIntra(null, 600).length === 0,
        "a question as sent: 'now' is the quarter hour just past, a time is kept between 9:45 and 15:45, a symbol it is not shown is dropped, at most two are kept", JSON.stringify(c)); }
    w = world({ script: byTime({}) }); w.intra = () => intraHist(90);
    w.lookScript = (p) => (p.time_et === "10:05" ? { charts: [], base_rates: [{ symbol: "SPY", at_time: "now", when: "gap_up", value: 0.3, and_when: "down_from_open", and_value: 0, then: "to_close" }, { symbol: "spy", at_time: "10:30", when: "gap_down", value: 0, and_when: "none", and_value: 0, then: "day_low_already_made" }, { symbol: "QQQ", at_time: "now", when: "any_day", value: 0, and_when: "none", and_value: 0, then: "to_close" }] }
      : p.time_et === "10:10" ? { charts: ["AAPL"], base_rates: [{ symbol: "SPY", at_time: "11:00", when: "any_day", value: 0, and_when: "none", and_value: 0, then: "next_30min" }] } : null);
    await w.run(540, 606);
    { const s = S(w), r2 = w.lookRounds[0], res = JSON.parse(r2.body.messages[2].content[0].content), row = s.decs.filter(r => /strong model/.test(r.who)).pop();
      H.ok(w.lookRounds.length === 1 && res.base_rates.length === 2 && res.base_rates[0].question === "SPY at 10:00: gap up 0.3%+ and down from open -> to_close" && res.base_rates[0].n === 44 && res.base_rates[1].question === "SPY at 10:30: gap down -> day_low_already_made" && res.base_rates[1].pct_of_cases === 100 && /one sample of about a year of 15-minute bars/.test(res.read_them_as) && res.charts === undefined && res.error === undefined && w.intraReqs.filter(x => !x.includes(",")).join() === "SPY",
        "a decision asks two questions (a third is ignored): they are answered from one read of that symbol's history, in the same round as a closer look", JSON.stringify(res.base_rates.map(a => [a.question, a.n])));
      H.ok(s.looks === 1 && /SPY at 10:00: gap up 0\.3%\+ and down from open -> to_close: n=44, mean -?\d/.test(row.asked) && /SPY at 10:30: gap down -> day_low_already_made: 100% of 45 \(every day 50%\)/.test(row.asked) && !row.look && s.hist.filter(h => h.who === "decide").length === 2 && s.hist[s.hist.length - 1].share === 100 && w.logs.some(l => /10:05 a closer look at no chart; asked: SPY at 10:00/.test(l)) && A.eodDecisionsCSV(s).split("\n")[0].endsWith(",lookedCloserAt,baseRatesAsked") && /day_low_already_made: 100% of 45/.test(A.eodDecisionsCSV(s)) && A.dashboard(w.state, w.now).day.steps.pop().asked === row.asked && A.eodDay(s, M(w)).history_questions.filter(h => h.asked_by === "decide").length === 2,
        "what was asked and what came back is kept with the decision: in its row, the decisions file, the day's list of history questions and the tab's route", row.asked);
      await w.run(606.5, 611);
      const res2 = JSON.parse(w.lookRounds[1].body.messages[2].content[0].content);
      H.ok(w.intraReqs.filter(x => !x.includes(",")).join() === "SPY" && res2.charts.length === 1 && res2.charts[0].symbol === "AAPL" && res2.base_rates.length === 1 && res2.base_rates[0].question === "SPY at 11:00: any day -> next_30min" && S(w).looks === 2, "a chart and a question in one look; the history is read once a day per symbol");
      w.intraDown = true; A._reset(); A._setIO(w.io); A._setOptIO(w.optIO); w.lookScript = (p) => (p.time_et === "10:15" ? { charts: [], base_rates: [{ symbol: "QQQ", at_time: "now", when: "any_day", value: 0, and_when: "none", and_value: 0, then: "to_close" }] } : null);
      await w.run(611.5, 616);
      const res3 = JSON.parse(w.lookRounds[2].body.messages[2].content[0].content);
      H.ok(/history could not be read just now; decide without it/.test(res3.base_rates_error) && !res3.base_rates && w.modelCalls[w.modelCalls.length - 1].packet.time_et === "10:15" && !S(w).halt, "the history cannot be read: the model is told so and decides without it"); }

    // ---------- 4. the event clock ----------
    H.ok(JSON.stringify(A.eventsOn("2026-12-09")) === JSON.stringify([{ what: "the FOMC rate decision (press conference 14:30)", at: 840 }]) && A.eventsOn("2026-12-10")[0].at === 510 && A.eventsOn("2026-12-18")[0].at === 960 && A.eventsOn("2026-12-08")[0].at === null && A.eventsOn(DAY).length === 0 && A.eventsOn("2027-01-05").length === 0,
      "scheduled releases come from the system's own calendar, with their usual times: the FOMC decision at 14:00, CPI and jobs at 8:30, options expiry at the close");
    { const s = { day: "2026-12-09", earn: { known: true, by: { AVGO: "reports today after the close", ZZZZ: "reports today after the close" } } };
      const e1 = A.eventClock(s, 600), e2 = A.eventClock(s, 800), e3 = A.eventClock(s, 845), e0 = A.eventClock({ day: DAY }, 600), eDown = A.eventClock({ day: DAY, earn: { known: false, by: {} } }, 600);
      H.ok(e1.scheduled_today.join() === "14:00 the FOMC rate decision (press conference 14:30)" && e1.next === undefined && e2.next.in_minutes === 40 && e2.next.at === "14:00" && e3.next === undefined && e1.earnings.AVGO === "reports today after the close" && !("ZZZZ" in e1.earnings) && e0 === undefined && /^NOT KNOWN today/.test(eDown.earnings),
        "the clock at a decision: today's releases; one within the hour is counted down; earnings only for stocks it can hold; nothing to show is not shown; a list that could not be read is said", JSON.stringify([e1, e2.next])); }
    { const art = (d, body, syms) => ({ id: "e" + d, headline: `Earnings Scheduled For ${d}`, created_at: "2026-12-11T09:00:00Z", source: "benzinga", symbols: syms, content: body });
      const body = '<p><strong>Companies Reporting Before The Bell</strong></p><p>• Eli Lilly (NYSE:<a href="x">LLY</a>) is expected to report quarterly earnings at $5.00 per share.</p><p>• Macys (NYSE:M) is likely to report.</p><p><strong>Companies Reporting After The Bell</strong></p><p>• Broadcom (NASDAQ:AVGO) is estimated to report quarterly earnings at $1.40 per share.</p><p>• Play A (NYSE: PLAYA ) is projected to report.</p>';
      const e = A.earningsFrom(art("December 11, 2026", body, ["LLY", "M", "AVGO", "PLAYA", "JPM"]), ["LLY", "AVGO", "JPM", "AMD", "PLAYA", "MSFT"]);
      H.ok(e.day === DAY && e.before.join() === "LLY" && e.after.join() === "AVGO,PLAYA" && e.untimed.join() === "JPM" && A.earningsFrom({ headline: "Apple Earnings Preview", content: body }, ["LLY"]) === null && A.earningsFrom(art("Dec 11", body, []), ["LLY"]) === null && A.earningsFrom(art("January 5, 2027", "", ["AMD"]), ["AMD"]).untimed.join() === "AMD",
        "the day's earnings list is read from the article's two sections by ticker (a one-letter ticker cannot match another's); a stock tagged but not found in either is 'time not given'; any other article is not a list", JSON.stringify(e));
      const y = art("December 10, 2026", '<p>Companies Reporting Before The Bell</p><p>• Exxon (NYSE:XOM)</p><p>Companies Reporting After The Bell</p><p>• AMD (NASDAQ:AMD) is expected</p>', ["XOM", "AMD"]);
      const also = [{ sym: "PLAYA", rvol: 6.1, o: 50, c: 51, gapPct: 4.2, atrPct: 3.1, avgVol: 5e6, etb: true, shortable: true }];
      w = world({ script: byTime({}) }); w.news = () => [art("December 11, 2026", body, ["LLY", "M", "AVGO", "PLAYA", "JPM"]), y, { id: 9, headline: "Broadcom raises its dividend", created_at: "2026-12-11T13:00:00Z", source: "wire", symbols: ["AVGO"] }];
      w.state._sip = { day: DAY, scanned: false, cands: [], carry: [] };
      await w.run(540, 576);
      const pk = w.planCalls[0].packet, p1 = w.modelCalls[0].packet, q0 = w.newsCalls.find(q => /include_content=true/.test(q));
      H.ok(pk.calendar.earnings_among_your_stocks.LLY === "reports today before the open (it is out: today's move is the reaction)" && pk.calendar.earnings_among_your_stocks.AVGO === "reports today after the close" && pk.calendar.earnings_among_your_stocks.AMD === "reported last night after the close (today's move is the reaction)" && pk.calendar.earnings_among_your_stocks.JPM === "reports today (time not given)" && !("XOM" in pk.calendar.earnings_among_your_stocks) && !("PLAYA" in pk.calendar.earnings_among_your_stocks),
        "the plan is told which of its stocks report today, before the open or after the close, and which reported last night; yesterday's morning reports are old news", JSON.stringify(pk.calendar.earnings_among_your_stocks));
      H.ok(q0 && /symbols=AAPL,MSFT/.test(q0) && /start=2026-12-10T21%3A00%3A00Z/.test(q0) && /sort=asc/.test(q0) && w.newsCalls.some(q => /include_content=true/.test(q) && /start=2026-12-09T21%3A00%3A00Z&end=2026-12-10T14%3A30%3A00Z/.test(q)) && p1.events && p1.events.earnings.AVGO === "reports today after the close" && p1.events.scheduled_today === undefined && S(w).earn.known === true && S(w).earn.syms.length === 12 && w.logs.some(l => /earnings among 12 stock\(s\): .*AVGO reports today after the close/.test(l)),
        "two short reads of the feed for the twelve (today's list from last night's close on, yesterday's list for who reported last night); every decision carries what was found", JSON.stringify(p1.events));
      w.state._sip = { day: DAY, scanned: true, cands: [], carry: [], also };
      await w.run(576.5, 581);
      const p2 = w.modelCalls[1].packet, dsh = A.dashboard(w.state, w.now).day.events, dj = A.eodDay(S(w), M(w)).events;
      H.ok(S(w).play.length === 1 && S(w).earn.syms.includes("PLAYA") && p2.events.earnings.PLAYA === "reports today after the close" && w.newsCalls.filter(q => /include_content=true/.test(q)).length === 4 && /symbols=PLAYA&/.test(w.newsCalls.filter(q => /include_content=true/.test(q))[2]) && dsh.earnings.some(x => x.symbol === "PLAYA") && dsh.earningsRead === true && dj.earnings_among_its_stocks.LLY && dj.earnings_list_read === true,
        "when the day's stocks in play are known the list is read for them too; the tab's route and the day file carry it", JSON.stringify(p2.events));
      w = world({ script: byTime({}) }); w.newsDown = true;
      await w.run(540, 576);
      H.ok(S(w).earn.known === false && /^NOT KNOWN today/.test(w.planCalls[0].packet.calendar.earnings_among_your_stocks) && /^NOT KNOWN today/.test(w.modelCalls[0].packet.events.earnings) && S(w).earn.why === "the news feed could not be read" && !S(w).halt, "the feed is down: the model is told earnings are NOT KNOWN today, and the day goes on"); }

    // ---------- 5. one whole session of the build as deployed ----------
    w = world({ planScript: () => ({ day_type: "trend_up", playbook: "buy strength", notebook: "", opening_orders: [trig("SPY", "above", 720.25, "SPY", "long", 717.5, { target_price: 724 })] }),
      script: (p) => D(p.time_et === "9:35" ? { triggers_keep: true, alarms: [{ symbol: "QQQM", above: 267.2, below: 0 }, { symbol: "TLT", above: 0, below: 86 }], reason: "leave the order" }
        : p.time_et === "10:00" ? { orders: [order("AAPL", "long", 716, { target_price: 722.5, time_stop_min: 120 })], triggers: [trig("MSFT", "above", 721.2, "MSFT", "long", 719), trig("SPY", "below", 715, "SPY", "flat", 0)], triggers_keep: false, reason: "one more, and a level" }
        : p.time_et === "12:00" ? { orders: [order("AAPL", "flat", 0)], triggers_keep: true, reason: "going nowhere: mine to close (12/19: nothing times a share position out under the ladder)" }
        : p.time_et === "12:05" ? { orders: [order("NVDA", "short", 724)], options_open: [{ structure: "bull_call_spread", underlying: "SPY", expiry: "near", width: "narrow", setup: "trend_pullback", close_above: 0, close_below: 715, time_stop_min: 120 }], triggers_keep: true, reason: "a hedge and a spread" }
        : p.time_et === "14:00" ? { orders: [order("NVDA", "flat", 0)], triggers_keep: true, reason: "cover" } : {}) });
    w.autoRest = true; w.intra = () => intraHist(90); w.lookScript = (p) => (p.time_et === "10:00" ? { charts: ["AAPL"], base_rates: [{ symbol: "SPY", at_time: "now", when: "up_from_open", value: 0, and_when: "none", and_value: 0, then: "to_close" }] } : null);
    await w.run(540, 965);
    { const s = S(w), dj = A.eodDay(s, M(w)), files = A.eodFiles(s, M(w)), strong = s.decs.filter(r => /strong model/.test(r.who)), errs = w.logs.filter(l => /^error |^warn .*(standing orders: |\] plan: |feedback: |review: )/.test(l));
      H.ok(s.final && s.closed && s.reviewDone && w.planCalls.length === 1 && w.reviewCalls.length === 1 && strong.length === 76 + (s.wakes || 0) && strong.every(r => !r.err) && errs.length === 0 && Object.keys(s.book).length === 0 && s.obook.length === 0 && !s.halt && !s.lossStop && w.fastCalls.length === 0,
        "a whole session: the plan, 76 decisions and the review; nothing left open; no error", JSON.stringify([strong.length, s.wakes, errs.slice(0, 3)]));
      const by = (k) => s.trades.filter(t => t.by === k).map(t => t.sym), pt = A.posTrades(s);
      H.ok(pt.length >= 4 && pt.every(t => t.risk > 0 && t.refBp != null) && s.trades.some(t => t.sym === "SPY" && /resting order|trigger order/.test(t.by)) && by("strong model").includes("AAPL") && by("strong model").includes("NVDA") && s.trades.some(t => t.sym === "MSFT" && /resting order|trigger order/.test(t.by)) && (s.optTrades || []).length === 1 && s.optTrades[0].maxLoss <= 320 && s.looks === 1 && dj.counts.closer_looks === 1 && dj.counts.entries_by_resting_order + dj.counts.entry_orders_taken_off_unfilled >= 1 && dj.results.in_risk_units.trades_sized_from_their_stop === pt.length,
        "it traded every way the build offers: an opening order, a decision after a closer look, an order left at a level (at the broker for ten minutes, then watched by code: 12/18), a short, an option spread inside the limit; every share trade carries its risk", JSON.stringify([pt.map(t => [t.sym, t.by, t.risk, t.reason]), (s.optTrades || []).map(t => [t.type, t.maxLoss, t.reason])]));
      H.ok(files.length >= 4 && files.every(f => f.text.length > 50) && !/undefined|NaN/.test(files.map(f => f.text).join("\n").replace(/"notebook"[^\n]*/g, "")) && w.reviewCalls[0].packet.risk.risk_per_share_trade_usd === 80 && w.reviewCalls[0].packet.record_by_setup.in_risk_units.trades_sized_from_their_stop === pt.length && /Sized from the stop: \$80 at risk a share trade \(0\.1% of the account\), no daily loss limit\./.test(A.eodSection(s, M(w))) && w.reviewCalls[0].packet.risk.day_loss_limit_usd === null && !s.lossStop,
        "the end-of-day files, the review and the email are written from it with nothing missing", files.map(f => f.filename).join(", ")); }

    A.CFG.MODE = "shadow";
  } catch (e) { H.ok(false, "agent open test crashed", e.stack.split("\n").slice(0, 6).join(" | ")); }
  H.done();
})();
