// 12/21 (Harrison: "Let's talk about exits and opening call first" ... "yes"). The plan called "range" on four of the five days of
// 12/14-12/18 and all four were trend days. It no longer guesses the kind of day at 9:20: it names the SPY levels that would decide it.
// Three readings are recorded at 10:05, 10:35 and 11:05 and scored each night against what the day became: the QQQ momentum sleeve's
// noise band, SPY against its open and VWAP, and SPY against the plan's own levels. Measurements: nothing is gated on them.
// (The noise band was first proposed as THE call; against all five days it was right at 10:00 on two.)
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const C = require(H.R("constants.js"));
C.AGENT_SLEEVE_DAY_READ_SHOWN = true;   // 12/23: this file tests the readings as SHOWN to a decision (12/22-12/23). They are hidden since; tests/agentdaytype.test.js covers that.
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, sysOf } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const world = (o) => { const L = Object.assign({ SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, (o && o.L) || {}), pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0(Object.assign({ script: () => Object.assign({}, hold) }, o, { pxFor })); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const packetAt = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet : null; };
const plan = (o) => () => Object.assign({ day_type: "unclear", playbook: "above 722 trend up, below 718 trend down, between them the range", notebook: "", opening_orders: [], premarket_orders: [], trend_up_above: 722, trend_down_below: 718 }, o || {});

(async () => {
  try {
    // =============== the definition and the first five days ===============
    H.ok(C.AGENT_SLEEVE_DAY_READ === true && A.CFG.DAY_READ === true && A.CFG.READ_TIMES.join() === "605,635,665" && A.CFG.READ_TREND_KEPT === 0.6 && A.CFG.READ_MIN_DAYS === 20, "setting: the opening read is on; readings at 10:05, 10:35 and 11:05; a trend day keeps 60% of its range");
    { const w = (pct, kept) => A.dayWas({ open_to_close_pct: pct, share_of_range_kept_open_to_close: kept });
      H.ok(w(-1.429, 0.71) === "trend_down" && w(-1.798, 0.94) === "trend_down" && w(0.608, 0.39) === "range" && w(2.012, 0.99) === "trend_up" && w(1.444, 0.75) === "trend_up" && w(0.9, 0.6) === "trend_up" && w(-0.9, 0.59) === "range" && A.dayWas(null) === null && A.dayWas({ open_to_close_pct: 1 }) === null,
        "what a day was: 12/14 and 12/15 trend down, 12/16 range, 12/17 and 12/18 trend up, from each day file's own figures; no figures, no label"); }
    { const r = A.readRecord({}), b = r.readings.qqq_noise_band;
      H.ok(r.days === 6 && r.days_were.trend_up === 2 && r.days_were.trend_down === 2 && r.days_were.range === 2 && r.your_920_call.made === 5 && r.your_920_call.right === 1
        && b["10:05"].right === 3 && b["10:05"].of === 6 && b["10:05"].said_trend_and_was_the_other_way === 1 && b["10:35"].right === 3 && b["10:35"].of === 6 && b["11:05"].right === 3 && b["11:05"].of === 5 && !r.readings.vs_open_and_vwap && !r.readings.your_levels && /None of these is proven/.test(r.read_it_as),
        "the record starts from the six days in the logs (12/14-12/21; 12/21 was left out until 12/23): the 9:20 call made five times and right once (12/21, a range); the QQQ band right on 3 of 6 at 10:00, once the wrong way (12/14)", JSON.stringify(r)); }

    // =============== one reading, by hand ===============
    { const d = { open: 720, bars: [{ m: 575, c: 720.5, vwap: 720.2 }, { m: 605, c: 721, vwap: 720.4 }, { m: 610, c: 719, vwap: 720.3 }] }, q = { day: DAY, checks: [{ m: 600, c: 660, UB: 659, LB: 650 }, { m: 630, c: 655, UB: 659, LB: 650 }, { m: 660, c: 649, UB: 659, LB: 650 }] };
      const rd = (m, px, o) => A.readNow(Object.assign({ day: DAY, upLvl: 722, dnLvl: 718 }, o || {}), { _qmom: q }, d, px, m);
      H.ok(JSON.stringify(rd(605, 721)) === JSON.stringify({ qqq_noise_band: "trend_up", vs_open_and_vwap: "trend_up", your_levels: "range" }) && rd(635, 722.5).qqq_noise_band === "range" && rd(635, 722.5).your_levels === "trend_up" && rd(665, 717).qqq_noise_band === "trend_down" && rd(665, 717).vs_open_and_vwap === "trend_down" && rd(665, 717).your_levels === "trend_down"
        && rd(610, 720.35).vs_open_and_vwap === "trend_up" && rd(610, 720.1).vs_open_and_vwap === "range" && rd(599, 721).qqq_noise_band === undefined && rd(605, 721, { upLvl: null, dnLvl: null }).your_levels === undefined && A.readNow({ day: DAY }, { _qmom: { day: "2026-12-10", checks: q.checks } }, d, 721, 605).qqq_noise_band === undefined
        && JSON.stringify(A.readNow({ day: DAY }, {}, null, 0, 605)) === "{}",
        "the three readings: the sleeve's latest check against its band, the price against its open and VWAP (both, or it is a range), and against the plan's levels; a reading that cannot be made is left out (no check yet, another day's sleeve, no levels)", JSON.stringify([rd(605, 721), rd(635, 722.5), rd(665, 717)])); }

    // =============== a morning ===============
    let w = world({ planScript: plan() });
    w.pxFor.SPY = (sm) => (sm < 606 ? 720 : sm < 636 ? 722.6 : 717.5);   // flat to 10:06, over the upper level to 10:36, then under the lower one
    w.state._qmom = { day: DAY, checks: [] };
    await w.run(540, 581);
    { const s = S(w), p = w.planCalls[0], pk = packetAt(w, "9:40");
      H.ok(s.dayType === "unclear" && s.upLvl === 722 && s.dnLvl === 718 && p.packet.opening_read_record.days === 6 && p.body.tools[0].input_schema.properties.trend_up_above && p.body.tools[0].input_schema.properties.trend_down_below
        && pk.today.your_deciding_levels.trend_up_above === 722 && pk.today.your_deciding_levels.trend_down_below === 718 && pk.today.opening_read.now.vs_open_and_vwap === "range" && pk.today.opening_read.now.your_levels === "range" && pk.today.opening_read.now.qqq_noise_band === undefined && pk.today.opening_read.taken_today === undefined && pk.today.opening_read.record === undefined && pk.today.opening_read_record.days === 6 && pk.today.opening_read_record.your_920_call.right === 1 && !s.reads[605],
        "the plan is shown the record, does not name the day, and gives its two levels; before 10:05 a decision sees the reading now and nothing filed", JSON.stringify([s.dayType, s.upLvl, s.dnLvl, pk.today.opening_read])); }
    w.state._qmom.checks.push({ m: 600, c: 660.2, vwap: 659, UB: 661, LB: 655, pos: 0, act: "" });
    await w.run(581.5, 606);
    { const s = S(w), pk = packetAt(w, "10:05");
      H.ok(JSON.stringify(s.reads[605]) === JSON.stringify({ qqq_noise_band: "range", vs_open_and_vwap: "range", your_levels: "range" }) && JSON.stringify(pk.today.opening_read.taken_today) === JSON.stringify({ "10:05": s.reads[605] }) && !s.reads[635],
        "at 10:05 the three readings are filed: all say range on a flat morning", JSON.stringify(s.reads)); }
    w.state._qmom.checks.push({ m: 630, c: 662, vwap: 660, UB: 661.2, LB: 654.8, pos: 0, act: "long" });
    await w.run(606.5, 636);
    await w.run(636.5, 666);
    { const s = S(w), pk = packetAt(w, "11:05");
      H.ok(JSON.stringify(s.reads[635]) === JSON.stringify({ qqq_noise_band: "trend_up", vs_open_and_vwap: "trend_up", your_levels: "trend_up" }) && s.reads[665].qqq_noise_band === "trend_up" && s.reads[665].vs_open_and_vwap === "trend_down" && s.reads[665].your_levels === "trend_down"
        && JSON.stringify(s.reads[605]) === JSON.stringify({ qqq_noise_band: "range", vs_open_and_vwap: "range", your_levels: "range" }) && Object.keys(pk.today.opening_read.taken_today).join() === "10:05,10:35,11:05" && pk.today.opening_read.now.your_levels === "trend_down" && s.trades.length === 0 && !Object.keys(s.book).length,
        "at 10:35 price is over its level and the band is broken: all three say trend up; at 11:05 the price is under the lower level while the sleeve's last check still says up. Each time is filed once and kept; nothing is traded because of them", JSON.stringify(s.reads)); }
    // the day ends: the readings and the call are filed with what the day was
    { const s = S(w), mem = M(w), row = A.scoreReads(mem, s, { open_to_close_pct: -1.1, share_of_range_kept_open_to_close: 0.8 }), r = A.readRecord(mem);
      H.ok(row.was === "trend_down" && row.call === "unclear" && mem.dayReads.length === 1 && r.days === 7 && r.your_920_call.made === 5 && r.readings.qqq_noise_band["10:35"].of === 7 && r.readings.qqq_noise_band["10:35"].right === 3 && r.readings.qqq_noise_band["10:35"].said_trend_and_was_the_other_way === 2
        && r.readings.your_levels["11:05"].right === 1 && r.readings.your_levels["11:05"].of === 1 && r.readings.your_levels["10:35"].right === 0 && r.readings.vs_open_and_vwap["10:05"].of === 1 && r.readings.vs_open_and_vwap["10:05"].right === 0,
        "the review files the day: a trend down. The band's 10:35 'up' was the wrong way; its own lower level, crossed by 11:05, was right; an 'unclear' at 9:20 is not counted as a call", JSON.stringify(r.readings));
      const again = A.scoreReads(mem, Object.assign({}, s, { dayType: "trend_down" }), { open_to_close_pct: -1.1, share_of_range_kept_open_to_close: 0.8 });
      H.ok(mem.dayReads.length === 1 && again.call === "trend_down" && A.readRecord(mem).your_920_call.made === 6 && A.readRecord(mem).your_920_call.right === 2 && A.scoreReads(mem, s, null) === null && mem.dayReads.length === 1,
        "a day is filed once (a second review replaces it); a 9:20 call that was made is counted and scored; a day with no outcome is not filed");
      const dj = A.eodDay(Object.assign(s, { went: { SPY: { open_to_close_pct: -1.1, share_of_range_kept_open_to_close: 0.8 } } }), mem);
      H.ok(dj.plan.trend_up_above === 722 && dj.plan.trend_down_below === 718 && dj.plan.day_type_called === "unclear" && dj.opening_read.day_was === "trend_down" && Object.keys(dj.opening_read.readings).join() === "10:05,10:35,11:05" && dj.opening_read.record.days === 7,
        "the day file carries the plan's levels, the readings, what the day was and the record", JSON.stringify(dj.opening_read).slice(0, 300)); }

    // =============== edges ===============
    A._reset();
    w = world({ planScript: plan({ trend_up_above: 718, trend_down_below: 722 }) }); await w.run(540, 576);
    H.ok(S(w).upLvl === null && S(w).dnLvl === null && packetAt(w, "9:35").today.your_deciding_levels === undefined && packetAt(w, "9:35").today.opening_read.now.your_levels === undefined, "levels given the wrong way round are dropped, and that reading is not made", JSON.stringify([S(w).upLvl, S(w).dnLvl]));
    A._reset();
    w = world({ planScript: plan({ trend_up_above: 722, trend_down_below: 0 }) }); await w.run(540, 576);
    H.ok(S(w).upLvl === 722 && S(w).dnLvl === null && packetAt(w, "9:35").today.your_deciding_levels.trend_down_below === null, "one level alone is kept");
    { const s = { day: DAY, upLvl: 722, dnLvl: 718 }, d = { open: 720, bars: [{ m: 575, c: 720, vwap: 720 }, { m: 630, c: 723, vwap: 720.5 }] };
      A.captureReads(s, {}, d, 723, 630);
      H.ok(s.readNow.m === 630 && s.readNow.r.your_levels === "trend_up" && !s.reads[605] && !s.reads[635], "a first decision 25 minutes after 10:05 does not fill the 10:05 reading with a later price");
      A.captureReads(s, {}, d, 723, 640); A.captureReads(s, {}, d, 717, 650);
      H.ok(s.reads[635].your_levels === "trend_up" && s.readNow.r.your_levels === "trend_down", "each time takes the first reading at or after it and keeps it"); }
    A.CFG.DAY_READ = false;
    { const s = { day: DAY }; A.captureReads(s, {}, { open: 720, bars: [{ m: 605, c: 721, vwap: 720 }] }, 721, 605);
      H.ok(!s.readNow && !s.reads && A.readRecord({}) === null && A.scoreReads({}, s, { open_to_close_pct: 1, share_of_range_kept_open_to_close: 0.9 }) === null && A.readView(s) === undefined, "switched off: nothing is read, filed or shown"); }
    A.CFG.DAY_READ = true;

    // =============== what the models and the tab are told ===============
    { const html = fs.readFileSync(H.R("public/index.html"), "utf8");
      H.ok(/`day_type`: do NOT guess the kind of day at this hour\. Answer `unclear` unless you can name what decides it/.test(A.SYSTEM.plan) && /Give instead `trend_up_above` and `trend_down_below`/.test(A.SYSTEM.plan) && /None of them is proven: do not plan the day around one/.test(A.SYSTEM.plan) && !/your call on what kind of day this is/.test(A.SYSTEM.plan),
        "the plan is told not to guess the day, to give its two levels and a playbook for all three cases, and that no reading is proven");
      H.ok(/THE OPENING READ\. `today\.opening_read` holds three readings/.test(A.SYSTEM.decide) && /measurements for you to weigh, not a call made for you: none is proven\./.test(A.SYSTEM.decide.replace(/\n/g, " ")) && /`today\.opening_read_record` is how often each has been right so far/.test(A.SYSTEM.decide) && /`opening_read` is what three readings said at 10:05, 10:35 and 11:05/.test(A.SYSTEM.review) && /treat none as a rule before 20 days/.test(A.SYSTEM.review),
        "a decision is told what the three readings are and that they are not a call made for it; the review is told to judge them and to wait for 20 days");
      H.ok(/It would call a trend day up above/.test(html) && /Opening read now —/.test(html) && /Counts, not rules\./.test(html), "the Agent tab shows the plan's levels, the readings and their count"); }
  } catch (e) { H.ok(false, "agentread.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
