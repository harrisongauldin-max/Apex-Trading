// 12/11: the agent sleeve's options against the REAL chain fetch, the REAL quote fetch, the REAL entry engine and the REAL
// exit engine, with a mocked broker. (agentsleeve.test.js covers the sleeve's own logic against fakes; this file checks
// the modules it leans on and the two places the option books must keep out of each other's way.)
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
Object.assign(require(H.R("constants.js")), { AGENT_SLEEVE_LADDER: false });   // 12/19: this file tests the stop, target and time limit as armed before the ladder (tests/agentladder.test.js has the ladder)
const ex = require(H.R("execution.js")), A = require(H.R("agentSleeve.js")), EE = require(H.R("exitEngine.js")), ST = require(H.R("straddleStrategy.js"));
ex.initExecution({ dryRunMode: false, syncCash: async () => {} });
(async () => {
  st.cash = 82000; st.equity = 82000; st.positions = []; st._pendingOrder = null; st._entryFwd = []; st._observeOnly = false; st._agentSleeve = null;

  // 1. the real chain fetch, at the sleeve's wider strike window, feeds every structure
  const g0 = calls.get.length; const narrow = await ex.fetchStraddleRows("SPY", 740.2); const g1 = calls.get.length; const rows = await ex.fetchStraddleRows("SPY", 740.2, { band: A.CFG.OPT_BAND });
  const urls = (from, to) => calls.get.slice(from, to).filter(u => typeof u === "string" && u.startsWith("/options/contracts"));
  const lo = (u) => +/strike_price_gte=([\d.]+)/.exec(u)[1], hi = (u) => +/strike_price_lte=([\d.]+)/.exec(u)[1];
  H.ok(urls(g0, g1).length >= 2 && urls(g0, g1).every(u => lo(u) === +(740.2 * 0.99).toFixed(2) && hi(u) === +(740.2 * 1.01).toFixed(2)) && urls(g1).length >= 2 && urls(g1).every(u => lo(u) === +(740.2 * 0.97).toFixed(2) && hi(u) === +(740.2 * 1.03).toFixed(2)) && narrow.length > 0 && rows.every(r => r.dte >= 1) && rows.some(r => r.type === "put") && rows.some(r => r.type === "call"), "chain fetch: the sleeve asks for strikes 3% either side (the straddle's own 1% window is unchanged); no 0DTE", urls(g1)[0]);
  const built = {};
  for (const k of Object.keys(A.OPT_KINDS)) for (const ex2 of ["near", "far"]) for (const wd of ["narrow", "wide"]) built[`${k}|${ex2}|${wd}`] = A.buildStructure(rows, { structure: k, underlying: "SPY", expiry: ex2, width: wd }, 740.2);
  const bad = Object.entries(built).filter(([, b]) => b.none).map(([k, b]) => `${k}: ${b.none}`);
  H.ok(bad.length === 0, "every structure, both expiries, both widths, can be built from a real-shaped chain", bad.slice(0, 3).join(" | "));
  H.ok(Object.values(built).every(b => !b.none && b.dte <= 7 && b.maxLoss > 0 && b.maxLoss <= A.CFG.OPT_MAX_LOSS_USD && ["call", "put"].every(ty => b.legs.filter(l => l.type === ty && l.side < 0).length <= b.legs.filter(l => l.type === ty && l.side > 0).length)), "each stays inside 7 days and the $1,500 loss limit, and never sells an option without buying one of its type");
  const ic = built["iron_condor|far|wide"], cs = built["bull_put_spread|near|narrow"];
  H.ok(ic.legs.length === 4 && ic.legs.map(l => l.side).join() === "-1,1,-1,1" && ic.legs[0].strike < 740.2 && ic.legs[1].strike < ic.legs[0].strike && ic.legs[2].strike > 740.2 && ic.legs[3].strike > ic.legs[2].strike && ic.worst < 0 && cs.worst < 0 && Math.abs(cs.maxLoss - (cs.legs[0].strike - cs.legs[1].strike + cs.worst) * 100) < 0.011, "an iron condor sells a put below and a call above the price, each with a bought option further out; a credit spread can lose its width less the credit", JSON.stringify(ic.legs.map(l => [l.side, l.type, l.strike])));

  // 2. the real quote fetch marks the legs
  const sn = await ex.fetchOptionSnaps(ic.legs.map(l => l.sym));
  H.ok(ic.legs.every(l => sn[l.sym] && sn[l.sym].bid > 0 && sn[l.sym].ask >= sn[l.sym].bid && Math.abs(sn[l.sym].mid - (sn[l.sym].bid + sn[l.sym].ask) / 2) < 1e-4) && Object.keys(await ex.fetchOptionSnaps([])).length === 0, "quote fetch: bid, ask and mid for each leg");
  H.ok(ic.legs.every(l => typeof sn[l.sym].delta === "number" && (l.type === "call" ? sn[l.sym].delta > 0 : sn[l.sym].delta < 0) && "gamma" in sn[l.sym] && "theta" in sn[l.sym] && "vega" in sn[l.sym] && "iv" in sn[l.sym]), "quote fetch: the greeks the broker sends for each leg (delta signed by call or put)", JSON.stringify(sn[ic.legs[0].sym]));
  const body = A.optOrderBody(ic.legs, true, "agopt-test");
  H.ok(body.order_class === "mleg" && body.legs.length === 4 && body.legs.every(l => /^SPY\d{6}[CP]\d{8}$/.test(l.symbol) && l.ratio_qty === "1") && body.legs.filter(l => l.side === "sell").every(l => l.position_intent === "sell_to_open"), "the order for it is one multi-leg order on four real contract symbols");

  // 3. one net position per contract at the broker: the real entry engine will not open a contract the agent holds
  const pair = ST.pickPair(rows, 740.2), want = ST.asContract(pair.put);
  const stock = () => ({ ticker: "SPY", isIndex: true, price: 740.2, _straddle: "hold", _stradIvRv: 1.3, _cachedContract: Object.assign({}, want) });
  st._agentSleeve = { day: "x", mode: "live", obook: [{ id: 1, kind: "long_put", und: "SPY", legs: [{ sym: want.symbol, type: "put", strike: want.strike, side: 1 }] }], oflight: [] };
  const n0 = calls.post.length, tt0 = (st.dataQuality || {}).totalTrades || 0;
  const refused = await ex.executeTrade(stock(), 740.2, 0, ["t"], 17, "put", false, 1.0, "sameweek", null, "T-1");
  H.ok(refused === false && calls.post.length === n0 && st.positions.length === 0 && ((st.dataQuality || {}).totalTrades || 0) === tt0 && LOG.some(l => new RegExp(`${want.symbol} is held by the agent sleeve - entry skipped`).test(l)), "the agent holds the contract: APEX's entry is skipped, nothing is sent or counted", LOG.slice(-3).join(" | "));
  st._agentSleeve.obook = []; st._agentSleeve.oflight = [want.symbol];
  H.ok((await ex.executeTrade(stock(), 740.2, 0, ["t"], 17, "put", false, 1.0, "sameweek", null, "T-2")) === false && calls.post.length === n0, "…the same while the agent's order for it is still on its way");
  st._agentSleeve.oflight = [];
  const opened = await ex.executeTrade(stock(), 740.2, 0, ["t"], 17, "put", false, 1.0, "sameweek", null, "T-3");
  const pos = st.positions.find(p => p.signalId === "T-3");
  H.ok(opened !== false && pos && pos.contractSymbol === want.symbol && !pos._agentHold && pos.entryStrategy !== "agent-sleeve", "…and goes through as before once the agent does not (and carries no agent label: the 12/11 morning route is gone)", LOG.filter(l => /skip|BLOCK|refused/.test(l)).slice(-2).join(" | "));
  H.ok(A.ownsOption(st, want.symbol) === false && A.buildStructure(rows, { structure: "long_put", underlying: "SPY", expiry: "near", width: "narrow" }, 740.2).legs.length === 1, "the sleeve does not claim APEX's contract");

  // 4. a position opened through the old route before this build: the real exit engine still leaves it alone and closes it if carried overnight
  if (pos) {
    // 12/28: "three hours old" must still be TODAY in New York, or the engine rightly calls it carried overnight: between
    // midnight and 3:00 am ET this test failed on the clock alone. The age is three hours, or the time since ET midnight if less.
    const _et = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" })), AGE3H = Math.min(3 * 3600e3, Math.max(60e3, (_et.getHours() * 3600 + _et.getMinutes() * 60 + _et.getSeconds()) * 1000 - 60e3));
    const run = async (p) => EE.checkExits([p], { [p.contractSymbol]: { latestQuote: { bp: +(p.currentPrice - 0.02).toFixed(2), ap: +(p.currentPrice + 0.02).toFixed(2) }, greeks: { delta: -0.2, theta: -0.3 } } }, [740.2], {}, { scanET: new Date() });
    const deep = Object.assign({}, pos, { _agentHold: true, entryStrategy: "agent-sleeve", _straddleHold: false, _isStraddle: false, currentPrice: pos.premium * 0.35, _lastRealPrice: pos.premium * 0.35, openDate: new Date(Date.now() - AGE3H).toISOString() });
    let d1 = null, d2 = null, d3 = null, err = "";
    try { d1 = await run(Object.assign({}, deep)); d2 = await run(Object.assign({}, deep, { _agentHold: false, entryStrategy: "breakout-or-context" })); d3 = await run(Object.assign({}, deep, { openDate: new Date(Date.now() - 30 * 3600e3).toISOString() })); } catch (e) { err = e.message; }
    const acts = (d) => (Array.isArray(d) ? d : (d && d.decisions) || []).filter(x => x.action === "close").map(x => x.reason);
    H.ok(!err && acts(d1).length === 0, "down 65% and three hours old with the agent's stamp: the exit engine takes no action", err || acts(d1).join());
    H.ok(!err && acts(d2).length === 1, "the same position without the stamp IS closed by the engine's own rules (so the stamp is what holds it)", err || acts(d2).join());
    H.ok(!err && acts(d3).join() === "agent-stale", "carried overnight: closed at the first scan", err || acts(d3).join());
  }
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
