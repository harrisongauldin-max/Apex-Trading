// 12/17 (Harrison: "fix the cache issue and deploy that"). The part of every decision that is cached for the day changed 12 times
// on 12/16 and was sent plainly from 14:05. As deployed now:
//   - at a decision the `notebook` field is a short note for tonight's review; the notebook is rewritten by the plan and the review only
//   - the pre-market table lists every fixed stock and is kept as first read once the session has opened
//   - a change of the block is cheaper than sending it plainly, so the limit is 24, and each change is recorded with what changed
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.preBars = true; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop) => ({ symbol, target, size_pct: 100, setup: "breakdown", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 });
const callAt = (w, t) => w.modelCalls.find(c => c.packet && c.packet.time_et === t);
const fixedOf = (c) => { const k = c.body.messages[0].content; let f = null; try { f = JSON.parse(k[0].text).fixed_for_today || null; } catch (_) {} return f; };
const cached = (c) => { const k = c.body.messages[0].content; return !!(k[0] && k[0].cache_control); };

(async () => {
  try {
    // ---------- the build ----------
    H.ok(A.CFG.NOTES_TODAY === true && A.CFG.NOTE_MAX === 300 && A.CFG.NOTES_KEPT === 12 && A.CFG.FIXED_MAX_VERSIONS === 24 && A.CFG.FIXED_SPLIT === true,
      "settings: notes at decisions (AGENT_SLEEVE_NOTES_TODAY false restores the notebook rewrite), 300 characters, the block may change 24 times before it is sent plainly");
    const dTool = A.toolFor ? null : null; void dTool;
    H.ok(/it is rewritten twice a day only: by you in the morning plan and in the evening review/.test(A.SYSTEM.decide) && /the `notebook` field takes a short NOTE for tonight's review \(at most 300 characters\), or an empty string/.test(A.SYSTEM.decide) && /they do not change the notebook\. Leave it empty unless something would otherwise be lost/.test(A.SYSTEM.decide)
      && !/what you write replaces the previous notebook/.test(A.SYSTEM.decide) && /`notes_you_left_today` are the short notes you wrote at today's decisions\. They are not kept: fold what matters into the notebook now/.test(A.SYSTEM.review),
      "instructions: a decision leaves a short note, the plan and the review rewrite the notebook, and the review is told to fold the notes in");

    // ---------- a session: notes at three decisions, trades, the stocks opening late ----------
    const big = "N".repeat(900);
    let w = world({ script: byTime({
      "9:35": { notebook: "first note: the open looks weak" },
      "9:45": { orders: [order("TLT", "long", 86.0)], notebook: "long TLT on the pullback" },
      "10:10": { orders: [order("TLT", "flat")], notebook: big },
      "10:30": { orders: [order("IWM", "short", 217.5)] }, "10:50": { orders: [order("IWM", "flat")] } }) });
    A.memOf(w.state).notebook = "RULE (funds by trigger: 12 trades, +9 bp): wait for the level.";
    w.state._sip = { day: DAY, scanned: false, cands: [], carry: [] };              // the other sleeve has not scanned yet: the stocks are closed to the agent
    await w.run(540, 578);
    w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };               // 9:38: the scan is done and the stocks open
    await w.run(578.5, 665);
    { const s = S(w), mem = M(w), calls = w.modelCalls, fx = calls.map(fixedOf);
      H.ok(calls.length >= 18 && fx.every(f => f && f.notebook === "RULE (funds by trigger: 12 trades, +9 bp): wait for the level.") && mem.notebook === "RULE (funds by trigger: 12 trades, +9 bp): wait for the level.",
        "a note at a decision does not touch the notebook: it reads the same at every decision and in memory", calls.length);
      H.ok(s.notes.length === 3 && s.notes[0].text === "first note: the open looks weak" && s.notes[2].text.length === 300 && s.notes[2].cut === 1 && !s.notes[0].cut
        && callAt(w, "9:40").packet.today.notes_today.join("|") === "9:35 first note: the open looks weak" && /^10:10 N{300} \[cut at 300 characters\]$/.test(callAt(w, "10:15").packet.today.notes_today[2]) && callAt(w, "9:35").packet.today.notes_today === undefined && fx.every(f => !f.today || f.today.notes_today === undefined),
        "the notes are kept for the day, cut at 300 characters (and said so), and shown back in the live half of the packet, not the cached one", JSON.stringify(s.notes.map(n => n.text.length)));
      const hashes = new Set(fx.map(f => JSON.stringify(f)));
      H.ok(hashes.size === 1 && s.fixN === 1 && (s.fixLog || []).length === 0 && calls.every(cached),
        "ONE version of the cached block over the session: three notes, two round trips and the stocks opening at 9:38 change nothing in it", JSON.stringify([hashes.size, s.fixN, s.fixLog]));
      const pm935 = callAt(w, "9:35").packet.premarket, syms = pm935.rows.map(r => r[0]);
      H.ok(["AAPL", "NVDA", "XOM", "LLY"].every(k => syms.includes(k)) && syms.includes("SPY") && callAt(w, "9:35").packet.stocks_you_can_hold.rows.length === 0 && callAt(w, "9:40").packet.stocks_you_can_hold.rows.length === 12 && JSON.stringify(callAt(w, "10:45").packet.premarket) === JSON.stringify(pm935),
        "the pre-market table lists the twelve stocks from the first decision, while they are still closed to the agent, so it does not change when they open", syms.length);
    }
    // a late correction to a pre-market bar does not reach the block; a real change does, and is recorded with what changed
    { const s = S(w), before = JSON.stringify(s.preFix);
      w.preBars = false;                                                             // the pre-market bars disappear from the feed
      await w.run(665.5, 672);
      H.ok(JSON.stringify(callAt(w, "11:10").packet.premarket) === before && s.fixN === 1, "once the session has opened the pre-market table is kept as first read");
      w.preBars = true; A.memOf(w.state).notebook = "a different notebook"; S(w).playbook = "a new plan";
      await w.run(672.5, 677);
      H.ok(s.fixN === 2 && s.fixLog.length === 1 && s.fixLog[0].m === "11:15" && s.fixLog[0].keys.slice().sort().join() === "notebook,today" && cached(callAt(w, "11:15")),
        "a real change (the notebook and the plan) makes a second version, and the record names the parts that changed and when", JSON.stringify(s.fixLog));
      const dj = JSON.parse(A.eodFiles(s, M(w)).find(x => /agent-day/.test(x.filename)).text);
      H.ok(dj.spend.fixed_block_versions_today === 2 && dj.spend.fixed_block === "cached" && dj.spend.fixed_block_changes.join() === "11:15: notebook, today" || dj.spend.fixed_block_changes.join() === "11:15: today, notebook",
        "the day file lists each change of the cached block with what changed", JSON.stringify(dj.spend.fixed_block_changes));
      const dash = A.dashboard(w.state, w.now);
      H.ok(dash.notesToday.length === 3 && dash.notesToday[0].at === "9:35" && dash.notesToday[0].text === "first note: the open looks weak", "the route carries today's notes for the tab"); }
    // twelve changes in a day (12/16) no longer send the block plainly
    { const s = S(w); for (let i = 0; i < 11; i++) { A.memOf(w.state).notebook = "version " + i; await w.run(w.now / 1 === w.now ? (w.now - at(0)) / 60000 + 0.5 : 0, (w.now - at(0)) / 60000 + 5); }
      const last = w.modelCalls[w.modelCalls.length - 1];
      H.ok(s.fixN >= 12 && s.fixN <= 24 && cached(last) && fixedOf(last) && fixedOf(last).notebook === "version 10" && s.fixLog.length === s.fixN - 1,
        "a block that changed twelve times is still cached: a change costs one write, sending it plainly would cost at every decision after", s.fixN);
      A.CFG.FIXED_MAX_VERSIONS = s.fixN; A.memOf(w.state).notebook = "one more"; await w.run((w.now - at(0)) / 60000 + 0.5, (w.now - at(0)) / 60000 + 5);
      const plain = w.modelCalls[w.modelCalls.length - 1];
      H.ok(s.fixN === A.CFG.FIXED_MAX_VERSIONS + 1 && fixedOf(plain) === null && plain.packet.notebook === "one more", "past the limit the block is sent plainly, as before (the guard is kept)");
      A.CFG.FIXED_MAX_VERSIONS = 24; }
    // the review is handed the notes; the next day starts with none
    await w.run((w.now - at(0)) / 60000 + 0.5, 965);
    { const rv = w.reviewCalls[0].packet;
      H.ok(rv.notes_you_left_today.length === 3 && rv.notes_you_left_today[0] === "9:35 first note: the open looks weak" && M(w).notebook !== "one more" && S(w).final,
        "the evening review is given the day's notes and rewrites the notebook itself", JSON.stringify(rv.notes_you_left_today.map(x => x.slice(0, 20))));
      H.ok(M(w).notesCarry === undefined, "a day that was reviewed carries no notes forward"); }
    // a day whose review never ran: its notes go to the next plan
    A._reset();
    w = world({ script: byTime({ "9:40": { notebook: "do not lose this" } }) }); w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };
    w.refuse = { "claude-fable-5-2": true, "claude-opus-5-5": false }; w.reviewScript = () => null;
    await w.run(540, 590); w.modelFail = "review"; S(w).reviewTries = 99;
    await w.run(590.5, 975);
    H.ok(S(w).final && !S(w).reviewDone && w.reviewCalls.length === 0 && M(w).notesCarry && M(w).notesCarry.day === DAY && M(w).notesCarry.notes.join() === "9:40 do not lose this",
      "if no review ran, the day's notes are carried to the next morning's plan instead of being lost", JSON.stringify([S(w).final, S(w).reviewDone, w.reviewCalls.length, M(w).notesCarry]));
    H.ok(/`notes_from_a_day_with_no_review`, when present/.test(A.SYSTEM.plan), "the plan is told what carried notes are");

    // ---------- the tab ----------
    const page = H.read("public/index.html");
    H.ok(/Notes it left today for tonight's review/.test(page) && /d\.notesToday \|\| \[\]/.test(page) && /in the morning plan and the evening review/.test(page), "the tab lists today's notes above the notebook");

    // ---------- the switch ----------
    A._reset(); A.CFG.NOTES_TODAY = false;
    w = world({ script: byTime({ "9:40": { notebook: "a whole new notebook" } }) }); w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };
    A.memOf(w.state).notebook = "old";
    await w.run(540, 587);
    H.ok(M(w).notebook === "a whole new notebook" && !(S(w).notes || []).length && callAt(w, "9:45").packet.notebook === "a whole new notebook" && S(w).fixN === 2 && callAt(w, "9:45").packet.today.notes_today === undefined,
      "switched off: a decision rewrites the notebook as before (and the block changes with it)");
    A.CFG.NOTES_TODAY = true;
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
