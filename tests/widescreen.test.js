// 12/29 (Harrison: "is there a way to show the stocks without using tokens? ... is there a way we can use that prebuilt
// plumbing" ... "every 5 minutes feels like way to long for each scan" ... "lets go ahead and get a prototype for today").
// The wide screen, step 1: code watches a wide list of large caps once a minute and logs what it WOULD promote. Shadow:
// no order, no model call, nothing in the agent's packet. Checked here on made-up bars: the two readings, the promotion
// rule, the files, the loop (late bars, a restart, a failed read, a closed day), and that nothing reaches the agent.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs"), path = require("path");
const W = require("../wideScreen");
const PACE0 = W.CFG.CHUNK_PACE_MS; W.CFG.CHUNK_PACE_MS = 0;                 // no pause between requests in a test (one check below turns it on)
const DAY = "2026-12-11";                                                   // a Friday; winter time (ET = UTC - 5)
const ms = (day, min) => Date.parse(`${day}T00:00:00-05:00`) + min * 60000, iso = (day, min) => new Date(ms(day, min)).toISOString();
// weekdays before DAY, newest last
const back = (n) => { const out = []; let t = Date.parse(DAY + "T12:00:00Z"); while (out.length < n) { t -= 86400000; const d = new Date(t), dow = d.getUTCDay(); if (dow !== 0 && dow !== 6) out.unshift(d.toISOString().slice(0, 10)); } return out; };
// one session of 15-minute bars: vol per bar, and a close that drifts `drift` (fraction of the open) per bar
const sess15 = (day, vol, drift, open = 100) => { const b = []; for (let m = 570, i = 1; m < 960; m += 15, i++) b.push({ t: iso(day, m), o: i === 1 ? open : open * (1 + drift * (i - 1)), c: open * (1 + drift * i), v: vol }); return b; };
// today's 1-minute bars from 9:30 up to (not including) minute `to`: volFn(m) per minute, priceFn(m) the close
const mins1 = (to, volFn, priceFn, open = 100) => { const b = []; for (let m = 570; m < to; m++) b.push({ t: iso(DAY, m), o: m === 570 ? open : priceFn(m - 1), c: priceFn(m), v: volFn(m) }); return b; };

(async () => {
  const RealDate = Date;
  try {
    // ── the list ──
    const A = require("../agentSleeve");
    const own = new Set([...A.CFG.UNIVERSE, ...A.CFG.STOCKS, ...A.CFG.WATCH, ...A.CFG.OPT_ON, A.CFG.CONTEXT]);
    H.ok(W.SYMS.length >= 70 && new Set(W.SYMS).size === W.SYMS.length && W.SYMS.every(k => /^[A-Z]{1,5}$/.test(k) && W.GROUP_OF[k]), "about 85 symbols, none twice, each with a sector");
    H.ok(!W.SYMS.some(k => own.has(k)), "none is already one of the agent's own stocks, funds or reference funds");
    H.ok(Object.keys(W.GROUPS).length >= 9 && W.GROUPS.tech.length / W.SYMS.length < 0.25, "every sector is there and tech is under a quarter of the list");

    // ── the baseline ──
    const days = back(20), hist = [];
    for (const d of days) hist.push(...sess15(d, 1500, 0.001));                                            // 1,500 a bar = 100 a minute; +0.1% of the open per bar
    hist.push({ t: iso(days[19], 500), o: 100, c: 100, v: 999999 }, ...sess15(DAY, 9e9, 0.5));          // a pre-market bar and today itself: both ignored
    const base = W.baselineOf(hist, DAY);
    H.ok(base && base.n === 14 && base.cum[585] === 1500 && base.cum[960] === 39000 && Math.abs(base.mv[585] - 0.001) < 1e-9 && Math.abs(base.mv[960] - 0.026) < 1e-9,
      "the baseline is the last 14 full sessions before today: average volume to each bar close and average absolute move from the open");
    const full = days.filter(d => require("../tradingTime").sessionMinutes(d) === 390);
    H.ok(full.length < days.length && W.baselineOf(hist.filter(b => b.t.slice(0, 10) >= full[full.length - 7]), DAY) === null, "a holiday and a half day are not sessions; with fewer than 8 full sessions there is no baseline");
    H.ok(W.usualAt(base.cum, 585) === 1500 && W.usualAt(base.cum, 580) === 1000 && W.usualAt(base.cum, 592) === 1500 + 1500 * 7 / 15 && W.usualAt(base.cum, 570) === null && W.usualAt(base.cum, 960) === 39000 && W.usualAt(base.cum, 961) === null,
      "inside a bar the usual value is a straight line between the bar closes (0 at the open); nothing before the open or after the close");

    // ── today ──
    const flat = (m) => 100, up = (m) => 100 * (1 + 0.0004 * (m - 569));
    const dA = W.dayOf([...mins1(700, () => 300, up).reverse(), { t: iso(DAY, 560), o: 90, c: 90, v: 5e6 }, { t: iso(days[19], 600), o: 1, c: 1, v: 1 }], DAY);
    H.ok(dA && dA.open === 100 && dA.mins.length === 130 && dA.mins[0].e === 571 && dA.mins[0].cum === 300 && dA.mins[129].cum === 39000, "today is the regular session only, in time order whatever order the bars came in; the open is the first bar's open");
    const rA = W.reading(dA, base, 600);
    H.ok(rA && rA.rel_volume === 3 && rA.from_open_pct === 1.2 && rA.move_x === 6 && rA.p === +(up(599)).toFixed(10) * 1, "rel_volume = volume so far / usual to the same minute; move_x = move from the open / usual move by then");
    const dDown = W.dayOf(mins1(700, () => 100, (m) => 100 * (1 - 0.0002 * (m - 569))), DAY);
    H.ok(W.reading(dDown, base, 600).move_x === -3 && W.reading(dDown, base, 600).rel_volume === 1, "a fall is a negative move_x; usual volume reads 1");

    // ── promotions ──
    const dB = W.dayOf(mins1(700, () => 100, flat), DAY);                                                   // usual volume: never
    // C: 2.05x at 9:45 on one burst, back under 2x a minute later, then twice two heavy minutes from 10:30
    const cVol = (m) => (m < 585 ? 205 : m >= 630 && m < 700 ? 600 : 10), dC = W.dayOf(mins1(700, cVol, flat), DAY);
    // the crowd: five names at exactly their usual volume, so the list's median is 1 and vs_list equals rel_volume
    W.CFG.MED_MIN = 5;
    const crowd = (o, b, to = 700) => { for (let i = 1; i <= 5; i++) { o["F" + i] = W.dayOf(mins1(to, () => 100, flat), DAY); b["F" + i] = base; } return o; };
    const bases = { AAA: base, BBB: base, CCC: base }, dset = crowd({ AAA: dA, BBB: dB, CCC: dC }, bases);
    H.ok(W.medianAt(dset, bases, 600) === 1 && W.medianAt({ AAA: dA, BBB: dB }, bases, 600) === null, "the list's median volume reading at a minute; with too few names there is none");
    const pr = W.promotions(dset, bases, 700);
    H.ok(pr.length === 2 && pr[0].sym === "AAA" && pr[0].m === 586 && pr[0].rel_volume === 3 && pr[0].vs_list === 3 && pr[0].list_median === 1, "three times the list's volume from the open: promoted at 9:46, the second minute it held (never before 9:45)");
    const rc585 = W.reading(dC, base, 585), rc586 = W.reading(dC, base, 586);
    H.ok(rc585.rel_volume >= 2 && rc586.rel_volume < 2 && pr[1].sym === "CCC" && pr[1].m > 630 && W.reading(dC, base, pr[1].m - 1).rel_volume >= 2 && W.reading(dC, base, pr[1].m - 2).rel_volume < 2,
      "one minute over the line is not a promotion: it must hold two minutes running (CCC: over at 9:45, under at 9:46, promoted only once it held later)");
    H.ok(!pr.some(p => p.sym === "BBB") && W.promotions(dset, bases, 585).length === 0 && W.promotions(dset, bases, 586).length === 1, "usual volume is never promoted; the list as of a minute holds only what had happened by then");
    { const gap = { open: dA.open, mins: dA.mins.filter(x => x.e !== 586) };                                 // no bar closed at 9:46
      H.ok(W.promotions(crowd({ AAA: gap }, {}), bases, 700)[0].m === 587, "a minute with no bar neither counts nor breaks the run"); }
    { const was = W.CFG.MAX_DAY; W.CFG.MAX_DAY = 1; const one = W.promotions(dset, bases, 700); W.CFG.MAX_DAY = was;
      H.ok(one.length === 1 && one[0].sym === "AAA", "at most MAX_DAY a day, first come"); }
    { const late = W.dayOf(mins1(960, (m) => (m < 935 ? 100 : 20000), flat), DAY);
      H.ok(W.promotions(crowd({ AAA: late }, {}, 960), bases, 960).length === 0, "nothing is promoted after 15:30"); }
    { const b2 = { AAA: base, DDD: base }, two = W.promotions(crowd({ AAA: dA, DDD: W.dayOf(mins1(700, () => 500, flat), DAY) }, b2), b2, 700);
      H.ok(two.length === 2 && two[0].sym === "DDD" && two[1].sym === "AAA" && two[0].m === two[1].m, "two in the same minute: the heavier volume first"); }
    // the crowd decides: a quiet market and a busy one
    { const q = {}, qb = {}; for (let i = 1; i <= 6; i++) { q["Q" + i] = W.dayOf(mins1(700, () => 50, flat), DAY); qb["Q" + i] = base; }                 // everyone at half volume
      q.HOT = W.dayOf(mins1(700, () => 120, flat), DAY); qb.HOT = base; q.WARM = W.dayOf(mins1(700, () => 90, flat), DAY); qb.WARM = base;
      const pq = W.promotions(q, qb, 700);
      H.ok(pq.length === 1 && pq[0].sym === "HOT" && pq[0].rel_volume === 1.2 && pq[0].vs_list === 2.4 && pq[0].list_median === 0.5, "a quiet day (12/29: the whole list near 0.6x): a name at 1.2x its usual is 2.4x the crowd and is promoted; one at 0.9x is 1.8x the crowd but under its own usual volume and is not", JSON.stringify(pq.map(x => [x.sym, x.rel_volume, x.vs_list])));
      const bz = {}, bb = {}; for (let i = 1; i <= 6; i++) { bz["B" + i] = W.dayOf(mins1(700, () => 250, flat), DAY); bb["B" + i] = base; }             // everyone at 2.5x (an expiry, a rebalance)
      bz.REAL = W.dayOf(mins1(700, () => 600, flat), DAY); bb.REAL = base;
      const pb = W.promotions(bz, bb, 700);
      H.ok(pb.length === 1 && pb[0].sym === "REAL" && pb[0].rel_volume === 6 && pb[0].vs_list === 2.4, "a day the whole market trades 2.5x its usual: nobody is promoted for that alone, only the name at twice the crowd", JSON.stringify(pb.map(x => [x.sym, x.rel_volume, x.vs_list]))); }

    // ── the files ──
    const whole = { AAA: W.dayOf(mins1(960, () => 300, up), DAY), BBB: W.dayOf(mins1(960, () => 100, flat), DAY), DWN: W.dayOf(mins1(960, () => 300, (m) => 100 * (1 - 0.0004 * (m - 569))), DAY) };
    const wb = { AAA: base, BBB: base, DWN: base }; crowd(whole, wb, 960); const wp = W.promotions(whole, wb, 960);
    const tab = W.tableCSV(DAY, whole, wb, wp, 960).trim().split("\n").map(l => l.split(",")), pc = W.promoCSV(DAY, whole, wp, 960).trim().split("\n").map(l => l.split(","));
    const col = (t, n) => t[0].indexOf(n), rowOf = (t, time, sym) => t.find(r => r[1] === time && r[2] === sym);
    H.ok(tab[0].join(",") === W.TABLE_COLS.join(",") && tab.length === 1 + 12 * 8 && rowOf(tab, "10:00", "AAA")[col(tab, "rel_volume")] === "3" && rowOf(tab, "10:00", "AAA")[col(tab, "vs_list")] === "3" && rowOf(tab, "10:00", "BBB")[col(tab, "vs_list")] === "1" && rowOf(tab, "10:00", "AAA")[col(tab, "promoted_at")] === "9:46" && rowOf(tab, "10:00", "BBB")[col(tab, "promoted_at")] === "",
      "the table has one row a symbol at each half-hour check from 10:00 to 15:30, with the readings and when it was promoted");
    { const r = rowOf(tab, "10:00", "AAA"), p0 = up(599), want = (m) => String(Math.round((up(m - 1) / p0 - 1) * 10000) / 100);
      H.ok(r[col(tab, "next_30min_pct")] === want(630) && r[col(tab, "next_60min_pct")] === want(660) && r[col(tab, "to_close_pct")] === want(960) && rowOf(tab, "15:30", "AAA")[col(tab, "next_60min_pct")] === "" && rowOf(tab, "15:30", "AAA")[col(tab, "next_30min_pct")] === want2(930, 960),
        "each row carries what the price did over the next 30 and 60 minutes and to the close; a window that runs past the close is blank");
      function want2(a, b) { return String(Math.round((up(b - 1) / up(a - 1) - 1) * 10000) / 100); } }
    { const a = pc.find(r => r[2] === "AAA"), d = pc.find(r => r[2] === "DWN"), c = (n) => pc[0].indexOf(n);
      H.ok(pc[0].join(",") === W.PROMO_COLS.join(",") && pc.length === 3 && +a[c("next_30min_pct")] > 0 && a[c("with_move_30min_pct")] === a[c("next_30min_pct")] && +d[c("next_30min_pct")] < 0 && +d[c("with_move_30min_pct")] === -(+d[c("next_30min_pct")]) && +d[c("with_move_to_close_pct")] > 0,
        "the promoted file scores each name in the direction it was already moving: a faller that kept falling counts as with the move"); }
    { const part = W.tableCSV(DAY, whole, wb, wp, 640).trim().split("\n").map(l => l.split(","));
      H.ok(part.length === 1 + 2 * 8 && rowOf(part, "10:00", "AAA")[col(part, "next_30min_pct")] !== "" && rowOf(part, "10:30", "AAA")[col(part, "next_30min_pct")] === "" && rowOf(part, "10:00", "AAA")[col(part, "to_close_pct")] === "",
        "written before the close, the files hold only what has happened: no forward figure is made from bars that do not exist yet"); }

    // ── the loop ──
    W.CFG.MED_MIN = 20;
    let NOW = ms(DAY, 600) + 10000;                                                                         // 10:00:10 ET
    global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
    const calls = []; let fail = false, lateHeld = true;
    const histAll = {}; for (const k of W.SYMS) histAll[k] = hist;
    const todayOf = (k, upTo) => (k === "GS" ? mins1(upTo, () => 300, up) : k === "WMT" ? mins1(upTo, (m) => (m >= 615 ? 2000 : 100), flat).filter(b => !(lateHeld && b.t === iso(DAY, 616))) : k === "ZZZZ" ? [] : mins1(upTo, () => 100, flat));
    W._setFetch(async (syms, a, b, tf) => {
      calls.push({ n: syms.length, a, b, tf }); if (fail) throw new Error("bars HTTP 500");
      const out = {}, upTo = Math.floor((RealDate.parse(b) - ms(DAY, 0)) / 60000);
      for (const k of syms) out[k] = tf === "15Min" ? histAll[k].filter(x => x.t < b && x.t >= a) : todayOf(k, upTo).filter(x => x.t >= a && x.t <= b);
      return out;
    });
    W._reset();
    const state = {}, logs = [], dirty = []; const dep = () => ({ state, logEvent: (t, l) => logs.push(t + " " + l), markDirty: () => dirty.push(1), now: NOW });
    await W.tick(dep());
    const nOf = (tf) => calls.filter(c => c.tf === tf).length, B = Math.ceil(W.SYMS.length / W.CFG.BASE_CHUNK), D = Math.ceil(W.SYMS.length / W.CFG.DAY_CHUNK);
    H.ok(nOf("15Min") === B && nOf("1Min") === D && calls.every(c => c.n <= (c.tf === "15Min" ? W.CFG.BASE_CHUNK : W.CFG.DAY_CHUNK)) && calls.filter(c => c.tf === "1Min").every(c => c.a === iso(DAY, 570)) && calls.reduce((a, c) => a + (c.tf === "15Min" ? c.n : 0), 0) === W.SYMS.length,
      "the first minute reads the baseline and today from the open a few symbols at a time (12/29: one request for all 85 stopped at the reader's page cap with 39 read)");
    H.ok(state._wideBase && state._wideBase.day === DAY && Object.keys(state._wideBase.bases).length === W.SYMS.length - 0 && Number.isInteger(state._wideBase.bases.GS.cum[585]), "the baseline is kept in the saved state");
    H.ok(state._wideScreen && state._wideScreen.day === DAY && state._wideScreen.at === "10:00" && state._wideScreen.symbols === W.SYMS.length && state._wideScreen.promoted.length === 1 && state._wideScreen.promoted[0].sym === "GS" && state._wideScreen.promoted[0].at === "9:46" && dirty.length === 2,
      "the state holds the day's promotions so far (GS, at 9:46)");
    H.ok(logs.some(l => /\[WIDE-SCREEN\] baseline: \d+ of \d+ symbols .* reads bars only: no order, no model call/.test(l)) && logs.some(l => /\[WIDE-SCREEN\] 10:00 top by volume: GS 3x \+1\.2%.* \| list median 1x \| \d+ symbols read, 1 promoted so far/.test(l)) && !logs.some(l => /promoted GS/.test(l)),
      "the half-hour line names the top by volume; a promotion from before this process started is not announced again (the process before it logged it)");
    await W.tick(dep()); NOW += 20000; await W.tick(dep());
    const n1 = calls.length; H.ok(calls.length === B + D, "nothing more is read in the same minute");
    NOW = ms(DAY, 601) + 3000; await W.tick(dep());
    H.ok(calls.length === n1, "nor in the first seconds of a minute, before its bar is out");
    NOW = ms(DAY, 601) + 8000; await W.tick(dep());
    H.ok(calls.length === n1 + 1 && calls[n1].a === iso(DAY, 599 - 4) && calls[n1].tf === "1Min" && calls[n1].n === W.SYMS.length, "each later minute is one request for the whole list: the new minute and the last four again");
    // WMT turns heavy at 10:15; its 10:16 bar is published late
    for (let m = 602; m <= 622; m++) { NOW = ms(DAY, m) + 8000; if (m === 621) lateHeld = false; await W.tick(dep()); }
    const wl = logs.filter(l => /\] promoted WMT/.test(l));
    H.ok(wl.length === 1 && /promoted WMT \(staples\) at 10:\d\d: [\d.]+x its usual volume, [\d.]+x the list's median \(1x\), \+0% from the open.* at 100 \| 2 of at most 12 today/.test(wl[0]), "a new promotion is logged once, the minute it happens, with its volume, its move and its place in the day's count");
    { const d = W.dayOf(Object.values({}), DAY); H.ok(d === null, "no bars, no day"); }
    H.ok(state._wideScreen.promoted.length === 2 && state._wideScreen.symbols === W.SYMS.length, "a bar that arrived late is in the day (the re-read picked it up)");
    // a restart: everything is read again and nothing old is announced
    { const n0 = logs.filter(l => /\] promoted /.test(l)).length; W._reset(); NOW = ms(DAY, 640) + 8000; await W.tick(dep());
      const c0 = calls.length - 0;
      H.ok(logs.filter(l => /\] promoted /.test(l)).length === n0 && state._wideScreen.promoted.length === 2 && calls[calls.length - 1].a === iso(DAY, 570) && !calls.slice(-D).some(c => c.tf === "15Min") && calls.slice(-D).every(c => c.tf === "1Min") && calls[calls.length - D - 1].tf === "1Min" && c0 > 0,
        "after a restart the day is read again from the open, the baseline comes from the saved state (not read again), the promotions are the same and none is logged twice"); }
    // one chunk of a long read fails: the rest stands; too few symbols and the baseline is read again
    { const real = W.fetchChunked; let k = 0; W._setFetch(async (syms) => { k++; if (k === 2) throw new Error("bars HTTP 429"); const o = {}; for (const x of syms) o[x] = [1]; return o; });
      const r = await real(W.SYMS, "a", "b", "15Min", 8); H.ok(r.failed.length === 8 && Object.keys(r.bars).length === W.SYMS.length - 8, "a failed request loses its own few symbols, not the read");
      W._setFetch(async () => { throw new Error("bars HTTP 500"); }); let threw = null; try { await real(W.SYMS, "a", "b", "15Min", 8); } catch (e) { threw = e; } H.ok(threw && /500/.test(threw.message), "every request failing is a failed read"); }
    W._setFetch(async (syms, a, b, tf) => {
      calls.push({ n: syms.length, a, b, tf }); if (fail) throw new Error("bars HTTP 500");
      const out = {}, upTo = Math.floor((RealDate.parse(b) - ms(DAY, 0)) / 60000);
      for (const k of syms) out[k] = tf === "15Min" ? histAll[k].filter(x => x.t < b && x.t >= a) : todayOf(k, upTo).filter(x => x.t >= a && x.t <= b);
      return out;
    });
    // a failed read
    { fail = true; const w0 = logs.filter(l => /^warn/.test(l)).length; NOW = ms(DAY, 641) + 8000; await W.tick(dep()); NOW = ms(DAY, 642) + 8000; await W.tick(dep());
      H.ok(logs.filter(l => /^warn .*\[WIDE-SCREEN\] this minute's read failed \(bars HTTP 500\); it reads again next minute/.test(l)).length === 1 && logs.filter(l => /^warn/.test(l)).length === w0 + 1, "a failed read is said once, not every minute");
      fail = false; NOW = ms(DAY, 643) + 8000; await W.tick(dep()); H.ok(state._wideScreen.at === "10:43", "and the next good minute carries on"); }
    // the files at the end of the day
    { NOW = ms(DAY, 961) + 30000; const n = calls.length, fl = await W.eodFiles(DAY, NOW);
      H.ok(fl.length === 2 && fl[0].filename === `argo-widescreen-${DAY}.csv` && fl[1].filename === `argo-widescreen-promoted-${DAY}.csv` && calls.length === n + D && calls[n].a === iso(DAY, 570) && fl[0].text.split("\n").length > 12 * 70 && /,GS,financials,/.test(fl[1].text) && /,WMT,staples,/.test(fl[1].text),
        "the EOD files are made from one whole re-read of the day: the half-hour table and the promoted list"); }
    // 12/29 evening: the baseline is read before the open, and long reads pause between requests
    { W._reset(); const st2 = {}, n = calls.length; NOW = ms("2026-12-14", 545) + 8000;
      const hist14 = {}; for (const k of W.SYMS) hist14[k] = hist; const keep = W._setFetch;
      await W.tick({ state: st2, logEvent: (t, l) => logs.push(t + " " + l), markDirty: () => {}, now: NOW });
      const pre = calls.slice(n);
      H.ok(PACE0 === 250 && W.CFG.BASE_FROM === 540 && pre.length === Math.ceil(W.SYMS.length / W.CFG.BASE_CHUNK) && pre.every(c => c.tf === "15Min") && st2._wideBase && st2._wideBase.day === "2026-12-14" && !st2._wideScreen,
        "at 9:05 ET the baseline is read and saved, and nothing else: no minute bars before the open", `${pre.length} ${pre.map(c => c.tf).join().slice(0, 40)}`);
      NOW = ms("2026-12-14", 520) + 8000; const n1 = calls.length; W._reset(); await W.tick({ state: {}, logEvent: () => {}, now: NOW }); H.ok(calls.length === n1, "before 9:00 nothing is read");
      W._reset(); NOW = ms("2026-12-14", 572) + 8000; const n2 = calls.length; await W.tick({ state: st2, logEvent: () => {}, markDirty: () => {}, now: NOW });
      H.ok(calls.slice(n2).length === Math.ceil(W.SYMS.length / W.CFG.DAY_CHUNK) && calls.slice(n2).every(c => c.tf === "1Min"), "after the open the saved baseline is used: the first minute reads only today's bars");
      void keep; }
    { W.CFG.CHUNK_PACE_MS = 15; const t0 = RealDate.now(); let k = 0; W._setFetch(async (syms) => { k++; const o = {}; for (const x of syms) o[x] = []; return o; });
      await W.fetchChunked(W.SYMS.slice(0, 24), "a", "b", "15Min", 8); const dt = RealDate.now() - t0; W.CFG.CHUNK_PACE_MS = 0;
      H.ok(k === 3 && dt >= 25 && dt < 2000, "a long read pauses between its requests (not before the first)", `${k} ${dt}`); }
    W._setFetch(async (syms, a, b, tf) => {
      calls.push({ n: syms.length, a, b, tf }); if (fail) throw new Error("bars HTTP 500");
      const out = {}, upTo = Math.floor((RealDate.parse(b) - ms(DAY, 0)) / 60000);
      for (const k of syms) out[k] = tf === "15Min" ? histAll[k].filter(x => x.t < b && x.t >= a) : todayOf(k, upTo).filter(x => x.t >= a && x.t <= b);
      return out;
    });
    // closed days, the hours outside the session
    { const n = calls.length; W._reset(); NOW = ms("2026-12-12", 700) + 8000; await W.tick(dep()); NOW = ms("2026-12-25", 700) + 8000; await W.tick(dep()); NOW = ms("2026-12-14", 530) + 8000; await W.tick(dep()); NOW = ms("2026-12-14", 1000) + 8000; await W.tick(dep());
      H.ok(calls.length === n && (await W.eodFiles("2026-12-25", NOW)).length === 0, "nothing is read on a weekend, a holiday, before 9:00 or after the close"); }
    H.ok(W.status(state).offered_to_agent === true && W.status(state).promoted === 2 && W.status({}).day === null, "the health line says how many it has promoted and whether the agent is offered them");

    // ── nothing reaches the agent, nothing reaches the broker ──
    const src = fs.readFileSync(path.join(__dirname, "..", "wideScreen.js"), "utf8"), ag = fs.readFileSync(path.join(__dirname, "..", "agentSleeve.js"), "utf8"), sv = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8"), rp = fs.readFileSync(path.join(__dirname, "..", "reporting.js"), "utf8");
    H.ok(!/\/orders|\.post\(|\.del\(|api\.anthropic|executeTrade|closePosition/.test(src), "the screen has no way to place an order or call a model: it reads bars");
    H.ok((ag.match(/state\._wideScreen/g) || []).length === 1 && /function wideOffer\(state, s, min\) \{\n  const w = state && state\._wideScreen;/.test(ag) && !/require\("\.\/wideScreen"\)\.(tick|eodFiles|promotions)/.test(ag), "the agent's code reads the screen in one place only: the day's promotions, through wideOffer (step 2, tests/agentwide.test.js)");
    H.ok(/if \(isShuttingDown \|\| HANDOFF\.isHeld\(\)\) return; WS\.tick\(/.test(sv) && /wideScreen: \(\(\) => \{ try \{ return require\("\.\/wideScreen"\)\.status\(state\)/.test(sv), "the server runs it behind the hand-off guard and shows its status on the health route");
    H.ok(/Promise\.race\(\[require\('\.\/wideScreen'\)\.eodFiles\(_wsDay, Date\.now\(\), state\), new Promise\(r => setTimeout\(\(\) => r\(\[\]\), 45000\)\)\]\)/.test(rp), "the EOD mail waits at most 45 seconds for its files");
  } catch (e) { H.ok(false, "widescreen.test crashed: " + (e && e.stack || e)); }
  global.Date = RealDate;
  H.done();
})();
