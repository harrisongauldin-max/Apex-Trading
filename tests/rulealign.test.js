// 12/10 (Harrison): the six rule-against-rule contradictions found on 12/8 stay fixed. The first block checks the live
// settings through ruleRegistry.check(); the second proves the check would catch each contradiction if it came back; the
// third pins the wording changes (rules that were announced in the log and obeyed by no live sleeve).
"use strict";
const H = require("./helpers"); H.quiet();
const RR = require(H.R("ruleRegistry.js")), C = require(H.R("constants.js")), MR = require(H.R("mrStrategy.js")).MR;
const texts = (o) => RR.check(o).map(x => x.rule + ":" + x.sleeve);

// ---- 1. the live settings agree with each other ----
H.ok(RR.check().length === 0, "live settings: no contradiction between the sleeves and the two rules", JSON.stringify(RR.check()));
H.ok(C.ITREND_MODE === "shadow", "intraday trend places no orders (failed the 10-year test, like end-of-day momentum)");
H.ok(C.EODM_MODE === "shadow", "end-of-day momentum still in shadow");
H.ok(MR.NEG_GAMMA_FADE === false, "fades are off in negative gamma (its own stop clause)");
const byKey = Object.fromEntries(RR.sleeves().map(s => [s.key, s]));
H.ok(Object.keys(byKey).length === 8 && ["intradayTrend", "fades", "eodMomentum", "straddle", "qqqMomentum", "stocksInPlay", "trendSwing", "agentSleeve"].every(k => byKey[k]), "registry covers all eight sleeves (12/10: the agent sleeve added)");
// one gamma belief: every live sleeve that conditions on gamma bets with it
const liveBets = RR.sleeves().filter(s => s.mode === "live" && s.gamma).flatMap(s => ["neg", "pos"].filter(r => s.gamma[r]).map(r => [s.key, r, s.gamma[r]]));
H.ok(liveBets.length >= 2 && liveBets.every(([, r, bet]) => bet === RR.GAMMA_BELIEF[r]), "every live gamma bet matches the one belief (negative: carry, positive: revert)", JSON.stringify(liveBets));
H.ok(byKey.fades.gamma.neg === null && byKey.fades.gamma.pos === "revert" && byKey.straddle.gamma.neg === "carry" && byKey.straddle.gamma.pos === null, "fades trade positive gamma only; the straddle negative only");
// evidence: nothing live after a harness fail; everything live without a pass has a written exception
const live = RR.sleeves().filter(s => s.mode === "live");
H.ok(live.every(s => s.harness !== RR.HARNESS.FAIL), "no sleeve places orders after failing the 10-year harness");
H.ok(live.every(s => s.harness === RR.HARNESS.PASS || (typeof s.exception === "string" && s.exception.length > 20)), "every live sleeve without a harness pass carries a written exception");
H.ok(byKey.qqqMomentum.harness === RR.HARNESS.NEAR && /twice-the-cost/.test(byKey.qqqMomentum.ref) && /3 bp/.test(byKey.qqqMomentum.stopLine), "QQQ momentum is recorded as a near-pass with its cost line, not as a pass");
H.ok(JSON.stringify(RR.openItems()) === JSON.stringify(["fades", "stocksInPlay"]), "open items: the two live sleeves with no stop line written down are named, not hidden", JSON.stringify(RR.openItems()));

// ---- 2. the check catches each contradiction if it comes back ----
H.ok(texts({ itrendMode: "live" }).includes("evidence:intradayTrend"), "intraday trend back to live -> evidence contradiction");
H.ok(texts({ itrendMode: "live" }).includes("gamma:intradayTrend"), "intraday trend live in positive gamma only -> gamma contradiction (momentum where moves are said to fade)");
H.ok(texts({ eodmMode: "live" }).includes("evidence:eodMomentum"), "end-of-day momentum back to live -> evidence contradiction");
H.ok(texts({ fadeNegGamma: true }).includes("gamma:fades"), "negative-gamma fades back on -> gamma contradiction (fading where moves are said to carry)");
H.ok(RR.check({ itrendMode: "live", fadeNegGamma: true, eodmMode: "live" }).length === 4, "all three back at once -> four contradictions reported");
H.ok(RR.bootLine().level === "scan" && /consistent/.test(RR.bootLine().text) && /no stop line set for fades, stocksInPlay/.test(RR.bootLine().text), "daily log line: consistent, with the open items named");
H.ok(RR.bootLine({ itrendMode: "live" }).level === "warn" && /2 contradiction/.test(RR.bootLine({ itrendMode: "live" }).text), "daily log line warns when a contradiction is present");
const sc = H.read("scanner.js"), rp = H.read("reporting.js");
H.ok(/require\('\.\/ruleRegistry'\)\.bootLine\(\)/.test(sc) && sc.indexOf("ruleRegistry').bootLine()") > sc.indexOf("[CONFIG] paperDataMode:"), "scanner logs the registry check once a day beside [CONFIG]");
H.ok(/require\('\.\/ruleRegistry'\)\.eodSection\(/.test(rp), "EOD email carries the rules table");
// the registry decides nothing: no order path reads it
for (const f of ["execution.js", "closeEngine.js", "exitEngine.js", "stocksInPlay.js", "qqqMomentum.js", "straddleStrategy.js", "mrStrategy.js", "eodMomentum.js", "agentSleeve.js"])
  H.ok(!/require\(['"]\.\/ruleRegistry/.test(H.read(f)), `${f} does not read the registry (it reports, it does not gate)`);

// ---- 3. sizing: one table, same sizes ----
const sz = RR.sizing(80000), row = (re) => sz.find(r => re.test(r.sleeve));
H.ok(sz.length === 6 && /\$32,000/.test(row(/Agent/).rule) && /\$80\b/.test(row(/Agent/).rule) && /no daily loss limit/.test(row(/Agent/).rule) && /\$320/.test(row(/Agent/).rule) && /\$40,000/.test(row(/QQQ/).rule) && /50%/.test(row(/QQQ/).rule), "QQQ: 50% of an $80,000 account = $40,000");
H.ok(/\$25,000/.test(row(/Stocks/).rule) && /\$1,250/.test(row(/Stocks/).rule) && /\$12\.50/.test(row(/Stocks/).rule) && /\$5,000/.test(row(/Stocks/).cap), "stocks: $25,000 sleeve, $1,250 a name, $12.50 risk, $5,000 cap");
H.ok(/\$2,400/.test(row(/Trend-swing/).cap) && /one contract/.test(row(/Options/).rule) && /\$2,500/.test(row(/Options/).cap), "trend-swing 3% = $2,400; options one contract; cash floor $2,500");
H.ok(/no sleeve is sized from it/.test(row(/Not sizing/).cap), "the $10,000 budget is named as a start-up default, not a size");
H.ok(C.QMOM_NOTIONAL_PCT === 0.5 && C.SIP_SLEEVE_USD === 25000 && C.TREND_MAX_RISK_PCT === 0.03 && C.MAX_HEAT === 0.60 && C.CAPITAL_FLOOR === 2500 && C.MONTHLY_BUDGET === 10000, "no size was changed");
H.ok(RR.sizing(null).length === 6 && !/NaN|undefined/.test(JSON.stringify(RR.sizing(null))), "sizing table renders without an equity figure");
H.ok(!/NaN|undefined/.test(RR.eodSection(80000)) && /No contradictions/.test(RR.eodSection(80000)) && /none set/.test(RR.eodSection(80000)), "EOD section renders; says no contradictions; shows 'none set' where a stop line is missing");
H.ok(/const _bmBase\s+= state\.accountBaseline > 0 \? state\.accountBaseline : null;/.test(rp) && !/- MONTHLY_BUDGET\) \/ MONTHLY_BUDGET \* 100/.test(rp), "dashboard APEX-vs-SPY return is measured on the account's baseline, not on $10,000");

// ---- 4. wording: a rule that nothing live obeys no longer announces itself as enforced ----
const ce = H.read("closeEngine.js"), ag = H.read("agent.js"), sv = H.read("server.js"), mk = H.read("market.js"), ex = H.read("exitEngine.js"), ms = H.read("mrStrategy.js");
H.ok(!/logEvent\([^\n]*re-entry requires agent confirmation/.test(ce) && /loss recorded \(label only: sleeves re-enter on their own cooldowns\)/.test(ce), "post-loss note no longer claims a 24-hour agent confirmation");
H.ok(/LEGACY_SCORED_ENTRIES === false\) logEvent\("scan", `\[SPIRAL\] \$\{posType\}: loss streak noted — nothing is blocked/.test(ce), "loss-streak line says nothing is blocked while the scored path is retired");
H.ok(/Daily loss lock TRIGGERED[\s\S]{0,200}NOT enforced: paper data mode lifts loss locks/.test(ce) && !/minScore raised to \$\{DAILY_LOSS_LOCK_MIN_SCORE\}`\);/.test(ce), "daily loss lock line says when it is not enforced (as the weekly and monthly lines already did)");
H.ok(/const _alog = \(lvl, msg\) => \{ if \(AGENT_ENABLED\) _log\(lvl, msg\); \};/.test(ag) && (ag.match(/_alog\(/g) || []).length === 6 && !/_log\("scan", `\[AGENT\] Running macro analysis/.test(ag), "agent progress lines print only while the agent is switched on");
H.ok(/AGENT_ENABLED === false \? "\[MACRO\] Headline refresh \(keyword scorer only/.test(sv) && /AGENT_ENABLED === false \? "\[MACRO\] Startup headline read/.test(sv), "the 20-minute refresh says it is the keyword scorer when the agent is off");
H.ok(/AGENT_ENABLED !== false\) logEvent\("macro", `\[AGENT\] Running macro analysis/.test(mk), "market.js: no 'Running macro analysis' line while the agent is off");
H.ok(/if \(agentNarrative\) logEvent\("scan", "\[AGENT\] Morning briefing written by Claude"\);/.test(rp), "'briefing written by Claude' is logged only when Claude returned one");
H.ok(/keyword-seeded; the Claude agent is switched off/.test(sc), "[MACRO AUTH] says the signal is keyword-seeded while the agent is off");
H.ok(C.AGENT_ENABLED === false, "the agent itself stays off (wording only; no Anthropic call was added)");
H.ok(/These premium rules ARE the fade exit/.test(ex) && /INVALIDATION LEVEL — a MEASUREMENT, not the exit/.test(ms), "fades: one definition of wrong (the premium exit); the invalidation level is labelled a measurement");
H.ok(/not traded — negative gamma: signal recorded in the itrend-neg-gamma ledger/.test(sc) && !/replaced by the 3:30pm end-of-day momentum trade/.test(sc), "intraday trend's negative-gamma line no longer says it was replaced by a trade that is itself in shadow");
H.done();
