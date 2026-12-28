// 12/28 (L66, Harrison: "yes" to connecting the reports, fixing the pre-market e-mail and auditing the readers of the stored signal).
//   A. The stored macro signal (the old Claude news agent's last output, from 7/20) expires at its source: about thirty lines
//      read state._agentMacro directly and none checks its age.
//   B. The reports module is connected (initReporting was never called), in the form the reports may show.
//   C. The pre-market e-mail is sent (it threw on the missing macro signal), the after-hours context completes (it threw
//      too), and the morning e-mail shows the newest company headlines, labelled as not scored.
// Runs the real reporting, market and state modules with the broker and the outgoing mail intercepted. Nothing is sent.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
process.env.RESEND_API_KEY = "test"; process.env.GMAIL_USER = "test@example.com";
const RealDate = Date; let NOW = RealDate.parse("2026-12-29T13:45:00Z");                     // Tuesday 8:45 am ET
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
const NEWS = ["Acme Announces New Product Line", "Beta Corp Names Chief Financial Officer", "Gamma Inc Opens Plant In Ohio"];
const calls = H.mockBroker({ get: (u) => /^\/news\?limit=50/.test(u) ? { news: NEWS.map(h => ({ headline: h, summary: "", author: "", created_at: new RealDate(NOW - 5 * 60000).toISOString() })) }
  : /^\/stocks\/SPY\/snapshot/.test(u) ? { latestTrade: { p: 735.5 }, latestQuote: { ap: 735.6, bp: 735.4 }, dailyBar: { c: 735 }, prevDailyBar: { c: 733 } } : undefined });
const mail = []; const errs = [];
const nf = require.resolve("node-fetch", { paths: [H.ROOT] }); require(nf);
require.cache[nf].exports = async (url, opts) => { if (/resend\.com/.test(url)) { mail.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ id: "x" }), text: async () => "{}" }; }
  return { ok: false, status: 503, json: async () => ({}), text: async () => "" }; };
const _ce = console.error; console.error = (...a) => { errs.push(a.join(" ")); };
const SM = require(H.R("state.js")), st = SM.state, C = require(H.R("constants.js")), M = require(H.R("market.js")), rep = require(H.R("reporting.js"));
const JULY = () => ({ signal: "mild bearish", modifier: -5, confidence: "medium", mode: "cautious", regime: "neutral", entryBias: "neutral", tradeType: "none", vixOutlook: "elevated_stable",
  exitUrgency: "monitor", positionSizeMult: 0.75, schemaVersion: 2, keyLevels: { spySupport: 740, spyResistance: 751 }, catalysts: ["an old headline"], bearishTickers: ["QQQ"], timestamp: "2026-07-20T20:55:59.309Z" });
const logs = (re) => st.tradeLog.filter(e => re.test(e.message)).map(e => e.message);
const optPos = () => ({ ticker: "SPY", optionType: "call", strike: 740, premium: 5, currentPrice: 5.2, contracts: 1, cost: 500, expDate: "2027-01-15", expDays: 17, entryRSI: 50, openDate: new RealDate(NOW - 864e5).toISOString(), delta: 0.4, iv: 0.15, price: 734 });

(async () => {
  try {
    // =============== A. the stored signal expires at its source ===============
    st.tradeLog.length = 0; st._agentMacro = JULY();
    const did = SM.expireAgentMacro(C.MACRO_MAX_AGE_MIN), m = st._agentMacro;
    H.ok(C.MACRO_MAX_AGE_MIN === 240 && did === true && m._expired === true && m.timestamp === "2026-07-20T20:55:59.309Z", "a signal from 7/20 is replaced (limit 240 minutes), and its timestamp is kept so the age shown stays true");
    H.ok(m.signal === "neutral" && m.confidence === "low" && m.regime === "neutral" && m.entryBias === "neutral" && m.tradeType === "spread" && m.vixOutlook === "unknown" && m.mode === "normal" && m.modifier === 0 && m.exitUrgency === "hold" && m.positionSizeMult === 1
      && Array.isArray(m.catalysts) && m.catalysts.length === 0 && !("keyLevels" in m) && !("bearishTickers" in m), "every field carries the value its readers fall back to when it is missing; the July levels, tickers and headlines are gone");
    H.ok(m._was.signal === "mild bearish" && m._was.vixOutlook === "elevated_stable" && m._was.tradeType === "none" && m._was.mode === "cautious" && m._was.positionSizeMult === 0.75, "what was replaced is kept for the record");
    const wl = logs(/stored macro signal is \d+ days old \(from 2026-07-20\): replaced with neutral values/);
    H.ok(wl.length === 1 && /signal mild bearish/.test(wl[0]) && /vixOutlook elevated_stable/.test(wl[0]) && /tradeType none/.test(wl[0]), "one log line says what it was and how old");
    H.ok(SM.expireAgentMacro(240) === false && logs(/stored macro signal is/).length === 1, "it happens once");
    // what the direct readers now see, in their own expressions
    const sig = (st._agentMacro || {}).signal || "neutral";
    H.ok(!(st._agentMacro?.signal || "").includes("bearish") && sig === "neutral" && ((st._agentMacro || {}).tradeType || "spread") !== "none" && ((st._agentMacro || {}).entryBias || "neutral") === "neutral",
      "the exit engine's 'agent bearish' fast-stop test, the scan's VIX call gate and the entry engine's 'choppy' test read neutral (they read mild bearish / none)");
    // the index score: vixOutlook comes from the live VIX again
    let scoreOK = null, why = "";
    try {
      const SC = require(H.R("scoring.js")), stock = { ticker: "SPY", isIndex: true, price: 735, rsi: 55, dailyRsi: 55, macd: "neutral", momentum: "steady", ivr: 30, ivPercentile: 30 };
      st.vix = 15.4;
      const july = SC.scoreIndexSetup(stock, "put", 55, "neutral", "steady", 50, 15.4, Object.assign(JULY(), { regime: "trending_bull" }), 55);
      const now2 = SC.scoreIndexSetup(stock, "put", 55, "neutral", "steady", 50, 15.4, Object.assign({}, st._agentMacro, { regime: "trending_bull" }), 55);
      const jr = (july.reasons || []).join(" | "), nr = (now2.reasons || []).join(" | ");
      scoreOK = /VIX elevated stable \(\+6\)/.test(jr) && !/VIX elevated stable/.test(nr) && /VIX falling - puts losing value \(-10\)/.test(nr); why = "july: " + jr.slice(0, 160) + " || now: " + nr.slice(0, 160);
    } catch (e) { why = "scoreIndexSetup could not be driven here: " + e.message; }
    if (scoreOK !== null) H.ok(scoreOK, "the index put score at VIX 15.4: with the July object 'VIX elevated stable (+6)'; with the expired one the live reading, 'VIX falling (-10)'", scoreOK ? "" : why);
    else { const ssrc = fs.readFileSync(H.R("scoring.js"), "utf8"); H.ok(/rawVixOutlook !== "unknown" \? rawVixOutlook/.test(ssrc), "the index score takes vixOutlook from the live VIX when the stored one is 'unknown' (" + why + ")"); }
    // fresh, undated and missing signals are left alone
    st._agentMacro = Object.assign(JULY(), { timestamp: new RealDate(NOW - 30 * 60000).toISOString() });
    H.ok(SM.expireAgentMacro(240) === false && st._agentMacro.signal === "mild bearish", "a signal 30 minutes old is left alone");
    st._agentMacro = Object.assign(JULY(), { timestamp: new RealDate(NOW - 241 * 60000).toISOString() });
    H.ok(SM.expireAgentMacro(240) === true && st._agentMacro.signal === "neutral", "one 241 minutes old is replaced");
    st._agentMacro = { signal: "bearish" }; const u1 = SM.expireAgentMacro(240); st._agentMacro = null; const u2 = SM.expireAgentMacro(240);
    H.ok(u1 === false && u2 === false, "an undated signal and no signal at all are left to the code that seeds them");
    const scs = fs.readFileSync(H.R("scanner.js"), "utf8"), svs = fs.readFileSync(H.R("server.js"), "utf8");
    H.ok(scs.indexOf("expireAgentMacro(MACRO_MAX_AGE_MIN)") > 0 && scs.indexOf("expireAgentMacro(MACRO_MAX_AGE_MIN)") < scs.indexOf("const agentMacroForAuth = state._agentMacro;")
      && svs.indexOf("expireAgentMacro(") > 0 && svs.indexOf("expireAgentMacro(") < svs.indexOf("if (state._agentMacro?.signal) {"), "the scan expires it before it reads it, and so does start-up (after the saved state is loaded)");

    // =============== B. the reports are connected, in the form they may show ===============
    H.ok(/\n\s*initReporting\(\{ getMacroNews: \(opt\) => getMacroForReports\(state, opt\) \}\);/.test(svs), "server.js calls initReporting (it was imported and never called)");
    const wired = /initReporting\(\{([^}]*)\}\)/.exec(svs)[1];
    H.ok(!/getVIX|getFearAndGreed|getAgentMorningBriefing|getDrawdownProtocol/.test(wired) && !/\bsetReportingContext\(/.test(svs.replace(/initReporting, setReportingContext,/, "")) && !/\bsetReportingContext\(/.test(scs),
      "it is given the macro reading only: not the VIX writer, not Fear & Greed, not the Claude briefing; and the reports are not pointed at the scan's context");
    H.ok(C.AGENT_ENABLED === false, "(the Claude news agent is off, which is what the next checks rest on)");
    calls.get.length = 0; const r0 = await M.getMacroForReports(st);
    H.ok(r0.signal === null && r0.mode === "normal" && r0.notScored === true && r0.triggers.length === 0 && r0.headlines.length === 0 && calls.get.length === 0, "for a report, the macro reading has no signal, no mode and no triggers, and asking for it reads nothing from the network");
    const r1 = await M.getMacroForReports(st, { headlines: true });
    H.ok(r1.signal === null && r1.notScored === true && r1.headlines.length === 3 && r1.headlines[0] === NEWS[0] && r1.sourceCount === "Alpaca(3)" && r1.triggers.length === 0 && calls.get.filter(u => /^\/news\?limit=50/.test(u)).length === 1, "asked for headlines, it adds the newest ones and still no signal");
    rep.initReporting({ getMacroNews: (opt) => M.getMacroForReports(st, opt) });

    // =============== C. the pre-market e-mail ===============
    Object.assign(st, { positions: [], vix: 15.4, cash: 80000 }); mail.length = 0; errs.length = 0; st.tradeLog.length = 0;
    await rep.premarketAssessment();
    H.ok(mail.length === 1 && /^APEX Pre-Market - No Positions \| Macro NOT SCORED \| /.test(mail[0].subject) && />NOT SCORED<\/div>/.test(mail[0].html) && !/undefined/i.test(mail[0].subject + mail[0].html) && errs.filter(e => /PREMARKET/.test(e)).length === 0,
      "with no option positions the pre-market e-mail is sent, and says the macro is not scored (it threw on the missing signal and was never sent): " + (mail[0] ? mail[0].subject.slice(0, 60) : errs.join(";").slice(0, 120)));
    H.ok(logs(/\[PREMARKET\] Assessing 0 positions \| VIX:15\.4 \| Macro:not scored/).length === 1 && logs(/Macro:undefined/).length === 0, "its log line no longer says Macro:undefined");
    st.positions = [optPos()]; mail.length = 0; errs.length = 0;
    await rep.premarketAssessment();
    H.ok(mail.length === 1 && /^APEX Pre-Market - /.test(mail[0].subject) && />NOT SCORED<\/div>/.test(mail[0].html) && /SPY/.test(mail[0].html) && /CALL \$740/.test(mail[0].html) && errs.filter(e => /PREMARKET/.test(e)).length === 0,
      "with an option position it is sent too, with the position's row (the MACRO tile threw there as well): " + (mail[0] ? mail[0].subject.slice(0, 60) : errs.join(";").slice(0, 120)));
    // a module that was never connected at all must still not throw
    rep.initReporting({ getMacroNews: async () => ({}) }); st.positions = []; mail.length = 0; errs.length = 0;
    await rep.premarketAssessment();
    H.ok(mail.length === 1 && /Macro NOT SCORED/.test(mail[0].subject) && errs.length === 0, "even on the old stand-in (an empty macro object) it sends and does not throw");
    rep.initReporting({ getMacroNews: (opt) => M.getMacroForReports(st, opt) });

    // =============== the morning e-mail ===============
    NOW = RealDate.parse("2026-12-29T14:00:00Z") + 11 * 60000; mail.length = 0; errs.length = 0; st.positions = [];
    await rep.sendMorningBriefing();
    const mh = mail[0] ? mail[0].html : "";
    H.ok(mail.length === 1 && /Newest company headlines \(Alpaca\(3\)\) - not scored/.test(mh) && NEWS.every(h => mh.includes(h)) && />NOT SCORED<\/div>/.test(mh) && !/Marketaux/i.test(mh) && !/Top Stories/.test(mh) && !/undefined/.test(mh) && errs.length === 0,
      "the morning e-mail shows the newest company headlines under a label that says they are not scored, and its macro tile says NOT SCORED" + (errs.length ? " — " + errs.join(";").slice(0, 160) : ""));

    // =============== the after-hours context ===============
    NOW = RealDate.parse("2026-12-30T01:00:00Z");                                               // Tuesday 8:00 pm ET
    st.positions = []; errs.length = 0; st.tradeLog.length = 0; calls.get.length = 0;
    await rep.updateAfterHoursContext();
    H.ok(errs.filter(e => /\[AH\]/.test(e)).length === 0 && logs(/\[AH\] Context updated/).length === 0 && calls.get.filter(u => /^\/news/.test(u)).length === 0,
      "after hours with no positions: it completes without an error, reads no news and writes no log line (it threw on macro.triggers every run)" + (errs.length ? " — " + errs.join(";").slice(0, 160) : ""));
    st.positions = [optPos()]; errs.length = 0; st.tradeLog.length = 0;
    await rep.updateAfterHoursContext();
    const ah = logs(/\[AH\] Context updated/);
    H.ok(errs.filter(e => /\[AH\]/.test(e)).length === 0 && ah.length === 1 && /VIX:15\.4 \| Macro:not scored$/.test(ah[0]) && !/F&G/.test(ah[0]),
      "with an option position it completes and logs once, without a Fear & Greed nobody measured: " + (ah[0] || errs.join(";")).slice(0, 110));
    H.ok(st.vix === 15.4, "no report changed the VIX the scan uses");
  } catch (e) { H.ok(false, "reportwire.test crashed: " + (e && e.stack || e)); }
  console.error = _ce; global.Date = RealDate;
  H.done();
})();
