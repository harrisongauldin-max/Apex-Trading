// EOD report (10/7, 10/12): realized lines, open-position P&L, account-change basis + label, Sleeve column, footer,
// and the entry forward-ledger CSV incl. the mr-fade post-exit shadow columns. Runs the REAL sendEmail("eod")
// with the outgoing HTTP request intercepted — nothing is sent.
"use strict";
const H = require("./helpers"); H.quiet();
// dummy mail config AFTER helpers (which clears real keys); fetch is intercepted below, nothing is sent
process.env.RESEND_API_KEY = "test"; process.env.GMAIL_USER = "test@example.com";
H.mockBroker({ get: () => undefined });
let sent = null;
const nf = require.resolve("node-fetch", { paths: [H.ROOT] });
require(nf);
require.cache[nf].exports = async (url, opts) => {
  if (/resend\.com/.test(url)) { sent = JSON.parse(opts.body); return { ok: true, status: 200, json: async () => ({ id: "x" }), text: async () => "{}" }; }
  return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
};
const S = require(H.R("state.js")); const st = S.state;
const rep = require(H.R("reporting.js"));
const etDay = S.getETDateStr();
const at = (d, h = 14) => Date.parse(`${d}T${String(h + 4).padStart(2, "0")}:00:00Z`);   // h = ET hour (EDT)
const dPlus = (k) => { const t = new Date(etDay + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + k); return t.toISOString().slice(0, 10); };
const dow = new Date(etDay + "T12:00:00Z").getUTCDay();
const monday = dPlus(-((dow + 6) % 7));

(async () => {
  Object.assign(st, {
    cash: 79090.21, weekStartCash: 70000, totalRevenue: 17944,
    positions: [{ ticker: "SPY", premium: 25.72, currentPrice: 24.0, contracts: 2, cost: 5144, strike: 768, optionType: "call", expDate: "2026-11-30", entryStrategy: "trend-swing" }],
    closedTrades: [{ ticker: "SPY", pnl: 100, reason: "x", closeTime: at(monday) }, { ticker: "QQQ", pnl: -40, reason: "x", closeTime: at(etDay, 11) }],
    _alpacaTruth: { totalPnL: 604, dayBaselineSource: "apex-snapshot 2026-10-08 16:03 ET", openPositions: [{ unrealizedPnL: -185 }] },
  });
  const txt = rep.buildEmailHTML("eod").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const grab = (k, n = 70) => { const i = txt.indexOf(k); return i < 0 ? "" : txt.slice(i, i + n); };
  H.ok(/Open positions \(since entry\): \$-185\.00/.test(txt), "open positions since entry from Alpaca", grab("Open positions"));
  H.ok(/Account change today: \+\$604\.00/.test(txt) && !/vs Alpaca's prior close/.test(txt), "account change on the snapshot basis, no fallback label", grab("Account change"));
  H.ok(/Week-to-date realized \(option book, since Mon\) \+\$60\.00/.test(txt) && /Month-to-date realized \(option book\)/.test(txt), "week-to-date realized from closed trades, labelled as the option book's", grab("Week-to-date"));
  // 12/18: the closing line, the tile and the subject count every sleeve's closed trades, not the option book alone
  // on a Monday the fixture's "earlier this week" trade (+$100) is also today's, so these expectations follow the calendar (12/21: the three checks below failed on Mondays)
  const nOB = monday === etDay ? 2 : 1, uOB = monday === etDay ? 60 : -40, money = (v) => `${v >= 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}`;
  H.ok(txt.includes(`Market closed. ${nOB} trade${nOB !== 1 ? "s" : ""} closed today: option book ${nOB} (${money(uOB)}). Realized today: ${uOB >= 0 ? "+" : ""}$${uOB.toFixed(2)} · account change`), "with only the option book trading, the closing line names it and its trades", grab("Market closed", 150));
  { const keep = [st._qmom, st._sip, st._agentSleeve];
    st._qmom = { day: etDay, mode: "live", trades: [{ pnl: 637.01 }] };
    st._sip = { day: etDay, mode: "live", cands: [{ status: "closed", pnl: 5.10 }, { status: "closed", pnl: -5.29 }, { status: "not triggered" }] };
    st._agentSleeve = { day: etDay, mode: "live", trades: [{ sym: "SPY", pid: 1, qty: 8, pnl: 7.76, part: true, entryM: 572 }, { sym: "SPY", pid: 1, qty: 7, pnl: 85.30, entryM: 572 }], optTrades: [{ pnl: 49 }, { pnl: 12, shadow: true }] };
    const sd = rep.sleeveDays(st, etDay), t3 = rep.buildEmailHTML("eod").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    H.ok(sd.n === 5 + nOB && sd.usd === +(778.88 + uOB).toFixed(2) && sd.parts.map(p => p.name).join() === "option book,QQQ momentum,agent,stocks in play" && sd.parts[2].what === "1 share + 1 option" && sd.parts[2].usd === 142.06,
      "every sleeve's closed trades are counted from its own state: a position sold in two pieces is one trade, a shadow option is not counted", JSON.stringify(sd));
    const tot = (778.88 + uOB).toFixed(2);
    H.ok(t3.includes(`Market closed. ${5 + nOB} trades closed today: option book ${nOB} (${money(uOB)}) · QQQ momentum 1 (+$637.01) · agent 1 share + 1 option (+$142.06) · stocks in play 2 (−$0.19). Realized today: +$${tot}`) && (t3.includes(`REALIZED P&amp;L (today's trades, all sleeves) +$${tot}`) || t3.includes(`REALIZED P&L (today's trades, all sleeves) +$${tot}`)),
      "the closing line and the tile show all of them (12/17: the email said 1 trade, +$20.00, on a +$799 day)", (t3.match(/Market closed.{0,220}/) || [""])[0]);
    st._qmom.day = "2026-01-02"; st._sip.mode = "shadow";
    H.ok(rep.sleeveDays(st, etDay).parts.map(p => p.name).join() === "option book,agent", "a sleeve holding another day's state, or running in shadow, adds nothing");
    [st._qmom, st._sip, st._agentSleeve] = keep; }
  H.ok(!/Weekly P&L|Monthly Revenue|Unrealized \(open marks\)/.test(txt), "retired mixed-basis lines are gone");
  H.ok(/Sleeve/.test(txt) && /Trend-swing/.test(txt) && !/\?\/100/.test(txt), "positions table shows the sleeve, not the retired score");
  H.ok(/autonomous SPY\/QQQ options/.test(txt) && !/Spread Trader/.test(txt), "footer updated");

  st._alpacaTruth.dayBaselineSource = "alpaca-last-equity";
  const txt2 = rep.buildEmailHTML("eod").replace(/<[^>]+>/g, " ");
  H.ok(/vs Alpaca's prior close/.test(txt2), "fallback basis is labeled in the report");

  // entry forward ledger CSV through the real sendEmail("eod")
  const now = Date.now();
  st._entryFwd = [
    { signalId: "QQQ-call-mrfade-1", ticker: "QQQ", side: "call", at: now - 70 * 60000, px: 751.89, score: 0, volPace: 0.81, fwdPct: -0.728, fwdMins: 30,
      mrInv: 750.01, mrTgt0: 754.1, mrInvMin: 2.4, mrTgtMin: null, mrMfe: 0.02, mrMae: -0.91, mr60: -0.6, mrTrack: 60, mrDone: true },
    { signalId: "QQQ-call-mrfade-2", ticker: "QQQ", side: "call", at: now - 20 * 60000, px: 743.51, score: 0, volPace: 1.2, fwdPct: null, fwdMins: null,
      mrInv: 741.65, mrTgt0: 751.2, mrInvMin: null, mrTgtMin: 14.5, mrMfe: 0.35, mrMae: -0.05, mr60: null, mrTrack: 20, mrDone: false },
    { signalId: "SPY-put-itrend-3", ticker: "SPY", side: "put", at: now - 40 * 60000, px: 774.38, score: 0, volPace: 0.55, fwdPct: 0.027, fwdMins: 30 },
  ];
  st._dailyLogBuffer = [{ time: new Date(now - 60000).toISOString(), type: "scan", message: "Scan | VIX:27.2 | cash:$80229" }, { time: new Date(now - 30000).toISOString(), type: "trade", message: "[QMOM] ENTRY short 65 QQQ" }];
  sent = null;
  await rep.sendEmail("eod");
  H.ok(sent && /Record check skipped — no fill data from Alpaca/.test(sent.html || ""), "EOD email carries the record check (skipped, and says so, when Alpaca returns nothing)");
  // 11/30: the EOD email carries ONE attachment — argo-eod-<day>.zip — with every file inside a folder of the same name
  const ZL = require(H.R("zipLite.js"));
  const zipAtt = sent && (sent.attachments || [])[0];
  const dayET = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  H.ok(sent && sent.attachments.length === 1 && zipAtt.filename === `argo-eod-${dayET}.zip`, "EOD email: one attachment, argo-eod-<day>.zip", sent ? (sent.attachments || []).map(a => a.filename).join(", ") : "no email captured");
  let inZip = []; try { inZip = ZL.unzip(Buffer.from(zipAtt.content, "base64")); } catch (e) { H.ok(false, "the zip opens", e.message); }
  H.ok(inZip.length >= 2 && inZip.every(f => f.name.startsWith(`argo-eod-${dayET}/argo-`)) && !inZip.some(f => /\.gz$/.test(f.name)), "every file sits in the folder argo-eod-<day>/, nothing gzipped inside the zip", inZip.map(f => f.name).join(", "));
  const logIn = inZip.find(f => /argo-session-.*\.log$/.test(f.name));
  H.ok(!!logIn && /\[\w+\] /.test(logIn.data.toString("utf8")), "the session log is inside as plain text (.log)", logIn ? logIn.data.toString("utf8").slice(0, 60) : "no log in the zip");
  H.ok(logIn && /\[scan\] Scan \| VIX:27\.2/.test(logIn.data.toString("utf8")) && /\[trade\] \[QMOM\] ENTRY short 65 QQQ/.test(logIn.data.toString("utf8")), "log lines are intact after gunzip -> zip");
  // the same email with EOD_ATTACH_MODE "files" sends each file separately (the old behaviour) — same contents
  { const src = H.read("reporting.js");
    H.ok(/if \(EOD_ATTACH_MODE === "zip" && attachments\.length > 1\) \{/.test(src) && /catch \(_zipErr\) \{ logEvent\("warn", `\[EOD\] zip bundle skipped/.test(src) && /EOD_ATTACH_MODE = "zip"/.test(H.read("constants.js")),
         "reporting.js: zip only in \"zip\" mode and with more than one file; a zip failure falls back to separate files"); }
  const att0 = inZip.find(f => /\/argo-entryfwd-/.test(f.name));
  const att = att0 && { filename: att0.name.split("/").pop(), content: att0.data.toString("base64") };
  if (!att) { H.ok(false, "entryfwd CSV attached to the EOD email", sent ? `in the zip: ${inZip.map(f => f.name).join(", ")}` : "no email captured"); return H.done(); }
  const csv = Buffer.from(att.content, "base64").toString("utf8").trim().split("\n");
  const head = csv[0].split(","), rows = csv.slice(1).map(l => l.split(","));
  H.ok(rows.length === 3 && rows.every(r => r.length === head.length), "entryfwd CSV aligned", `header ${head.length} cols, rows ${rows.map(r => r.length).join("/")}`);
  const col = (r, k) => r[head.indexOf(k)];
  const r1 = rows.find(r => r[1] === "QQQ-call-mrfade-1"), r2 = rows.find(r => r[1] === "QQQ-call-mrfade-2"), r3 = rows.find(r => r[1] === "SPY-put-itrend-3");
  H.ok(col(r1, "mrFirst") === "invalidation" && col(r1, "mrInvHitMin") === "2.4" && col(r1, "mr60Pct") === "-0.6", "stopped fade: invalidation hit first, 60-min move recorded");
  H.ok(col(r2, "mrFirst") === "target" && col(r2, "mrTgtHitMin") === "14.5" && col(r2, "mr60Pct") === "", "fade that reverted: target hit first, still tracking");
  H.ok(col(r3, "mrInvPx") === "" && col(r3, "mrFirst") === "", "non-fade rows: mr columns blank");
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
