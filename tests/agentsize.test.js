// 12/27 (Harrison: "lets train the agent on how to correctly identify a day" ... "Both ran"). Two ten-year harness tests on SPY:
// T20 FAILED (no reading of the morning's price names the kind of day; the best was right 52.6% where always saying "range" is
// right 65.9%) and T21 PASSED (the morning's range against its 20-session median names a big or small rest of day 67% of the
// time against 51%). So the agent is given what was found: T20's shares in its record, and from 10:00 to noon whether SPY's
// morning was big or small, with the sizes that followed such mornings. Information only; no code acts on either.
// This file: what each test hands the agent; the 20-session medians; the reading at 10:00, 10:30 and 11:00 through a morning in
// the fake world (tests/agentworld.js); when it is absent; what the review files; and the prompt.
"use strict";
const H = require("./helpers"); H.quiet();
const C = require(H.R("constants.js"));
const A = require(H.R("agentSleeve.js")), FD = require(H.R("flowDayType.js")), FS = require(H.R("flowDaySize.js")), FB = require(H.R("flowBacktest.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 0.011 : tol);
const packetAt = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet : null; };
let seed = 77; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }

// ───────── synthetic results of the two harness tests ─────────
const DAYS = weekdays("2016-01-04", 2700), LAST = DAYS[DAYS.length - 1];
const kindRows = (acc) => ({ days: DAYS.length, from: DAYS[0], to: LAST, gaps: [], halfDays: 0, rows: DAYS.map(date => { const c = {};
  for (const T of FD.CFG.CHECKS) { const u = rnd(), f = u < 0.2 ? "U" : u < 0.35 ? "D" : "R", r = {}; for (const k of FD.READINGS) { if ((k === "opening_range" || k === "agreement") && T === 600) continue; r[k] = rnd() < acc ? f : ["U", "D", "R"].filter(x => x !== f)[Math.floor(rnd() * 2)]; } c[T] = { r, f, fr: 0.001 }; }
  return { date, w: rnd() < 0.21 ? "U" : rnd() < 0.18 ? "D" : "R", c }; }) });
const sizeRows = (acc) => ({ days: DAYS.length, from: DAYS[0], to: LAST, gaps: [], halfDays: 0, rows: DAYS.map(date => { const c = {};
  for (const T of FS.CFG.CHECKS) { const f = rnd() < 0.5 ? "B" : "S", r = {}, x = {}, y = f === "B" ? 1.05 + rnd() * 2 : 0.2 + rnd() * 0.8, rr = y * 0.006, am = rr * (0.2 + rnd() * 0.6), ex = Math.max(am, rr * (0.5 + rnd() * 0.5));
    for (const k of FS.READINGS) { const said = rnd() < acc(k) ? f : (f === "B" ? "S" : "B"); r[k] = said; x[k] = said === "B" ? 1.5 : 0.6; } c[T] = { r, x, f, y, rr, am, ex }; }
  return { date, c }; }) });
const res20 = FD.t20({ SPY: kindRows(0.45), QQQ: kindRows(0.45) }, { asOf: LAST });
const res21 = FS.t21({ SPY: sizeRows(k => (k === "morning_range" ? 0.67 : 0.5)), QQQ: sizeRows(k => (k === "morning_range" ? 0.64 : 0.5)) }, { asOf: LAST });

// ───────── the fake world: 30 earlier sessions of SPY whose morning range is 0.20% by 10:00, 0.30% by 10:30, 0.40% by 11:00 ─────────
const HIST = (() => { const out = []; for (let i = 44; i >= 1; i--) { const dms = Date.parse(DAY + "T05:00:00Z") - i * 86400000, dow = new Date(dms + 12 * 3600000).getUTCDay(); if (dow === 0 || dow === 6) continue;
  const lvl = (m) => 700 * (1 + (m <= 570 ? 0 : m >= 660 ? 0.004 : m <= 600 ? 0.002 * (m - 570) / 30 : 0.002 + 0.002 * (m - 600) / 60));
  for (let sm = 570; sm < 960; sm += 15) out.push({ t: new Date(dms + sm * 60000).toISOString(), o: lvl(sm), h: lvl(sm + 15), l: lvl(sm), c: lvl(sm + 15), v: 1000 }); }
  return out; })();
const world = (o = {}) => { const L = { SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0(Object.assign({ script: () => Object.assign({}, hold) }, o, { pxFor })); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };
  w.intra = (k) => (k === "SPY" && !o.noHist ? HIST : []); return w; };
// a morning that is +0.5% by 10:00 and stays; in the afternoon it gives back to +0.2% and closes there
const bigMorning = (sm) => 720 * (1 + (sm <= 570 ? 0 : sm < 600 ? 0.005 * (sm - 570) / 30 : sm < 840 ? 0.005 : 0.002));

(async () => {
  try {
    H.ok(C.AGENT_SLEEVE_DAY_SIZE === true && A.CFG.DAY_SIZE === true && A.CFG.SIZE_CHECKS.join() === "600,630,660" && A.CFG.SIZE_UNTIL === 720 && A.CFG.SIZE_HIST === 20 && A.CFG.SIZE_HIST === FS.CFG.HIST && A.CFG.SIZE_CHECKS.join() === FS.CFG.CHECKS.join(),
      "as deployed: the size reading is on, taken at the test's own three checks against the test's own 20 sessions, shown until noon");

    // =============== what each test hands the agent ===============
    { const k = FD.agentFacts(res20), z = FS.agentTable(res21);
      H.ok(res20.grade === "fail" && k && /^SPY, 2016-01-04 to \d{4}-\d\d-\d\d, 2700 sessions$/.test(k.tested_on) && near(k.whole_days_pct.range + k.whole_days_pct.trend_up + k.whole_days_pct.trend_down, 100, 0.3) && k.morning_readings_tested === 13 && k.that_beat_always_saying_the_most_common_kind === 0
        && /^[a-z ]+ at 1[01]:[03]0: right \d+(\.\d)?% of the time, against \d+(\.\d)?% for always saying range$/.test(k.best_of_them) && k.rest_of_day_from_1030_pct.range > 50 && k.passed === undefined && !/undefined|NaN/.test(JSON.stringify(k)),
        "T20 (a fail): the agent is given how many readings were tried, that none beat always naming the most common kind, the best of them, and the shares of each kind of day", JSON.stringify(k));
      H.ok(res21.grade === "PASS" && z && z.reading === "morning_range" && Object.keys(z.checks).join() === "600,630,660" && z.hist === 20 && near(z.checks[630].right_pct, 67, 3) && near(z.checks[630].constant_guess_right_pct, 50, 3)
        && z.checks[630].big.days + z.checks[630].small.days === z.checks[630].all_days.days && z.checks[630].big.rest_of_day_range_pct.median > z.checks[630].small.rest_of_day_range_pct.median && Object.keys(z.checks[630].big.close_ended_within).join() === "0.25%,0.50%,0.75%,1.00%"
        && Object.keys(z.checks[630].big.never_went_beyond).join() === "0.50%,1.00%" && z.checks[630].big.furthest_from_check_pct.p80 >= z.checks[630].big.furthest_from_check_pct.median && !/undefined|NaN/.test(JSON.stringify(z)),
        "T21 (a pass): for each check at which the morning's range passed, how often it was right and the sizes that followed big mornings, small ones and all days", JSON.stringify(z.checks[630].big));
      const inc20 = FD.t20({ SPY: Object.assign(kindRows(0.45), { days: 1500 }), QQQ: kindRows(0.45) }, { asOf: LAST }), inc21 = FS.t21({ SPY: sizeRows(() => 0.67), QQQ: null }, { asOf: LAST });
      const none21 = FS.t21({ SPY: sizeRows(() => 0.5), QQQ: sizeRows(() => 0.5) }, { asOf: LAST });
      H.ok(FD.agentFacts(inc20) === null && FS.agentTable(inc21) === null && FD.agentFacts(null) === null && FS.agentTable(null) === null && none21.grade === "fail" && FS.agentTable(none21) === null && FS.agentTable(res21, "gap") === null,
        "an incomplete or missing run hands the agent nothing; nor does a size test in which the morning's range did not pass (a reading that did not pass is not shown)"); }

    // =============== where the results come from ===============
    { A._reset(); const w = world(); const kv = {}, reads = []; w.io.kv = async (key) => { reads.push(key); if (kv.down) throw new Error("down"); return kv[key] || null; };
      A._setIO(w.io); delete global.__apexJobs;
      kv["apex:harness:T20"] = { result: JSON.parse(JSON.stringify(res20)) }; kv["apex:harness:T21"] = { result: JSON.parse(JSON.stringify(res21)) };
      const a = await A.dayTestsLoad(), again = await A.dayTestsLoad();
      H.ok(a.kind && a.kind.morning_readings_tested === 13 && a.size && a.size.checks[600] && reads.join() === "apex:harness:T20,apex:harness:T21" && again === a && JSON.stringify(A.kindView()) === JSON.stringify(a.kind),
        "after a restart both results are read from where the harness stored them, once", reads.join());
      // a run finished in this process takes over at once, without a read
      A._reset(); reads.length = 0; global.__apexJobs = { T20: { state: "done", result: res20 }, T21: { state: "done", result: res21 } };
      const b = await A.dayTestsLoad();
      H.ok(b.kind && b.size && reads.length === 0, "a run finished in this process is used directly");
      // 12/27 (later): an incomplete run in this process is passed over for the stored result (the harness keeps a stored graded
      // result when a re-run comes out incomplete); with an incomplete result in the store as well, there is no table
      A._reset(); global.__apexJobs = { T21: { state: "done", result: FS.t21({ SPY: sizeRows(() => 0.67), QQQ: null }, { asOf: LAST }) } };
      const c = await A.dayTestsLoad();
      H.ok(c.kind && c.size && c.size.checks[600] && reads.join() === "apex:harness:T20,apex:harness:T21", "an incomplete run in this process does not hide the stored graded table: both tests are read from the store", reads.join());
      { A._reset(); const keepSz = kv["apex:harness:T21"]; kv["apex:harness:T21"] = { result: FS.t21({ SPY: sizeRows(() => 0.67), QQQ: null }, { asOf: LAST }) };
        const c2 = await A.dayTestsLoad(); kv["apex:harness:T21"] = keepSz;
        H.ok(c2.kind && c2.size === null, "an incomplete result in the store too: no table"); }
      // the store is down: nothing shown, nothing thrown
      A._reset(); delete global.__apexJobs; kv.down = true; reads.length = 0; const d = await A.dayTestsLoad();
      H.ok(d.kind === null && d.size === null && A.kindView() === undefined, "the store cannot be read: nothing is shown and nothing is thrown");
      delete global.__apexJobs; }

    // =============== a morning: big ===============
    let w = world(); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); w.pxFor.SPY = bigMorning;
    await w.run(540, 725);
    { const s = S(w), logs = w.logs.join("\n"), tab = FS.agentTable(res21);
      H.ok((w.intraReqs || []).filter(x => x === "SPY").length === 1 && /size of the day: SPY's median morning range over its last 20 sessions is 0\.20% by 10:00, 0\.30% by 10:30, 0\.40% by 11:00/.test(logs),
        "the 20-session medians are read once, before the plan, and logged", JSON.stringify(w.intraReqs));
      H.ok(packetAt(w, "9:40") && !("rest_of_day_size" in packetAt(w, "9:40").today) && !("rest_of_day_size" in packetAt(w, "9:55").today), "before 10:00 there is no size reading");
      const p10 = packetAt(w, "10:00").today.rest_of_day_size, mr = (723.6 + 0.05 - (720 - 0.05)) / 720 * 100;
      H.ok(p10 && p10.symbol === "SPY" && p10.as_of === "10:00" && p10.morning === "big" && near(p10.morning_range_pct, mr) && p10.its_median_over_the_last_20_sessions_pct === 0.2 && near(p10.price_then, 723.6)
        && JSON.stringify(p10.what_followed_mornings_like_this) === JSON.stringify(tab.checks[600].big) && JSON.stringify(p10.what_followed_small_mornings) === JSON.stringify(tab.checks[600].small) && !("what_followed_big_mornings" in p10)
        && p10.the_reading_was_right_pct === tab.checks[600].right_pct && p10.a_constant_guess_was_right_pct === tab.checks[600].constant_guess_right_pct && /2700 sessions/.test(p10.tested_on) && /percent of SPY's price at 10:00, from then to the close; how far, not which way/.test(p10.read_it_as),
        "10:00: SPY's morning range (0.51%) against its 20-session median (0.20%) is BIG; the packet carries the reading and the sizes that followed big mornings, and small ones, at 10:00", JSON.stringify(p10).slice(0, 400));
      H.ok(packetAt(w, "10:25").today.rest_of_day_size.as_of === "10:00" && packetAt(w, "10:30").today.rest_of_day_size.as_of === "10:30" && packetAt(w, "10:30").today.rest_of_day_size.its_median_over_the_last_20_sessions_pct === 0.3
        && JSON.stringify(packetAt(w, "10:30").today.rest_of_day_size.what_followed_mornings_like_this) === JSON.stringify(tab.checks[630].big) && packetAt(w, "11:00").today.rest_of_day_size.as_of === "11:00" && packetAt(w, "11:55").today.rest_of_day_size.as_of === "11:00"
        && packetAt(w, "12:00") && !("rest_of_day_size" in packetAt(w, "12:00").today),
        "each reading holds until the next check, the 11:00 one until 11:55; from noon it is gone");
      H.ok(Object.keys(s.sizeReads).join() === "600,630,660" && s.sizeReads[600].said === "big" && (logs.match(/size of the day at 1[01]:[03]0: SPY's morning range 0\.5\d% against a 20-session median of 0\.[234]0%: BIG/g) || []).length === 3,
        "the three readings are filed once each and logged", JSON.stringify(s.sizeReads));
      const all = w.modelCalls.filter(x => x.packet && x.packet.today).map(x => x.packet);
      H.ok(all.every(p => p.record && JSON.stringify(p.record.kind_of_day_test) === JSON.stringify(FD.agentFacts(res20))) && w.planCalls[0].packet && true, "every decision's record carries what T20 found");
      const dj = A.eodDay(s, M(w));
      H.ok(dj.spend.fixed_block_versions_today === 1, "the cached part of the packet stayed one version through the morning (the reading is in the live part, T20's facts in the cached part)", String(dj.spend.fixed_block_versions_today)); }
    // the review files what the rest of the day then was
    await w.run(725.5, 965);
    { const s = S(w), dj = A.eodDay(s, M(w)), r = dj.rest_of_day_size, t10 = r.readings["10:00"].the_rest_of_the_day_was, p = 723.6, lo = 720 * 1.002 - 0.05, hi = 723.6 + 0.05;
      H.ok(r.table_shown === true && r.kind_of_day_test_shown === true && Object.keys(r.readings).join() === "10:00,10:30,11:00" && r.readings["10:00"].morning === "big" && near(t10.range_pct, (hi - lo) / p * 100) && near(t10.close_from_check_pct, Math.abs(720 * 1.002 / p - 1) * 100) && near(t10.furthest_pct, (p - lo) / p * 100),
        "the day file: each reading with what the rest of the day then was (its range, the close's distance from the check, the furthest point), so the table can be checked against live days", JSON.stringify(r.readings["10:00"]));
      const dash = A.dashboard(w.state, w.now).day.restOfDaySize;
      H.ok(dash && dash.table.checks.join() === "10:00,10:30,11:00" && near(dash.table.right_pct["10:30"], 67, 3) && dash.kindTest.morning_readings_tested === 13 && dash.medians["10:30"] === 0.3 && dash.readings["11:00"].morning === "big", "the open agent route carries the readings, the medians and what was loaded from the two tests", JSON.stringify(dash.table)); }
    // the route itself asks for the two results once when nothing has been loaded yet (so the tab shows them before the first plan)
    { A._reset(); const w2 = world(); const reads = []; w2.io.kv = async (key) => { reads.push(key); return key === "apex:harness:T20" ? { result: JSON.parse(JSON.stringify(res20)) } : { result: JSON.parse(JSON.stringify(res21)) }; }; delete global.__apexJobs;
      const d0 = A.dashboard(w2.state, w2.now); await H.sleep(20); const d1 = A.dashboard(w2.state, w2.now); A.dashboard(w2.state, w2.now); await H.sleep(20);
      H.ok(d0 && reads.join() === "apex:harness:T20,apex:harness:T21" && A.kindView() && A.kindView().morning_readings_tested === 13 && d1, "the open route triggers one read of the two stored results and no more", reads.join()); }

    // =============== a morning: small ===============
    w = world(); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); await w.run(540, 640);
    { const p = packetAt(w, "10:30").today.rest_of_day_size, tab = FS.agentTable(res21);
      H.ok(p && p.morning === "small" && near(p.morning_range_pct, 0.1 / 720 * 100) && JSON.stringify(p.what_followed_mornings_like_this) === JSON.stringify(tab.checks[630].small) && JSON.stringify(p.what_followed_big_mornings) === JSON.stringify(tab.checks[630].big) && !("what_followed_small_mornings" in p),
        "a flat morning (0.01% against 0.30%) is SMALL, and the packet carries the sizes that followed small mornings first", JSON.stringify(p).slice(0, 200)); }

    // =============== when something is missing ===============
    // no table (T21 never run to completion): the reading alone, and it says so
    w = world(); A._setDayTests(null, null); w.pxFor.SPY = bigMorning; await w.run(540, 610);
    { const p = packetAt(w, "10:00"), z = p.today.rest_of_day_size;
      H.ok(z && z.morning === "big" && /table of what followed such mornings is not available/.test(z.note) && !("what_followed_mornings_like_this" in z) && !("kind_of_day_test" in p.record), "no complete T21 run: the reading is shown without a table and says so; no complete T20 run: nothing in the record"); }
    // no history: no reading, a line in the log, the decisions go on
    w = world({ noHist: true }); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); w.pxFor.SPY = bigMorning; await w.run(540, 610);
    { const logs = w.logs.join("\n");
      H.ok(packetAt(w, "10:00") && !("rest_of_day_size" in packetAt(w, "10:00").today) && /size of the day: not enough 15-minute history for SPY \(0 full sessions, 20 needed\): no reading today/.test(logs) && !S(w).halt && !S(w).sizeReads, "no 15-minute history: no reading, the log says why once, and the decisions go on"); }
    // the history read fails at the plan and works at 10:00: the reading is picked up then
    w = world(); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); w.pxFor.SPY = bigMorning; w.intraDown = true; await w.run(540, 594); w.intraDown = false; await w.run(594.5, 610);
    H.ok(packetAt(w, "10:00") && packetAt(w, "10:00").today.rest_of_day_size && packetAt(w, "10:00").today.rest_of_day_size.morning === "big" && !S(w).halt, "the history read fails before the plan and is tried again before the 10:00 decision");
    // ...and if it never comes, no reading and no harm
    w = world(); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); w.pxFor.SPY = bigMorning; w.intraDown = true; await w.run(540, 610);
    { const n1 = (w.intraReqs || []).length; await w.run(610.5, 640); const n2 = (w.intraReqs || []).length;
      H.ok(packetAt(w, "10:00") && !("rest_of_day_size" in packetAt(w, "10:00").today) && !("rest_of_day_size" in packetAt(w, "10:30").today) && !S(w).halt && n1 > 0 && n2 === n1 && S(w).sizeTries > 4,
        "the history never arrives: no reading, the decisions are made as before, and after four tries (the plan and three decisions) it is not asked for again", JSON.stringify([n1, n2, S(w).sizeTries])); }
    // the bar that ends at the check is missing: no reading is made up
    { A._setSizeBase({ day: DAY, med: { 600: 0.002, 630: 0.003, 660: 0.004 }, n: 20 });
      const bar = (m, o, c) => ({ m, o, h: Math.max(o, c), l: Math.min(o, c), c }), full = { date: DAY, open: 720, bars: [575, 580, 585, 590, 595, 600].map((m, i) => bar(m, 720 + i * 0.5, 720.5 + i * 0.5)) };
      const ok = A.sizeNow(full, 602), noBar = A.sizeNow({ date: DAY, open: 720, bars: full.bars.slice(0, 5) }, 602), late = A.sizeNow({ date: DAY, open: 720, bars: full.bars.slice(2) }, 602), other = A.sizeNow(Object.assign({}, full, { date: "2026-12-10" }), 602);
      H.ok(ok && ok.T === 600 && ok.said === "big" && near(ok.mr, 3 / 720, 1e-9) && ok.p === 723 && noBar === null && late === null && other === null && A.sizeNow(full, 599) === null && A.sizeNow(full, 720) === null && A.sizeNow(null, 602) === null,
        "sizeNow: the range is high minus low from the first bar to the check, over the open; no reading without the bar that ends at the check, without the day's first bar, on another day's medians, before 10:00 or from noon");
      const eq = A.sizeNow({ date: DAY, open: 1000, bars: [bar(575, 1000, 1001), bar(580, 1001, 1002), bar(585, 1002, 1002), bar(590, 1002, 1002), bar(595, 1002, 1002), bar(600, 1002, 1002)] }, 600);
      H.ok(eq && near(eq.mr, 0.002, 1e-12) && eq.said === "small", "a morning range equal to its median is SMALL, as in the test (above the median is big)"); }
    // switched off: nothing is read, shown or filed
    { const on = A.CFG.DAY_SIZE; A.CFG.DAY_SIZE = false;
      w = world(); A._setDayTests(FD.agentFacts(res20), FS.agentTable(res21)); w.pxFor.SPY = bigMorning; await w.run(540, 610); const dayFile = A.eodDay(S(w), M(w)); A.CFG.DAY_SIZE = on;
      const p = packetAt(w, "10:00");
      H.ok(p && !("rest_of_day_size" in p.today) && !("kind_of_day_test" in p.record) && !(w.intraReqs || []).some(x => !x.includes(",")) && !S(w).sizeReads && dayFile.rest_of_day_size === undefined, "AGENT_SLEEVE_DAY_SIZE off: no history read, no reading, nothing in the record or the day file"); }

    // =============== the prompt ===============
    { const d = A.SYSTEM.decide;
      H.ok(/THE SIZE OF THE REST OF THE DAY\. What the morning does tell is how FAR the rest of the day is likely to go, never which way\./.test(d) && /`today\.rest_of_day_size` says whether SPY's range so far this morning is big or small against the median of its last 20 sessions/.test(d)
        && /The reading passed a test whose pass line was written beforehand/.test(d) && /`the_reading_was_right_pct` against `a_constant_guess_was_right_pct`/.test(d) && /It is a measure, not a reason to trade; after noon, or when the field is absent, nothing is known about the size\./.test(d)
        && /`record\.kind_of_day_test`, when it is there, is a ten-year test of that/.test(d) && /THE KIND OF DAY\. Nothing you are shown tells you whether today will trend or stay in a range/.test(d) && !/\d\d\.\d%/.test(d.slice(d.indexOf("THE KIND OF DAY"), d.indexOf("THE SIZE OF THE REST OF THE DAY") + 1200)),
        "the decision prompt: what the size reading is, that it says how far and never which way, where distance matters, and that it is a measure and not a reason to trade; T20's result is pointed to; no test figure is typed into the prompt (the fields carry them)"); }
    void at; void FB;
  } catch (e) { H.ok(false, "no exception", e && e.stack); }
  H.done();
})();
