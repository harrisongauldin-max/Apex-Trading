// 12/29, step 2 of the wide screen (Harrison: "why dont we diversify?" ... "is there a way to show the stocks without using
// tokens?" ... "lets go ahead and get a prototype for today"). The screen (wideScreen.js, tests/widescreen.test.js) names
// large caps trading at twice their usual volume. Here: the agent is offered the first six a day. Each is one row in
// `wide_screen`, tradable for today like a stock in play, and a new one wakes the strong model once.
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js")), K = require(H.R("agentKnow.js")), WS = require(H.R("wideScreen.js"));
const DAY = "2026-12-11";
const { world: world0 } = require("./agentworld")(A, DAY);
const world = (o) => { const w = world0(o); w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; return w; };
const S = (w) => w.state._agentSleeve;
const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], alarms: [], notebook: "" };
const D = (o) => Object.assign({}, hold, o);
const order = (symbol, target, stop, o) => Object.assign({ symbol, target, size_pct: 100, setup: "breakout", stop_price: stop || 0, target_price: 0, time_stop_min: 0, confidence_pct: 60 }, o || {});
const promo = (at, sym, o) => Object.assign({ at, sym, group: WS.GROUP_OF[sym] || "x", p: 100, rel_volume: 2.6, vs_list: 3.1, move_x: 1.4, from_open_pct: 0.8 }, o || {});
const screen = (w, list) => { w.state._wideScreen = { day: DAY, at: "x", symbols: 79, baseline: 79, promoted: list }; };
const hm = (m) => `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, "0")}`;

(async () => {
  try {
    // ── the offer, as a pure function ──
    const s0 = { day: DAY, play: [{ sym: "PLAYA" }], playLeft: ["OLDX"] };
    const st = (list, sip) => ({ _wideScreen: { day: DAY, promoted: list }, _sip: sip || { day: DAY, scanned: true, cands: [{ sym: "CAT" }], carry: [{ sym: "BA" }] } });
    const off = (list, min, s, sip) => A.wideOffer(st(list, sip), s || s0, min).map(x => x.sym).join();
    H.ok(off([promo("10:02", "GS"), promo("10:03", "WMT")], 604) === "GS,WMT", "a fresh promotion is offered");
    { const o = A.wideOffer(st([promo("10:02", "GS")]), s0, 604)[0]; H.ok(o.sym === "GS" && o.group === "financials" && o.at === 602 && o.rvol === 2.6 && o.vl === 3.1 && o.mx === 1.4 && o.fo === 0.8, "with its sector, the minute and the screen's readings"); }
    H.ok(off([promo("9:50", "GS"), promo("10:02", "WMT")], 604) === "WMT" && off([promo("10:02", "GS")], 612.5) === "" && off([promo("10:02", "GS")], 612) === "GS", "a promotion more than ten minutes old when first seen is not offered (a restart, a late start: it is no longer news)");
    H.ok(off([promo("10:02", "AAPL"), promo("10:02", "SPY"), promo("10:02", "XLF"), promo("10:02", "QQQ"), promo("10:02", "PLAYA"), promo("10:02", "OLDX"), promo("10:02", "CAT"), promo("10:02", "BA"), promo("10:02", "bad1"), promo("10:02", "HD")], 604) === "HD",
      "never a name the agent already has (its funds, stocks, reference funds, today's or yesterday's stocks in play), nor one the stocks-in-play sleeve trades today, nor a malformed symbol");
    H.ok(off([promo("10:02", "GS")], 604, { day: "2026-12-10" }) === "" && A.wideOffer({ _wideScreen: { day: "2026-12-10", promoted: [promo("10:02", "GS")] }, _sip: { day: DAY, scanned: true } }, s0, 604).length === 0 && A.wideOffer({}, s0, 604).length === 0 && A.wideOffer(null, null, 604).length === 0, "another day's screen, or none, offers nothing");
    H.ok(off([promo("10:02", "GS")], 604, s0, { day: DAY, scanned: false, cands: [], carry: [] }) === "" && off([promo("10:02", "GS")], 604, s0, { day: "2026-12-10", scanned: true, cands: [], carry: [] }) === "", "until the stocks-in-play sleeve has picked today's names nothing is offered (one of these could be its own)");
    { const many = ["GS", "WMT", "HD", "CVX", "UNH", "KO", "PG", "T"].map(k => promo("10:02", k));
      H.ok(off(many, 604) === "GS,WMT,HD,CVX,UNH,KO" && off(many, 604, Object.assign({}, s0, { wide: [{ sym: "GS" }, { sym: "WMT" }, { sym: "HD" }, { sym: "CVX" }, { sym: "UNH" }] })) === "KO" && off(many, 604, Object.assign({}, s0, { wide: many.slice(0, 6).map(x => ({ sym: x.sym })) })) === "",
        "at most six a day, first come; one already offered is not offered again"); }

    // ── a day with no promotion: nothing changes ──
    let w = world({ script: () => D({}) });
    await w.run(540, 600);
    H.ok(!S(w).wide && w.modelCalls.every(c => c.packet.wide_screen === undefined && !c.packet.woken_by) && A.TRADABLE().length === 18 && !(S(w).wideWakes > 0), "with no promotion the packet has no wide_screen block, nothing is tradable beyond the usual and nobody is woken");

    // ── a promotion between two decisions: offered, shown, a wake, tradable ──
    w = world({ script: (p) => (p.woken_by && /wide screen/.test(p.woken_by) ? D({ orders: [order("GS", "long", 715)], reason: "GS on volume after a closer look" }) : D({})) });
    await w.run(540, 601.5);
    const n0 = w.modelCalls.length;
    screen(w, [promo("10:02", "GS")]);
    await w.run(602.2, 604.4);
    { const s = S(w), c = w.modelCalls[n0], pk = c && c.packet, tb = pk && pk.wide_screen;
      H.ok(s.wide && s.wide.length === 1 && s.wide[0].sym === "GS" && A.NAMES().includes("GS") && A.TRADABLE().includes("GS") && A.kindOfSym("GS") === "wide screen" && w.logs.some(l => /\[AGENT-SLEEVE\] wide screen: GS \(financials, 2\.6x usual volume, 3\.1x the list at 10:02, \+0\.8% from the open\) offered for today \(1 of at most 6\)/.test(l)),
        "the name is offered within the minute and is tradable for today", JSON.stringify(s.wide));
      H.ok(w.modelCalls.length === n0 + 1 && pk.time_et !== "10:05" && /^the wide screen has just named GS \(see wide_screen\): heavy volume, direction not judged$/.test(pk.woken_by) && s.wideWakes === 1 && s.wakes === 1 && w.logs.some(l => /woken early at 10:0\d: wide screen named GS/.test(l)),
        "the strong model is woken once, before the next five-minute decision, and told why without a direction", pk && pk.woken_by);
      H.ok(tb && tb.for_today_only === true && tb.unproven === true && tb.columns.join() === A.WIDE_COLS().join() && tb.columns[tb.columns.length - 1] === A.MOVE_COL && tb.rows.length === 1 && tb.rows[0][0] === "GS" && tb.rows[0][1] === "financials" && tb.rows[0][2] > 0 && tb.rows[0][tb.columns.indexOf("promoted_at")] === "10:02" && tb.rows[0][tb.columns.indexOf("rel_volume_then")] === 2.6 && tb.rows[0][tb.columns.indexOf("vs_list_then")] === 3.1 && tb.rows[0][tb.columns.indexOf("move_x_then")] === 1.4 && typeof tb.rows[0][tb.columns.indexOf("day_pct")] === "number" && s.ctx.GS && s.ctx.GS.prevClose > 0,
        "the packet carries one row for it: the price now, and the screen's readings at the minute it was named", JSON.stringify(tb));
      H.ok(s.book.GS && s.book.GS.dir === 1 && s.book.GS.qty >= 1 && s.book.GS.stop === 715, "an order in it is carried out like any stock: sized, with a stop", JSON.stringify(s.book.GS)); }
    await w.run(604.6, 611);
    { const later = w.modelCalls.filter(c => c.packet.time_et === "10:05" || c.packet.time_et === "10:10");
      H.ok(later.length === 2 && later.every(c => c.packet.wide_screen && c.packet.wide_screen.rows[0][0] === "GS" && !c.packet.woken_by) && S(w).wideWakes === 1, "it stays in the packet for the rest of the day and wakes nobody again"); }
    // a second name while entries are open: woken again; names arriving together share one wake
    screen(w, [promo("10:02", "GS"), promo("10:11", "WMT"), promo("10:11", "CVX")]);
    await w.run(611.2, 614.4);
    H.ok(S(w).wide.map(x => x.sym).join() === "GS,WMT,CVX" && S(w).wideWakes === 2 && w.modelCalls.filter(c => /wide screen has just named WMT, CVX/.test(c.packet.woken_by || "")).length === 1, "two names in the same minute share one wake");
    { const pk = w.modelCalls[w.modelCalls.length - 1].packet, g = pk.book_as_one_position || pk.book || {}, txt = JSON.stringify(pk);
      H.ok(K.groupOf("GS") === "financials" && K.groupOf("ORCL") === "big tech" && K.groupOf("WMT") === "staples" && K.groupOf("AAPL") === "big tech" && K.groupOf("ZZZZ") === "stocks in play" && /"financials"/.test(txt) && g !== null,
        "in the exposure table a wide-screen name counts in its own sector (the screen's tech with big tech)"); }
    // the day file
    { const dj = JSON.parse(A.eodFiles(S(w), w.state._agentSleeveMem).find(x => /agent-day/.test(x.filename)).text);
      H.ok(dj.setup.wide_screen_today.length === 3 && dj.setup.wide_screen_today[0].symbol === "GS" && dj.setup.wide_screen_today[0].sector === "financials" && dj.setup.wide_screen_today[0].promoted_at === "10:02" && dj.setup.wide_screen_wakes === 2, "the day file lists what was offered and how often it woke the model"); }

    // ── the wake allowance ──
    w = world({ script: () => D({}) });
    await w.run(540, 601.5);
    { const names = ["GS", "WMT", "CVX", "UNH", "HD", "KO"]; const list = [];
      for (let i = 0; i < names.length; i++) { const m = 602 + i * 6; list.push(promo(hm(m), names[i])); screen(w, list.slice()); await w.run(m + 0.2, m + 5.9); }
      H.ok(S(w).wide.length === 6 && S(w).wideWakes === 4 && w.modelCalls.filter(c => /wide screen has just named/.test(c.packet.woken_by || "")).length === 4 && w.modelCalls[w.modelCalls.length - 1].packet.wide_screen.rows.length === 6,
        "at most four wakes a day from the screen: the fifth and sixth names simply appear at the next decision", `${S(w).wide.length} offered, ${S(w).wideWakes} wakes`); }

    // ── a promotion that lands just before a five-minute decision: shown there, no extra call ──
    w = world({ script: () => D({}) });
    await w.run(540, 604.2);
    { const n = w.modelCalls.length; screen(w, [promo("10:04", "GS")]); await w.run(604.6, 606);
      H.ok(S(w).wide.length === 1 && w.modelCalls.length === n + 1 && w.modelCalls[n].packet.time_et === "10:05" && !w.modelCalls[n].packet.woken_by && w.modelCalls[n].packet.wide_screen.rows[0][0] === "GS" && !(S(w).wideWakes > 0), "a name that arrives just before a decision is in that decision; no wake is spent"); }

    // ── after entries close, and when switched off ──
    w = world({ script: () => D({}) });
    await w.run(540, A.CFG.NO_ENTRY_FROM + 1);
    screen(w, [promo(hm(A.CFG.NO_ENTRY_FROM), "GS")]); await w.run(A.CFG.NO_ENTRY_FROM + 1.2, A.CFG.NO_ENTRY_FROM + 4);
    H.ok(!S(w).wide, "nothing is offered once new entries are closed for the day");
    { const was = A.CFG.WIDE_ENABLED; A.CFG.WIDE_ENABLED = false;
      w = world({ script: () => D({}) }); await w.run(540, 601.5); const n = w.modelCalls.length; screen(w, [promo("10:02", "GS")]); await w.run(602.2, 606);
      H.ok(!S(w).wide && w.modelCalls.length === n + 1 && w.modelCalls[n].packet.wide_screen === undefined && !A.TRADABLE().includes("GS"), "switched off, the agent sees and trades nothing of the screen");
      A.CFG.WIDE_ENABLED = was; }

    // ── a restart keeps the day's names ──
    w = world({ script: () => D({}) });
    await w.run(540, 601.5); screen(w, [promo("10:02", "GS")]); await w.run(602.2, 604);
    A.setPlay(null); H.ok(!A.TRADABLE().includes("GS"), "(the in-memory list cleared, as after a restart)");
    await w.run(604.2, 606);
    H.ok(A.TRADABLE().includes("GS") && S(w).wide.length === 1 && w.modelCalls[w.modelCalls.length - 1].packet.wide_screen.rows[0][0] === "GS", "the day's names live in the saved state: after a restart they are still tradable and still shown");

    // ── the no-chase gate covers a wide-screen name (Harrison on the gate, 12/29: "lets keep it on") ──
    { const mv = {}; for (let e = 585; e <= 960; e += 15) mv[e] = 0.002;                                     // GS usually stands 0.2% from its open
      const upFast = (sm) => 500 * (1 + 0.0003 * Math.max(0, sm - 570));                                    // today: +0.96% by 10:02, 4.8x its usual
      w = world({ pxFor: { GS: upFast }, script: (p) => (p.woken_by && /wide screen/.test(p.woken_by) ? D({ orders: [order("GS", "long", 495)], reason: "with the move" }) : p.time_et === "10:05" ? D({ orders: [order("GS", "short", 512)], reason: "against the move" }) : D({})) });
      w.state._wideBase = { day: DAY, bases: { GS: { n: 14, cum: {}, mv } } };
      await w.run(540, 601.5); screen(w, [promo("10:02", "GS")]); await w.run(602.2, 606);
      const s = S(w), wk = w.modelCalls.find(c => /wide screen/.test(c.packet.woken_by || "")), tb = wk.packet.wide_screen, mx = tb.rows[0][tb.columns.indexOf(A.MOVE_COL)], l = s.log.join(" || ");
      H.ok(A._runBase().day === DAY && mx > 4 && mx < 5.5, "the table shows the move against the usual now, from the screen's own baseline", String(mx));
      H.ok(/long GS \(not done: GS is \+0\.9\d% from its open, 4\.\dx its usual move by 10:02: an entry with a move of 2x or more is refused/.test(l) && s.book.GS && s.book.GS.dir === -1 && (s.chased || []).some(c => c.sym === "GS" && c.dir === 1),
        "an entry WITH a 2x move in a wide-screen name is refused and recorded for the gate's own test; an entry against it is taken", l.slice(-600)); }

    // ── what the model is told ──
    H.ok(/THE WIDE SCREEN\. Code watches \d+ large companies outside your twelve, in every sector\./.test(A.SYSTEM.decide) && /each was trading at its own usual volume or more AND at twice the typical name on that list/.test(A.SYSTEM.decide) && /Heavy volume says something is happening, not which way\nit goes next, and this screen is new and unproven: treat a row as a place to look, not a signal\. Ask for a closer look before the first\ntrade in one\. The no-chase rule applies to them as to your own stocks\./.test(A.SYSTEM.decide) && !/THE WIDE SCREEN/.test(A.SYSTEM.fast || "") && !/THE WIDE SCREEN/.test(A.SYSTEM.plan || "") ,
      "the instructions say what the table is, that volume gives no direction, that the screen is unproven, and to look before the first trade");
  } catch (e) { H.ok(false, "agentwide.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
