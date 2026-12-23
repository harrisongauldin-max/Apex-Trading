// 12/23 (Harrison: "yes" to hiding them). The three opening readings (L48) were meant as a measurement. They were also shown to
// every decision, with a paragraph saying none is proven; on 12/23 the agent sold a SPY condor at 10:35 because "all three
// opening reads say range" and lost $79 on a day that trended. From this build the readings are recorded and scored exactly as
// before and a decision is shown neither them nor their count. The plan and the review still see the count (the plan to know
// how its own 9:20 calls have done, the review to judge the readings), and so do the tab and the day file.
// tests/agentread.test.js covers the readings themselves, with the switch set to shown.
"use strict";
const H = require("./helpers"); H.quiet();
const C = require(H.R("constants.js"));
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0 } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const world = (o) => { const L = { SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0(Object.assign({ script: () => Object.assign({}, hold) }, o, { pxFor })); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const packetAt = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet : null; };
const plan = () => () => ({ day_type: "unclear", playbook: "above 722 trend up, below 718 trend down, between them the range", notebook: "", opening_orders: [], premarket_orders: [], trend_up_above: 722, trend_down_below: 718 });

(async () => {
  try {
    H.ok(C.AGENT_SLEEVE_DAY_READ === true && C.AGENT_SLEEVE_DAY_READ_SHOWN === false && A.CFG.DAY_READ === true && A.CFG.READ_SHOWN === false, "as deployed: the readings are recorded (DAY_READ on) and not shown to a decision (DAY_READ_SHOWN off)");

    // =============== a morning: recorded as before, shown to no decision ===============
    const w = world({ planScript: plan() });
    w.pxFor.SPY = (sm) => (sm < 606 ? 720 : sm < 636 ? 722.6 : 717.5);
    w.state._qmom = { day: DAY, checks: [] };
    await w.run(540, 581);
    w.state._qmom.checks.push({ m: 600, c: 660.2, vwap: 659, UB: 661, LB: 655, pos: 0, act: "" });
    await w.run(581.5, 606);
    w.state._qmom.checks.push({ m: 630, c: 662, vwap: 660, UB: 661.2, LB: 654.8, pos: 0, act: "long" });
    await w.run(606.5, 636); await w.run(636.5, 666);
    { const s = S(w), all = w.modelCalls.filter(x => x.packet && x.packet.today).map(x => x.packet), p = w.planCalls[0];
      H.ok(JSON.stringify(s.reads[605]) === JSON.stringify({ qqq_noise_band: "range", vs_open_and_vwap: "range", your_levels: "range" }) && JSON.stringify(s.reads[635]) === JSON.stringify({ qqq_noise_band: "trend_up", vs_open_and_vwap: "trend_up", your_levels: "trend_up" }) && s.reads[665].your_levels === "trend_down",
        "the three readings are filed at 10:05, 10:35 and 11:05 exactly as before", JSON.stringify(s.reads));
      H.ok(all.length >= 15 && all.every(pk => !("opening_read" in pk.today) && !("opening_read_record" in pk.today) && !/opening_read|qqq_noise_band|vs_open_and_vwap/.test(JSON.stringify(pk))),
        "no decision packet carries a reading, the readings filed so far, or their count: not at 9:40, not at 10:05, 10:35 or 11:05", String(all.length));
      H.ok(packetAt(w, "10:35").today.your_deciding_levels.trend_up_above === 722 && packetAt(w, "10:35").today.your_deciding_levels.trend_down_below === 718 && packetAt(w, "10:35").today.playbook.includes("above 722"),
        "a decision still has its plan: the playbook and the two prices at which it changes hands");
      H.ok(p.packet.opening_read_record && p.packet.opening_read_record.days >= 6 && p.packet.opening_read_record.your_920_call.made >= 4 && p.body.tools[0].input_schema.properties.trend_up_above,
        "the plan is still shown the count (how its own 9:20 calls have done) and still gives its two levels", JSON.stringify(p.packet.opening_read_record.your_920_call)); }
    // the review, the day file and the tab are unchanged
    { const s = S(w), mem = M(w), row = A.scoreReads(mem, s, { open_to_close_pct: -1.1, share_of_range_kept_open_to_close: 0.8 });
      const dj = A.eodDay(Object.assign(s, { went: { SPY: { open_to_close_pct: -1.1, share_of_range_kept_open_to_close: 0.8 } } }), mem), dash = A.dashboard(w.state, w.now).day;
      H.ok(row.was === "trend_down" && A.readRecord(mem).readings.qqq_noise_band["10:35"].of >= 7 && Object.keys(dj.opening_read.readings).join() === "10:05,10:35,11:05" && dj.opening_read.day_was === "trend_down" && dj.opening_read.record.days >= 7
        && dash.openingRead && Object.keys(dash.openingRead.taken).join() === "10:05,10:35,11:05" && dash.openingRead.record.days >= 7 && dash.openingRead.levels.up === 722,
        "the nightly scoring, the day file and the Agent tab carry the readings and their count as before", JSON.stringify(dj.opening_read.readings)); }

    // =============== what it is told instead ===============
    { const d = A.SYSTEM.decide, p = A.SYSTEM.plan, r = A.SYSTEM.review;
      H.ok(/THE KIND OF DAY\. Nothing you are shown tells you whether today will trend or stay in a range, and nothing has been found that does/.test(d) && /Those readings are recorded and are not shown to you until one has earned it/.test(d) && /So treat the kind of day as\s+not known/.test(d)
        && /A trade that pays only if the day\s+stays in a range, or only if it trends, needs a reason of its own, named in `reason`; your reading of the day type is not one\./.test(d) && !/THE OPENING READ\./.test(d) && !/today\.opening_read/.test(d) && !/opening_read_record/.test(d),
        "the decision prompt: the kind of day is not known; the readings are recorded and not shown; a trade that needs the day to be of one kind needs a reason of its own. Nothing points at fields that are no longer sent");
      H.ok(/do NOT guess the kind of day at this hour/.test(p) && /`opening_read_record\.your_920_call` is how your calls at this hour/.test(p) && /None is proven, and the 5-minute decisions are not shown them: do not write a playbook that waits for one/.test(p) && !/every decision is shown `today\.opening_read`/.test(p),
        "the plan prompt: still no guess at 9:20; it is told the decisions are not shown the readings, so the playbook must not wait for one");
      H.ok(/`opening_read` is what three readings said at 10:05, 10:35 and 11:05 and what the day became/.test(r), "the review prompt is as it was: it judges the readings every night"); }

    // =============== the cached block: one version through a morning (nothing in it moves when a reading is filed) ===============
    { const dj = A.eodDay(S(w), M(w));
      H.ok(dj.spend.fixed_block_versions_today === 1 && !(dj.spend.fixed_block_changes || []).length, "the cached part of the packet stayed one version through the morning", JSON.stringify([dj.spend.fixed_block_versions_today, dj.spend.fixed_block_changes])); }
  } catch (e) { H.ok(false, "no exception", e && e.stack); }
  H.done();
})();
