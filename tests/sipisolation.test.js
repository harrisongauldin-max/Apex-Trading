// 11/02: the share sleeve must not leak into the options book — cash sync, reconciler, startup order cancel.
"use strict";
const H = require("./helpers"); H.quiet();
let positions = [], acct = { cash: "80000", equity: "82000", buying_power: "300000", options_buying_power: "60000" };
let posOf = () => positions;     // closeEngine binds the broker once, so the tests switch behaviour through this
H.mockBroker({ get: (u) => (u === "/positions" ? posOf() : u.startsWith("/account") ? acct : undefined) });
const S = require(H.R("state.js")); const st = S.state; const LOG = []; S.logEvent = (t, m) => LOG.push(t + ": " + m);
const CE = require(H.R("closeEngine.js"));
const REC = require(H.R("reconciler.js"));
const fs = require("fs");

(async () => {
  // a long 100 sh @ $50 spent $5,000 of Alpaca cash; a short 50 sh @ $20 received $1,000
  st.cash = 84000; st.positions = [];
  st._sip = { day: "2026-11-03", cands: [
    { sym: "AAA", side: "long", filledQty: 100, fillPx: 50, exitQty: 0 },
    { sym: "BBB", side: "short", filledQty: 50, fillPx: 20, exitQty: 0 },
    { sym: "CCC", side: "long", filledQty: 10, fillPx: 30, exitQty: 10 },   // closed: no adjustment
  ], carry: [] };
  // 12/1: the adjustment comes from the BROKER's share positions (the sleeve's book only learns of a fill at its next tick)
  const AAA = { symbol: "AAA", qty: "100", avg_entry_price: "50.00", side: "long" }, BBB = { symbol: "BBB", qty: "-50", avg_entry_price: "20.00", side: "short" };
  const OPT = { symbol: "SPY261106C00690000", qty: "1", avg_entry_price: "5.00", side: "long" };
  positions = [AAA, BBB, OPT];
  await CE.syncCashFromAlpaca();
  H.ok(Math.abs(st.cash - 84000) < 0.01 && Math.abs(st._sipCashAdj - 4000) < 0.01, "options cash = Alpaca cash + long cost - short proceeds ($80,000 + $4,000); an option position is not backed out", `cash ${st.cash}, adj ${st._sipCashAdj}`);
  // the 12/1 case: a resting sell-stop has filled 22 shares at the broker ($1,001 received) and the book does not know yet
  const WTRG = { symbol: "WTRG", qty: "-22", avg_entry_price: "45.5045", side: "short" };
  positions = [AAA, BBB, WTRG]; acct = { ...acct, cash: "81001.10" }; LOG.length = 0;
  await CE.syncCashFromAlpaca();
  H.ok(Math.abs(st.cash - 84000) < 0.01 && !LOG.some(l => /CASH SYNC/.test(l)), "a fill the book has not recorded yet (12/1 WTRG, 22 sh short): cash is unchanged — no $1,001 drift, no re-base", `cash ${st.cash}`);
  // qty reported without a sign but side 'short' is still a short
  positions = [AAA, BBB, { ...WTRG, qty: "22" }]; await CE.syncCashFromAlpaca();
  H.ok(Math.abs(st.cash - 84000) < 0.01, "a short is recognised by a negative quantity or by side");
  // a fill lands between the two position readings: the reading is skipped
  let nPos = 0; const flip = [[AAA, BBB], [AAA, BBB, WTRG]];
  posOf = () => flip[Math.min(nPos++, 1)];
  st.cash = 12345; await CE.syncCashFromAlpaca();
  H.ok(st.cash === 12345 && nPos === 2, "share positions changed while the account was read -> this reading is skipped (two position readings, one before and one after)");
  // the position list cannot be read: fall back to the sleeves' books, as before 12/1
  posOf = () => null; acct = { ...acct, cash: "80000" };
  st.cash = 84000; await CE.syncCashFromAlpaca();
  H.ok(Math.abs(st.cash - 84000) < 0.01 && Math.abs(st._sipCashAdj - 4000) < 0.01, "position list unreadable -> the book-based adjustment is used ($4,000 from the sleeve's own records)");
  positions = []; posOf = () => positions;
  st._sip = null; await CE.syncCashFromAlpaca();
  H.ok(st.cash === 80000, "no share positions: cash sync exactly as before");

  // reconciler: share positions are never adopted as options orphans, and never remove an option position
  REC.initReconciler({ state: st, logFn: (t, m) => LOG.push(t + ": " + m) });
  st.positions = [{ ticker: "SPY", contractSymbol: "SPY261106C00690000", optionType: "call", contracts: 1, premium: 5, cost: 500, openDate: new Date().toISOString() }];
  positions = [{ symbol: "SPY261106C00690000", qty: "1", market_value: "510", avg_entry_price: "5.00" }, { symbol: "AAA", qty: "100", market_value: "5100", avg_entry_price: "50.00", side: "long" }];
  await REC.runReconciliation();
  H.ok(st.positions.length === 1 && st.positions[0].contractSymbol === "SPY261106C00690000" && !LOG.some(l => /AAA.*(orphan|reconstruct)/i.test(l)), "reconciler ignores the AAA share position");

  // 12/11: the agent sleeve keeps its own option positions. The reconciler must not adopt them and the cash sync backs their cost out.
  const SHORT = { symbol: "SPY261218P00715000", qty: "-1", avg_entry_price: "2.40", side: "short" }, LONG = { symbol: "SPY261218P00711000", qty: "1", avg_entry_price: "1.60", side: "long" };
  st._agentSleeve = { day: "2026-12-11", mode: "live", obook: [{ id: 1, kind: "bull_put_spread", legs: [{ sym: SHORT.symbol, side: -1 }, { sym: LONG.symbol, side: 1 }], entryValue: -0.8 }], oflight: [] };
  positions = [{ symbol: "SPY261106C00690000", qty: "1", market_value: "510", avg_entry_price: "5.00" }, SHORT, LONG]; LOG.length = 0;
  await REC.runReconciliation();
  H.ok(st.positions.length === 1 && !LOG.some(l => /SPY261218P/.test(l)), "reconciler leaves the agent's option legs alone (not adopted, not reported)", LOG.join(" | ").slice(0, 300));
  acct = { ...acct, cash: "80080" }; st.cash = 80000; LOG.length = 0;     // the $80 credit the spread brought in is the agent's, not the options book's
  await CE.syncCashFromAlpaca();
  H.ok(Math.abs(st.cash - 80000) < 0.01 && Math.abs(st._sipCashAdj - (-80)) < 0.01 && !LOG.some(l => /CASH SYNC/.test(l)), "cash sync backs out the agent's option positions (x100, a short leg negative): the $80 credit does not reach the options book", `cash ${st.cash}, adj ${st._sipCashAdj}`);
  st._agentSleeve.oflight = ["SPY261218C00730000"]; positions = positions.concat([{ symbol: "SPY261218C00730000", qty: "1", avg_entry_price: "1.00", side: "long", market_value: "100" }]); LOG.length = 0;
  await REC.runReconciliation();
  H.ok(st.positions.length === 1, "a contract whose order the agent has just sent is the agent's too (never adopted in the gap before it is booked)");
  st._agentSleeve = null; LOG.length = 0;
  await REC.runReconciliation();
  H.ok(st.positions.length > 1, "without that ownership the same contracts WOULD be adopted (the check above is doing the work)", String(st.positions.length));
  st.positions.length = 1; positions = []; acct = { ...acct, cash: "80000" };

  // startup + manual cancel-all skip the sleeve's orders (source check: both filters present)
  const src = fs.readFileSync(H.R("server.js"), "utf8");
  H.ok((src.match(/isSipOrder\(o\)/g) || []).length >= 2, "server.js: startup cancel and /api/cancel-pending-orders both skip sip- orders");
  H.ok(/flattenAll\(state, logEvent, "emergency-close"\)/.test(src), "server.js: emergency close-all also flattens the share sleeve");
  H.ok(/SIP\.tick\(\{ state, logEvent, markDirty, saveNow: saveStateNow \}\)/.test(src) && src.indexOf("SIP.tick(") < src.indexOf("app.listen(PORT, () => {"), "server.js: the sleeve clock starts after state has loaded");
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
