// 12/27 (Harrison: "Yes"). The no-chase gate. T19 (ten years of 15-minute bars) found that at a half-hour check where a symbol
// had already moved 2x or more its average move for that time of day, the next 60 minutes went AGAINST the move: the twelve
// stocks -8.1 bp (t -12.1), the six funds -6.3 bp (t -15.0), both halves. The agent's own late entries had lost. So a new
// share position or an add WITH such a move is refused from 10:00 to 14:30 (the test's own checks), every refusal is scored
// by what following it for 60 minutes would have made, and with 30 scored and a mean above the assumed cost the gate stands
// aside. No fade is built.
// This file: the measure; the gate through a morning in the fake world (tests/agentworld.js); what the agent is shown; the
// score and the rule for standing aside; the off switch.
"use strict";
const H = require("./helpers"); H.quiet();
const C = require(H.R("constants.js"));
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at, sysOf } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 0.011 : tol);
const callAt = (w, t) => w.modelCalls.find(c => c.packet && c.packet.time_et === t);
const lineAt = (w, t) => (S(w).log || []).filter(l => l.startsWith(t + " ")).join(" | ");

// ───────── the history: 24 earlier weekdays of 15-minute bars. Each is 0.20% from its open at 9:45 and 0.40% from 10:00 on
// (up on one day, down on the next), so the usual move is 0.20% by 9:45 and 0.40% by every later bar close. 11/26 (a holiday)
// and 11/27 (a 1:00 pm close) are in the calendar days covered and must not count as sessions. ─────────
const histFor = (base, days = 30) => { const out = []; let j = 0;
  for (let i = days; i >= 1; i--) { const dms = Date.parse(DAY + "T05:00:00Z") - i * 86400000, dow = new Date(dms + 12 * 3600000).getUTCDay(); if (dow === 0 || dow === 6) continue;
    const sg = j++ % 2 ? 1 : -1, lvl = (m) => base * (1 + sg * (m <= 570 ? 0 : m <= 585 ? 0.002 * (m - 570) / 15 : m <= 600 ? 0.002 + 0.002 * (m - 585) / 15 : 0.004));
    for (let sm = 570; sm < 960; sm += 15) out.push({ t: new Date(dms + sm * 60000).toISOString(), o: lvl(sm), h: Math.max(lvl(sm), lvl(sm + 15)), l: Math.min(lvl(sm), lvl(sm + 15)), c: lvl(sm + 15), v: 1000 }); }
  return out; };
const HIST = histFor(100);
// today: flat until 9:30, then a straight line to `a` (a fraction from the open) at 10:00, flat after; optional later steps
const path = (open, a, steps = {}) => (sm) => { let lvl = sm <= 570 ? 0 : sm >= 600 ? a : a * (sm - 570) / 30; for (const k of Object.keys(steps).map(Number).sort((x, y) => x - y)) if (sm >= k) lvl = steps[k]; return open * (1 + lvl); };
const world = (o = {}) => { const pxFor = Object.assign({ SPY: () => 720, DIA: () => 468, TLT: () => 86.4, IWM: () => 216, GLD: () => 288, QQQM: () => 266.4 }, o.pxFor || {});
  const w = world0(Object.assign({ script: () => Object.assign({}, hold) }, o, { pxFor })); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };
  w.intra = (k) => (o.noHist ? [] : HIST); return w; };

(async () => {
  try {
    H.ok(C.AGENT_SLEEVE_NO_CHASE === true && A.CFG.NO_CHASE === true && A.CFG.CHASE_X === 2 && A.CFG.CHASE_WARN_X === 1.5 && A.CFG.CHASE_FROM === 600 && A.CFG.CHASE_TO === 870 && A.CFG.CHASE_DAYS === 14 && A.CFG.CHASE_HOLD === 60 && A.CFG.CHASE_JUDGE === 30
      && A.CFG.CHASE_DAYS === require(H.R("flowChase.js")).CFG.NOISE_DAYS && A.CFG.CHASE_HOLD === require(H.R("flowChase.js")).CFG.HOLD && A.CFG.CHASE_FROM === require(H.R("flowChase.js")).CFG.CHECKS[0] && A.CFG.CHASE_TO === require(H.R("flowChase.js")).CFG.CHECKS.slice(-1)[0],
      "as deployed: on; refused at 2x; T19's own 14 sessions, 60 minutes and first and last check (10:00 to 14:30); judged at 30");

    // =============== the measure ===============
    { const b = A.chaseBaseOf(HIST, DAY), short = A.chaseBaseOf(histFor(100, 18), DAY);
      H.ok(b && near(b[585], 0.002, 1e-9) && near(b[600], 0.004, 1e-9) && near(b[720], 0.004, 1e-9) && near(b[960], 0.004, 1e-9) && Object.keys(b).length === 26,
        "the usual move: the average absolute move from the open at every 15-minute bar close over the last 14 full sessions (0.20% by 9:45, 0.40% from 10:00)", JSON.stringify([b && b[585], b && b[600], b && Object.keys(b).length]));
      H.ok(short === null && A.chaseBaseOf([], DAY) === null, "fewer than 14 full sessions: no usual move, so no gate for that symbol (18 calendar days hold 11 here: the holiday and the 1:00 pm close are not sessions)");
      A._setRunBase({ day: DAY, tab: { AAPL: b }, n: 1 });
      H.ok(near(A.usualAt("AAPL", 600), 0.004, 1e-9) && near(A.usualAt("AAPL", 592.5), 0.003, 1e-9) && near(A.usualAt("AAPL", 585), 0.002, 1e-9) && A.usualAt("AAPL", 584) === null && near(A.usualAt("AAPL", 959), 0.004, 1e-9) && A.usualAt("MSFT", 600) === null,
        "between two bar closes the usual move is a straight line; before the first close of the day, and for a symbol without one, there is none");
      H.ok(A.moveX(DAY, "AAPL", 250, 252.5, 605) === 2.5 && A.moveX(DAY, "AAPL", 250, 247.5, 605) === -2.5 && A.moveX(DAY, "AAPL", 250, 250, 605) === 0 && A.moveX("2026-12-10", "AAPL", 250, 252.5, 605) === null && A.moveX(DAY, "AAPL", 0, 252.5, 605) === null,
        "the multiple: +1.0% on a usual 0.40% is +2.5, -1.0% is -2.5; nothing from another day's table or without an open");
      // the line itself: 1.99x passes, 2.00x does not; only inside the window, only for the eighteen, only with the move
      { const s0 = { day: DAY, opens: { AAPL: 250, ZZZZ: 10 } }, at2 = 250 * 1.008, under = 250 * 1.00796;
        H.ok(A.chaseBlock(s0, null, "AAPL", 1, under, 605) === null && /2\.0x its usual move by 10:05/.test(A.chaseBlock(s0, null, "AAPL", 1, at2, 605)) && A.chaseBlock(s0, null, "AAPL", -1, at2, 605) === null && /-0\.80% from its open, 2\.0x/.test(A.chaseBlock(s0, null, "AAPL", -1, 250 * 0.992, 605))
          && A.chaseBlock(s0, null, "AAPL", 1, at2, 599.9) === null && A.chaseBlock(s0, null, "AAPL", 1, at2, 870) !== null && A.chaseBlock(s0, null, "AAPL", 1, at2, 870.1) === null && A.chaseBlock(s0, null, "ZZZZ", 1, 11, 605) === null
          && A.chaseBlock({ day: "2026-12-10", opens: { AAPL: 250 } }, null, "AAPL", 1, at2, 605) === null && s0.chased.length === 2 && s0.chased[0].n === 2 && A.chaseBlock(s0, null, "AAPL", 1, 255, 605, "entry order", true) !== null && s0.chased[0].n === 2,
          "the line: 1.99x is let through and 2.00x is not; long with an up move and short with a down move only; 10:00:00 to 14:30:00 only; a symbol that was not in the test is never refused; a level (not a traded price) is refused but not noted", JSON.stringify(s0.chased)); }
      A._setRunBase(null); }

    // =============== a morning ===============
    // AAPL +1.0% by 10:00 (2.5x) and gives back to +0.7% at 10:40; NVDA -0.6% (1.5x); TLT +1.0% (2.5x); MSFT +1.0%; AMZN flat then +1.2% at 14:35
    let w = world({ pxFor: { AAPL: path(250, 0.010, { 640: 0.007 }), NVDA: path(140, -0.006), TLT: path(86, 0.010), MSFT: path(480, 0.010), AMZN: path(230, 0, { 875: 0.012 }) }, script: byTime({
      "9:50":  { orders: [order("MSFT", "long", 479)], reason: "before the window" },
      "10:05": { orders: [order("AAPL", "long", 250), order("NVDA", "short", 140.6), order("TLT", "long", 86.2)], reason: "joining" },
      "10:10": { orders: [order("AAPL", "long", 250)], reason: "again" },
      "10:15": { orders: [order("AAPL", "short", 254)], reason: "against it" },
      "10:20": { orders: [order("MSFT", "add", 0, { size_pct: 50 })], reason: "more of the winner" },
      "14:40": { orders: [order("AMZN", "long", 231)], reason: "after the window" } }) });
    await w.run(540, 632);
    { const s = S(w), b = s.book, c1005 = callAt(w, "10:05").packet, st = c1005.stocks_you_can_hold, n = st.columns.length, ai = st.rows.find(r => r[0] === "AAPL"), nv = st.rows.find(r => r[0] === "NVDA"), tlt = c1005.funds.find(f => f.symbol === "TLT");
      H.ok(w.logs.some(l => /no-chase: the usual move by time of day is known for 18 of 18 symbols \(14 sessions; SPY by 10:00: 0\.40%, by 12:00: 0\.40%\) — an entry with a move of 2x or more is refused from 10:00 to 14:30/.test(l)) && (w.intraReqs || []).filter(x => x.split(",").length === 18).length === 1,
        "the usual moves are read once, before the plan, for the six funds and the twelve stocks in one request, and logged", JSON.stringify(w.intraReqs));
      const mc = st.columns.indexOf(A.MOVE_COL);   // 12/28 (L67): the peer column is last now, so the move column is found by name
      H.ok(mc > 0 && st.columns.slice(mc + 1, mc + 4).join() === A.RUN_COLS.join() && st.columns[n - 1] === A.PEER_COL && near(ai[mc], 2.5, 0.02) && near(nv[mc], -1.5, 0.02) && near(tlt[A.MOVE_COL], 2.5, 0.02) && c1005.SPY[A.MOVE_COL] === 0,
        "every stock's row, every fund and SPY carry the move as a multiple of the usual move by now (AAPL +2.5, NVDA -1.5, TLT +2.5, SPY 0)", JSON.stringify([ai[mc], nv[mc], tlt[A.MOVE_COL], c1005.SPY[A.MOVE_COL]]));
      H.ok(b.MSFT && b.MSFT.dir === 1 && !/not done/.test(lineAt(w, "9:50")), "9:50, MSFT up about 2.7x its usual move by then: taken (the test measured nothing before 10:00, so nothing is refused before it)", lineAt(w, "9:50"));
      const l5 = lineAt(w, "10:05");
      H.ok(/long AAPL \(not done: AAPL is \+1\.00% from its open, 2\.5x its usual move by 10:05: an entry with a move of 2x or more is refused \(after such moves the next hour has gone against them\)\. Wait for it to come back under 2x, or pass\)/.test(l5)
        && /long TLT \(not done: TLT is \+1\.00% from its open, 2\.5x/.test(l5) && !/short NVDA \(not done/.test(l5) && !b.TLT && (s.trades || []).concat(Object.values(b)).some(x => (x.sym || "NVDA") === "NVDA" || b.NVDA),
        "10:05: long AAPL and long TLT (each +2.5x) are refused and the line says why; short NVDA at -1.5x is taken", l5);
      const ch = s.chased || [];
      H.ok(ch.length === 3 && ch[0].sym === "AAPL" && ch[0].dir === 1 && near(ch[0].x, 2.5, 0.02) && ch[0].ref === 252.5 && ch[0].n === 2 && ch[0].how === "decision" && ch[1].sym === "TLT" && ch[1].n === 1 && /long AAPL \(not done: AAPL is/.test(lineAt(w, "10:10")),
        "asked again at 10:10: refused again, counted on the first refusal (one row a symbol and side a day)", JSON.stringify(ch));
      H.ok(/short AAPL/.test(lineAt(w, "10:15")) && !/short AAPL \(not done/.test(lineAt(w, "10:15")), "10:15: short AAPL, AGAINST the move, is not the gate's business", lineAt(w, "10:15"));
      H.ok(/add MSFT \(not done: MSFT is \+1\.00% from its open, 2\.5x/.test(lineAt(w, "10:20")) && ch[2].sym === "MSFT" && ch[2].dir === 1, "10:20: an add to the MSFT long, with a +2.5x move, is refused as an entry would be", lineAt(w, "10:20"));
      const c1010 = callAt(w, "10:10").packet;
      H.ok(c1010.today.no_chase && c1010.today.no_chase.on === true && c1010.today.no_chase.refused_at_x === 2 && c1010.today.no_chase.window === "10:00-14:30" && JSON.stringify(c1010.today.no_chase.refused_today) === JSON.stringify([["10:05", "long", "AAPL", 2.5, 1], ["10:05", "long", "TLT", 2.5, 1]])
        && c1005.today.no_chase.refused_today === undefined && c1010.record.no_chase_gate.gate === "on" && c1010.record.no_chase_gate.refusals_scored === 0 && c1010.record.no_chase_gate.judged_at === 30,
        "the next decision is shown what was refused, and its record carries the gate's score (nothing scored yet)", JSON.stringify(c1010.today.no_chase)); }
    // a long held from 9:40, flipped short at 10:05 into a -2.5x fall
    w = world({ pxFor: { NVDA: path(140, -0.010) }, script: byTime({ "9:40": { orders: [order("NVDA", "long", 135)], reason: "early long" }, "10:05": { orders: [order("NVDA", "short", 139.6)], reason: "flip with the fall" } }) });
    await w.run(540, 610);
    { const s = S(w), l5 = lineAt(w, "10:05");
      H.ok(!s.book.NVDA && /flat NVDA \(closed, not reversed: NVDA is -1\.00% from its open, 2\.5x its usual move by 10:05/.test(l5) && s.trades.length === 1 && s.chased.length === 1 && s.chased[0].dir === -1,
        "a reversal INTO a 2.5x move closes the position and does not open the other side", l5); }

    // =============== after the window, and a trigger order ===============
    w = world({ pxFor: { AMZN: path(230, 0, { 875: 0.012 }), IWM: (sm) => 216 * (1 + (sm <= 570 ? 0 : sm >= 600 ? (sm >= 612.2 ? 0.0105 : 0.0095) : 0.0095 * (sm - 570) / 30)) }, script: byTime({
      "10:05": { triggers: [{ watch_symbol: "IWM", when: "above", price: 218.2, trade_symbol: "IWM", action: "long", budget_pct: 30, setup: "breakout", stop_price: 217.2, target_price: 0, time_stop_min: 0, confidence_pct: 60 }], triggers_keep: false, reason: "arm a breakout" },
      "14:40": { orders: [order("AMZN", "long", 231)], reason: "after the window" } }) });
    await w.run(540, 620);
    { const s = S(w), fired = (s.log || []).filter(l => /trigger: IWM traded/.test(l)).join(" | ");
      H.ok(!(w.restPosts || []).some(p => p.symbol === "IWM") && w.logs.some(l => /the entry order to go long IWM at 218\.2 is not sent to the broker: IWM is \+1\.02% from its open, 2\.5x its usual move by 10:05/.test(l)),
        "an entry order whose LEVEL is already 2.5x out is not sent to the broker (the level is watched by code)", JSON.stringify((w.restPosts || []).length));
      H.ok(!s.book.IWM && /trigger: IWM traded 218\.\d+ \(above 218\.2\) → long IWM \(not done: IWM is \+1\.0\d% from its open, 2\.6x its usual move by 10:1\d/.test(fired) && s.chased.length === 1 && s.chased[0].sym === "IWM" && s.chased[0].how === "trigger order" && s.chased[0].m >= 612 && s.chased[0].ref > 218.2,
        "when the level trades, the order is judged at that price and minute, and refused; only that refusal, at a traded price, is noted for scoring", fired + " " + JSON.stringify(s.chased)); }
    await w.run(620.5, 885);
    { const s = S(w);
      H.ok(s.book.AMZN && s.book.AMZN.dir === 1 && !/not done/.test(lineAt(w, "14:40")), "14:40, AMZN +3x: taken (the test's last check was 14:30)", lineAt(w, "14:40")); }

    // =============== the score ===============
    // AAPL refused long at 252.50 (10:05); at 11:05 it is 251.75 (+0.7% from the open): following it would have made -29.7 bp
    w = world({ pxFor: { AAPL: path(250, 0.010, { 640: 0.007 }) }, script: byTime({ "10:05": { orders: [order("AAPL", "long", 250)], reason: "joining" } }) });
    await w.run(540, 970);
    { const s = S(w), m = M(w), row = (m.chased || [])[0], rec = A.chaseRecord(m), dayFile = A.dayJSON ? A.dayJSON(w.state) : null;
      H.ok(s.chased.length === 1 && near(s.chased[0].bp, -29.7, 0.3) && row && row.day === DAY && row.sym === "AAPL" && row.dir === 1 && near(row.bp, -29.7, 0.3) && row.x === 2.5 && w.logs.some(l => /no-chase: 1 refused entry scored — following it for 60 minutes would have made -29\.7 bp on average/.test(l)),
        "at the review the refusal is scored on 1-minute bars (following AAPL from 252.50 for 60 minutes: -29.7 bp) and filed", JSON.stringify(row));
      H.ok(rec.refusals_scored === 1 && near(rec.following_them_for_60min_would_have_made_mean_bp, -29.7, 0.3) && near(rec.after_assumed_cost_bp, -31.7, 0.3) && rec.won === 0 && rec.gate === "on", "the record after one day", JSON.stringify(rec));
      const rv = w.reviewCalls[0] && w.reviewCalls[0].packet;
      H.ok(rv && rv.no_chase_gate && Array.isArray(rv.entries_refused_today_as_chases) && rv.entries_refused_today_as_chases[0].symbol === "AAPL" && near(rv.entries_refused_today_as_chases[0].following_it_60min_would_have_made_bp, -29.7, 0.3),
        "the review is shown the day's refusals with what each would have made", JSON.stringify(rv && rv.entries_refused_today_as_chases));
      void dayFile; }

    // =============== standing aside, and coming back ===============
    { const rows = (n, bp) => Array.from({ length: n }, (_, i) => ({ day: "2026-12-0" + (1 + i % 9), sym: "AAPL", dir: 1, m: 605, x: 2.5, n: 1, bp }));
      const on29 = A.chaseRecord({ chased: rows(29, 50) }), off30 = A.chaseRecord({ chased: rows(30, 5) }), on30 = A.chaseRecord({ chased: rows(30, -8) }), edge = A.chaseRecord({ chased: rows(30, 2) }), unsc = A.chaseRecord({ chased: rows(40, undefined) });
      H.ok(on29.gate === "on" && /^standing aside: 30 refusals scored/.test(off30.gate) && off30.after_assumed_cost_bp === 3 && on30.gate === "on" && edge.gate === "on" && edge.after_assumed_cost_bp === 0 && unsc.gate === "on" && unsc.refusals_scored === 0,
        "the gate stands aside only with 30 scored refusals whose mean is above the assumed cost (2 bp a round trip): 29 at +50 on; 30 at +5 aside; 30 at -8 on; 30 at +2 on; unscored rows do not count");
      w = world({ pxFor: { AAPL: path(250, 0.010) }, script: byTime({ "10:05": { orders: [order("AAPL", "long", 250)], reason: "joining" } }) });
      w.state._agentSleeveMem = { notebook: "", trades: [], days: [], month: { ym: "", usd: 0, calls: 0 }, chased: rows(30, 5) };
      await w.run(540, 612);
      const s = S(w), p = callAt(w, "10:10").packet;
      H.ok(s.book.AAPL && s.book.AAPL.dir === 1 && s.chased.length === 1 && s.chased[0].let === true && p.today.no_chase.on === false && p.today.no_chase.refused_today === undefined && /^standing aside/.test(p.record.no_chase_gate.gate),
        "standing aside: the entry is taken, and it is still noted (to be scored) so the gate can return", JSON.stringify([!!s.book.AAPL, p.today.no_chase, p.record.no_chase_gate])); }

    // =============== no history; the off switch; the prompt ===============
    w = world({ noHist: true, pxFor: { AAPL: path(250, 0.010) }, script: byTime({ "10:05": { orders: [order("AAPL", "long", 250)], reason: "joining" } }) });
    await w.run(540, 612);
    { const s = S(w), p = callAt(w, "10:05").packet, st = p.stocks_you_can_hold, ai = st.rows.find(r => r[0] === "AAPL");
      H.ok(s.book.AAPL && !(s.chased || []).length && ai[st.columns.indexOf(A.MOVE_COL)] === null && p.today.no_chase.on === false && w.logs.some(l => /no-chase: no symbol has 14 full sessions of 15-minute bars — the gate refuses nothing today/.test(l)),
        "no history: the column is empty, nothing is refused, and the log says so"); }
    A.CFG.NO_CHASE = false; A.CFG.KNOW.tod = false;   // 12/28: the time-of-day tables are built from the same read, so both are off here
    w = world({ pxFor: { AAPL: path(250, 0.010) }, script: byTime({ "10:05": { orders: [order("AAPL", "long", 250)], reason: "joining" } }) });
    await w.run(540, 612); A.CFG.KNOW.tod = true;
    { const s = S(w), p = callAt(w, "10:05").packet;
      H.ok(s.book.AAPL && !p.stocks_you_can_hold.columns.includes(A.MOVE_COL) && !("no_chase" in p.today) && !("no_chase_gate" in p.record) && !(w.intraReqs || []).some(x => x.split(",").length === 18) && !(s.chased || []).length && !/no-chase/.test(w.logs.join(" ")),
        "AGENT_SLEEVE_NO_CHASE = false: no column, no request for the history, no refusal, nothing noted (the prompt's paragraph is built from the constant at load)"); }
    A.CFG.NO_CHASE = true;
    w = world(); await w.run(540, 580);
    { const sys = sysOf(w.modelCalls[0].body).replace(/\s+/g, " ");
      H.ok(/NO CHASING\. `move_from_open_vs_usual_by_now`/.test(sys) && /From 10:00 to 14:30 code refuses a new share position or an add in the direction of a move that is already 2x or more/.test(sys) && /The gate is not an instruction to fade/.test(sys) && /Stocks in play and options are outside the gate/.test(sys),
        "the decision prompt: what the column is, what is refused and when, what to do instead, and that it is not a call to fade", sys.slice(sys.indexOf("NO CHASING"), sys.indexOf("NO CHASING") + 200)); }

    // =============== the bar reads behind it (12/27) ===============
    // Pages are small (the API "may return less" than the 10,000 asked for: about 13 sessions of SPY a page on 15-minute bars),
    // and the read used to stop after 6 pages without saying so, oldest days first.
    { A._reset(); const calls = []; let total = 9;
      A._setIO({ data: async (path) => { calls.push(path); const pg = +((path.match(/page_token=(\d+)/) || [])[1] || 0);
        return { status: 200, body: { bars: { SPY: [{ t: "2026-11-10T15:00:00Z", o: 1, h: 1, l: 1, c: 1, v: pg }] }, next_page_token: pg + 1 < total ? String(pg + 1) : null } }; } });
      const nine = await A.fetchBarsMulti(["SPY"], "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z", "15Min", "split");
      H.ok(calls.length === 9 && nine.SPY.length === 9 && A.barsCutNotes() === 0 && A.BARS_MAX_PAGES === 40 && !/sort=/.test(calls[0]), "a read of 9 pages is followed to its end (it stopped at 6), and nothing is noted");
      calls.length = 0; total = 500;
      const capped = await A.fetchBarsMulti(["SPY"], "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z", "15Min", "split"), said = [];
      const nNote = A.barsCutNotes((lvl, msg) => said.push(lvl + " " + msg));
      H.ok(calls.length === 40 && capped.SPY.length === 40 && nNote === 1 && /^warn \[AGENT-SLEEVE\] a bar read was cut short: 15Min bars for SPY from 2026-11-01: stopped at 40 pages with more to come \(the newest days, or the last symbols, are missing\)$/.test(said[0]) && A.barsCutNotes() === 0,
        "a read that reaches the 40-page cap with more to come says so, once", said[0]);
      calls.length = 0; total = 500;
      await A.intraTables(["SPY"], DAY);
      H.ok(calls.length === A.CFG.INTRA_PAGES && A.CFG.INTRA_PAGES === 24 && calls.every(c => /[?&]sort=desc(&|$)/.test(c)) && A.barsCutNotes() === 0,
        "a symbol's year of 15-minute bars is read NEWEST first and stops at 24 pages: the table is the most recent sessions, not the oldest (the bound is expected and not reported)", String(calls.length));
      // the usual-move read: one at a time, and every page
      A._reset(); calls.length = 0; total = 60; let live = 0, most = 0;
      A._setIO({ data: async (path) => { calls.push(path); live++; most = Math.max(most, live); await new Promise(z => setImmediate(z)); live--; const pg = +((path.match(/page_token=(\d+)/) || [])[1] || 0);
        return { status: 200, body: { bars: {}, next_page_token: pg + 1 < total ? String(pg + 1) : null } }; } });
      const [t1, t2] = await Promise.all([A.chaseBase(DAY), A.chaseBase(DAY)]);
      H.ok(calls.length === 60 && most === 1 && t1 === t2 && A._runBase().day === DAY && A._runBase().n === 0 && /symbols=SPY,QQQM,IWM,DIA,TLT,GLD,/.test(calls[0]) && !/sort=/.test(calls[0]) && A.barsCutNotes() === 0,
        "the usual-move read follows all 60 pages, and two callers at once share one read", JSON.stringify([calls.length, most])); }
  } catch (e) { H.ok(false, "agentnochase.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
