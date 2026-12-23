// 12/19 (Harrison: "What if we used the same logic that the apex algorithm uses" ... "Build that and then deploy").
// The option book's trail-floor ladder (exitEngine, Schedule A) moves the stop of the agent's share positions, in units of the
// distance D from the entry to the stop the agent set: best point 0.4 D -> the stop is at the entry; 0.8 D -> it locks 0.4 D;
// from 1.0 D on it follows 0.2 D behind the best point in steps of 0.2 D. The 25-minute no-arm cut is not taken over. The target
// and the time limit the agent states are recorded and replayed every night, not armed.
// Same fake world as the other agent tests (tests/agentworld.js), on the build as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const C = require(H.R("constants.js"));
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, sysOf, at } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const ex = (symbol, o) => Object.assign({ symbol, stop_price: 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0 }, o || {});
const world = (o) => { const L = Object.assign({ SPY: 720, DIA: 468, TLT: 86.4, IWM: 216, GLD: 288, QQQM: 266.4 }, (o && o.L) || {}), pxFor = {}; for (const k of Object.keys(L)) pxFor[k] = () => L[k];
  const w = world0(Object.assign({}, o, { pxFor })); w.L = L; w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 0.011 : tol);
const packetAt = (w, t) => { const c = w.modelCalls.find(x => x.packet && x.packet.time_et === t); return c ? c.packet : null; };
const longSpy = (o) => ({ "9:40": { orders: [order("SPY", "long", 716.4, Object.assign({ target_price: 727.2, time_stop_min: 30 }, o || {}))], reason: "long" } });
const to = async (w, sym, px, from, upto) => { w.L[sym] = px; await w.run(from, upto); };

(async () => {
  try {
    // =============== the rule ===============
    H.ok(C.AGENT_SLEEVE_LADDER === true && A.CFG.LADDER === true && A.CFG.LAD_ARM === 0.4 && A.CFG.LAD_MID === 0.8 && A.CFG.LAD_MID_FLOOR === 0.4 && A.CFG.LAD_TIGHT === 1 && A.CFG.LAD_STEP === 0.2, "setting: the ladder is on (AGENT_SLEEVE_LADDER); its rungs are the option book's, in units of the stop distance");
    { const f = A.ladFloor, got = [0, 0.39, 0.4, 0.79, 0.8, 0.99, 1, 1.19, 1.2, 1.39, 1.4, 2.05, 3].map(f), want = [null, null, 0, 0, 0.4, 0.4, 0.8, 0.8, 1, 1, 1.2, 1.8, 2.8];
      // the option book: peak 5% -> breakeven, 10% -> +5%, 12.5% -> +10%, 15% -> +12.5%, 17.5% -> +15% (exitEngine Schedule A), over its 12.5% stop
      const sched = [[0.05, 0], [0.10, 0.05], [0.125, 0.10], [0.15, 0.125], [0.175, 0.15], [0.20, 0.175], [0.40, 0.375]].every(([pk, fl]) => near(f(pk / 0.125), fl / 0.125, 1e-9));
      H.ok(JSON.stringify(got) === JSON.stringify(want) && sched && [null, 0, 0.4, 0.8, 1, 1.2].map(A.ladNext).join() === "0.4,0.8,1,1.2,1.4,1.6", "the rungs: nothing below 0.4 D; the entry at 0.4; 0.4 locked at 0.8; then 0.2 behind in steps of 0.2 — the option book's schedule exactly, with its 12.5% stop as one D", JSON.stringify(got)); }

    // =============== a long, rung by rung ===============
    let w = world({ script: byTime(longSpy()) });
    await w.run(540, 581);
    { const p = S(w).book.SPY;
      H.ok(p && p.qty === 22 && p.entryRef === 720 && p.stop === 716.4 && p.stop0 === 716.4 && p.r0 === 50 && p.tgtSaid === 727.2 && p.untilSaid === 610 && p.target === undefined && p.until === undefined && p.lad === undefined,
        "at entry the stop is armed and its distance (50 bp) is the ladder's unit; the stated target and time limit are recorded, not armed", JSON.stringify(p)); }
    await to(w, "SPY", 721.08, 581.5, 612);
    { const s = S(w), p = s.book.SPY, pk = packetAt(w, "10:10"), lv = pk.positions[0].attached_exits;
      H.ok(p && p.stop === 716.4 && p.lad === undefined && !s.trades.length && lv.stop === 716.4 && lv.target === null && lv.minutes_left === null && lv.ladder.locked === "nothing yet: the stop is where you set it" && lv.ladder.stop_distance_bp === 50 && lv.ladder.next_step_at_price === 721.44 && lv.ladder.then_the_stop_is === 720
        && lv.ladder.stated_not_armed.target === 727.2 && lv.ladder.stated_not_armed.time_limit === "10:10",
        "up 0.3 D: nothing moves; and at its stated time limit (10:10) it is NOT closed — the model is shown the next step and what it stated", JSON.stringify(lv)); }
    await to(w, "SPY", 721.45, 612.5, 613);
    { const s = S(w), p = s.book.SPY;
      H.ok(p.stop === 720 && p.lad === 0 && p.ladStop === 720 && p.stopMoves === undefined && s.log.some(l => /^10:1\d ladder: SPY has been up 20\.14 bp, 0\.4 of its stop distance → the stop locks its entry \(720\)$/.test(l)),
        "up 0.4 D: the stop moves to the entry, and the day's lines say so (not counted as a stop the model moved)", JSON.stringify([p.stop, p.lad, s.log.slice(-1)])); }
    await to(w, "SPY", 722.9, 613.5, 614);
    H.ok(S(w).book.SPY.stop === 721.44 && S(w).book.SPY.lad === 0.4, "up 0.8 D: 0.4 D is locked", JSON.stringify(S(w).book.SPY.stop));
    await to(w, "SPY", 723.65, 614.5, 615);
    H.ok(S(w).book.SPY.stop === 722.88 && S(w).book.SPY.lad === 0.8, "up 1.0 D: 0.8 D is locked (the option book's +10% at a +12.5% peak)", JSON.stringify(S(w).book.SPY.stop));
    await to(w, "SPY", 724.7, 615.5, 616.5);
    { const p = S(w).book.SPY, lv = packetAt(w, "10:15").positions[0].attached_exits.ladder;
      H.ok(p.stop === 723.6 && p.lad === 1 && lv.locked === "+1 of its stop distance" && lv.next_step_at_price === 725.04 && lv.then_the_stop_is === 724.32, "up 1.3 D: the stop is one step of 0.2 D behind the last full step (1.0 D locked); the next step is at 1.4 D", JSON.stringify([p.stop, lv])); }
    await to(w, "SPY", 724.0, 617, 618);
    H.ok(S(w).book.SPY && S(w).book.SPY.stop === 723.6, "a pullback that stays above the stop changes nothing: the ladder never loosens");
    await to(w, "SPY", 723.5, 618.5, 619.5);
    { const s = S(w), t = s.trades[0], row = s.decs.find(r => r.who === "ladder stop"), f = A.eodFiles(s, M(w)).find(x => /agentsleeve/.test(x.filename)), hdr = f.text.split("\n")[0].split(","), line = f.text.split("\n")[1].split(",");
      H.ok(!s.book.SPY && s.trades.length === 1 && t.reason === "ladder stop" && t.exitRef === 723.5 && near(t.refBp, 48.61, 0.02) && t.r0 === 50 && t.lad === 1 && t.tgtSaid === 727.2 && t.untilSaid === 610 && t.stopAt === 723.6 && t.stop0 === 716.4 && row && /SPY traded 723\.50 \(stop 723\.6\)/.test(row.why) && s.exitsFired === 1,
        "it falls through the stop: closed by the ladder with +48.6 bp of a +65 bp best point; the trade keeps its stop distance, its rung and what it stated", JSON.stringify([t, row && row.why]));
      H.ok(line[hdr.indexOf("howItEnded")] === "ladder" && hdr.indexOf("replayLadderBp") === hdr.indexOf("replayHeldToEndBp") + 1 && hdr.indexOf("replayOwnStopTrailBp") === hdr.indexOf("replayHeldToEndBp") + 2 && hdr.indexOf("replayStatedExitsBp") === hdr.indexOf("replayHeldToEndBp") + 3 && line[hdr.indexOf("stopAtEntry")] === "716.4",
        "the trades file names the exit 'ladder' and has the three new replay columns after the held-to-end one", hdr.join(",").slice(0, 60)); }

    // 12/22: the same closed trade, taken the way the record takes it (pieces -> position -> record row). On 12/21 the position row dropped the
    // ladder's fields, so no filed row was marked and `ladder_live` read 0 after seven positions; the earlier checks built their rows by hand.
    { const s = S(w); s.trades[0].rx = { a20: 1, o20: 2, a40: 3, o40: 4, a80: 5, o80: 6, hold: 7, lad: 48, own: 30, old: 20 };
      const pt = A.posTrades(s)[0], rec = A.recOf(s, pt), er = A.exitReplay([rec]), xr = A.exitRecord([rec, rec, rec, rec, rec]);
      H.ok(pt.r0 === 50 && pt.lad === 1 && pt.tgtSaid === 727.2 && pt.untilSaid === 610 && rec.ld === 1 && rec.lr === 1 && rec.sd === -50 && rec.td === 100 && rec.tl === 30 && rec.why === "ladder" && rec.rx.length === 10 && rec.rx[9] === 20,
        "the position and its record row carry the ladder: marked as closed under it, the rung reached, and the target (+100 bp) and time limit (30 min) it stated", JSON.stringify(rec));
      H.ok(er.ladder_live.positions_closed_under_the_ladder === 1 && near(er.ladder_live.with_the_ladder_mean_bp, 48.61, 0.02) && er.ladder_live.its_stated_exits_replayed_mean_bp === 20 && xr.ended_by_the_ladder === 5 && xr.targets_set === 0 && xr.stops_set === 5,
        "so the 30-position comparison counts it, and its stated target is not counted as a target that was armed", JSON.stringify([er.ladder_live, xr.targets_set]));
      const mem = { trades: [{ day: "2026-12-21", sd: -33, rx: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3] }, { day: "2026-12-21", rx: [0, 0, 0, 0, 0, 0, 0] }, { day: "2026-12-18", sd: -50, rx: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3] }, { day: "2026-12-22", sd: -40, rx: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3] }] }, lg = [];
      await A.ladderPrep(mem, (k, l) => lg.push(l)); await A.ladderPrep(mem, (k, l) => lg.push(l));
      H.ok(mem.trades[0].ld === 1 && mem.trades[1].ld === undefined && mem.trades[2].ld === undefined && mem.trades[3].ld === undefined && lg.filter(l => /1 position\(s\) of 12\/21 marked as closed under the ladder/.test(l)).length === 1,
        "the rows of 12/21 that were filed without the mark get it once (only those with a stop of their own); no other day is touched", JSON.stringify([mem.trades.map(t => t.ld), lg])); }

    // =============== a short; a trade that never gets going; the model's own changes ===============
    A._reset();
    w = world({ script: byTime({ "9:40": { orders: [order("GLD", "short", 289.44, { target_price: 285 })], reason: "short" } }) });
    await w.run(540, 581);
    { const p = S(w).book.GLD; H.ok(p && p.dir === -1 && p.r0 === 50 && p.stop === 289.44, "a short carries the same unit", JSON.stringify(p)); }
    await to(w, "GLD", 287.4, 581.5, 582); await to(w, "GLD", 288.05, 582.5, 583.5);
    { const s = S(w), t = s.trades[0];
      H.ok(!s.book.GLD && t && t.reason === "ladder stop" && t.lad === 0 && t.stopAt === 288 && near(t.refBp, -1.74, 0.02), "a short that went 0.4 D its way and came back is closed at its entry, not at its stop 50 bp away", JSON.stringify(t)); }
    A._reset();
    w = world({ script: byTime(longSpy()) });
    await w.run(540, 581); await to(w, "SPY", 721.3, 581.5, 582); await to(w, "SPY", 716.3, 582.5, 583.5);
    { const s = S(w), t = s.trades[0];
      H.ok(t && t.reason === "attached stop" && t.lad === undefined && t.r0 === 50 && t.stopAt === 716.4 && A.posTrades(s).length === 1, "a trade that never reached 0.4 D is closed by the stop the agent set, and is named so", JSON.stringify(t && [t.reason, t.lad, t.stopAt])); }
    A._reset();
    w = world({ script: byTime(Object.assign(longSpy(), { "9:45": { exits: [ex("SPY", { stop_price: 715 })], reason: "more room" }, "9:50": { exits: [ex("SPY", { stop_price: 718, target_price: 730, time_stop_min: 20 })], reason: "tighter, and a new target" },
      "9:55": { exits: [ex("SPY", { stop_price: -1, target_price: -1 })], reason: "no stop" }, "10:00": { exits: [ex("SPY", { stop_price: 721 })], reason: "under the last low" } })) });
    await w.run(540, 596);
    { const s = S(w), p = s.book.SPY, L = (t) => (s.decs.find(r => r.t === t || r.time === t) || {}), txt = JSON.stringify(s.decs.map(r => r.act)).replace(/\\"/g, '"');
      H.ok(p.stop === 718 && p.stopMoves === 1 && p.stopTightened === 1 && p.r0 === 50 && p.tgtSaid === undefined && p.untilSaid === 610 && p.target === undefined && p.until === undefined
        && /stop 715 refused: on the ladder a stop only tightens \(it is 716\.4\)/.test(txt) && /exits SPY: stop 718, target and time limit noted, not armed \(the ladder is the exit\)/.test(txt) && /stop kept: on the ladder a stop is not removed/.test(txt),
        "the model may tighten the stop; loosening it or removing it is refused; a target or time limit it sends is noted, never armed; D stays as set at entry", JSON.stringify([p.stop, p.stopMoves, p.tgtSaid, p.untilSaid, txt.match(/exits SPY[^"\]]*/g)])); }
    await to(w, "SPY", 721.1, 596.5, 601);
    await to(w, "SPY", 721.5, 601.5, 602);
    { const s = S(w), p = s.book.SPY;
      H.ok(p.stop === 721 && p.lad === 0 && p.ladStop === undefined && s.log.some(l => /ladder: SPY has been up 20\.83 bp, 0\.42 of its stop distance → the stop locks its entry; its own stop 721 is tighter and stays/.test(l)),
        "a stop of its own that is tighter than the rung stays where it is", JSON.stringify([p.stop, p.lad, s.log.slice(-1)])); }
    await to(w, "SPY", 720.9, 602.5, 603.5);
    H.ok(S(w).trades[0] && S(w).trades[0].reason === "attached stop" && S(w).trades[0].stopAt === 721, "and when that one fires it is the agent's stop, not the ladder's", JSON.stringify(S(w).trades[0] && S(w).trades[0].reason));

    // =============== a scale-out still works; the switch ===============
    A._reset();
    w = world({ script: byTime(longSpy({ scale_out_price: 721.8, scale_out_pct: 50 })) });
    await w.run(540, 581);
    H.ok(S(w).book.SPY.so && S(w).book.SPY.so.px === 721.8 && S(w).book.SPY.tgtSaid === 727.2, "a first target is still armed (it is judged against the stated target)");
    await to(w, "SPY", 721.85, 581.5, 582.5);
    { const s = S(w), p = s.book.SPY; H.ok(p && p.qty === 11 && s.trades.length === 1 && s.trades[0].reason === "trim: scale-out" && p.stop === 720 && p.lad === 0, "at the first target half is sold, and the same price put the rest on the ladder's first rung", JSON.stringify([p && p.qty, p && p.stop, s.trades.map(t => t.reason)])); }
    await to(w, "SPY", 719.9, 583, 584);
    { const s = S(w), pt = A.posTrades(s); H.ok(!s.book.SPY && s.trades.length === 2 && s.trades[1].reason === "ladder stop" && pt.length === 1 && pt[0].refBp > 0, "the rest is closed at the entry by the ladder: one position, two pieces, a small gain", JSON.stringify(pt.map(t => [t.refBp, t.reason]))); }
    A._reset(); A.CFG.LADDER = false;
    w = world({ script: byTime(longSpy()) });
    await w.run(540, 581); await to(w, "SPY", 721.5, 581.5, 583);
    { const p = S(w).book.SPY; H.ok(p && p.target === 727.2 && p.until === 610 && p.r0 === undefined && p.stop === 716.4 && p.lad === undefined && p.tgtSaid === undefined, "switched off: the stop, target and time limit are armed as before and nothing moves the stop", JSON.stringify(p)); }
    await w.run(583.5, 611);
    H.ok(S(w).trades[0] && S(w).trades[0].reason === "time stop", "and the time limit closes it", JSON.stringify(S(w).trades[0] && S(w).trades[0].reason));
    A.CFG.LADDER = true;

    // =============== the nightly replay ===============
    { const bars = []; let m = 600; for (const c of [100, 100.2, 100.5, 100.3, 100.7, 100.9, 100.55, 100.2, 99.9, 99.5]) { m++; bars.push({ m, o: c, h: c + 0.02, l: c - 0.02, c }); }
      const r = A.replayExits(bars, 1, 100, 600, 605, 70, { r0: 60, tgt: 120, mins: 6 }), r2 = A.replayExits(bars, 1, 100, 600, 605, 70, { r0: 60, tgt: 80, mins: null }), r3 = A.replayExits(bars, 1, 100, 600, 605, 70, null);
      // best point +92 bp. Ladder: 52 -> 0.4 D locked (24), 72 -> 1.0 D (60), 92 -> 1.2 D (72); the next bar's low (+53) is under it.
      // Trail of one D: stop +32, hit two bars later. Stated exits: target +120 never reached, still open after 6 minutes -> the next bar's open (+55).
      H.ok(r.lad === 72 && r.own === 32 && r.old === 55 && r2.old === 80 && r.hold === -50 && r.o40 === 52 && r3.lad === null && r3.own === null && r3.old === null && r3.o40 === 52,
        "one path by hand: the ladder keeps +72 of a +92 best point, a trail of one D +32, the stated time limit +55 (a nearer target +80); a position with no stop of its own gets none of the three", JSON.stringify([r, r2.old, r3.lad])); }
    { const K = ["a20", "o20", "a40", "o40", "a80", "o80", "hold", "lad", "own", "old"], row = (refBp, lad, own, old, ld) => ({ refBp, ld, rx: [0, 0, 0, 0, 0, 0, 5, lad, own, old] });
      const er = A.exitReplay([row(10, 30, 20, 5, 1), row(-20, -10, -40, -30, 1), row(40, 12, 8, 2), { refBp: 7, rx: [1, 1, 1, 1, 1, 1, 9] }]);
      H.ok(er.positions_replayed === 4 && er.the_ladder_instead.positions === 3 && er.the_ladder_instead.mean_bp === 10.67 && er.the_ladder_instead.what_it_did_on_those_mean_bp === 10 && er.a_trail_of_its_own_stop_distance_instead.mean_bp === -4 && er.its_stated_stop_target_and_time_limit.mean_bp === -7.67
        && er.ladder_live.positions_closed_under_the_ladder === 2 && er.ladder_live.with_the_ladder_mean_bp === -5 && er.ladder_live.its_stated_exits_replayed_mean_bp === -12.5 && er.ladder_live.judged_at_positions === 30 && /ahead of the stated exits/.test(er.ladder_live.line) && er.held_to_the_end_of_day_mean_bp === 6,
        "the record sums the three replays over the rows that have them, and keeps the comparison the ladder is judged by: positions closed under it against their stated exits, at 30", JSON.stringify(er).slice(0, 700)); }

    { const rows = [1, 2, 3, 4, 5].map(i => ({ refBp: 10 * i - 20, sd: -50, td: 80, tl: 60, why: i === 1 ? "target" : i === 2 ? "time" : "stop", best: 30 })).concat([{ refBp: 40, sd: -50, td: 90, tl: 30, ld: 1, why: "ladder", best: 60 }, { refBp: -1, sd: -40, ld: 1, why: "ladder", best: 20 }]);
      const er = A.exitRecord(rows), q = A.carryOver({ entryM: 700, stop: 99, r0: 50, lad: 0.4, ladStop: 100.2, tgtSaid: 104, untilSaid: 760, until: 760 }, DAY);
      H.ok(er.positions_with_attached_exits === 7 && er.targets_set === 5 && er.targets_reached === 1 && er.ended_by_time_limit === 1 && er.stops_set === 7 && er.ended_by_the_ladder === 2 && er.median_target_distance_bp === 80 && /only for the positions on which they were armed/.test(er.read_it_as),
        "its exit record counts a target or a time limit only where it was armed, and counts the trades the ladder ended", JSON.stringify(er));
      H.ok(q.r0 === 50 && q.lad === 0.4 && q.stop === 99 && q.ladStop === 100.2 && q.tgtSaid === 104 && q.untilSaid === undefined && q.until === undefined, "a position kept overnight keeps its place on the ladder; yesterday's stated time limit is dropped", JSON.stringify(q)); }
    // =============== the record's earlier positions are replayed once ===============
    A._reset();
    w = world({ script: () => D({}) });
    w.pxFor.SPY = (sm) => 720 * (1 + (sm <= 600 ? 0 : sm <= 650 ? 2 * (sm - 600) : 100 - 2 * (sm - 650)) / 1e4);   // flat to 10:00, +2 bp a minute to +100 bp at 10:50, then -2 bp a minute
    w.now = at(965);
    { const mem = { trades: [{ day: DAY, sym: "SPY", dir: 1, em: 600, mins: 30, refBp: 55, sd: -50, td: 80, tl: 120, rx: [1, 2, 3, 4, 5, 6, 7] }, { day: DAY, sym: "SPY", dir: 1, em: 600, mins: 30, refBp: 55, td: 80 },
        { day: DAY, sym: "SPY", dir: 1, em: 600, mins: 30, refBp: 55, sd: -50, rx: [1, 2, 3, 4, 5, 6, 7, 9, 9, 9] }, { day: DAY, sym: "SPY", dir: -1, em: 600, mins: 30, refBp: -55, sd: -50, nights: 1 }] };
      const before = w.dataCalls || 0, n = await A.backfillLadder(mem), t = mem.trades[0];
      // ladder: best +100 (2.0 D) locks 1.8 D = +90, reached five minutes into the fall. Trail of one D: +50. Stated: the +80 target is reached on the way up.
      H.ok(n === 1 && t.rx.length === 10 && t.rx.slice(0, 7).join() === "1,2,3,4,5,6,7" && near(t.rx[7], 90, 1.5) && near(t.rx[8], 50, 1.5) && near(t.rx[9], 80, 0.01) && t.rxE === 1 && t.rxT === undefined && mem.trades[1].rx === undefined && mem.trades[2].rx[7] === 9 && mem.trades[3].rx === undefined
        && (await A.backfillLadder(mem)) === 0 && (w.dataCalls || 0) === before + 1,
        "a record row with a stop of its own gets the three replays from its day's 1-minute bars (entry price from the bar: an estimate); its earlier replays are kept; rows without a stop, already replayed, or held overnight are left; it is read once", JSON.stringify(mem.trades.map(x => x.rx)));
      w.dataDown = true; w.multiDown = true;
      const m2 = { trades: [{ day: DAY, sym: "SPY", dir: 1, em: 600, mins: 30, refBp: 55, sd: -50 }] };
      H.ok((await A.backfillLadder(m2)) === -1 && m2.trades[0].rxN === 1 && !m2.trades[0].rx, "a failed read fills nothing, and is tried again (three times at most)");
      await A.backfillLadder(m2); await A.backfillLadder(m2); const c3 = w.dataCalls;
      H.ok(m2.trades[0].rxN === 3 && (await A.backfillLadder(m2)) === 0 && w.dataCalls === c3, "after three failed reads the row is left"); }

    // =============== what the model, the tab and the files are told ===============
    A._reset();
    w = world({ script: () => D({}) }); await w.run(540, 581);
    { const body = w.modelCalls[0].body, sys = sysOf(body), html = fs.readFileSync(H.R("public/index.html"), "utf8"), tools = JSON.stringify(body.tools);
      H.ok(/THE LADDER\. On a share position the stop is the one attached exit that acts/.test(sys) && /up 0\.4 D the stop is at your entry; up 0\.8 D, it locks 0\.4 D; from 1\.0 D on it follows 0\.2 D behind/.test(sys) && /never loosen or remove it/.test(sys) && /are NOT armed: every night they are replayed/.test(sys) && /Nothing times a position out, and you must not do it by hand: do NOT close a position because the\s+minutes you stated have passed/.test(sys) && /A close of your own\s+needs a reason other than the clock, named in `reason`/.test(sys) && /closed_by_hand_at_the_stated_time/.test(sys),
        "the decision prompt states the ladder, that the stop only tightens, that the target and time limit are replayed and not armed, and that a position is not timed out by hand");
      H.ok((tools.match(/Under the ladder it is recorded and replayed, not armed\./g) || []).length === 4, "the tool says the same on the target and the time limit of an order and of a trigger order");
      H.ok(/Ladder: \$\{\/\^nothing\/\.test\(p\.ladder\.locked\)/.test(html) && /ladder: \['stop', 'Ladder stop'\]/.test(html) && /'ladder stop': \['stop', 'ladder stop'\]/.test(html) && /replayed tonight, not armed/.test(html), "the Agent tab shows a position's place on the ladder, names a ladder exit, and says what was stated and not armed"); }
  } catch (e) { H.ok(false, "agentladder.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
