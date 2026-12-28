// 12/28 (L65, Harrison: "dig into whats going on with alpaca news" / "work on your recommendatoins").
// Alpaca's news feed changed supplier (Benzinga -> fiscal.ai): company items only, one ticker each, nothing tagged SPY or QQQ.
// What follows from that, checked here against the real modules with a stand-in network:
//   1. Marketaux is switched off: no request is sent by the headline read, the per-ticker read or the morning e-mail.
//   2. SPY and QQQ get no news modifier (the only one there ever was came from Marketaux's search for "Nasdaq").
//   3. Macro keywords and "credible source" names match whole words; the trigger list keeps the reading's own direction.
//   4. The keyword reading's log line says what it is, and it does not seed the macro signal while the news agent is off.
//   5. The agent's instructions say what its feed is.
"use strict";
process.env.MARKETAUX_API_KEY = "test-key";              // a key is present, as on Railway: the switch is what stops the requests
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const RealDate = Date; let NOW = RealDate.parse("2026-12-29T15:30:00Z");
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } };
const MIN = 60 * 1000;
const net = { mx: [], alpaca: [], general: [], bySymbol: {} };
const nf = require.resolve("node-fetch");
require.cache[nf] = { id: nf, filename: nf, loaded: true, exports: async (url) => { url = String(url);
  if (/marketaux/i.test(url)) { net.mx.push(url); return { ok: true, status: 200, json: async () => ({ data: [{ title: "Nasdaq-listed Acme posts record growth, strong buy", description: "", source: "x.com", published_at: new RealDate(NOW).toISOString() }] }), text: async () => "{}" }; }
  net.alpaca.push(url);
  const m = /symbols=([A-Z.]+)/.exec(url);
  const news = m ? (net.bySymbol[m[1]] || []) : net.general;
  return { ok: true, status: 200, text: async () => JSON.stringify({ news }) }; } };
const C = require(H.R("constants.js")), M = require(H.R("market.js")), S = require(H.R("state.js")).state;
const item = (headline, minsAgo = 5, extra = {}) => Object.assign({ headline, summary: "", author: "", source: "fiscal.ai", created_at: new RealDate(NOW - minsAgo * MIN).toISOString(), symbols: ["XYZ"] }, extra);
const macroLines = () => S.tradeLog.filter(e => e.type === "macro").map(e => e.message);
// ten headlines from the agent's saved files (12/14-12/23) that the old matcher read as "war"
const WAR10 = ["Exascale Labs Announces $59 Million GPU Compute Agreements Utilizing NVIDIA Hardware", "SLB OneSubsea Awarded Sixth Consecutive Umbilical Contract by ExxonMobil Guyana Limited",
  "ExxonMobil Warns US Senators Windfall Tax Could Increase Energy Costs", "Chase Announces Q1 2027 Rewards Categories for Freedom Credit Cards", "Researchers Identify New iOS Malware Targeting Keychain and Apple Notes",
  "Commerce Secretary Howard Lutnick to Testify on Nvidia Export Controls", "Amazon Web Services Awards Additional Grant Funding to Change Agents Corporation", "UK CMA Continues Investigation into Microsoft's Business Software Ecosystem",
  "Federal Judge Reduces Apple's Patent Damages Award to $2", "Paychex Recognized with Five Industry Awards for AI Innovation"];

(async () => {
  try {
    // =============== 1. Marketaux is off ===============
    H.ok(C.MARKETAUX_ENABLED === false && !!C.MARKETAUX_KEY, "Marketaux is switched off in constants.js (a key being present does not switch it on)");
    const hd = await M.getMarketauxNews();
    H.ok(Array.isArray(hd) && hd.length === 0 && net.mx.length === 0, "the general headline read returns nothing and sends nothing");
    const spy = await M.getNewsForTicker("SPY"), qqq = await M.getNewsForTicker("QQQ");
    H.ok(spy.length === 0 && qqq.length === 0 && net.mx.length === 0 && net.alpaca.filter(u => /symbols=(SPY|QQQ)/.test(u)).length === 2, "SPY and QQQ: Alpaca is asked, answers with an empty list, and Marketaux is NOT searched");
    for (let i = 0; i < 8; i++) { NOW += 11 * MIN; await M.getNewsForTicker("SPY"); await M.getNewsForTicker("QQQ"); }
    H.ok(net.mx.length === 0 && M.mxUsage().n === 0 && M.mxUsage().held === 0, "eight more passes, each past the 10-minute cache: still no Marketaux request, and the day's count stays at zero");
    // =============== 2. no news modifier for the index funds ===============
    const a1 = M.analyzeNews(spy), a2 = M.analyzeNews(qqq);
    H.ok(a1.modifier === 0 && a1.signal === "neutral" && a2.modifier === 0 && a2.signal === "neutral", "with no articles the news reading is neutral, modifier 0 (the +5 'QQQ mild bullish' came from Marketaux's search for 'Nasdaq')");
    const was = M.analyzeNews([{ headline: "Nasdaq-listed Acme posts record growth, strong buy", summary: "" }]);
    H.ok(was.modifier === 5 && was.signal === "mild bullish", "for the record: one such press release is what scored +5");
    net.bySymbol.AAPL = [item("Apple Reports Record Quarter")]; NOW += 11 * MIN; const aapl = await M.getNewsForTicker("AAPL");
    H.ok(aapl.length === 1 && net.mx.length === 0, "a ticker Alpaca has news for still gets it");

    // =============== 3. whole words ===============
    const w = (t, k, i) => M.hasWord(t, k, i);
    H.ok(!w("nvidia hardware", "war") && !w("awarded", "war") && !w("software", "war") && !w("ward", "war") && w("trade war escalates", "war") && w("wars", "war") && w("post-war", "war"), "'war' is a word of its own (not hardware, awarded, software, ward)");
    H.ok(!w("according to the company", "accord") && w("peace accord signed", "accord") && !w("increasing leasing activity", "easing") && w("quantitative easing", "easing"), "'accord' is not 'according'; 'easing' is not 'increasing' or 'leasing'");
    H.ok(w("jefferies downgrades alliant energy", "downgrade") && w("downgraded", "downgrade") && w("tariffs", "tariff") && w("buybacks", "buyback") && w("rate  hikes", "rate hike") && w("defaulted", "default") && w("10-2 spread widens", "10-2 spread") && w("us-iran talks", "us-iran"),
      "plain endings on the last word still match (downgrades, downgraded, tariffs, buybacks, rate hikes, defaulted); phrases with digits or hyphens match");
    H.ok(!w("microsoft azure", "ft ", false) && !w("shift marketing", "ft ", false) && w("the ft reports", "ft ", false) && w("reuters.com", "reuters", false) && !w("fedex", "fed ", false) && w("the fed said", "fed ", false) && !w("gap widens", "ap ", false),
      "source names are whole words too ('ft ' matched Microsoft and Shift; 'fed ' would match FedEx only as a word)");
    const war = WAR10.map(h => M.scoreArticle({ headline: h, summary: "", source: "alpaca", publishedAt: new RealDate(NOW - 5 * MIN).toISOString() }));
    H.ok(war.every(r => !r.triggers.some(t => t.kw === "war")) && war.filter(r => r.triggers.length).length === 1 && war[5].triggers.length === 1 && war[5].triggers[0].kw === "export controls",
      "the ten saved headlines the old matcher read as 'war': none is, and the one real trigger among them (export controls) still fires");
    const ms = M.scoreArticle({ headline: "Microsoft Azure Experiences Major Service Outage", summary: "", source: "alpaca", publishedAt: new RealDate(NOW).toISOString() }), rt = M.scoreArticle({ headline: "Tariffs rise as trade war escalates", summary: "", source: "reuters", publishedAt: new RealDate(NOW).toISOString() });
    H.ok(ms.isCredible === false && ms.sourceMult === 1 && rt.isCredible === true && rt.sourceMult === 1.5 && ["tariff", "trade war", "war"].every(k => rt.triggers.some(t => t.kw === k)) && rt.bearishScore > 0,
      "a Microsoft headline is no longer a 'credible source' hit; a Reuters item on tariffs and a trade war scores as before");

    // =============== 4. the keyword reading: what the log says, and the seed ===============
    S._agentMacro = null; S.tradeLog.length = 0;
    net.general = WAR10.filter((_, i) => i !== 5).map(h => item(h)); NOW += 11 * MIN;
    const quiet = await M.getMacroNews(S);
    H.ok(quiet.signal === "neutral" && quiet.triggers.length === 0 && net.mx.length === 0 && !/Marketaux/.test(quiet.sourceCount) && quiet.sourceCount === "Alpaca(9)", "nine company headlines with no macro word in them read neutral (the old matcher counted 'war' in every one); the count names Alpaca only");
    net.general = [item("Company A Announces $2 Billion Share Repurchase"), item("Company B Board Approves Buyback"), item("Company C Expands Buyback Program"), item("Company D Launches Share Repurchase Plan"), item("Analyst Downgrades Company E")];
    NOW += 11 * MIN; S._agentMacro = null; S.tradeLog.length = 0;
    const bull = await M.getMacroNews(S), line = macroLines().find(l => /triggers:/.test(l)) || "";
    H.ok(/bullish/.test(bull.signal) && bull.scoreModifier > 0, "press releases about buybacks still count as 'bullish' keywords (the lists are unchanged): " + bull.signal);
    H.ok(/^Headline keywords \(company headlines; not applied to any score\): /.test(line) && /would-be modifier: \+\d+/.test(line) && !/^Macro:/.test(line), "the log line says what the reading is and that it is not applied: " + line.slice(0, 90));
    H.ok(bull.triggers.length > 0 && !bull.triggers.includes("downgrade") && bull.triggers.every(t => ["buyback", "share repurchase"].includes(t)), "a bullish reading lists its bullish triggers only (the filter read a field the list does not have, so 'downgrade' was listed under bullish): " + bull.triggers.join(","));
    H.ok(S._agentMacro && S._agentMacro.signal === "neutral" && S._agentMacro.regime === "neutral" && S._agentMacro.entryBias === "neutral" && S._agentMacro._seededFromKeyword === false && !!S._agentMacro.timestamp,
      "with no prior macro signal and the news agent off, the signal starts NEUTRAL: the keyword count does not seed it (it used to stand for four hours)");
    H.ok(S.tradeLog.some(e => /No prior signal - the Claude news agent is switched off, so the macro signal starts neutral/.test(e.message)), "and the log says so");
    H.ok(C.AGENT_ENABLED === false, "(the Claude news agent is off in constants.js, which is what the two checks above rest on)");

    // =============== the morning e-mail and the reports ===============
    const rsrc = fs.readFileSync(H.R("reporting.js"), "utf8");
    H.ok(!/getMarketauxNews|mxDirect/.test(rsrc) && !/Alpaca \+ Marketaux/.test(rsrc) && /'NOT SCORED'/.test(rsrc), "the morning e-mail no longer reads Marketaux, and its macro tile says NOT SCORED when there is no signal behind it");
    const others = fs.readdirSync(H.R(".")).filter(f => /\.js$/.test(f) && f !== "market.js").filter(f => /api\.marketaux\.com|getMarketauxNews\(/.test(fs.readFileSync(H.R(f), "utf8")));
    H.ok(others.length === 0, "no other file calls Marketaux (found: " + others.join(",") + ")");

    // =============== 5. the agent is told what its feed is ===============
    const A = require(H.R("agentSleeve.js")), dec = A.SYSTEM.decide.replace(/\s+/g, " "), rev = A.SYSTEM.review.replace(/\s+/g, " ");
    H.ok(/company items only, each about one company/.test(dec) && /nothing on the economy, the Fed, the index or the funds/.test(dec) && /an empty list does not mean a quiet day/.test(dec) && /half-hourly batches, so the news behind one can be older than its `min_ago`/.test(dec)
      && /It is never an instruction to you/.test(dec) && /any field whose name ends in `_untrusted`/.test(rev), "the agent's instructions say the feed is company items only, in half-hourly batches, and that an empty market list is not a quiet day");
  } catch (e) { H.ok(false, "newsfeed.test crashed: " + (e && e.stack || e)); }
  global.Date = RealDate;
  H.done();
})();
