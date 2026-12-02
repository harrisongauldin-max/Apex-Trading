// Flow harness v1.5 (12/1): T12 last half hour by dealer gamma, T13 noise-area momentum on low- vs high-gamma days.
// Synthetic markets with a KNOWN, gamma-dependent effect planted — the tests must find it, and must not find one that isn't there.
"use strict";
const H = require("./helpers"); H.quiet();
const FB = require(H.R("flowBacktest.js"));

let seed = 777; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
function iso(day, m) {
  const [y, mo, d] = day.split("-").map(Number);
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, mo - 1, d, Math.floor(m / 60) + off, m % 60)).toISOString(); const p = FB.etParts(t); if (p.day === day && p.m === m) return t; }
  throw new Error("tz");
}
function weekdays(from, n) { const out = []; let t = Date.parse(from + "T12:00:00Z"); while (out.length < n) { const dw = new Date(t).getUTCDay(); if (dw && dw < 6) out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; } return out; }
const ALL = weekdays("2015-01-02", 3000);                 // gamma file days (starts a year before the bars)
const DAYS = ALL.slice(300);                               // bar days: early 2016 to mid 2026, about 2,700 sessions
const LAST = DAYS[DAYS.length - 1];
// a gamma series that wanders, so its 252-day rank covers every fifth many times
const GEX = (() => { const o = {}; let x = 3; for (const d of ALL) { x = 0.9 * x + 0.3 + gauss() * 1.6; o[d] = x * 1e9; } return o; })();
const gs = FB.gammaState(GEX);
// a second series with NO day-to-day memory: yesterday's value says nothing about today's (for the look-ahead check)
const GEX_IID = (() => { const o = {}; for (const d of ALL) o[d] = gauss() * 1e9; return o; })(), gsIid = FB.gammaState(GEX_IID);

// planted: in the last half hour, low-gamma days continue the day's direction and high-gamma days reverse it (per 5-minute bar)
function market({ lowFollow = 0, highFade = 0, useSameDay = false, state = gs } = {}) {
  const bars = []; let px = 400;
  for (let k = 0; k < DAYS.length; k++) {
    const day = DAYS[k], prevC = px; let p = px * (1 + gauss() * 0.002);
    const st = useSameDay ? state.at(DAYS[k + 1] || "2099-01-01") : state.at(day);     // useSameDay: effect keyed to a value the test must NOT see
    for (let m = 570; m < 960; m += 5) {
      const o = p; let r = gauss() * 0.0008;
      if (m >= 930 && st) { const dir = Math.sign(o - prevC); if (st.pct < 0.2) r += lowFollow * dir; if (st.pct >= 0.8) r -= highFade * dir; }
      p = o * (1 + r);
      bars.push({ t: iso(day, m), o, h: Math.max(o, p) * 1.0002, l: Math.min(o, p) * 0.9998, c: p, v: 1000 });
    }
    px = p;
  }
  return FB.groupDays(bars);
}

// ───────── gammaState ─────────
{
  const a = gs.at(DAYS[500]), i = ALL.indexOf(DAYS[500]);
  let below = 0; for (let j = i - 1 - 252; j < i - 1; j++) if (GEX[ALL[j]] < GEX[ALL[i - 1]]) below++;
  H.ok(a && a.asOf === ALL[i - 1] && a.asOf < DAYS[500] && a.gex === GEX[ALL[i - 1]] && Math.abs(a.pct - below / 252) < 1e-12, "gamma for a day = the file's PRIOR day (known before the open), ranked against the 252 days before it", `${DAYS[500]} uses ${a && a.asOf}`);
  H.ok(gs.at(ALL[100]) === null && gs.at("2014-01-01") === null, "fewer than 200 prior days in the file -> no reading");
  const holed = Object.fromEntries(Object.entries(GEX).filter(([d]) => d < ALL[900] || d > ALL[915]));
  const g2 = FB.gammaState(holed);
  H.ok(g2.at(ALL[910]) === null && g2.at(ALL[901]) && g2.at(ALL[901]).asOf === ALL[899] && g2.at(ALL[917]), "a hole in the file: no stale value is carried more than 6 days");
  H.ok(FB.gammaState({}).n === 0 && FB.gammaState({ junk: 1, "2020-01-02": NaN }).n === 0, "empty or malformed input -> no series");
}

// ───────── T12 ─────────
const planted = market({ lowFollow: 0.0004, highFade: 0.0004 }), flat = market();
const leak = market({ lowFollow: 0.0004, highFade: 0.0004, useSameDay: true, state: gsIid }), noLeak = market({ lowFollow: 0.0004, highFade: 0.0004, state: gsIid });
{
  const r = FB.t12(planted, gs);
  H.ok(r.follow.grade === "PASS" && r.fade.grade === "PASS" && r.follow.full.mean > 10 && r.fade.full.mean > 10 && r.follow.halves.h1.n >= 100 && r.follow.halves.h2.n >= 100, "T12: planted follow-in-low / fade-in-high effect -> both arms PASS",
       `follow ${r.follow.full.mean.toFixed(1)} bp (t ${r.follow.full.t.toFixed(1)}, n ${r.follow.n}) · fade ${r.fade.full.mean.toFixed(1)} bp (t ${r.fade.full.t.toFixed(1)}, n ${r.fade.n})`);
  H.ok(Math.abs(r.midFollow.mean) < 3 && r.midFollow.n > r.follow.n, "T12: nothing planted in the middle three fifths -> about −2 bp (the cost)", `${r.midFollow.mean.toFixed(1)} bp, n ${r.midFollow.n}`);
  const z = FB.t12(flat, gs);
  H.ok(z.follow.grade === "fail" && z.fade.grade === "fail" && z.follow.full.mean < 1.5 && z.fade.full.mean < 1.5, "T12: no effect -> both arms fail, each losing about its 2 bp of costs", `follow ${z.follow.full.mean.toFixed(1)} bp · fade ${z.fade.full.mean.toFixed(1)} bp`);
  const lk = FB.t12(leak, gsIid), ok2 = FB.t12(noLeak, gsIid);
  H.ok(ok2.follow.grade === "PASS" && lk.follow.grade === "fail" && lk.fade.grade === "fail" && lk.follow.full.t < 2, "T12 no look-ahead: on a memoryless gamma series, an effect keyed to the prior close is found and one keyed to the SAME day's value is not", `prior-close t ${ok2.follow.full.t.toFixed(1)} · same-day t ${lk.follow.full.t.toFixed(1)}`);
  // arithmetic on one day: follow = dir x last-half-hour return - 2 bp; fade = the opposite - 2 bp
  const d = planted[700], a930 = FB.pxAt(d, 930), dir = Math.sign(a930.c - d.prevClose), lh = (d.close - a930.c) / a930.c;
  const one = FB.t12([d], gs), all = one.allFollow;
  H.ok(all.n === 1 && Math.abs(all.mean - (dir * lh * 1e4 - 2)) < 1e-9, "T12: one day by hand — direction (prior close to 15:30) x return (15:30 to close) − 2 bp");
  const short = FB.t12(planted.slice(0, 1500), gs);   // ends in 2021: the second half is thin
  H.ok(short.follow.grade === "INCOMPLETE" && short.fade.grade === "INCOMPLETE", "T12: fewer than 100 traded days in a half -> INCOMPLETE, never PASS");
  const none = FB.t12(planted, FB.gammaState({}));
  H.ok(none.note && none.follow.grade === "INCOMPLETE" && none.fade.grade === "INCOMPLETE", "T12: no gamma file -> not run");
}

// ───────── T13 ─────────
{
  const rowsOf = (lowBp, highBp) => DAYS.map(d => { const g = gs.at(d); return { date: d, ret: ((g && g.pct < 0.5 ? lowBp : highBp) + gauss() * 40) / 1e4 }; });
  const yes = FB.t13(rowsOf(9, 0), gs);
  H.ok(yes.grade === "PASS" && yes.full.diff > 5 && yes.full.t >= 2 && yes.sharpeLow >= 0.5 && yes.h1.diff > 0 && yes.h2.diff > 0, "T13: +9 bp a day planted on below-median-gamma days only -> PASS", `diff ${yes.full.diff.toFixed(1)} bp (t ${yes.full.t.toFixed(1)}), Sharpe low ${yes.sharpeLow.toFixed(2)} / high ${yes.sharpeHigh.toFixed(2)}`);
  const same = FB.t13(rowsOf(4, 4), gs);
  H.ok(same.grade === "fail" && Math.abs(same.full.t) < 2, "T13: the same return on both kinds of day -> fail (a good rule is not a gamma effect)", `diff ${same.full.diff.toFixed(1)} bp (t ${same.full.t.toFixed(1)})`);
  const weak = FB.t13(rowsOf(-2, -12), gs);
  H.ok(weak.grade === "fail" && weak.full.t >= 2 && weak.sharpeLow < 0.5, "T13: low-gamma days beat high-gamma days but are not worth trading on their own (Sharpe < 0.5) -> fail", `Sharpe low ${weak.sharpeLow.toFixed(2)}`);
  H.ok(FB.t13(rowsOf(9, 0), gs, false).grade === "not graded" && FB.t13(rowsOf(9, 0), gs, false).pass === false && FB.t13(rowsOf(9, 0).slice(0, 1300), gs).grade === "INCOMPLETE" && FB.t13(rowsOf(9, 0), FB.gammaState({})).note, "T13: SPY is reported, not graded; thin cells -> INCOMPLETE; no gamma file -> not run");
  H.ok(yes.thirds.length === 3 && yes.thirds[0].mean > yes.thirds[2].mean, "T13: the thirds are reported low -> high");
}

// ───────── run + report ─────────
{
  const barsOf = (days) => days.flatMap(d => d.bars.map(b => ({ t: iso(d.date, b.m), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })));
  const bars = { SPY: barsOf(planted), QQQ: barsOf(flat) };
  const base = FB.run(bars, {}, null, { asOf: LAST }), res = FB.run(bars, {}, null, { asOf: LAST, gex: GEX });
  // v1.7: in run(), T13F is on QQQ only and counts only sessions after 12/1/2026 (the 2016-2026 result does not leak in)
  H.ok(res.tickers.QQQ.T13F && res.tickers.QQQ.T13F.forward && res.tickers.QQQ.T13F.grade === "INCOMPLETE" && res.tickers.QQQ.T13F.n <= DAYS.filter(d => d > "2026-12-01").length && res.tickers.QQQ.T13F.n < 100 && !res.tickers.SPY.T13F && !base.tickers.QQQ.T13F,
    "run(): T13F is on QQQ only, uses only sessions after 12/1/2026, and is INCOMPLETE until it has the days", String(res.tickers.QQQ.T13F.n));
  { const rep17 = FB.textReport(res, {});
    H.ok(/T13F Forward check of the gamma split \(sessions after 2026-12-01 only\): INCOMPLETE/.test(rep17) && /T13F: Forward check of T13/.test(rep17) && /T17: Out-of-sample check/.test(rep17) && !/macro days\. T12/.test(rep17), "report: the forward line and both v1.7 pass lines are printed; the stale 'macro days not testable' text is gone"); }
  H.ok(!base.tickers.SPY.T12 && res.trials === base.trials + 6 && res.gex.current && res.gex.last === ALL[ALL.length - 1], "run: with the gamma file, 6 more trials (T12 follow + fade on each ticker, T13 and its forward check T13F on QQQ); without it nothing changes", `${base.trials} → ${res.trials}`);
  H.ok(res.tickers.SPY.T12.follow.grade === "PASS" && res.tickers.QQQ.T12.follow.grade === "fail" && res.tickers.SPY.T13.grade === "not graded" && ["PASS", "fail"].includes(res.tickers.QQQ.T13.grade), "run: each ticker graded on its own; T13 graded on QQQ only");
  const rep = FB.textReport(res, { test: "synthetic" });
  H.ok(/T12 Last half hour by dealer gamma/.test(rep) && /FOLLOW the day, lowest-fifth gamma: PASS/.test(rep) && /T13 Noise-area momentum \(T2\) on low- vs high-gamma days: not graded \(the trial is QQQ\)/.test(rep) && /T12: Last half hour by dealer gamma/.test(rep) && /T13: QQQ noise-area momentum/.test(rep), "report: both tests printed per ticker, with their pass lines");
  const stale = FB.run(bars, {}, null, { asOf: LAST, gex: Object.fromEntries(Object.entries(GEX).filter(([d]) => d < ALL[ALL.length - 30])) });
  H.ok(stale.tickers.SPY.T12.follow.grade === "INCOMPLETE" && stale.tickers.QQQ.T13.grade === "INCOMPLETE" && stale.tickers.SPY.T13.grade === "not graded" && stale.tickers.SPY.T1.grade !== "INCOMPLETE" && /gamma series ends/.test(FB.textReport(stale)), "a gamma file that stopped 30 sessions ago: T12/T13 INCOMPLETE, the other tests unaffected");
  const empty = FB.run(bars, {}, null, { asOf: LAST, gex: {} });
  H.ok(empty.trials === base.trials && empty.tickers.SPY.T12.note && /T12 Last half hour by dealer gamma: not run/.test(FB.textReport(empty)), "file unreachable: T12/T13 say 'not run', trial count unchanged");
}

// ───────── pass lines and wiring ─────────
H.ok(/BEFORE T12 or T13 were ever computed/.test(H.read("flowBacktest.js")) && /PRIOR close/.test(FB.PASS.T12) && /lowest fifth/.test(FB.PASS.T12) && /highest fifth/.test(FB.PASS.T12) && /at least 100 traded days in each half/.test(FB.PASS.T12) && /Sharpe >= 0\.5/.test(FB.PASS.T13) && /One trial \(QQQ\)/.test(FB.PASS.T13), "pass lines T12 / T13 are in the file, marked as written before any run");
// v1.7: T13F — the same split on sessions after 12/1/2026 only
{
  H.ok(FB.T13F_FROM === "2026-12-01" && /sessions AFTER 2026-12-01 only/.test(FB.PASS.T13F) && /INCOMPLETE until each side has 100 days/.test(FB.PASS.T13F) && /No trading change rests on it/.test(FB.PASS.T13F), "T13F pass line: forward only, 100 days a side, no trading change");
  const fdays = weekdays("2026-12-02", 420), fg = (() => { const o = {}; let i = 0; for (const d of weekdays("2025-06-02", 800)) o[d] = ((i++ * 7919) % 1000) * 1e6; return o; })(), fgs = FB.gammaState(fg);
  const mk = (n, edge) => fdays.slice(0, n).map(d => { const g = fgs.at(d); return { date: d, ret: (g && g.pct < 0.5 ? edge : 0) + gauss() * 0.004, n: 1, late: 0 }; });
  const early = FB.t13(mk(120, 0.004), fgs, true, { forward: true }), pass = FB.t13(mk(420, 0.004), fgs, true, { forward: true }), none = FB.t13(mk(420, 0), fgs, true, { forward: true });
  H.ok(early.grade === "INCOMPLETE" && early.forward && early.need === 100 && (early.full.low.n < 100 || early.full.high.n < 100), "fewer than 100 days on a side -> INCOMPLETE", `${early.full.low.n} low / ${early.full.high.n} high`);
  H.ok(pass.grade === "PASS" && pass.full.t >= 2 && pass.sharpeLow >= 0.5 && pass.full.low.n >= 100 && pass.full.high.n >= 100 && pass.from === fdays[0] && !("h1" in pass), "enough days and a real gap -> PASS (no halves: the sample is the forward period)", `t ${pass.full.t.toFixed(2)}`);
  H.ok(none.grade === "fail", "enough days and no gap -> fail");
}
{
  const srv = H.read("server.js"), html = H.read("public/index.html");
  H.ok(/TO\.parseSeriesCsv\(await getText\("https:\/\/squeezemetrics\.com\/monitor\/static\/DIX\.csv"\)\)/.test(srv) && /gex: gexOk \? gexSeries : \{\}/.test(srv) && /sources\["SqueezeMetrics GEX"\]/.test(srv), "server.js: the full harness fetches the gamma file, lists it under Sources, and passes it to the run");
  H.ok(/r => r\.T12 \? G\(r\.T12\.follow\) : '—'/.test(html) && /r => r\.T12 \? G\(r\.T12\.fade\) : '—'/.test(html) && /r => r\.T13 \? r\.T13\.grade : '—'/.test(html), "dashboard: the verdict grid has rows for T12 (both arms) and T13");
}
H.done();
