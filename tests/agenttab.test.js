// 12/11 (Harrison: "lets create an agent tab"): the dashboard's AGENT tab — the view (agentSleeve.dashboard), the route, and the
// page code run against a stand-in document. (The T17 button once wrote to an element that was not in the page; this checks ids.)
"use strict";
const H = require("./helpers"); H.quiet();
const A = require(H.R("agentSleeve.js"));
const page = H.read("public/index.html"), sv = H.read("server.js");
const NOW = Date.parse("2026-12-11T17:30:00Z"), DAY = "2026-12-11";                   // 12:30 pm ET

// ---------- a day in progress ----------
const s = A.freshDay(DAY);
Object.assign(s, { mode: "live", book: { QQQM: { dir: -1, qty: 29, entryPx: 268.50, entryRef: 268.40, entryM: 700, note: null }, GLD: { dir: 1, qty: 3, entryPx: 290.00, entryRef: 290.10, entryM: 715, note: null } }, eq: 80000,
  trig: [{ id: 4, watch: "SPY", when: "below", price: 716, trade: "QQQM", action: "flat", pct: 100 }, { id: 5, watch: "SPY", when: "above", price: 724.5, trade: "IWM", action: "long", pct: 20 }], trigFired: 2, guidance: "Cut QQQM if SPY reclaims <VWAP>.", fastCalls: 120, fastActs: 4,
  lastPx: { SPY: 721.1, QQQM: 267.33, GLD: 291.5, QQQ: 650.2 }, changes: 5, wakes: 2, optChanges: 3, calls: 41, usd: 1.6789, allow: 6.9231,
  lastCallAt: NOW - 120000, dayType: "event_driven", playbook: "Fade the open if <b>breadth</b> is weak.\nStand aside in chop.", byModel: { "claude-opus-5-5": { calls: 40, usd: 1.5 }, "claude-fable-5-2": { calls: 1, usd: 0.18 } },
  wake: { sym: "QQQM", above: 269.5, below: null, setM: 745 },
  opt: { status: "open", und: "SPY", type: "put", m: 690, ref: 722, signalId: "agopt-x", contract: "SPY261214P00721000" },
  trades: [{ sym: "SPY", dir: 1, qty: 11, entryM: 580, exitM: 600, entryPx: 720.1, exitPx: 721.3, entryRef: 720.05, exitRef: 721.25, pnl: 13.2, retBp: 16.7, refBp: 16.67, reason: "agent" },
           { sym: "TLT", dir: -1, qty: 90, entryM: 615, exitM: 640, entryPx: 86.2, exitPx: 86.5, entryRef: 86.21, exitRef: 86.49, pnl: -27, retBp: -34.8, refBp: -32.48, reason: "book corrected from the broker", est: true }],
  optTrades: [{ und: "QQQ", type: "call", strike: 650, exp: "2026-12-18", entryM: 600, exitM: 630, premIn: 7.55, premOut: 8.1, pnl: 55, pct: 7.28, dirBp: 21.5, reason: "agent-close" }],
  log: ["9:40 flat → long SPY: <script>alert(1)</script> breakout", "10:15 flat → short TLT (not done: no price for TLT): x", "10:20 no decision", "11:40 flat → short QQQM | option: SPY put near ordered [wake QQQM – / 269.5]: tech weak"] });
const mem = { notebook: "Rule 1: wait for the first 15 minutes.\n<img src=x onerror=alert(2)>", lessons: [{ day: "2026-12-10", lesson: "One day proves little & nothing." }], month: { ym: "2026-12", usd: 12.3456, calls: 300 },
  trades: Array.from({ length: 12 }, (_, i) => ({ day: "2026-12-10", sym: "SPY", dir: 1, mins: 20, refBp: i % 3 ? 6 : -4, retBp: 5 })),
  optTrades: [{ day: "2026-12-10", und: "SPY", type: "call", pnl: -40, pct: -9, dirBp: -12 }, { day: "2026-12-10", und: "QQQ", type: "put", pnl: null, shadow: true }],
  days: [{ day: "2026-12-10", mode: "live", trades: 12, pnl: 31.5, refBp: 32, orders: 24, wakes: 1, calls: 77, usd: 3.9, halt: null, thrift: true, optTrades: 1, optPnl: -40 }] };
const state = { _agentSleeve: s, _agentSleeveMem: mem, positions: [{ ticker: "SPY", optionType: "put", contractSymbol: "SPY261214P00721000", strike: 721, expDate: "2026-12-14", premium: 3.10, currentPrice: 3.55, contracts: 1, _agentHold: true, signalId: "agopt-x" }, { ticker: "SPY", optionType: "call", contractSymbol: "OTHER", premium: 9, currentPrice: 1 }] };
const before = JSON.stringify(state);
const d = A.dashboard(state, NOW);
H.ok(JSON.stringify(state) === before, "the view changes nothing in state");
H.ok(d.enabled === true && d.today === DAY && d.day.isToday === true && d.trades.funds.join() === "SPY,QQQM,IWM,DIA,TLT,GLD" && d.trades.optionsOn.join() === "SPY,QQQ" && d.trades.optionEntriesPerDay === null && d.trades.ordersPerDay === null && d.models.decide === "claude-opus-5-5" && d.models.plan === "claude-fable-5-2" && d.models.fast === "claude-haiku-5-5", "what it trades and which models, as configured");
const p = d.day.positions[0], o = d.day.option;
H.ok(d.day.positions.length === 2 && d.day.positions[1].symbol === "GLD" && d.day.positions[1].side === "long" && d.day.positions[1].openUsd === 4.5 && p.budgetPct === 97 && d.day.positions[1].budgetPct === 11 && d.day.budgetUsedPct === 100 && d.day.triggers.length === 2 && d.day.triggers[0].pct === null && d.day.triggers[1].pct === 20 && d.day.triggersFired === 2 && d.day.guidance.length > 0 && d.day.fast.on === true && d.day.fast.acts === 4 && d.day.fast.calls === 120, "every position with its share of the budget; standing trigger orders; the fast model's guidance and activity", JSON.stringify([d.day.positions.map(x => x.budgetPct), d.day.budgetUsedPct]));
H.ok(p.side === "short" && p.symbol === "QQQM" && p.shares === 29 && p.since === "11:40" && p.lastPrice === 267.33 && p.openUsd === +((268.50 - 267.33) * 29).toFixed(2) && Math.abs(p.openBp - (-(267.33 / 268.40 - 1) * 1e4)) < 0.01, "share position: fund, size, and the open result at its last decision's price (dollars from the fill, bp from the decision price)", JSON.stringify(p));
H.ok(o.status === "open" && o.underlying === "SPY" && o.type === "put" && o.strike === 721 && o.expiry === "2026-12-14" && o.premiumIn === 3.1 && o.premiumNow === 3.55 && o.openUsd === 45 && o.openPct === 14.52 && o.since === "11:30", "option: read from the agent's own position (not another rule's SPY option), with its open result", JSON.stringify(o));
H.ok(d.day.sharePnl === -13.8 && d.day.shareBp === -15.81 && d.day.optionPnl === 55 && d.day.orders === 5 && d.day.optionEntries === 3 && d.day.usd === 1.68 && d.day.allow === 6.92 && d.day.byModel.length === 2 && d.day.alarm.symbol === "QQQM" && d.day.alarm.above === 269.5 && d.day.trades[1].est === true && d.day.optionTrades[0].underlyingBp === 21.5, "today's closed results, counts, spend per model and alarm");
H.ok(d.record.shareTrades === 14 && d.record.judgedAt === 200 && Math.abs(d.record.meanBp - (8 * 6 - 4 * 4 + 16.67 - 32.48) / 14) < 0.01 && d.record.twinPct > 0 && d.record.twinPct <= 1 && d.record.passPct === 0.95 && d.record.optionTrades === 2 && d.record.optionPnl === 15 && d.record.optionWon === 1, "the record counts today's closed trades as they close (12 filed + 2 today); options apart (a shadow option has no dollars and is not counted)", JSON.stringify(d.record));
H.ok(d.record.sharePnl === +(31.5 - 13.8).toFixed(2) && d.record.optionPnlAll === 15 && d.days.length === 1 && d.days[0].thrift === true && d.spend.usd === 12.35 && d.spend.cap === 90, "all-days totals add today's closed trades to the finished days; month spend against the cap");
const dFinal = A.dashboard({ _agentSleeve: Object.assign({}, s, { final: true }), _agentSleeveMem: Object.assign({}, mem, { days: mem.days.concat([{ day: DAY, trades: 2, pnl: -13.8, refBp: -15.81, optTrades: 1, optPnl: 55 }]) }), positions: [] }, NOW);
H.ok(dFinal.record.sharePnl === +(31.5 - 13.8).toFixed(2) && dFinal.record.optionPnlAll === 15 && dFinal.record.shareTrades === 12 && dFinal.record.optionTrades === 1 && dFinal.day.option.premiumNow === null, "once the day is finalised its trades come from the filed record only: nothing is counted twice");
const d0 = A.dashboard({}, NOW), dOld = A.dashboard({ _agentSleeve: A.freshDay("2026-12-10"), _agentSleeveMem: {} }, NOW);
H.ok(d0.day === null && d0.record.shareTrades === 0 && d0.days.length === 0 && d0.notebook === "" && dOld.day.isToday === false && dOld.day.position === null && dOld.day.option === null, "empty state and a stale day both give a clean view");

// ---------- the page code, run against a stand-in document ----------
const code = H.extractBetween(page, "// ── AGENT TAB (start)", "// ── AGENT TAB (end)");
H.ok(code && /async function loadAgent\(\)/.test(code) && /function renderAgent\(d\)/.test(code), "the tab's code is in the page");
const ids = [...new Set([...code.matchAll(/(?:set|\$|getElementById)\('([a-z-]+)'/g)].map(m => m[1]))];
H.ok(ids.length >= 8 && ids.every(id => page.includes(`id="${id}"`)), "every element the tab's code writes to exists in the page", ids.filter(id => !page.includes(`id="${id}"`)).join(", ") || ids.join(", "));
const run = (payload, fetchImpl) => { const els = {}; const document = { getElementById: (id) => (page.includes(`id="${id}"`) ? (els[id] || (els[id] = { innerHTML: "" })) : null) };
  const f = new Function("document", "fetch", code + "\n; return { renderAgent, loadAgent };")(document, fetchImpl || (async () => ({ ok: true, json: async () => payload })));
  return { f, els }; };
let R = run(d); R.f.renderAgent(JSON.parse(JSON.stringify(d)));
const all = Object.values(R.els).map(e => e.innerHTML).join("\n");
H.ok(ids.filter(id => id !== "tab-agent").every(id => R.els[id] && R.els[id].innerHTML.length > 20), "every section is filled", ids.filter(id => !(R.els[id] && R.els[id].innerHTML.length > 20)).join(", "));
H.ok(!/undefined|NaN|\[object|>null<|\$null/.test(all), "nothing renders as undefined, NaN or null", (all.match(/.{30}(undefined|NaN|\[object|>null<).{30}/) || [""])[0]);
H.ok(!/<script>alert|<img src=x|<b>breadth/.test(all) && /&lt;script&gt;alert\(1\)&lt;\/script&gt;/.test(all) && /&lt;img src=x onerror=alert\(2\)&gt;/.test(all) && /&lt;b&gt;breadth&lt;\/b&gt;/.test(all) && /little &amp; nothing/.test(all), "everything the model wrote is escaped before it reaches the page");
H.ok(/LIVE \(paper orders\)/.test(R.els["ag-head"].innerHTML) && />running</.test(R.els["ag-head"].innerHTML) && /claude-opus-5-5/.test(R.els["ag-head"].innerHTML) && /SPY, QQQM, IWM, DIA, TLT, GLD/.test(R.els["ag-head"].innerHTML), "header: mode, status, models, what it may trade");
H.ok(/SHORT 29 QQQM/.test(R.els["ag-now"].innerHTML) && /\+\$33\.93/.test(R.els["ag-now"].innerHTML) && /SPY PUT \$721/.test(R.els["ag-now"].innerHTML) && /\+\$45\.00/.test(R.els["ag-now"].innerHTML) && /\+14\.5%<\/span>/.test(R.els["ag-now"].innerHTML) && /QQQM trades at or above \$269\.50/.test(R.els["ag-now"].innerHTML) && /a few minutes old/.test(R.els["ag-now"].innerHTML) && /12:28 PM ET/.test(R.els["ag-now"].innerHTML), "holding now: shares, option, alarm, and how old the prices are");
const nowHtml = R.els["ag-now"].innerHTML;
H.ok(/LONG 3 GLD/.test(nowHtml) && /97% of its budget/.test(nowHtml) && /100% of its budget is in use/.test(nowHtml) && /if SPY trades at or below \$716\.00, go <b>flat QQQM<\/b> — from code/.test(nowHtml) && /if SPY trades at or above \$724\.50, go <b>long IWM<\/b> with 20% of its budget/.test(nowHtml) && /Cut QQQM if SPY reclaims &lt;VWAP&gt;\./.test(nowHtml) && !/<VWAP>/.test(nowHtml) && /4 actions by the fast model \(120 calls\), 2 trigger orders fired/.test(nowHtml) && /5 share orders,/.test(nowHtml), "holding now: every position, the standing trigger orders, the guidance (escaped), and who did what today");
H.ok(/claude-haiku-5-5<\/b> can act every minute/.test(R.els["ag-head"].innerHTML) && /Together they share 10% of the account\./.test(R.els["ag-head"].innerHTML) && /trigger orders fire from code/.test(R.els["ag-head"].innerHTML), "header: several positions sharing 10%, the fast model, trigger orders");
const tiles = R.els["ag-tiles"].innerHTML;
H.ok(/\+\$41\.20/.test(tiles) && /\+\$32\.70/.test(tiles) && /14 <span[^>]*>of 200/.test(tiles) && /ahead of \d+%/.test(tiles) && /needs 95% at 200 trades/.test(tiles) && /no pass line yet/.test(tiles) && /\$12\.35 <span[^>]*>of \$90 this month/.test(tiles) && /today \$1\.68 of a \$6\.92 share/.test(tiles), "tiles: today, all days, the record, the twins, options, spend", tiles.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 400));
const setupHtml = R.els["ag-setup"].innerHTML;
H.ok(d.bySetup.share_trades === 14 && />Fund<\/td><td>SPY<\/td><td>13</.test(setupHtml) && />TLT<\/td><td>1</.test(setupHtml) && />Side</.test(setupHtml) && /Small groups prove little/.test(setupHtml) && !/undefined|NaN/.test(setupHtml) && /Day type it called:<\/span> <b>event driven<\/b>/.test(R.els["ag-plan"].innerHTML) && /2 share trades closed of about 10 expected today/.test(R.els["ag-plan"].innerHTML), "the record by kind of trade is a table on the tab; the plan card shows the day type it called and the pace", setupHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300));
const logHtml = R.els["ag-log"].innerHTML;
H.ok(logHtml.indexOf("11:40 flat") < logHtml.indexOf("9:40 flat") && (logHtml.match(/color:var\(--orange\)/g) || []).length === 2 && /TLT/.test(R.els["ag-trades"].innerHTML) && /\(estimated\)/.test(R.els["ag-trades"].innerHTML) && /QQQ call \$650 2026-12-18/.test(R.els["ag-trades"].innerHTML) && /2026-12-10/.test(R.els["ag-days"].innerHTML) && /cheaper model part of the day/.test(R.els["ag-days"].innerHTML), "decisions newest first with failures marked; today's trades; the day table");
for (const [name, payload, want] of [["no session yet", d0, /no session yet today/], ["fast model off", Object.assign({}, d, { day: Object.assign({}, d.day, { fast: { on: false, off: "not_found_error: model", calls: 3, acts: 0 } }) }), /fast model off today: not_found_error/], ["switched off", Object.assign({}, d0, { enabled: false }), /SWITCHED OFF/], ["stopped", Object.assign({}, d, { day: Object.assign({}, d.day, { halt: "monthly budget reached ($90.00 of $90)" }) }), /stopped: monthly budget reached/], ["skipped", Object.assign({}, d, { day: Object.assign({}, d.day, { skip: "early close — not traded", positions: [], position: null, option: null, alarm: null, triggers: [], guidance: "", trades: [], optionTrades: [], decisions: [], playbook: "" }) }), /not running today: early close/]]) {
  R = run(payload); let err = ""; try { R.f.renderAgent(JSON.parse(JSON.stringify(payload))); } catch (e) { err = e.message; }
  const html = Object.values(R.els).map(e => e.innerHTML).join("\n");
  H.ok(!err && want.test(html) && !/undefined|NaN|\[object/.test(html), `renders cleanly: ${name}`, err || (html.match(/.{20}(undefined|NaN).{20}/) || [""])[0]);
}
(async () => {
  R = run(d, async () => ({ ok: false, status: 502 })); await R.f.loadAgent();
  H.ok(/Could not load the agent sleeve \(HTTP 502\)/.test(R.els["ag-head"].innerHTML), "a failed request says so instead of leaving the tab blank");
  R = run(d); await R.f.loadAgent();
  H.ok(/SHORT 29 QQQM/.test(R.els["ag-now"].innerHTML), "loadAgent fetches /api/agent and renders it");

  // ---------- wiring ----------
  H.ok(/<div class="tab" onclick="switchTab\('agent'\)">AGENT<\/div>/.test(page) && /<div id="tab-agent" class="content">/.test(page) && /if \(name==='agent'\)\s+loadAgent\(\);/.test(page) && /getElementById\('tab-agent'\); if \(t && t\.classList\.contains\('active'\)\) loadAgent\(\); \}, 15000\)/.test(page), "page: the tab, its panel, load on open, refresh every 15 s while open");
  const blk = H.extractBlock(sv, "(req, res) =>", { includeHead: true, fromIndex: sv.indexOf('app.get("/api/agent"') });
  H.ok(sv.indexOf('app.get("/api/agent"') > 0 && /require\('\.\/agentSleeve'\)\.dashboard\(state\)/.test(blk) && !/requireSecret|state\.[a-zA-Z_]+\s*=[^=]/.test(blk) && !/app\.post\("\/api\/agent"/.test(sv), "server: GET /api/agent returns the view and writes nothing");
  H.ok(!/ANTHROPIC|api[-_]?key|x-api-key/i.test(JSON.stringify(d)), "no key or secret in what the route returns");
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
