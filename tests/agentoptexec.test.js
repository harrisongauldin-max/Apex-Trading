// 12/11: the agent sleeve's option through the REAL chain fetch, the REAL executeTrade and the REAL exit engine, mocked broker.
// (agentsleeve.test.js covers the sleeve's own logic against fakes; this file checks the engines it is wired into.)
"use strict";
const H = require("./helpers"); H.quiet();
const chain = H.chainHandlers(740, "SPY", [1, 3, 7, 14], 1);
const calls = H.mockBroker({
  get: (u) => (/^\/orders\/\w+/.test(u) ? { status: "filled", filled_qty: "1", filled_avg_price: "4.00" } : chain.get(u)),
  post: (u) => (u === "/orders" ? { id: "o" + Math.random().toString(36).slice(2, 7), status: "new" } : null),
});
const S = require(H.R("state.js")); const st = S.state; const LOG = []; S.logEvent = (t, m) => LOG.push(t + ": " + m);
{ const sig = require(H.R("signals.js")); const real = sig.getETTime;
  sig.getETTime = (d) => { const t = real(d); t.setHours(10, 30, 0, 0); return t; }; }
const ex = require(H.R("execution.js")), A = require(H.R("agentSleeve.js")), EE = require(H.R("exitEngine.js"));
ex.initExecution({ dryRunMode: false, syncCash: async () => {} });
(async () => {
  st.cash = 82000; st.equity = 82000; st.positions = []; st._pendingOrder = null; st._entryFwd = []; st._observeOnly = false;
  const now = Date.now(), sig = "agopt-test-600";
  st._agentSleeve = { day: "x", mode: "live", log: [], optTrades: [], optChanges: 0, opt: { status: "pending", und: "SPY", type: "put", expiry: "far", signalId: sig, at: now, m: 600, ref: 740.2, reason: "test" } };
  const live = { ticker: "SPY", isIndex: true, price: 740.2, _mrFade: { invalidationPx: 1 } };

  // 1. the scan's hook: real chain, real contract shape, real entry engine
  const opened = await A.optionEntry({ state: st, liveStock: live, price: 740.2, executeTrade: ex.executeTrade, logEvent: S.logEvent, markDirty: () => {} });
  const pos = st.positions.find(p => p.signalId === sig), o = st._agentSleeve.opt;
  H.ok(opened === true && pos, "the option is opened through the real executeTrade", LOG.filter(l => /skip|filter|BLOCK|refused|not opened/.test(l)).slice(0, 4).join(" | "));
  H.ok(pos && pos.optionType === "put" && pos.contracts === 1 && pos.entryStrategy === "agent-sleeve" && pos._agentHold === true && !pos._isStraddle && !pos._straddleHold && !pos._isMrFade, "one put contract, labelled agent-sleeve, stamped as the agent's and as nothing else", pos && JSON.stringify([pos.optionType, pos.contracts, pos.entryStrategy, pos._agentHold, pos._isStraddle, pos._isMrFade]));
  const rows = await ex.fetchStraddleRows("SPY", 740.2), want = A.pickOption(rows, "put", "far").row;
  H.ok(pos && want && pos.contractSymbol === want.symbol && want.dte <= 7 && want.dte === Math.max(...rows.filter(r => r.type === "put" && r.dte <= 7 && Math.abs(r.delta) >= 0.4 && Math.abs(r.delta) <= 0.6).map(r => r.dte)) && rows.some(r => r.dte > 7) && Math.abs(Math.abs(want.delta) - 0.5) <= 0.1, "exactly the contract the sleeve picked: near the money, the furthest listed expiry inside a week", want && `${want.symbol} dte ${want.dte} delta ${want.delta}`);
  H.ok(o && o.status === "open" && o.contract === pos.contractSymbol && st._agentSleeve.optChanges === 1 && !("busy" in o), "the sleeve's record shows it open");
  const fl = st._entryInFlight && st._entryInFlight[pos.contractSymbol];
  H.ok(fl && fl.agentHold === true && fl.straddleHold === false && fl.straddle === false && fl.strategy === "agent-sleeve" && fl.signalId === sig, "in-flight stamp: the agent's, not a straddle (for a reconciler rebuild)", JSON.stringify(fl));
  H.ok(live._straddle === undefined && live._agentOpt === undefined && live._cachedContract === undefined && live._mrFade && live._mrFade.invalidationPx === 1, "the scan's stock object is handed back with its own flags");
  const sent = calls.post.filter(c => c.u === "/orders");
  H.ok(sent.length >= 1 && sent.every(c => c.b.symbol === pos.contractSymbol && String(c.b.qty) === "1" && c.b.side === "buy"), "buy orders for that one contract, one lot, are all that reached the broker", JSON.stringify(sent.map(c => [c.b.symbol, c.b.qty, c.b.side])));

  // 2. the real exit engine leaves it alone, however far it has fallen, and closes it only if carried overnight
  // checkExits(positions, option snapshots by contract, underlying price by index, news, ctx)
  const run = async (p) => EE.checkExits([p], { [p.contractSymbol]: { latestQuote: { bp: +(p.currentPrice - 0.02).toFixed(2), ap: +(p.currentPrice + 0.02).toFixed(2) }, greeks: { delta: -0.2, theta: -0.3 } } }, [740.2], {}, { scanET: new Date() });
  const deep = Object.assign({}, pos, { currentPrice: pos.premium * 0.35, _lastRealPrice: pos.premium * 0.35, openDate: new Date(Date.now() - 3 * 3600e3).toISOString() });
  let d1 = null, d2 = null, d3 = null, err = "";
  try { d1 = await run(Object.assign({}, deep)); d2 = await run(Object.assign({}, deep, { _agentHold: false, entryStrategy: "breakout-or-context" })); d3 = await run(Object.assign({}, deep, { openDate: new Date(Date.now() - 30 * 3600e3).toISOString() })); } catch (e) { err = e.message; }
  const acts = (d) => (Array.isArray(d) ? d : (d && d.decisions) || []).filter(x => x.action === "close").map(x => x.reason);
  const seen = Object.assign({}, deep, { currentPrice: 9.99 }); let d0 = null;
  try { seen.currentPrice = deep.currentPrice; const q = Object.assign({}, deep); d0 = await EE.checkExits([q], { [q.contractSymbol]: { latestQuote: { bp: 1.00, ap: 1.10 }, greeks: {} } }, [740.2], {}, { scanET: new Date() }); seen.currentPrice = q.currentPrice; } catch (e) { err = e.message; }
  H.ok(!err && acts(d0).length === 0 && seen.currentPrice === 1.05, "the engine still marks the agent's option to the live quote (so the agent sees its premium)", err || String(seen.currentPrice));
  H.ok(!err && acts(d1).length === 0, "down 65% and three hours old: the exit engine takes no action on the agent's option", err || acts(d1).join());
  H.ok(!err && acts(d2).length === 1, "the same position without the agent's stamp IS closed by the engine's own rules (so the stamp is what holds it)", err || acts(d2).join());
  H.ok(!err && acts(d3).join() === "agent-stale", "carried overnight: closed at the first scan", err || acts(d3).join());
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
