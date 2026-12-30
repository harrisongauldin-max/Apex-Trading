// 12/16 (Harrison: "obviously we need to work on entry logic", then "yes build and then run the tests"). The agent sleeve as deployed:
//   - every symbol's row says how far its move has run; every entry records it; the record keeps the split (`your_entries`)
//   - the earlier record is measured once from 5-minute bars
//   - harness test T19's table, once run, is shown with the plan and at every decision
//   - the review may write an entry rule only with the record's count behind it
// Same fake world as the other agent tests (tests/agentworld.js), on the clock as deployed.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js")), FC = require(H.R("flowChase.js"));
A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
const DAY = "2026-12-11";
const { world: world0, at } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const byTime = (t) => (p) => (t[p.time_et] ? D(typeof t[p.time_et] === "function" ? t[p.time_et](p) : t[p.time_et]) : D({}));
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakdown", stop_price: stop || 0, target_price: 0, time_stop_min: 0, scale_out_price: 0, scale_out_pct: 0, confidence_pct: 60 }, o || {});
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const callAt = (w, t) => w.modelCalls.find(c => c.packet && c.packet.time_et === t);
// T19's result in the shape the harness stores it: only what the agent's copy reads
const t19res = (o = {}) => Object.assign({ from: "2016-01-25", to: "2026-12-16", asOf: "2026-12-16", grade: "fail", pass: false, reversal: true,
  table: { stocks: FC.CFG.BUCKETS.map((_, i) => ({ bucket: FC.bucketName(i), n: 2700, mean: 1 - i, t: 2 - 1.5 * i })), funds: FC.CFG.BUCKETS.map((_, i) => ({ bucket: FC.bucketName(i), n: 2700, mean: 0.2, t: 0.4 })) } }, o);

(async () => {
  try {
    // ---------- 1. the build ----------
    const C = require(H.R("constants.js"));
    H.ok(A.CFG.RUN_ENABLED === true && C.AGENT_SLEEVE_RUN === undefined && A.CFG.RUN_LATE_BP === 30 && A.CFG.RUN_EXTREME === 0.9 && A.CFG.ENTRY_REC_MIN === 5 && A.CFG.RULE_MIN_TRADES === 10 && A.RUN_COLS.join() === "run_from_open_vs_avg_range,min_since_day_high,min_since_day_low",
      "settings: on by default (AGENT_SLEEVE_RUN false turns it off); late = 30 bp already run; the record shows from 5 positions; a rule needs 10 trades");
    H.ok(/HOW FAR IT HAS ALREADY RUN\. Every symbol's row ends with `run_from_open_vs_avg_range`/.test(A.SYSTEM.decide) && /A measurement, not a rule: read it before you join a move/.test(A.SYSTEM.decide) && /`your_entries` has the count now/.test(A.SYSTEM.decide) && /comes BACK DOWN to a\s+level \(or short when it comes back up\) rests at the broker as a limit order/.test(A.SYSTEM.decide)
      && /`follow_or_wait_base_rates`, when present, is this system's own test on years of bars/.test(A.SYSTEM.decide) && /a line marked HYPOTHESIS is a guess from one day, to be tested, not obeyed/.test(A.SYSTEM.decide),
      "decision instructions: the three figures, its own entry record, that a pullback entry exists, the base rates, and what RULE and HYPOTHESIS mean in its notebook");
    H.ok(/ENTRY RULES NEED THE RECORD\. One day cannot make a rule and cannot unmake one/.test(A.SYSTEM.review) && /the group you rely on must hold at least 10 trades/.test(A.SYSTEM.review) && /"RULE \(stock shorts entered late: 14 trades, -40 bp\): \.\.\."/.test(A.SYSTEM.review) && /"HYPOTHESIS \(1 day\): \.\.\."/.test(A.SYSTEM.review)
      && /an entry rule in it without a count becomes a\s+hypothesis or is dropped/.test(A.SYSTEM.review) && /HYPOTHESIS is a guess from one day, to be tested at ordinary size, not a rule to plan the day around/.test(A.SYSTEM.plan),
      "review instructions: an entry rule needs a named split and its count (10 trades), one day is a hypothesis, the notebook is gone through; the plan is told the same");

    // ---------- 2. the measure, by hand ----------
    const mk = (m, o, h, l, c) => ({ t: new Date(at(m - 5)).toISOString(), o, h, l, c, v: 100 });
    const d1 = A.buildDay([mk(575, 100, 100.2, 99.9, 100.1), mk(580, 100.1, 101, 100, 100.9), mk(585, 100.9, 100.95, 100.4, 100.5), mk(590, 100.5, 100.6, 99.5, 99.6), mk(595, 99.6, 100, 99.55, 99.9)], DAY);
    const ctx = { closes: [100, 100, 100, 100, 100, 100, 100], ranges: [2, 2, 2, 2, 2, 2, 2], prevClose: 100, prevHigh: 101, prevLow: 99 }, t1 = A.tapeOf(d1, 595, ctx);
    H.ok(t1 && t1.open === 100 && t1.hi === 101 && t1.lo === 99.5 && t1.hiM === 580 && t1.loM === 590 && t1.adr === 2 && A.tapeOf(d1, 580, ctx).loM === 575 && A.tapeOf(null, 600, ctx) === null && A.tapeOf(d1, 570, ctx) === null,
      "the tape so far: the open, the day's high and low, and the minute each was last made", JSON.stringify(t1));
    H.ok(A.runCols(t1, 100.5, 596).join() === "0.25,16,6" && A.runCols(t1, 101.3, 596).join() === "0.65,0,6" && A.runCols(null, 100, 596).join() === ",," && A.runCols(Object.assign({}, t1, { adr: null }), 99, 596)[0] === null && A.runCols(t1, 99, 596)[2] === 0,
      "a row's three figures: the move from the open as a share of the average day range, minutes since the day high and since the day low (0 = making it now)", A.runCols(t1, 100.5, 596).join());
    const longHi = A.runAtTape(t1, 1, 101.2, 596), shortMid = A.runAtTape(t1, -1, 100.5, 596), shortLo = A.runAtTape(t1, -1, 99.4, 596), longDip = A.runAtTape(t1, 1, 99.6, 596);
    H.ok(longHi.bp === 120 && longHi.r === 0.6 && longHi.ext === 1 && longHi.ago === 0 && shortMid.bp === -50 && shortMid.r === -0.25 && near(shortMid.ext, 0.33, 0.005) && shortMid.ago === 6 && shortLo.bp === 60 && shortLo.ext === 1 && shortLo.ago === 0
      && longDip.bp === -40 && near(longDip.ext, 0.07, 0.005) && longDip.ago === 16 && A.runAtTape(null, 1, 100, 596) === null && A.runAtTape(t1, 0, 100, 596) === null,
      "an entry against the tape: buying a new high is +120 bp already run at the extreme; shorting a bounce is early and away from it; buying the dip is -40 bp (against the move)", JSON.stringify([longHi, shortMid, shortLo, longDip]));
    // the record split
    const row = (sym, refBp, bp, ext, o) => Object.assign({ day: "2026-12-10", sym, dir: 1, refBp, rn: [bp, 0.3, ext, 5] }, o || {});
    const recs = [row("AAPL", -40, 120, 1), row("AMD", -80, 60, 0.95), row("NVDA", 30, 45, 1), row("AAPL", 50, 10, 0.5), row("SPY", 10, 5, 1), row("IWM", 20, -20, 0.2), row("TLT", -5, 35, 0.92, { rnE: 1 }), { day: "2026-12-10", sym: "GLD", dir: 1, refBp: 99 }];
    const er = A.entryRecord(recs), late = er.entered_after_it_had_already_run_30bp_or_more;
    H.ok(er.positions_measured === 7 && late.trades === 4 && late.mean_bp === -23.75 && late.win_rate === 0.25 && er.entered_before_that.trades === 3 && near(er.entered_before_that.mean_bp, 26.67, 0.01) && er.stocks_entered_late.trades === 3 && er.stocks_entered_late.mean_bp === -30 && er.stocks_entered_early.trades === 1
      && er.funds_entered_late.trades === 1 && er.funds_entered_early.trades === 2 && er.entered_at_the_days_extreme.trades === 5 && er.entered_away_from_the_extreme.trades === 2 && er.median_already_run_bp === 35 && er.rows_estimated_from_5min_bars === 1 && /Measurements, not rules/.test(er.read_it_as),
      "its own entries, measured: late against early, for stocks and funds, at the extreme against away from it; a row with no measurement is left out", JSON.stringify(er));
    H.ok(A.entryRecord(recs.slice(0, 4)) === null && A.entryRecord([]) === null && A.breakdown(recs).your_entries.positions_measured === 7 && A.breakdown(recs.slice(0, 3)).your_entries === undefined, "nothing is shown until five positions are measured; the record's breakdown carries it");

    // ---------- 3. a session: the rows, two entries, the files, the record ----------
    A.CFG.ENTRY_REC_MIN = 2;
    let w = world({ script: byTime({
      "9:40": { orders: [order("TLT", "long", 86.0, { setup: "trend_pullback" })], reason: "early" },
      "10:05": { orders: [order("AAPL", "short", 252)], reason: "joining the fall" },
      "10:20": { orders: [{ symbol: "TLT", target: "flat" }, { symbol: "AAPL", target: "flat" }].map(o => order(o.symbol, o.target, 0)), reason: "out" } }) });
    w.pxFor.AAPL = (sm) => 250 * (1 - 0.004 * Math.min(1, Math.max(0, sm - 570) / 30));          // down 40 bp by 10:00, flat after
    A._setChase(FC.agentTable(t19res()));
    await w.run(540, 625);
    { const s = S(w), c1005 = callAt(w, "10:05").packet, st = c1005.stocks_you_can_hold, ai = st.rows.find(r => r[0] === "AAPL"), n = st.columns.indexOf(A.RUN_COLS[2]) + 1 /* 12/28 (L67): the peer column follows the three run columns */, iwm = c1005.funds.find(f => f.symbol === "IWM"), spy = c1005.SPY;
      H.ok(st.columns.slice(n - 3, n).join() === A.RUN_COLS.join() && st.columns[n] === A.PEER_COL && ai.length === st.columns.length && ai[n - 3] < -0.4 && ai[n - 3] > -0.8 && ai[n - 1] <= 6 && ai[n - 2] >= 30 && typeof iwm.run_from_open_vs_avg_range === "number" && iwm.min_since_day_high <= 6 && typeof spy.run_from_open_vs_avg_range === "number" && spy.min_since_day_high <= 6 && spy.min_since_day_low >= 30,
        "every row says how far the move has run: a stock down 40 bp shows over half an ordinary day, at its low now and 30+ minutes off its high; the funds and SPY carry the same three figures", JSON.stringify([ai, iwm.run_from_open_vs_avg_range, spy.min_since_day_low]));
      const tr = s.trades, aa = tr.find(t => t.sym === "AAPL"), tl = tr.find(t => t.sym === "TLT");
      H.ok(tr.length === 2 && aa.run && near(aa.run.bp, 40, 2) && aa.run.ext >= 0.9 && aa.run.r > 0.4 && tl.run && tl.run.bp < 30 && tl.run.bp >= 0 && Object.keys(s.tape).length >= 18 && s.tape.AAPL.open === 250,
        "each entry records it: the stock short joined a fall that had already run 40 bp, at the day's low; the fund long was early", JSON.stringify([aa.run, tl.run]));
      H.ok(JSON.parse(A.eodFiles(s, M(w)).find(x => /agent-day/.test(x.filename)).text).review.notebook_lines_marked.rule === 0, "the day file counts the notebook's RULE and HYPOTHESIS lines, so the review's use of them can be checked");
      const lines = A.eodCSV(s).split("\n"), hd = lines[0].split(","), ra = lines.find(l => /,AAPL,/.test(l)).split(",");
      H.ok(hd.slice(-7, -3).join() === "alreadyRunBp,alreadyRunVsAvgRange,placeInDayRangeItsWay,minSinceThatExtreme" && +ra[ra.length - 7] === aa.run.bp && +ra[ra.length - 6] === aa.run.r && +ra[ra.length - 5] === aa.run.ext && +ra[ra.length - 4] === aa.run.ago,
        "the share-trades file gains four columns (12/29: three more follow them)", ra.slice(-7, -3).join());
      const dash = A.dashboard(w.state, w.now), pk = c1005;
      H.ok(pk.follow_or_wait_base_rates && pk.follow_or_wait_base_rates.rows.length === 10 && /LOST over the next hour even before costs/.test(pk.follow_or_wait_base_rates.test_result) && w.planCalls[0].packet.follow_or_wait_base_rates.rows.length === 10 && !/undefined/.test(JSON.stringify(dash.day.positions)),
        "T19's table, once the harness has one, is in the plan and in every decision (in the part cached for the day)"); }
    await w.run(625.5, 965);
    { const s = S(w), mem = M(w), rows = mem.trades.filter(t => t.day === DAY), ra = rows.find(t => t.sym === "AAPL"), rv = w.reviewCalls[0].packet, ye = rv.record_by_setup.your_entries;
      H.ok(s.final && rows.length === 2 && Array.isArray(ra.rn) && ra.rn.length === 4 && near(ra.rn[0], 40, 2) && ra.rn[2] >= 0.9 && !ra.rnE && ye && ye.positions_measured === 2 && ye.entered_after_it_had_already_run_30bp_or_more.trades === 1 && ye.stocks_entered_late.trades === 1 && ye.funds_entered_early.trades === 1
        && rv.today_by_setup.your_entries.positions_measured === 2 && rv.follow_or_wait_base_rates.rows.length === 10 && JSON.parse(A.eodFiles(s, mem).find(x => /agent-day/.test(x.filename)).text).record.by_kind_of_trade.your_entries.positions_measured === 2,
        "the record keeps each entry's measurement, and the review and the day file are shown the split", JSON.stringify(ye)); }
    // the next morning's decisions carry the record's split in the part that is fixed for the day
    { const mem = M(w);
      H.ok(A.entryRecord(mem.trades).positions_measured === 2 && /your_entries/.test(H.read("agentSleeve.js").match(/const FIXED_RECORD = \[[^\]]+\]/)[0]) && /follow_or_wait_base_rates/.test(H.read("agentSleeve.js").match(/const FIXED_TOP = \[[^\]]+\]/)[0]),
        "both sit in the block that is cached for the day: yesterday's record and the base rates do not change between decisions"); }

    // ---------- 4. the earlier record is measured once, from that day's 5-minute bars ----------
    w = world({ script: () => D({}) });
    w.pxFor.AAPL = (sm) => 250 * (1 - 0.004 * Math.min(1, Math.max(0, sm - 570) / 30));
    w.now = at(965);
    const old = { trades: [{ day: DAY, sym: "AAPL", dir: -1, em: 605, refBp: -30 }, { day: DAY, sym: "SPY", dir: 1, em: 580, refBp: 12 }, { day: DAY, sym: "IWM", dir: -1, em: 572, refBp: 5 }, { day: DAY, sym: "TLT", dir: 1, em: 600, refBp: 9, rn: [1, 0, 0.5, 3] }, { day: DAY, sym: "GLD", dir: 1, refBp: 1 }] };
    const nb = await A.backfillRuns(old), o0 = old.trades[0], o1 = old.trades[1];
    H.ok(nb === 3 && near(o0.rn[0], 40, 2) && o0.rn[1] === null && o0.rn[2] >= 0.9 && o0.rnE === 1 && o1.rn[0] >= 0 && o1.rn[0] < 5 && o1.rn[2] >= 0.7 && o1.rnE === 1 && old.trades[2].rn[0] === 0 && old.trades[3].rn.join() === "1,0,0.5,3" && !old.trades[3].rnE && !old.trades[4].rn,
      "rows from before 12/16 are measured from the day's 5-minute bars and marked as estimates; a row that has a measurement, or no entry time, is left alone", JSON.stringify(old.trades.map(t => t.rn)));
    w.dataDown = true; w.multiDown = true;
    const old2 = { trades: [{ day: DAY, sym: "AAPL", dir: -1, em: 605, refBp: -30 }] };
    H.ok((await A.backfillRuns(old2)) === -1 && !old2.trades[0].rn && !old2.trades[0].rnT && old2.trades[0].rnN === 1 && (await A.backfillRuns({ trades: [] })) === 0, "a failed read fills nothing and says so, so it is tried again; nothing to do is 0");
    await A.backfillRuns(old2); await A.backfillRuns(old2); const c3 = w.dataCalls;
    H.ok(old2.trades[0].rnN === 3 && (await A.backfillRuns(old2)) === 0 && w.dataCalls === c3, "three failed reads and the row is left: it is not asked for at every plan for ever");
    w.dataDown = false; w.multiDown = false; w.noBars = { NVDA: true };
    const old3 = { trades: [{ day: DAY, sym: "NVDA", dir: 1, em: 600, refBp: 3 }, { day: DAY, sym: "SPY", dir: 1, em: 600, refBp: 3, rnN: 2 }] }, before = w.dataCalls || 0;
    H.ok((await A.backfillRuns(old3)) === 1 && !old3.trades[0].rn && old3.trades[0].rnT === 1 && Array.isArray(old3.trades[1].rn) && old3.trades[1].rnN === undefined && (await A.backfillRuns(old3)) === 0 && (w.dataCalls || 0) === before + 1 && !old.trades.some(t => t.rnT),
      "a row whose day was read and holds no bars for it is not asked for again; a row that was measured carries no mark");
    w.noBars = null;
    // through the plan: once, logged, and a failed read is tried again the next time
    w = world({ script: () => D({}) }); w.pxFor.AAPL = (sm) => 250 * (1 - 0.004 * Math.min(1, Math.max(0, sm - 570) / 30));
    A.memOf(w.state).trades.push({ day: DAY, sym: "AAPL", dir: -1, em: 575, refBp: -30 });
    await w.run(540, 580);
    { const r0 = M(w).trades[0], calls = w.dataCalls;
      H.ok((Array.isArray(r0.rn) || r0.rnT === 1) && w.logs.some(l => /entry record: \d+ earlier position\(s\) measured against their day's 5-minute bars \(estimated\)/.test(JSON.stringify(l))) === Array.isArray(r0.rn) && (await A.backfillRuns(M(w))) === 0 && w.dataCalls === calls,
        "the plan measures what the record lacks, and a row that has been tried costs no further read", JSON.stringify([r0.rn, r0.rnT])); }

    // ---------- 5. where T19's table comes from ----------
    A._reset(); delete global.__apexJobs;
    w = world({ script: () => D({}) });
    H.ok((await A.chaseLoad()) === null && A.chaseView() === undefined, "no harness result and no store: nothing is shown");
    A._reset(); w.io.kv = async (k) => (k === "apex:harness:T19" ? { result: t19res({ reversal: false }), report: "x" } : null); A._setIO(w.io);
    const fromStore = await A.chaseLoad();
    H.ok(fromStore && fromStore.rows.length === 10 && /no evidence either way/.test(fromStore.test_result) && A.chaseView() === fromStore, "after a restart the table is read from where the harness stored the finished test");
    let reads = 0; w.io.kv = async () => { reads++; return null; }; await A.chaseLoad(); await A.chaseLoad();
    H.ok(reads === 0, "once it has the table it does not read the store again");
    global.__apexJobs = { T19: { state: "done", result: t19res({ pass: true, reversal: false, grade: "PASS" }) } };
    H.ok(/PASS/.test((await A.chaseLoad()).test_result) && /PASS/.test(A.chaseView().test_result), "a test finished in this process replaces what was read before");
    global.__apexJobs = { T19: { state: "done", result: { note: "no data for LLY", grade: "INCOMPLETE" } } };
    H.ok((await A.chaseLoad()) === null && A.chaseView() === undefined, "an incomplete run shows the agent nothing");
    delete global.__apexJobs; A._reset(); w.io.kv = async () => { throw new Error("down"); }; A._setIO(w.io);
    H.ok((await A.chaseLoad()) === null, "a store that cannot be read is not an error");

    // ---------- 6. the switch ----------
    A._reset(); A.CFG.RUN_ENABLED = false;
    w = world({ script: byTime({ "9:40": { orders: [order("TLT", "long", 86.0)], reason: "x" } }) });
    A._setChase(FC.agentTable(t19res()));
    await w.run(540, 582);
    { const pk = callAt(w, "9:40").packet;
      H.ok(!pk.stocks_you_can_hold.columns.some(c => A.RUN_COLS.includes(c)) && pk.stocks_you_can_hold.columns.slice(-3).join() === "avg_day_range_pct," + A.MOVE_COL + "," + A.PEER_COL && pk.SPY.run_from_open_vs_avg_range === undefined && pk.follow_or_wait_base_rates === undefined && S(w).book.TLT && S(w).book.TLT.run === undefined && !S(w).tape && A.entryRecord(recs) === null,
        "switched off: no extra columns, no measurement at entry, no record split, no table"); }
    A.CFG.RUN_ENABLED = true; A.CFG.ENTRY_REC_MIN = 5;
    H.done();
  } catch (e) { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 4).join(" | ")); process.exit(1); }
})();
