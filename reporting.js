// reporting.js — APEX
// Email delivery, morning briefings, end-of-day reports.
'use strict';
const fmt = (n) => '$' + (n||0).toFixed(2);
const _nodeFetch = require('node-fetch');
const http  = require('http');
const https = require('https');
// 7/1 fix (Premature-close storm): Node 19+ made the global http/https agent keepAlive:true by default.
// node-fetch v2 reuses those pooled sockets; when Alpaca/Railway's edge closes an idle keep-alive socket,
// the next reuse fails mid-response with "Premature close" — the storm hitting every endpoint AND every host
// (data.alpaca, paper-api, anthropic, marketaux) at once. Forcing a fresh connection per request kills reuse.
const _noKeepAliveHttp  = new http.Agent({ keepAlive: false });
const _noKeepAliveHttps = new https.Agent({ keepAlive: false });
const _agentFor = (parsedURL) => parsedURL.protocol === 'http:' ? _noKeepAliveHttp : _noKeepAliveHttps;
const fetch = (url, opts = {}) => _nodeFetch(url, { agent: _agentFor, ...opts });
const { withTimeout ,
  alpacaGet, getStockBars
} = require('./broker');
const { state, logEvent, saveStateNow, markDirty, fetchRecentOutcomeRows } = require('./state');
const { telemetryCSV } = require('./telemetry');
const { redisFetch, usageSummary } = require('./redisIO');   // 10/12
const { outcomesCSV, OUTCOME_HEADER }  = require('./outcomes');
const { LOG_ATTACH_MAX_BYTES, EOD_ATTACH_MODE } = require('./constants');
// 8/12: DEFENSIVE REQUIRE. vol.js is OPTIONAL instrumentation — realized vol, IV-RV, surface,
// feasibility. It gates nothing and executes no trades. A hard top-level require made a missing
// file fatal: server.js -> scanner.js -> vol.js, so one absent module killed the whole process and
// Railway crash-looped it. That is not a degraded mode, it is a DEAD BOT — no stops, no fast-cut,
// no 3:15 flatten, open positions unmanaged. Optional instrumentation must never be able to do
// that. If vol.js is absent the measurement layer goes dark and everything else runs normally.
let VOL = null;
try {
  VOL = require('./vol.js');
} catch (_volReqErr) {
  console.error('[VOL] vol.js not found — vol instrumentation DISABLED, trading and exits unaffected. Add vol.js to the repo root to enable it.');
}
const { buildEfficacyReport, parseRows: parseOutcomeRows } = require('./efficacy');
const { realizedPnL, openRisk, openCostBasis,
        getETTime, isMarketHours ,
  heatPct, stockValue, calcRSI, calcGreeks
}                 = require('./signals');
const { RESEND_API_KEY, GMAIL_USER, MONTHLY_BUDGET,
        CAPITAL_FLOOR ,
  ALPACA_DATA, ANTHROPIC_API_KEY
,
  MS_PER_DAY, REDIS_URL, REDIS_TOKEN
}                            = require('./constants');

// 8/24: DURABLE RETENTION for the exports that weren't being kept (volsurface + the ledgers;
// telemetry/outcomes already persist via saveTelemetryToRedis/saveOutcomesToRedis). Mirrors that
// pattern — dated key, 90-day TTL — but CHUNKED, because a full-day volsurface (~6MB once chainSnaps
// captures the whole session) exceeds the Upstash REST request cap. Each chunk is its own request; a
// manifest key `argo:<name>:<date>` lists the chunk count for the reader (the future backtest reads
// manifest -> header + N, then chunks 0..N-1). Best-effort, fire-and-forget — never blocks the email.
async function _retainToRedis(name, dateStr, csv) {
  if (!REDIS_URL || !REDIS_TOKEN || !csv) return;
  const _lines = String(csv).split("\n");
  const header = _lines[0] || "";
  const data = _lines.slice(1).filter(Boolean);
  if (!data.length) return;
  const CHUNK = 4000;                                   // ~400KB/chunk, well under any REST cap
  const nChunks = Math.ceil(data.length / CHUNK);
  const _set = async (key, val) => {
    try {
      const r = await redisFetch(`${REDIS_URL}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify([["set", key, val, "EX", 7776000]]),
      });
      return r.ok;
    } catch (_) { return false; }
  };
  let ok = 0;
  for (let i = 0; i < nChunks; i++) {
    const payload = JSON.stringify({ date: dateStr, name, part: i, header, rows: data.slice(i * CHUNK, (i + 1) * CHUNK) });
    if (await _set(`argo:${name}:${dateStr}:${i}`, payload)) ok++;
  }
  await _set(`argo:${name}:${dateStr}`, JSON.stringify({ date: dateStr, name, header, chunks: nChunks, rows: data.length }));
  try { logEvent("scan", `[RETAIN] ${name} ${dateStr}: ${data.length} rows, ${ok}/${nChunks} chunk(s) -> Redis`); } catch (_) {}
}
const { countRecentDayTrades } = require('./risk');
const { getNewsForTicker, getUpcomingMacroEvents } = require('./market');

let _getAgentBriefing = async () => '';
let _getMacroNews     = async () => ({});
let _getDrawdown      = () => ({ level: 'normal' });
let _getFearGreed     = async () => ({ score: 50, label: 'Neutral' });
let _getVIX           = async () => null;

function initReporting({ getAgentMorningBriefing, getMacroNews,
                         getDrawdownProtocol, getFearAndGreed, getVIX } = {}) {
  if (getAgentMorningBriefing) _getAgentBriefing = getAgentMorningBriefing;
  if (getMacroNews)            _getMacroNews     = getMacroNews;
  if (getDrawdownProtocol)     _getDrawdown      = getDrawdownProtocol;
  if (getFearAndGreed)         _getFearGreed     = getFearAndGreed;
  if (getVIX)                  _getVIX           = getVIX;
}

// ─── marketContext placeholder (reporting reads it for email content) ─
let _marketContext = {};
function setReportingContext(ctx) { _marketContext = ctx; }

async function sendResendEmail(subject, html, attachments = []) {
  if (!RESEND_API_KEY || !GMAIL_USER) {
    console.log("[EMAIL] Resend not configured - set RESEND_API_KEY and GMAIL_USER in Railway");
    return false;
  }
  try {
    const res  = await withTimeout(fetch("https://api.resend.com/emails", {
      method:  "POST",
      headers: {
        "Authorization": `Bearer ${RESEND_API_KEY}`,
        "Content-Type":  "application/json",
      },
      body: JSON.stringify({
        from:    "APEX <onboarding@resend.dev>",
        to:      [GMAIL_USER],
        subject,
        html,
        ...(attachments && attachments.length ? { attachments } : {}),
      }),
    }), 10000);
    const data = await res.json();
    if (data.id) {
      console.log(`[EMAIL] Sent via Resend: ${data.id}`);
      return true;
    } else {
      console.log("[EMAIL] Resend error:", JSON.stringify(data));
      return false;
    }
  } catch(e) {
    console.log("[EMAIL] Resend failed:", e.message);
    return false;
  }
}

// 12/18 (Harrison's EOD email read "1 trade executed today. Realized today: +$20.00" on a day the account made $799): the
// subject, the realized tile and the closing line counted the option book only. This is every sleeve's closed trades for the
// ET day `dayET`, each from its own state. A sleeve that is off, in shadow, or still holding another day's state adds nothing.
// -> { n, usd, parts: [{ name, n, usd, what }], text }
function sleeveDays(st, dayET) {
  const parts = [], r2 = (x) => +(+x || 0).toFixed(2), sum = (a, f) => a.reduce((x, t) => x + (Number.isFinite(+f(t)) ? +f(t) : 0), 0);
  const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const add = (name, n, usd, what) => { if (n > 0) parts.push({ name, n, usd: r2(usd), what: what || `${n}` }); };
  const live = (s) => !!s && s.day === dayET && s.mode === "live";
  try { const ct = ((st && st.closedTrades) || []).filter(t => t && t.closeTime && etDay(t.closeTime) === dayET); add("option book", ct.length, sum(ct, t => (typeof t.pnl === "number" ? t.pnl : 0))); } catch (_) {}
  try { const s = st && st._qmom; if (live(s)) add("QQQ momentum", (s.trades || []).length, sum(s.trades || [], t => t.pnl)); } catch (_) {}
  try { const s = st && st._agentSleeve;
    if (live(s)) { const sh = require('./agentSleeve').posTrades(s).length, op = (s.optTrades || []).filter(t => t && !t.shadow && !t.test && t.pnl != null);
      add("agent", sh + op.length, sum(s.trades || [], t => t.pnl) + sum(op, t => t.pnl), [sh ? `${sh} share` : "", op.length ? `${op.length} option` : ""].filter(Boolean).join(" + ")); } } catch (_) {}
  try { const s = st && st._sip; if (live(s)) { const cl = (s.cands || []).filter(c => c && c.status === "closed"); add("stocks in play", cl.length, sum(cl, c => c.pnl)); } } catch (_) {}
  const money = (v) => `${v >= 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}`;
  return { n: parts.reduce((a, p) => a + p.n, 0), usd: r2(parts.reduce((a, p) => a + p.usd, 0)), parts, text: parts.map(p => `${p.name} ${p.what} (${money(p.usd)})`).join(" · ") };
}

async function sendEmail(type) {
  if (!RESEND_API_KEY || !GMAIL_USER) { logEvent("warn", "Email not configured"); return; }
  // 9/27 FIX (Harrison): subject now shows REALIZED daily P&L (today's closed trades), matching the body's
  // Realized tile. Was (cash - dayStartCash) = a cash-flow delta that matched NEITHER the body nor reality.
  // 12/18: all sleeves, not the option book alone (sleeveDays)
  const _subjRealized = sleeveDays(state, new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })).usd;
  const subject = type === "morning"
    ? `APEX Morning Briefing - ${new Date().toLocaleDateString()}`
    : `APEX EOD Report - Realized ${_subjRealized>=0?"+":""}$${_subjRealized.toFixed(2)}`;
  try {
    // ── 8/11 RACE FIX ───────────────────────────────────────────────────
    // server.js:651 calls sendEmail("eod") WITHOUT awaiting it, then line 652 runs
    // saveDailyLogToRedis(true), which clears state._outcomeBuffer and state._chainSnaps.
    // Everything below up to the first `await` is safe (it runs synchronously before the caller
    // reaches 652), but buildVolInfraSection() is invoked AFTER an await and would read buffers
    // that had already been emptied — rendering an empty or partial section with no error.
    // Snapshot both here, while we are still in the synchronous window.
    const _eodSnap = {
      chainSnaps:    (state._chainSnaps    || []).slice(),
      outcomeBuffer: (state._outcomeBuffer || []).slice(),
      momoBlocks:    (state._momoBlocks    || []).slice(),
      nearMiss:      (state._nearMiss      || []).slice(),
      entryFwd:      (state._entryFwd      || []).slice(),
      vfSkip:        (state._vfSkip        || []).slice(),
      gateShadow:    JSON.parse(JSON.stringify(state._gateShadow || [])),   // 10/14
      holdShadow:    JSON.parse(JSON.stringify(state._holdShadow || [])),   // 10/15: intraday-trend hold-to-close shadow
      trendShadow:   (() => { try { return require('./trendShadow').summary(); } catch (_) { return null; } })(),   // 10/14: trend-swing shadow book
      vetoBlocks:    (state._vetoBlocks    || []).slice(),
      dailyLog:      (state._dailyLogBuffer || []).slice(),
      standDownTally: JSON.parse(JSON.stringify(state._standDownTally || { brk:{}, mrf:{}, trend:{}, itrend:{} })),  // 9/09: snapshot before EOD reset wipes it
      sip:           JSON.parse(JSON.stringify(state._sip || null)),   // 11/02: stocks-in-play share sleeve
      qmom:          JSON.parse(JSON.stringify(state._qmom || null)),  // 11/25: QQQ intraday momentum share sleeve
      qmomHist:      JSON.parse(JSON.stringify(state._qmomHist || null)),
      agentSleeve:   JSON.parse(JSON.stringify(state._agentSleeve || null)),      // 12/10: the agent sleeve's day and its running record
      agentSleeveMem: JSON.parse(JSON.stringify(state._agentSleeveMem || null)),
      stradPairs:    JSON.parse(JSON.stringify(state._stradPairs || [])),   // 11/08: long-straddle pair results (running)
      plock:         (() => { try { return require('./profitLock').finalize(state); } catch (_) { return null; } })(),   // 11/11: profit-lock shadow (scores today + running)
    };

    let attachments = [];
    if (type !== "morning") {
      try {
        const rows = state._telemetryBuffer || [];
        if (rows.length) {
          const csv = telemetryCSV(rows);
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          attachments = [{ filename: `argo-telemetry-${dateStr}.csv`, content: Buffer.from(csv, "utf8").toString("base64") }];
        }
      } catch (_telErr) { /* telemetry attachment is best-effort — never block the email */ }
      // 8/05: attach the outcome-joined (X,y) table alongside telemetry, same base64 pattern.
      // Best-effort: a failure here must never block the EOD email or drop the telemetry attachment.
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const oRows = (state._outcomeBuffer || []).filter(r => r.startsWith(dateStr + ","));  // item-1: col0=_etDate(close) — one day per file even if the buffer carries stale/Redis-restored rows
        if (oRows.length) {
          const oCsv = outcomesCSV(oRows);
          attachments.push({ filename: `argo-outcomes-${dateStr}.csv`, content: Buffer.from(oCsv, "utf8").toString("base64") });
        }
      } catch (_outErr) { /* outcomes attachment is best-effort — never block the email */ }

      // ── 8/11: VOL SURFACE DOC ──────────────────────────────────────────
      // Third attachment, same base64 pattern as the two above. Every contract findContract
      // evaluated today — strike, DTE, delta, feed IV, quote, OI, greeks — rather than only the
      // one it chose. This is the raw material for skew and term structure, and it is the
      // dataset APEX has been throwing away on every scan since it was written.
      // Best-effort: a failure here must not block the email or drop the other two attachments.
      try {
        const snaps = _eodSnap.chainSnaps;
        if (snaps.length) {
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          const head = ["snapET","ticker","side","targetDTE","symbol","strike","dte","delta","iv","bid","ask","mid","spreadPct","oi","theta","gamma","vega"].join(",");
          const lines = [head];
          for (const s of snaps) {
            const et = new Date(s.ts).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false });
            for (const r of (s.rows || [])) {
              lines.push([et, s.ticker, s.side, s.targetDTE, r.symbol, r.strike, r.dte,
                (r.delta != null ? r.delta.toFixed(3) : ""), (r.iv != null ? r.iv.toFixed(4) : ""),
                r.bid, r.ask, r.mid, (r.spreadPct != null ? r.spreadPct.toFixed(4) : ""), r.oi,
                (r.theta != null ? r.theta.toFixed(4) : ""), (r.gamma != null ? r.gamma.toFixed(5) : ""),
                (r.vega != null ? r.vega.toFixed(4) : "")].join(","));
            }
          }
          attachments.push({ filename: `argo-volsurface-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("volsurface", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_volErr) { /* vol-surface attachment is best-effort — never block the email */ }

      // ── 8/12: CALL-MOMO BLOCK LEDGER ──────────────────────────────────────
      // On a session where the gate blocks every call, no position opens, so the outcome table is
      // empty and the day produces no structured record at all. These rows are that record: one
      // per blocked call, with the evidence that was missing and where the underlying went next.
      try {
        const mb = _eodSnap.momoBlocks;
        if (mb.length) {
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          const head = ["blockET","ticker","score","evidence","orHigh","vwapUp","volPace","breadthUp","slopeVal","volPaceVal","breadthVal","pxAtBlock","fwdPct","fwdMins"].join(",");
          const lines = [head];
          for (const r of mb) {
            lines.push([
              new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }),
              r.ticker, r.score, r.evidence,
              r.orHigh ? 1 : 0, r.slope ? 1 : 0, r.volPace ? 1 : 0, r.breadth ? 1 : 0,
              (r.slopeVal != null ? r.slopeVal : ''), (r.volPaceVal != null ? r.volPaceVal : ''),
              (r.breadthVal != null ? r.breadthVal : ''),
              (r.px != null ? r.px.toFixed(2) : ""),
              (r.fwdPct != null ? r.fwdPct : ""), (r.fwdMins != null ? r.fwdMins : ""),
            ].join(","));
          }
          attachments.push({ filename: `argo-momoblocks-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("momoblocks", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_mbErr) { /* momo-block attachment is best-effort */ }

      // 8/24: ENTRY FORWARD-MOVE LEDGER CSV — where the underlying went MOMO_SHADOW_MINS after each
      // taken entry, with volPace at entry. Join to the outcome table on signalId to test whether
      // volPace forecasts direction on the TAKEN population, not just the blocked one.
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const ef = (_eodSnap.entryFwd || []).filter(r => new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === dateStr);  // item-1: _entryFwd persists in Redis, so filter to today's rows only
        if (ef.length) {
          const head = ["entryET","signalId","ticker","side","score","pxEntry","volPace","fwdPct","fwdMins",
            "mrInvPx","mrTgtPx0","mrInvHitMin","mrTgtHitMin","mrFirst","mrMfePct","mrMaePct","mr60Pct","mrTrackMin"].join(",");   // 10/12: mr-fade post-exit shadow
          const lines = [head];
          for (const r of ef) {
            lines.push([
              new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }),
              (r.signalId || ""), r.ticker, r.side, (r.score != null ? r.score : ""),
              (r.px != null ? r.px.toFixed(2) : ""),
              (r.volPace != null ? r.volPace : ""),
              (r.fwdPct != null ? r.fwdPct : ""), (r.fwdMins != null ? r.fwdMins : ""),
              ...(typeof r.mrInv === "number" ? [
                r.mrInv.toFixed(2), (r.mrTgt0 > 0 ? r.mrTgt0.toFixed(2) : ""),
                (r.mrInvMin != null ? r.mrInvMin : ""), (r.mrTgtMin != null ? r.mrTgtMin : ""),
                (r.mrInvMin == null && r.mrTgtMin == null) ? "none" : (r.mrTgtMin == null || (r.mrInvMin != null && r.mrInvMin <= r.mrTgtMin)) ? "invalidation" : "target",
                (r.mrMfe != null ? r.mrMfe : ""), (r.mrMae != null ? r.mrMae : ""), (r.mr60 != null ? r.mr60 : ""), (r.mrTrack != null ? r.mrTrack : "")
              ] : ["", "", "", "", "", "", "", "", ""]),   // 10/12: mr-fade post-exit shadow (blank for other sleeves)
            ].join(","));
          }
          const _stamped = ef.filter(r => r.fwdPct != null).length;
          logEvent("scan", `[ENTRY-FWD] ${_stamped}/${ef.length} entries stamped (${ef.length ? Math.round(100*_stamped/ef.length) : 0}% forward-move coverage; late entries expire unstamped by design)`);
          attachments.push({ filename: `argo-entryfwd-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("entryfwd", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_efCsvErr) { /* entry-fwd attachment is best-effort — never block the email */ }

      // 8/24: VF-SKIP LEDGER CSV — the signals the vf arm PASSED ON (volPace below threshold), with
      // where the underlying went next. If skips moved the call's way, the filter was wrong. The vf
      // arm's own scorecard — half the point of a filter.
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const vs = (_eodSnap.vfSkip || []).filter(r => new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === dateStr);
        if (vs.length) {
          const head = ["skipET","signalId","ticker","side","score","pxSkip","volPace","fwdPct","fwdMins"].join(",");
          const lines = [head];
          for (const r of vs) {
            lines.push([
              new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }),
              (r.signalId || ""), r.ticker, r.side, (r.score != null ? r.score : ""),
              (r.px != null ? r.px.toFixed(2) : ""),
              (r.volPace != null ? r.volPace : ""),
              (r.fwdPct != null ? r.fwdPct : ""), (r.fwdMins != null ? r.fwdMins : ""),
            ].join(","));
          }
          attachments.push({ filename: `argo-vfskip-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("vfskip", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_vfCsvErr) { /* vf-skip attachment is best-effort — never block the email */ }

      // 10/14: GATE-SHADOW CSV — signals a rule blocked, and where price went next (direction-signed % of underlying)
      try {
        const csv = gateShadowCSV(_eodSnap.gateShadow);
        if (csv) {
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          attachments.push({ filename: `argo-gateshadow-${dateStr}.csv`, content: Buffer.from(csv, "utf8").toString("base64") });
          _retainToRedis("gateshadow", dateStr, csv).catch(() => {});
        }
      } catch (_gsCsvErr) { /* best-effort */ }

      // 10/15: HOLD-SHADOW CSV — each live intraday-trend trade vs the same contract held with a VWAP trail / to 3:55
      try {
        const csv = require('./holdShadow').csv(_eodSnap.holdShadow, _eodSnap.outcomeBuffer, require('./outcomes').OUTCOME_HEADER);
        if (csv) {
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          attachments.push({ filename: `argo-holdshadow-${dateStr}.csv`, content: Buffer.from(csv, "utf8").toString("base64") });
          _retainToRedis("holdshadow", dateStr, csv).catch(() => {});
        }
      } catch (_hsCsvErr) { /* best-effort */ }

      // 8/24: FALLING-KNIFE VETO LEDGER CSV — the oversold dips APEX refused to buy, with where the
      // underlying went next. fwdPct > 0 (bounced) = the mean-reversion side is the edge, veto backwards.
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const vk = (_eodSnap.vetoBlocks || []).filter(r => new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === dateStr);
        if (vk.length) {
          const head = ["vetoET","ticker","side","score","rsi","dailyRsi","macd","adx","pxVeto","fwdPct","fwdMins"].join(",");
          const lines = [head];
          for (const r of vk) {
            lines.push([
              new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }),
              r.ticker, r.side, (r.score != null ? r.score : ""),
              (r.rsi != null ? r.rsi : ""), (r.dailyRsi != null ? r.dailyRsi : ""), (r.macd || ""),
              (r.adx != null ? r.adx : ""), (r.px != null ? r.px.toFixed(2) : ""),
              (r.fwdPct != null ? r.fwdPct : ""), (r.fwdMins != null ? r.fwdMins : ""),
            ].join(","));
          }
          attachments.push({ filename: `argo-vetoblocks-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("vetoblocks", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_vkCsvErr) { /* veto attachment is best-effort — never block the email */ }

      // ── 8/17: NEAR-MISS LEDGER CSV ────────────────────────────────────────
      // The trades APEX did NOT take, with what happened next. Pair this with the outcome table
      // and the entry floor becomes testable for the first time.
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const nm = (_eodSnap.nearMiss || []).filter(r => new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === dateStr);  // item-1: one day per file
        if (nm.length) {
          const head = ["missET","ticker","side","score","reason","pxAtMiss","rsi","dRsi","adx","rangePct","rangeRegime","rv","fwdPct","fwdMins"].join(",");
          const lines = [head];
          for (const r of nm) {
            lines.push([
              new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }),
              r.ticker, r.side, r.score, `"${String(r.reason || "").replace(/"/g, "'")}"`,
              (r.px != null ? r.px.toFixed(2) : ""), (r.rsi ?? ""), (r.dRsi ?? ""), (r.adx ?? ""),
              (r.rangePct ?? ""), (r.rangeRegime || ""),
              (r.rv != null ? r.rv.toFixed(4) : ""),
              (r.fwdPct != null ? r.fwdPct : ""), (r.fwdMins != null ? r.fwdMins : ""),
            ].join(","));
          }
          attachments.push({ filename: `argo-nearmiss-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("nearmiss", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_nmCsvErr) { /* near-miss attachment is best-effort */ }

      // ── 8/25: STAND-DOWN TALLY CSV ────────────────────────────────────────
      // Why breaks/MR-fades did or didn't fire, one row per reason bucket. Pair with the inline
      // readout: this is the analyzable version (open in a sheet, sort by count).
      try {
        const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const t = (_eodSnap && _eodSnap.standDownTally) ? _eodSnap.standDownTally : ((state && state._standDownTally) ? state._standDownTally : { brk: {}, mrf: {} });   // 9/09: snapshot, not live (EOD reset race)
        const lines = ["strategy,reason,count,pct"];
        for (const [strat, book] of [["break", t.brk || {}], ["mr-fade", t.mrf || {}], ["trend-swing", t.trend || {}], ["intraday-trend", t.itrend || {}], ["eod-momentum", t.eodm || {}], ["straddle", t.straddle || {}]]) {   // 11/08: + straddle   // 9/01: CSV was hardcoded to brk/mrf — trend/itrend buckets were recorded but never exported
          const entries = Object.entries(book).sort((a, b) => b[1] - a[1]);
          const total = entries.reduce((s, [, n]) => s + n, 0) || 1;
          for (const [reason, n] of entries) {
            lines.push([strat, `"${String(reason).replace(/"/g, "'")}"`, n, ((n / total) * 100).toFixed(1)].join(","));
          }
        }
        if (lines.length > 1) {
          attachments.push({ filename: `argo-standdown-${dateStr}.csv`,
                             content: Buffer.from(lines.join("\n"), "utf8").toString("base64") });
          _retainToRedis("standdown", dateStr, lines.join("\n")).catch(() => {});
        }
      } catch (_nmErr) { /* near-miss attachment is best-effort — never block the email */ }

      // ── 11/25: QQQ MOMENTUM CSV — one row per trade: fills beside the bar prices the tested rule would have had ──
      try {
        const _qmCsv = require('./qqqMomentum').eodCSV(_eodSnap.qmom);
        if (_qmCsv && _qmCsv.split("\n").length > 1) attachments.push({ filename: `argo-qqqmomentum-${(_eodSnap.qmom && _eodSnap.qmom.day) || "day"}.csv`, content: Buffer.from(_qmCsv, "utf8").toString("base64") });
      } catch (_qmErr) { /* best-effort — never block the email */ }
      // ── 12/10: AGENT SLEEVE CSV — one row per trade: fills beside the bar prices its decisions were made at ──
      // 12/11 (Harrison: "we need good EOD data from the agent"): also its option trades, every decision as a row (prices,
      // holdings, action, reason, cost of the call) and the whole day as one JSON file. Each file on its own: one failing never drops the rest.
      try {
        for (const _f of require('./agentSleeve').eodFiles(_eodSnap.agentSleeve, _eodSnap.agentSleeveMem, { requests: true })) {
          try { attachments.push({ filename: _f.filename, content: Buffer.from(_f.text, "utf8").toString("base64") }); } catch (_agErr1) { /* this file only */ }
        }
      } catch (_agErr) { /* best-effort — never block the email */ }

      // ── 12/29: WIDE SCREEN (shadow prototype) — the half-hour table of every watched large cap, and what it would have promoted ──
      // Best-effort and time-boxed: it re-reads the day's bars, and a slow read must not hold the mail.
      try {
        const _wsDay = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const _wsFiles = await Promise.race([require('./wideScreen').eodFiles(_wsDay, Date.now(), state), new Promise(r => setTimeout(() => r([]), 45000))]);
        for (const _f of _wsFiles || []) attachments.push({ filename: _f.filename, content: Buffer.from(_f.text, "utf8").toString("base64") });
      } catch (_wsErr) { logEvent("warn", `[WIDE-SCREEN] EOD files skipped: ${_wsErr.message}`); }

      // ── 11/02: STOCKS-IN-PLAY CSV — one row per candidate: live fill/exit AND the paper's ideal replay ──
      try {
        const _sipCsv = require('./stocksInPlay').eodCSV(_eodSnap.sip);
        if (_sipCsv && _sipCsv.split("\n").length > 1) {
          const dateStr = (_eodSnap.sip && _eodSnap.sip.day) || new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          attachments.push({ filename: `argo-stocksinplay-${dateStr}.csv`, content: Buffer.from(_sipCsv, "utf8").toString("base64") });
          _retainToRedis("stocksinplay", dateStr, _sipCsv).catch(() => {});
        }
      } catch (_sipErr) { /* best-effort */ }
      // ── 11/08: LONG-STRADDLE pairs CSV — every pair so far (running), one row each ──
      try {
        if ((_eodSnap.stradPairs || []).length) {
          const _stCsv = require('./straddleStrategy').eodCSV(_eodSnap.stradPairs);
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          attachments.push({ filename: `argo-straddle-${dateStr}.csv`, content: Buffer.from(_stCsv, "utf8").toString("base64") });
          _retainToRedis("straddle", dateStr, _stCsv).catch(() => {});
        }
      } catch (_stErr) { /* best-effort */ }

      // ── 8/17: FULL SESSION LOG, GZIPPED ─────────────────────────────────────
      // Every [BREAK] rejection, [RANGE-REGIME] transition, [FEASIBILITY] ratio, [U-STOP]
      // conversion and [CALL-MOMO] verdict of the session — the reasoning trail, not just the
      // outcomes. The dashboard already serves this, but only while the process is alive and only
      // for today; a restart or a next-day question loses it. state._dailyLogBuffer already holds
      // up to 30,000 entries and is already excluded from the Redis payload, so this costs nothing
      // to produce.
      // GZIP because the raw text runs several MB on an active session and base64 inflates it a
      // further 33%; log text compresses ~10x, which keeps the attachment well inside mail limits.
      // zlib is a Node built-in — no dependency added.
      try {
        const _lg = (_eodSnap.dailyLog || []).slice().sort((a, b) => new Date(a.time) - new Date(b.time));   // 10/14: restored entries land after a restart's own lines — attach in time order
        if (_lg.length) {
          const zlib = require('zlib');
          const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
          const _txt = _lg.map(e => {
            const t = new Date(e.time).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false });
            return `${t} [${e.type}] ${e.message}`;
          }).join("\n");
          const _gz = zlib.gzipSync(Buffer.from(_txt, "utf8"), { level: 9 });
          // Hard ceiling: skip rather than bounce the whole email on an oversized attachment.
          if (_gz.length <= LOG_ATTACH_MAX_BYTES) {
            attachments.push({ filename: `argo-session-${dateStr}.log.gz`,
                               content: _gz.toString("base64") });
            logEvent("scan", `[EOD] session log attached — ${_lg.length} entries, ${(_txt.length/1024).toFixed(0)}KB raw → ${(_gz.length/1024).toFixed(0)}KB gzipped`);
          } else {
            logEvent("warn", `[EOD] session log SKIPPED — ${(_gz.length/1024/1024).toFixed(1)}MB gzipped exceeds the ${(LOG_ATTACH_MAX_BYTES/1024/1024).toFixed(0)}MB attachment ceiling`);
          }
        }
      } catch (_lgErr) { /* log attachment is best-effort — never block the email */ }
    }
    // 8/05: append the efficacy report (trailing 20 sessions) inline to the EOD email — the
    // daily "which inputs predicted" readout. Best-effort: any failure falls back to the plain
    // email body rather than blocking it.
    let bodyHtml = buildEmailHTML(type);
    if (type !== "morning") {
      try { bodyHtml += buildRedisUsageLine(); } catch (_) {}   // 10/12: Upstash bandwidth (free plan = 10 GB/month)
      try { bodyHtml += await buildRecordCheckSection(_eodSnap); }   // 10/12: Alpaca fills vs outcome rows — runs on its own
      catch (_rcErr) { logEvent("warn", `[RECORD-CHECK] skipped — ${_rcErr.message}`); bodyHtml += `<div style="font-size:10px;color:#aa8844;margin:10px 0">Record check skipped — ${_rcErr.message}</div>`; }
      try {
        const { header, rows, days } = await fetchRecentOutcomeRows(20);
        const report = buildEfficacyReport(parseOutcomeRows(header, rows), { days });
        bodyHtml += report.html;
      } catch (_effErr) { logEvent("warn", `[EFFICACY] report skipped: ${_effErr.message}`); }
      // 8/11: vol-infra readout, appended after efficacy. Self-guarding — returns "" on failure.
      try { bodyHtml += buildVolInfraSection(_eodSnap); }
      catch (_viErr) { logEvent("warn", `[VOL-INFRA] EOD section skipped: ${_viErr.message}`); }
      try { bodyHtml += buildMomoSection(_eodSnap); }
      catch (_mbErr2) { logEvent("warn", `[CALL-MOMO] EOD section skipped: ${_mbErr2.message}`); }
      try { bodyHtml += buildGateShadowSection(_eodSnap); } catch (_gsErr) { logEvent("warn", `[GATE-SHADOW] EOD section skipped: ${_gsErr.message}`); }   // 10/14
      try { bodyHtml += buildTrendShadowSection(_eodSnap); } catch (_tsErr) { logEvent("warn", `[TREND-SHADOW] EOD section skipped: ${_tsErr.message}`); }   // 10/14
      try { bodyHtml += require('./holdShadow').section(_eodSnap.holdShadow, _eodSnap.outcomeBuffer, require('./outcomes').OUTCOME_HEADER); } catch (_hsErr) { logEvent("warn", `[HOLD-SHADOW] EOD section skipped: ${_hsErr.message}`); }   // 10/15
      try { bodyHtml += require('./stocksInPlay').eodSection(_eodSnap.sip); } catch (_sipErr2) { logEvent("warn", `[SIP] EOD section skipped: ${_sipErr2.message}`); }   // 11/02
      try { bodyHtml += require('./qqqMomentum').eodSection(_eodSnap.qmom, _eodSnap.qmomHist); } catch (_qmErr2) { logEvent("warn", `[QMOM] EOD section skipped: ${_qmErr2.message}`); }   // 11/25
      try { bodyHtml += require('./agentSleeve').eodSection(_eodSnap.agentSleeve, _eodSnap.agentSleeveMem); } catch (_agErr2) { logEvent("warn", `[AGENT-SLEEVE] EOD section skipped: ${_agErr2.message}`); }   // 12/10
      try { bodyHtml += require('./straddleStrategy').eodSection(_eodSnap.stradPairs, new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })); } catch (_stErr2) { logEvent("warn", `[STRADDLE] EOD section skipped: ${_stErr2.message}`); }   // 11/08
      try { bodyHtml += require('./profitLock').eodSection(_eodSnap.plock); } catch (_plErr2) { logEvent("warn", `[PROFIT-LOCK] EOD section skipped: ${_plErr2.message}`); }   // 11/11
      try { bodyHtml += require('./ruleRegistry').eodSection(state.alpacaEquity || state.accountBaseline || state.cash); } catch (_rrErr2) { logEvent("warn", `[RULES] EOD section skipped: ${_rrErr2.message}`); }   // 12/10: status, evidence and size of every sleeve in one table
      try { bodyHtml += buildStandDownSection(_eodSnap); }
      catch (_sdErr) { logEvent("warn", `[STAND-DOWN] EOD section skipped: ${_sdErr.message}`); }
    }
    // 11/30 (Harrison): one download instead of 10-15. All the day's files go into argo-eod-<day>.zip, inside a folder of the
    // same name; the session log goes in as plain .log (the zip compresses it — no .gz inside a .zip). EOD_ATTACH_MODE
    // "files" sends them separately as before. Any failure here falls back to the separate files: never block the email.
    if (EOD_ATTACH_MODE === "zip" && attachments.length > 1) {
      try {
        const zlib = require('zlib'), ZL = require('./zipLite');
        const _day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }), _dir = `argo-eod-${_day}`;
        let _rawBytes = 0;
        const _files = attachments.map(a => {
          let name = a.filename, data = Buffer.from(a.content, "base64");
          if (/\.log\.gz$/.test(name)) { data = zlib.gunzipSync(data); name = name.replace(/\.gz$/, ""); }
          _rawBytes += data.length;
          return { name: `${_dir}/${name}`, data };
        });
        const _zip = ZL.zip(_files);
        if (ZL.unzip(_zip).length !== _files.length) throw new Error("zip did not read back");
        if (_zip.length > LOG_ATTACH_MAX_BYTES) throw new Error(`${(_zip.length / 1024 / 1024).toFixed(1)}MB exceeds the ${(LOG_ATTACH_MAX_BYTES / 1024 / 1024).toFixed(0)}MB ceiling`);
        logEvent("scan", `[EOD] ${_files.length} files bundled into ${_dir}.zip — ${(_rawBytes / 1024).toFixed(0)}KB → ${(_zip.length / 1024).toFixed(0)}KB`);
        attachments = [{ filename: `${_dir}.zip`, content: _zip.toString("base64") }];
      } catch (_zipErr) { logEvent("warn", `[EOD] zip bundle skipped (${_zipErr.message}) — sending the files separately`); }
    }
    await sendResendEmail(subject, bodyHtml, attachments);
    logEvent("email", `${type} email sent${attachments.length ? ` (+${attachments.length === 1 ? attachments[0].filename : attachments.length + " files"})` : ""}`);
  } catch(e) { logEvent("error", `Email failed: ${e.message}`); }
}

// ── 8/25: STAND-DOWN TALLY SECTION ───────────────────────────────────────────
// Turns a quiet day into a diagnosis: for breaks and MR fades, how many times each ALMOST fired and
// which gate stopped it. Regime-dominated declines = tape wasn't tradeable (accept). Gate-dominated
// declines on real setups (not-at-a-level, ADX-too-low, not-extreme) = a knob may be too tight (tune).
// 10/12 (Harrison, panel): END-OF-DAY RECORD CHECK — every option position Alpaca closed today must have an outcome row.
// On 10/6 two closed intraday-trend trades never reached the outcomes file (restarts before the save fix) and only a
// manual log audit found them. This compares Alpaca's own FILL activity for the day with the outcome rows and the
// positions still open, and says so in the EOD email (and the log) when anything doesn't line up.
const _OCC_RE = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/;
function _csvFields(line) {   // minimal RFC-4180 split (quoted fields may hold commas)
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur); return out;
}
function checkFillsAgainstOutcomes(fills, outcomeRows, openPositions) {
  const si = OUTCOME_HEADER.split(",").indexOf("contractSym");
  const recorded = new Map();
  for (const r of (outcomeRows || [])) { const sym = _csvFields(String(r))[si]; if (sym) recorded.set(sym, (recorded.get(sym) || 0) + 1); }
  const open = new Set();
  for (const p of (openPositions || [])) for (const k of ["contractSymbol", "buySymbol", "sellSymbol"]) if (p && p[k]) open.add(p[k]);
  const sells = {}, buys = {};
  for (const f of (fills || [])) {
    if (!f || (f.activity_type && f.activity_type !== "FILL") || !_OCC_RE.test(f.symbol || "")) continue;
    const book = f.side === "sell" ? sells : f.side === "buy" ? buys : null; if (!book) continue;
    const b = book[f.symbol] = book[f.symbol] || { qty: 0, orders: new Set(), first: f.transaction_time, last: f.transaction_time };
    b.qty += Math.abs(parseFloat(f.qty || 0)); b.orders.add(f.order_id || f.id);
    if (f.transaction_time > b.last) b.last = f.transaction_time;
  }
  const et = (t) => { try { return new Date(t).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }); } catch (_) { return "?"; } };
  const missing = [], noSale = [], boughtLost = [];
  for (const [sym, b] of Object.entries(sells)) if (!recorded.has(sym) && !open.has(sym)) missing.push({ sym, qty: b.qty, at: et(b.last) });
  for (const sym of recorded.keys()) if (!sells[sym]) noSale.push({ sym });
  for (const [sym, b] of Object.entries(buys)) if (!sells[sym] && !open.has(sym) && !recorded.has(sym)) boughtLost.push({ sym, qty: b.qty, at: et(b.first) });
  return { closedAtBroker: Object.keys(sells).length, rowsToday: (outcomeRows || []).length, missing, noSale, boughtLost,
           ok: !missing.length && !noSale.length && !boughtLost.length };
}
// 10/14: gate-shadow export + EOD summary (what each blocking rule kept APEX out of)
function gateShadowCSV(rows) {
  const dateStr = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const rs = (rows || []).filter(r => new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === dateStr);
  if (!rs.length) return null;
  const f = (v) => (v == null ? "" : v);
  const lines = [["blockedET", "gate", "sleeve", "ticker", "side", "px", "fav10", "fav20", "fav30", "best30", "worst30", "favClose", "vwapTrail", "vwapTrailMin", "context"].join(",")];
  for (const r of rs) lines.push([new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }), r.gate, r.sleeve, r.ticker, r.side, r.px,
    f(r.f10), f(r.f20), f(r.f30), r.done ? r.mfe : "", r.done ? r.mae : "", f(r.fClose), f(r.vTrail), f(r.vTrailMin),   // 10/15: hold-to-close marks
    r.ctx ? Object.entries(r.ctx).map(([k, v]) => `${k}=${v}`).join("|") : ""].join(","));
  return lines.join("\n");
}
function buildGateShadowSection(snap) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const rs = (snap.gateShadow || []).filter(r => r.done && new Date(r.at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === today);
  if (!rs.length) return "";
  const by = {}; for (const r of rs) (by[r.gate] = by[r.gate] || []).push(r);
  const rowsH = Object.entries(by).map(([g, a]) => {
    const avg = a.reduce((s, r) => s + (r.f30 || 0), 0) / a.length, arm = a.filter(r => r.mfe >= 0.10).length;
    const cl = a.filter(r => r.fClose != null), vt = a.filter(r => r.vTrail != null);   // 10/15: hold-to-close
    const pct = (xs, k) => xs.length ? ((v) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}%`)(xs.reduce((s, r) => s + r[k], 0) / xs.length) : "—";
    return `<tr><td style="padding:2px 10px 2px 0">${g}</td><td style="text-align:right;padding:2px 10px">${a.length}</td><td style="text-align:right;padding:2px 10px">${avg >= 0 ? "+" : ""}${avg.toFixed(3)}%</td><td style="text-align:right;padding:2px 10px">${Math.round(arm / a.length * 100)}%</td><td style="text-align:right;padding:2px 10px">${pct(cl, "fClose")}</td><td style="text-align:right;padding:2px 10px">${pct(vt, "vTrail")}</td></tr>`;
  }).join("");
  return `<h3 style="font-family:system-ui,sans-serif;margin:18px 0 6px">Blocked signals — what the rules kept APEX out of</h3>` +
    `<table style="font-family:system-ui,sans-serif;font-size:12px;border-collapse:collapse"><tr style="color:#888"><td>rule</td><td style="text-align:right;padding:2px 10px">blocked</td><td style="text-align:right;padding:2px 10px">avg 30-min move (trade's way)</td><td style="text-align:right;padding:2px 10px">reached +0.10%</td><td style="text-align:right;padding:2px 10px">held to 3:55</td><td style="text-align:right;padding:2px 10px">VWAP-trail exit</td></tr>${rowsH}</table>` +
    `<div style="font-family:system-ui,sans-serif;font-size:11px;color:#888;margin-top:4px">Positive = the blocked trade would have moved the right way. ~+0.10% is roughly what an option needs to reach its first profit lock. "Held to 3:55" and "VWAP-trail exit" (intraday-trend only: out on the first cross of VWAP against the trade) judge the rule on the literature's hold-to-close horizon. Measurement only.</div>`;
}

// 10/14 (Harrison): trend-swing is shadow-only. Open shadow trades (marked at the 15:50 check) and every closed one.
function buildTrendShadowSection(snap) {
  const ts = snap && snap.trendShadow;
  if (!ts || (!ts.open.length && !ts.closed.length)) return "";
  const f = (x) => x == null ? "—" : `${x < 0 ? "-" : x > 0 ? "+" : ""}$${Math.abs(x).toFixed(0)}`;
  const td = (x, r) => `<td style="padding:2px 10px 2px 0;${r ? "text-align:right" : ""}">${x}</td>`;
  const openH = ts.open.map(t => `<tr>${td(`${t.ticker} ${t.side}`)}${td(t.openDay)}${td(t.symbol)}${td(`$${t.entryMid} → ${t.markMid != null ? "$" + t.markMid : "—"}`, 1)}${td(`stop $${t.stopPx}`, 1)}${td(f(t.openPnl), 1)}</tr>`).join("");
  const closedH = ts.closed.slice(-10).reverse().map(t => `<tr>${td(`${t.ticker} ${t.side}`)}${td(`${t.openDay} → ${t.exitDay}`)}${td(t.exitReason)}${td(`$${t.uEntry} → $${t.uExit}`, 1)}${td(t.legs > 1 ? `${t.legs} legs` : "", 1)}${td(f(t.pnl), 1)}</tr>`).join("");
  return `<h3 style="font-family:system-ui,sans-serif;margin:18px 0 6px">Trend-swing shadow (no orders)</h3>` +
    `<div style="font-family:system-ui,sans-serif;font-size:12px">${ts.totals.n} closed · ${ts.totals.wins} won · ${f(ts.totals.pnl)} per contract at the mid</div>` +
    (openH ? `<table style="font-family:system-ui,sans-serif;font-size:12px;border-collapse:collapse;margin-top:6px"><tr style="color:#888">${td("open")}${td("since")}${td("contract")}${td("entry → mark", 1)}${td("", 1)}${td("P&L / ct", 1)}</tr>${openH}</table>` : "") +
    (closedH ? `<table style="font-family:system-ui,sans-serif;font-size:12px;border-collapse:collapse;margin-top:6px"><tr style="color:#888">${td("closed")}${td("dates")}${td("exit")}${td("underlying", 1)}${td("", 1)}${td("P&L / ct", 1)}</tr>${closedH}</table>` : "") +
    `<div style="font-family:system-ui,sans-serif;font-size:11px;color:#888;margin-top:4px">Same signal and exits as the live sleeve had (QQQ, 3-ATR chandelier, 21-DTE roll), priced from real Alpaca quotes. Per 1 contract.</div>`;
}

// 10/12: one line on Upstash bandwidth — today by data type, month-to-date against the free plan's 10 GB.
function buildRedisUsageLine() {
  const u = usageSummary(state);
  if (!u) return "";
  const cap = 10240, et = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const dim = new Date(et.getFullYear(), et.getMonth() + 1, 0).getDate(), left = dim - et.getDate();
  const proj = u.monthMB + u.avgDayMB * left * (5 / 7);   // remaining weekdays at the average day so far
  const col = proj > cap * 0.9 ? "#ff7777" : proj > cap * 0.6 ? "#ddaa44" : "#557799";
  const top = u.families.slice(0, 4).map(f => `${f.family.replace(/^argo:|^spt1:/, "")} ${f.mb} MB`).join(" · ");
  logEvent("scan", `[REDIS-USAGE] today ${u.todayMB} MB (${top}) | month ${u.monthMB} MB of ${cap} MB free, ${u.monthReq} requests | projected ${Math.round(proj)} MB`);
  return `<div style="font-size:10px;color:${col};margin:10px 0">Upstash today: ${u.todayMB} MB (${top}) · month to date ${u.monthMB} MB of ${cap.toLocaleString()} MB free · projected month ${Math.round(proj).toLocaleString()} MB</div>`;
}

async function buildRecordCheckSection(snap) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const fills = []; let token = null;
  for (let p = 0; p < 20; p++) {
    const page = await alpacaGet(`/account/activities?activity_types=FILL&date=${today}&direction=asc&page_size=100` + (token ? `&page_token=${encodeURIComponent(token)}` : ""));
    const arr = Array.isArray(page) ? page : (page && Array.isArray(page.activities) ? page.activities : null);
    if (!arr) { if (p === 0) throw new Error("no fill data from Alpaca"); break; }
    fills.push(...arr);
    if (arr.length < 100) break; token = arr[arr.length - 1].id; if (!token) break;
  }
  const c = checkFillsAgainstOutcomes(fills, snap.outcomeBuffer, state.positions);
  const box = (col, inner) => `<div style="margin:14px 0;padding:10px 12px;border:1px solid ${col};border-radius:6px;font-size:11px;line-height:1.6">${inner}</div>`;
  if (c.ok) {
    logEvent("scan", `[RECORD-CHECK] ${c.closedAtBroker} contract(s) closed at Alpaca today — every one has an outcome row`);
    return `<div style="font-size:10px;color:#557799;margin:10px 0">Record check: ${c.closedAtBroker} contract(s) closed at Alpaca today, all recorded in the outcomes file ✓</div>`;
  }
  const li = (arr, f) => arr.map(x => `<li>${f(x)}</li>`).join("");
  let h = `<b style="color:#ff7777">RECORD CHECK — Alpaca and the outcomes file disagree</b><br>`;
  if (c.missing.length) h += `Closed at Alpaca but <b>no outcome row</b> (the trade is missing from the data):<ul style="margin:4px 0">${li(c.missing, x => `${x.sym} — ${x.qty} sold, last fill ${x.at} ET`)}</ul>`;
  if (c.noSale.length) h += `Outcome row but <b>no sale at Alpaca today</b> (APEX recorded a close the broker may not have made — check positions):<ul style="margin:4px 0">${li(c.noSale, x => x.sym)}</ul>`;
  if (c.boughtLost.length) h += `Bought today but <b>neither open nor recorded</b>:<ul style="margin:4px 0">${li(c.boughtLost, x => `${x.sym} — ${x.qty} bought ${x.at} ET`)}</ul>`;
  logEvent("warn", `[RECORD-CHECK] mismatch — missing rows: ${c.missing.map(x => x.sym).join(", ") || "none"} | rows with no sale: ${c.noSale.map(x => x.sym).join(", ") || "none"} | bought, unaccounted: ${c.boughtLost.map(x => x.sym).join(", ") || "none"}`);
  return box("#aa3333", h);
}

function buildStandDownSection(snap) {
  try {
    const t = (snap && snap.standDownTally) ? snap.standDownTally
            : ((state && state._standDownTally) ? state._standDownTally : null);
    if (!t) return "";
    const fmt = (book, title) => {
      const entries = Object.entries(book || {}).sort((a, b) => b[1] - a[1]);
      const total = entries.reduce((s, [, n]) => s + n, 0);
      if (total === 0) return `<b>${title}</b>: no evaluations today<br>`;
      const fired = book["FIRED"] || 0;
      let h = `<b>${title}</b> — ${total} evaluations, <b>${fired}</b> fired:<br>`;
      for (const [k, n] of entries) {
        const pct = ((n / total) * 100).toFixed(0);
        h += `&nbsp;&nbsp;${k === "FIRED" ? "<b>✓ FIRED</b>" : k} … ${n} (${pct}%)<br>`;
      }
      return h;
    };
    let html = `<hr><h3>STAND-DOWN TALLY — why entries did / didn't fire</h3>`;
    html += fmt(t.brk, "BREAK detector");
    html += `<br>`;
    html += fmt(t.mrf, "MR FADE");
    html += `<br>`;
    html += fmt(t.trend, "TREND-SWING");
    html += `<br>`;
    html += fmt(t.itrend, "INTRADAY-TREND");
    html += `<br><i>Read: "regime" / "no break" dominating &rarr; the tape wasn't tradeable (accept, nothing to fix).
             "not at a level" / "ADX too low" / "no extreme+stretch" piling up on real setups &rarr; a gate may be
             too tight (candidate to tune). "positive-gamma standdown" = breaks correctly deferring to the fade.</i><br>`;
    return html;
  } catch (_) { return ""; }
}

// ── 8/11: VOL INFRA EOD SECTION ──────────────────────────────────────────────
// The readable counterpart to the volsurface CSV: what the surface looked like today, whether
// options were rich or cheap against realized, and how many entries were structurally capable
// of reaching their target. Everything here is measured, not forecast. Returns "" on any
// failure so a reporting bug can never cost the email.
// ── 8/12: CALL-MOMO EOD SECTION ─────────────────────────────────────────
// Scores the gate against itself. Every blocked call is stamped 30 minutes later with where the
// underlying actually went, so "was the block right" becomes a number instead of a hunch. A block
// followed by a DOWN move was correct; a block followed by a move large enough to have paid the
// rung was a miss. Returns "" on any failure so a reporting bug never costs the email.
function buildMomoSection(snap) {
  try {
    const rows = (snap && snap.momoBlocks) || state._momoBlocks || [];
    if (!rows.length) return "";
    const scored = rows.filter(r => typeof r.fwdPct === "number");

    // A call needs roughly +0.2% in the underlying over the holding window to clear the rung at
    // typical delta/DTE (see the required-vs-available move work). Below that a block costs nothing.
    const PAID = 0.20;
    const missed = scored.filter(r => r.fwdPct >= PAID).length;
    const saved  = scored.filter(r => r.fwdPct <= -PAID).length;
    const flat   = scored.length - missed - saved;
    const avgFwd = scored.length ? scored.reduce((a, r) => a + r.fwdPct, 0) / scored.length : null;

    let h = `<h3 style="font-family:system-ui,sans-serif;margin:18px 0 6px">CALL-MOMO Gate — ${new Date().toLocaleDateString("en-CA",{timeZone:"America/New_York"})}</h3>`;
    h += `<table style="font-family:system-ui,sans-serif;font-size:13px;border-collapse:collapse">`;
    const row = (k, v, note) => `<tr><td style="padding:3px 12px 3px 0;color:#555">${k}</td><td style="padding:3px 12px 3px 0"><b>${v}</b></td><td style="padding:3px 0;color:#888">${note || ""}</td></tr>`;
    h += row("Calls blocked", rows.length, `${scored.length} have a 30-min follow-up`);
    if (scored.length) {
      h += row("Block was RIGHT", `${saved} (${(100*saved/scored.length).toFixed(0)}%)`, `underlying fell ≥${PAID}% after`);
      h += row("Block was a MISS", `${missed} (${(100*missed/scored.length).toFixed(0)}%)`, `underlying rose ≥${PAID}% after`);
      h += row("No material move", `${flat} (${(100*flat/scored.length).toFixed(0)}%)`, "block cost nothing either way");
      h += row("Avg forward move", `${avgFwd >= 0 ? "+" : ""}${avgFwd.toFixed(3)}%`, "30 min after each block");
    }

    // which piece of evidence was missing — tells you WHICH threshold to tune, not just that it blocked
    const tally = {};
    for (const r of rows) tally[r.evidence || "none"] = (tally[r.evidence || "none"] || 0) + 1;
    const ev = Object.entries(tally).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ×${v}`).join(" · ");
    h += row("Evidence present", ev, "strict mode needs OR-high + 1 confirm");

    const byTk = {};
    for (const r of rows) byTk[r.ticker] = (byTk[r.ticker] || 0) + 1;
    h += row("By ticker", Object.entries(byTk).map(([k, v]) => `${k} ×${v}`).join(" · "), "");
    h += `</table>`;
    h += `<div style="font-family:system-ui,sans-serif;font-size:11px;color:#888;margin-top:6px">A high MISS rate means the gate is over-blocking and the thresholds need loosening; a high RIGHT rate means it is earning its keep. Full per-block detail in the attached momoblocks CSV.</div>`;
    return h;
  } catch (_e) { return ""; }
}

function buildVolInfraSection(snap) {
  try {
    // Reads the caller's synchronous snapshot when given one. Falls back to live state only for
    // out-of-band callers (dashboard, manual invocation) where no EOD flush is racing.
    const snaps = (snap && snap.chainSnaps)    || state._chainSnaps    || [];
    const rows  = (snap && snap.outcomeBuffer) || state._outcomeBuffer || [];
    if (!snaps.length && !rows.length) return "";

    const allRows = [];
    for (const s of snaps) for (const r of (s.rows || [])) allRows.push(r);
    if (!VOL) return "";   // no vol.js — section simply does not render
    const surf = VOL.surfaceStats(allRows);
    const cov  = allRows.length ? (100 * allRows.filter(r => r.iv != null).length / allRows.length) : 0;

    const pct = (v, d = 1) => (v == null ? "—" : (v * 100).toFixed(d) + "%");
    const num = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));

    let h = `<h3 style="font-family:system-ui,sans-serif;margin:18px 0 6px">Vol Infrastructure — ${new Date().toLocaleDateString("en-CA",{timeZone:"America/New_York"})}</h3>`;
    h += `<table style="font-family:system-ui,sans-serif;font-size:13px;border-collapse:collapse">`;
    const row = (k, v, note) => `<tr><td style="padding:3px 12px 3px 0;color:#555">${k}</td><td style="padding:3px 12px 3px 0"><b>${v}</b></td><td style="padding:3px 0;color:#888">${note || ""}</td></tr>`;
    h += row("Contracts observed", allRows.length, `across ${snaps.length} chain snapshots`);
    h += row("Feed IV coverage", cov.toFixed(0) + "%", cov < 50 ? "LOW — sigma falls back to VIX/100, surface unreliable" : "");
    h += row("ATM IV", pct(surf.atmIV), "nearest 0.50 delta");
    h += row("Skew (25d − ATM)", surf.skew == null ? "—" : (surf.skew * 100).toFixed(2) + " pts", "positive = OTM bid up");
    h += row("Term slope", surf.termSlope == null ? "—" : surf.termSlope.toExponential(2), "IV per DTE; positive = contango");
    h += row("Median spread", pct(surf.medSpreadPct, 2), "share of ask");

    // per-ticker RV / VRP, taken from the entry rows recorded today
    const _hdrCols = OUTCOME_HEADER.split(",");
    const _ix = n => _hdrCols.indexOf(n);
    const _ixRV = _ix("rv"), _ixVRP = _ix("vrp"), _ixFEAS = _ix("feasRatio"), _ixTK = _ix("ticker");
    if (_ixRV < 0 || _ixVRP < 0 || _ixFEAS < 0 || _ixTK < 0) return h + `</table>`;

    const byTk = {};
    for (const r of rows) {
      const c = String(r).split(",");
      const tk = c[_ixTK];
      if (!tk) continue;
      if (!byTk[tk]) byTk[tk] = { rv: [], vrp: [], feas: [], n: 0 };
      // Look columns up BY NAME from OUTCOME_HEADER. Negative offsets worked, but the schema
      // convention is that it grows at the TAIL — so the next appended column would silently
      // shift every offset and this section would start reporting the wrong field with no error.
      const rv = parseFloat(c[_ixRV]), vrp = parseFloat(c[_ixVRP]), fe = parseFloat(c[_ixFEAS]);
      if (Number.isFinite(rv))  byTk[tk].rv.push(rv);
      if (Number.isFinite(vrp)) byTk[tk].vrp.push(vrp);
      if (Number.isFinite(fe))  byTk[tk].feas.push(fe);
      byTk[tk].n++;
    }
    const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    for (const [tk, d] of Object.entries(byTk)) {
      const f = avg(d.feas);
      const infeasible = d.feas.filter(x => x > 1).length;
      h += row(`${tk} (${d.n} entries)`,
        `RV ${pct(avg(d.rv))} | VRP ${avg(d.vrp) == null ? "—" : (avg(d.vrp) * 100).toFixed(1) + "pts"} | feas ${num(f)}`,
        infeasible ? `${infeasible}/${d.feas.length} entries needed an outsized move` : "");
    }
    h += `</table>`;
    h += `<div style="font-family:system-ui,sans-serif;font-size:11px;color:#888;margin-top:6px">VRP &gt; 0 = implied above realized, i.e. the long book is paying the premium. feas &gt; 1 = the contract needed a bigger move than the tape delivered. All shadow — nothing here gated an entry.</div>`;
    return h;
  } catch (_e) { return ""; }
}

function buildEmailHTML(type) {
  const pnl    = realizedPnL();
  const trades = state.closedTrades;
  const wins   = trades.filter(t=>t.pnl>0);
  const heat   = (heatPct()*100).toFixed(0);
  const curPortfolio = state.cash + openRisk() ;
  // 9/09 FIX: was (cash+openRisk) - dayStartCash — mixed a portfolio-value number against a CASH baseline,
  // so an open position's market value leaked in as "P&L" (the +$10,248 on a −$378 day). Use Alpaca truth.
  // 9/27 FIX (Harrison): SPLIT daily into REALIZED (today's closed-trade P&L = "how did I trade") vs
  // UNREALIZED (open-position mark-to-market = "how did my holdings reprice"). The old single "Daily P&L"
  // was the combined mark, so a green TRADING day read as a loss when a held call was marked down
  // (e.g. 9/23 traded +$186 but showed -$1036 from the SPY-764C markdown). Now shown as two lines.
  // 12/18: the closed trades of every sleeve (sleeveDays), not the option book alone. The week and month lines below are
  // still the option book's, and say so.
  const _sleeves = sleeveDays(state, new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }));
  const _realizedToday = _sleeves.usd;
  const _totalDaily = (state._alpacaTruth && typeof state._alpacaTruth.totalPnL === "number")
    ? state._alpacaTruth.totalPnL
    : (curPortfolio - (state.dayOpenEquity != null ? state.dayOpenEquity : state.dayStartCash));
  // 10/6 (Harrison): was (total - realized) — two different bases (Alpaca's day change is vs YESTERDAY's close, APEX
  // realized is vs ENTRY), so the day a held position closed it showed fiction (10/6: "+$573.60", real +$8). Now:
  // open positions' P&L since entry, straight from Alpaca; fallback = APEX marks.
  const _openPos = (state._alpacaTruth && Array.isArray(state._alpacaTruth.openPositions)) ? state._alpacaTruth.openPositions : null;
  const _unrealizedToday = _openPos
    ? _openPos.reduce((s, p) => s + (+p.unrealizedPnL || 0), 0)
    : (state.positions || []).reduce((s, p) => s + ((+p.currentPrice || +p.premium || 0) - (+p.premium || 0)) * 100 * (p.contracts || 1), 0);
  const realizedDay   = _realizedToday.toFixed(2);
  const unrealizedDay = _unrealizedToday.toFixed(2);
  const daily         = _totalDaily.toFixed(2);   // kept for the isGood color + any downstream use
  // 10/7 (Harrison): was (cash + open-position COST) - weekStartCash, so an open position's cost basis read as profit
  // (10/7: "+$4,866.52"). Now week-to-date and month-to-date REALIZED from closed trades — the daily line's basis.
  const _etD = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const _todayET = _etD(Date.now());
  const _dowET = new Date(_todayET + "T12:00:00Z").getUTCDay();             // 0=Sun..6=Sat
  const _weekStartET = _etD(Date.parse(_todayET + "T12:00:00Z") - ((_dowET + 6) % 7) * 86400000);   // Monday
  const _monthStartET = _todayET.slice(0, 8) + "01";
  const _ct = (state.closedTrades || []).filter(t => t.closeTime);
  const _sumSince = (d0) => _ct.filter(t => _etD(t.closeTime) >= d0).reduce((s, t) => s + (typeof t.pnl === "number" ? t.pnl : 0), 0);
  const _oldestET = _ct.length ? _etD(Math.min(..._ct.map(t => t.closeTime))) : null;
  const _maybeCut = (d0) => (_ct.length >= 200 && _oldestET && _oldestET > d0) ? "*" : "";   // list holds the last 200 trades only
  const weekly = _sumSince(_weekStartET).toFixed(2), weeklyCut = _maybeCut(_weekStartET);
  const monthly = _sumSince(_monthStartET).toFixed(2), monthlyCut = _maybeCut(_monthStartET);

  const posRows = state.positions.map(p => {
    const strikeLabel = p.isSpread ? `$${p.buyStrike}/$${p.sellStrike} ${p.optionType.toUpperCase()} SPRD` : `$${p.strike}${p.optionType === 'put' ? 'P' : 'C'}`;
    return `<tr><td>${p.ticker}</td><td>${strikeLabel}</td><td>${p.expDate}</td><td>${p.contracts}x</td><td>$${p.premium}</td><td>${({"intraday-trend":"Intraday-trend","eod-momentum":"EOD-momentum","mr-fade-lit":"MR-fade","trend-swing":"Trend-swing","break":"Breakout","vol-straddle":"Straddle"})[p.entryStrategy] || p.entryStrategy || "—"}</td></tr>`;   // 10/12: sleeve (entry score is retired)
  }).join("") || "<tr><td colspan='6' style='color:#666'>No open positions</td></tr>";

  const recentTrades = trades.slice(-5).reverse().map(t =>
    `<tr><td>${t.ticker}</td><td style='color:${t.pnl>=0?"#00aa44":"#cc2222"}'>${t.pnl>=0?"+":""}$${t.pnl.toFixed(2)}</td><td>${t.reason}</td><td>${t.date}</td></tr>`
  ).join("") || "<tr><td colspan='4' style='color:#666'>No trades yet</td></tr>";

  const isGood = parseFloat(daily) >= 0;

  return `
<!DOCTYPE html><html><body style="font-family:monospace;background:#07101f;color:#cce8ff;padding:20px;max-width:600px">
<div style="background:#0a1628;border:1px solid #0d3050;border-radius:12px;padding:20px;margin-bottom:16px">
  <h2 style="color:#00ff88;margin:0 0 4px">- APEX ${type === "morning" ? "Morning Briefing" : "End of Day Report"}</h2>
  <p style="color:#336688;margin:0;font-size:12px">${new Date().toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"})}</p>
</div>

<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
  <div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px">
    <div style="font-size:10px;color:#336688">CASH</div>
    <div style="font-size:18px;font-weight:700;color:#00ff88">${fmt(state.cash)}</div>
  </div>
  <div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px">
    <div style="font-size:10px;color:#336688">REALIZED P&L (today's trades, all sleeves)</div>
    <div style="font-size:18px;font-weight:700;color:${parseFloat(realizedDay)>=0?"#00ff88":"#ff5555"}">${parseFloat(realizedDay)>=0?"+":""}$${realizedDay}</div>
    <div style="font-size:9px;color:#557799;margin-top:4px">Open positions (since entry): <span style="color:${parseFloat(unrealizedDay)>=0?"#00c488":"#dd7777"}">${parseFloat(unrealizedDay)>=0?"+":""}$${unrealizedDay}</span> · Account change today${(state._alpacaTruth && /^alpaca/.test(state._alpacaTruth.dayBaselineSource || "")) ? " <span style=\"font-size:8px\">(vs Alpaca's prior close)</span>" : ""}: <span style="color:${parseFloat(daily)>=0?"#00c488":"#dd7777"}">${parseFloat(daily)>=0?"+":""}$${daily}</span></div>
  </div>
  <div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px">
    <div style="font-size:10px;color:#336688">POSITIONS</div>
    <div style="font-size:18px;font-weight:700;color:#00c4ff">${state.positions.length}</div>
  </div>
  <div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px">
    <div style="font-size:10px;color:#336688">PORTFOLIO HEAT</div>
    <div style="font-size:18px;font-weight:700;color:${parseFloat(heat)>50?"#ff5555":parseFloat(heat)>35?"#ff9944":"#00ff88"}">${heat}%</div>
  </div>
</div>

<div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px;margin-bottom:12px">
  <h3 style="color:#336688;font-size:11px;margin:0 0 10px;text-transform:uppercase">Performance</h3>
  <table style="width:100%;font-size:12px;border-collapse:collapse">
    <tr><td style="color:#336688;padding:3px 0">Realized P&L <span style="font-size:9px">(last ${trades.length} trades)</span></td><td style="text-align:right;color:${pnl>=0?"#00ff88":"#ff5555"};font-weight:700">${pnl>=0?"+":""}${fmt(pnl)}</td></tr>
    <tr><td style="color:#336688;padding:3px 0">Week-to-date realized <span style="font-size:9px">(option book, since Mon)</span></td><td style="text-align:right;color:${parseFloat(weekly)>=0?"#00ff88":"#ff5555"};font-weight:700">${parseFloat(weekly)>=0?"+":""}$${weekly}${weeklyCut}</td></tr>
    <tr><td style="color:#336688;padding:3px 0">Month-to-date realized <span style="font-size:9px">(option book)</span></td><td style="text-align:right;color:${parseFloat(monthly)>=0?"#00ff88":"#ff5555"};font-weight:700">${parseFloat(monthly)>=0?"+":""}$${monthly}${monthlyCut}</td></tr>
    <tr><td style="color:#336688;padding:3px 0">Win Rate</td><td style="text-align:right;font-weight:700">${trades.length?Math.round(wins.length/trades.length*100)+"% ("+wins.length+"/"+trades.length+")":"N/A"}</td></tr>
    <tr><td style="color:#336688;padding:3px 0">VIX</td><td style="text-align:right;font-weight:700;color:${state.vix>25?"#ff9944":"#00ff88"}">${state.vix}</td></tr>
    <tr><td style="color:#336688;padding:3px 0">Circuit Breaker</td><td style="text-align:right;font-weight:700;color:${state.circuitOpen?"#00ff88":"#ff5555"}">${state.circuitOpen?"OPEN":"TRIPPED"}</td></tr>
  </table>
</div>

<div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px;margin-bottom:12px">
  <h3 style="color:#336688;font-size:11px;margin:0 0 10px;text-transform:uppercase">Open Positions</h3>
  <table style="width:100%;font-size:11px;border-collapse:collapse">
    <tr style="color:#336688"><th style="text-align:left">Ticker</th><th>Strike</th><th>Expiry</th><th>Qty</th><th>Entry</th><th>Sleeve</th></tr>
    ${posRows}
  </table>
</div>

<div style="background:#0a1628;border:1px solid #0d3050;border-radius:8px;padding:14px;margin-bottom:12px">
  <h3 style="color:#336688;font-size:11px;margin:0 0 10px;text-transform:uppercase">Recent Trades</h3>
  <table style="width:100%;font-size:11px;border-collapse:collapse">
    <tr style="color:#336688"><th style="text-align:left">Ticker</th><th>P&L</th><th>Reason</th><th>Date</th></tr>
    ${recentTrades}
  </table>
</div>

${type === "morning" ? `
<div style="background:rgba(0,255,136,0.05);border:1px solid rgba(0,255,136,0.15);border-radius:8px;padding:14px">
  <h3 style="color:#00ff88;font-size:11px;margin:0 0 6px">TODAY'S OUTLOOK</h3>
  <p style="font-size:12px;color:#cce8ff;margin:0">APEX will scan every 10 seconds. New entries: 9:30AM-3:00PM ET (mean reversion to 3:30PM). Position management runs until 3:50PM. VIX is currently ${state.vix} - ${state.vix<20?"normal conditions, full sizing":"reduced sizing active"}. ${state.positions.length} position${state.positions.length!==1?"s":""} currently open.</p>
</div>` : `
<div style="background:rgba(0,196,255,0.05);border:1px solid rgba(0,196,255,0.15);border-radius:8px;padding:14px">
  <h3 style="color:#00c4ff;font-size:11px;margin:0 0 6px">END OF DAY SUMMARY</h3>
  <p style="font-size:12px;color:#cce8ff;margin:0">Market closed. ${_sleeves.n} trade${_sleeves.n!==1?"s":""} closed today${_sleeves.parts.length ? `: ${_sleeves.text}` : ""}. Realized today: ${parseFloat(realizedDay)>=0?"+":""}$${realizedDay} · account change (incl. open positions): ${parseFloat(daily)>=0?"+":""}$${daily}. APEX resumes scanning tomorrow at 10:00 AM ET.</p>
</div>`}

<p style="font-size:10px;color:#336688;text-align:center;margin-top:16px">APEX · autonomous SPY/QQQ options · paper trading · not financial advice</p>
</body></html>`;
}

async function getBenchmarkComparison() {
  try {
    const spyBars = await getStockBars("SPY", 30);
    if (spyBars.length < 2) return null;
    const spyReturn   = (spyBars[spyBars.length-1].c - spyBars[0].c) / spyBars[0].c * 100;
    // 12/10 (rule alignment): this measured the account against MONTHLY_BUDGET ($10,000), so on an $80,000 paper account the
    // dashboard's APEX-vs-SPY tile read about +700%. Basis is now the account's own baseline; no baseline, no figure.
    const _bmBase     = state.accountBaseline > 0 ? state.accountBaseline : null;
    if (!_bmBase) return null;
    const apexReturn  = ((state.cash + (state.positions||[]).reduce((s,p)=>s+p.cost,0)) - _bmBase) / _bmBase * 100;
    const alpha       = apexReturn - spyReturn;
    return {
      spyReturn:  parseFloat(spyReturn.toFixed(2)),
      apexReturn: parseFloat(apexReturn.toFixed(2)),
      alpha:      parseFloat(alpha.toFixed(2)),
      beating:    alpha > 0,
    };
  } catch(e) { return null; }
}

function buildMonthlyReport() {
  const trades   = state.closedTrades;
  const pnl      = realizedPnL();
  const wins     = trades.filter(t=>t.pnl>0);
  const losses   = trades.filter(t=>t.pnl<=0);
  const avgWin   = wins.length   ? wins.reduce((s,t)=>s+t.pnl,0)/wins.length   : 0;
  const avgLoss  = losses.length ? losses.reduce((s,t)=>s+t.pnl,0)/losses.length : 0;
  const grossW   = wins.reduce((s,t)=>s+t.pnl,0);
  const grossL   = Math.abs(losses.reduce((s,t)=>s+t.pnl,0));
  const pf       = grossL>0 ? (grossW/grossL).toFixed(2) : "-";
  const maxDD    = Math.min(0, state.cash - state.peakCash);
  const returns  = trades.map(t=>t.pnl/MONTHLY_BUDGET);
  const avgRet   = returns.length ? returns.reduce((s,r)=>s+r,0)/returns.length : 0;
  const stdDev   = returns.length > 1 ? Math.sqrt(returns.reduce((s,r)=>s+Math.pow(r-avgRet,2),0)/(returns.length-1)) : 0;
  const sharpe   = stdDev > 0 ? (avgRet / stdDev * Math.sqrt(252)).toFixed(2) : "N/A";
  const bestTrade  = trades.length ? trades.reduce((b,t)=>t.pnl>b.pnl?t:b) : null;
  const worstTrade = trades.length ? trades.reduce((w,t)=>t.pnl<w.pnl?t:w) : null;

  return `APEX MONTHLY PERFORMANCE REPORT
${"-".repeat(48)}
Period:           ${state.monthStart} - ${new Date().toLocaleDateString()}

RETURNS
  Starting Budget: ${fmt(MONTHLY_BUDGET)}
  Current Cash:    ${fmt(state.cash)}
  Total P&L:       ${pnl>=0?"+":""}${fmt(pnl)}
  Gross Wins:      ${fmt(state.totalRevenue)}  (sum of winning trades only — not net P&L)
  Bonus Earned:    ${fmt(state.extraBudget)}

TRADE STATISTICS
  Total Trades:    ${trades.length}
  Win Rate:        ${trades.length?Math.round(wins.length/trades.length*100)+"%":"N/A"} (${wins.length}W / ${losses.length}L)
  Avg Win:         ${avgWin?"+"+fmt(avgWin):"N/A"}
  Avg Loss:        ${avgLoss?fmt(avgLoss):"N/A"}
  Profit Factor:   ${pf}
  Best Trade:      ${bestTrade?bestTrade.ticker+" +"+fmt(bestTrade.pnl):"N/A"}
  Worst Trade:     ${worstTrade?worstTrade.ticker+" "+fmt(worstTrade.pnl):"N/A"}

RISK METRICS
  Sharpe Ratio:    ${sharpe}
  Max Drawdown:    ${fmt(maxDD)}
  Peak Cash:       ${fmt(state.peakCash)}
  VIX Avg:         ${state.vix}

STOCK PORTFOLIO
  Positions:       ${state.stockPositions.length}
  Total Value:     ${fmt(stockValue())}`;
}

async function sendMorningBriefing() {
  if (!RESEND_API_KEY || !GMAIL_USER) return;
  try {
    const positions = state.positions || [];
    const pdtUsed   = countRecentDayTrades();
    const pdtLeft   = Math.max(0, 3 - pdtUsed);
    // Fetch fresh macro + news at send time - don't rely on cached context
    const freshMacro = (await _getMacroNews({ headlines: true })) || {};   // 12/28 (L66): the morning e-mail is the one report that shows headlines
    _marketContext.macro = freshMacro;
    const macro = freshMacro;

    // 12/28 (L65): Marketaux is no longer read here. Its three articles were every "Top Story" this e-mail has shown
    // (mostly Indian business press and press releases), because the macro read above is not connected to this module.
    const today     = new Date();
    const dateStr   = today.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric', year:'numeric' });
    // 12/28 (L65): this tile has read NEUTRAL in every e-mail because there is no signal behind it: the Claude news agent is off and
    // the keyword count is not applied to any score. It says so instead of naming a state nothing measured.
    const macroSignal = macro.signal ? macro.signal.toUpperCase() : 'NOT SCORED';

    // - Agent narrative briefing -
    let agentNarrative = null;
    if (ANTHROPIC_API_KEY) {
      try {
        agentNarrative = await _getAgentBriefing(positions, macro, macro.headlines || []);
        if (agentNarrative) logEvent("scan", "[AGENT] Morning briefing written by Claude");   // 12/10: was logged whenever a key was present, even with the agent off
      } catch(e) {
        console.log("[AGENT] Morning briefing failed:", e.message);
      }
    }

    // - Divider helper -
    const divider = '<div style="border-top:1px solid #333;margin:14px 0"></div>';
    const sectionHead = (title) =>
      `<div style="font-family:Georgia,serif;font-size:10px;font-weight:bold;letter-spacing:2px;color:#555;text-transform:uppercase;margin-bottom:6px">${title}</div>`;

    // - Header -
    const header = `
      <div style="text-align:center;border-bottom:3px double #333;padding-bottom:12px;margin-bottom:12px">
        <div style="font-family:Georgia,serif;font-size:22px;font-weight:bold;color:#111;letter-spacing:1px">APEX TRADING DESK</div>
        <div style="font-size:10px;color:#555;margin-top:4px;letter-spacing:1px">${dateStr.toUpperCase()}</div>
      </div>
      <div style="display:flex;gap:0;border:1px solid #ccc;margin-bottom:4px">
        <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
          <div style="font-size:9px;color:#555;letter-spacing:1px">VIX</div>
          <div style="font-size:20px;font-weight:bold;color:${state.vix>30?'#cc0000':state.vix>20?'#cc6600':'#006600'}">${state.vix}</div>
        </div>
        <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
          <div style="font-size:9px;color:#555;letter-spacing:1px">CASH</div>
          <div style="font-size:16px;font-weight:bold;color:#111">$${(state.cash||0).toFixed(0)}</div>
        </div>
        <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
          <div style="font-size:9px;color:#555;letter-spacing:1px">DAY TRADES</div>
          <div style="font-size:16px;font-weight:bold;color:${pdtLeft===0?'#cc0000':pdtLeft===1?'#cc6600':'#111'}">${pdtLeft}/3</div>
        </div>
        <div style="flex:1;text-align:center;padding:8px">
          <div style="font-size:9px;color:#555;letter-spacing:1px">MACRO</div>
          <div style="font-size:12px;font-weight:bold;color:${macro.mode==='aggressive'?'#006600':macro.mode==='defensive'?'#cc0000':'#333'}">${macroSignal}</div>
        </div>
      </div>`;

    // - Positions table -
    const posRows = positions.length ? positions.map(p => {
      const dteDays   = p.expDate ? Math.max(0, Math.round((new Date(p.expDate) - today) / MS_PER_DAY)) : '?';
      // Use live price if available, fall back to after-hours estimate, then show entry
      const useAH     = !p.currentPrice && p.estimatedAH;
      const curPrice  = p.currentPrice || (useAH ? p.estimatedAH.price : null);
      const chgNum    = curPrice && p.premium ? ((curPrice - p.premium) / p.premium * 100) : null;
      const chgStr    = chgNum !== null ? chgNum.toFixed(1) : '-';
      const pnlDollar = chgNum !== null ? ((curPrice - p.premium) * 100 * (p.contracts||1)).toFixed(0) : '-';
      const warn      = chgNum !== null && chgNum <= -12 ? ' -' : '';
      const pnlColor  = chgNum === null ? '#555' : chgNum >= 0 ? '#006600' : '#cc0000';
      const estLabel  = useAH ? '<span style="font-size:8px;color:#999"> est</span>' : '';
      const stockPx   = p.price ? ` <span style="font-size:9px;color:#999">- ${p.ticker} $${p.price.toFixed(2)}</span>` : '';
      return `<tr style="border-bottom:1px solid #eee">
        <td style="padding:5px 4px;font-weight:bold">${p.ticker}${warn}</td>
        <td style="padding:5px 4px;color:#555">${p.optionType.toUpperCase()} $${p.strike}</td>
        <td style="padding:5px 4px;color:#555">${dteDays}d</td>
        <td style="padding:5px 4px">
          <span style="font-size:9px;color:#555">entry $${p.premium}</span>
          ${curPrice ? ` - <span style="color:${pnlColor};font-weight:bold">$${curPrice.toFixed(2)}${estLabel}</span>` : ''}
        </td>
        <td style="padding:5px 4px;font-weight:bold;color:${pnlColor}">${chgNum!==null?(chgNum>=0?'+':'')+chgStr+'%':'-'}${stockPx}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="5" style="padding:8px;color:#999;font-style:italic">No open positions</td></tr>';

    const posTable = `
      <table style="width:100%;border-collapse:collapse;font-size:12px;font-family:monospace">
        <tr style="border-bottom:2px solid #333">
          <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">TICKER</th>
          <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">CONTRACT</th>
          <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">DTE</th>
          <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">PRICE</th>
          <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">P&amp;L - STOCK</th>
        </tr>
        ${posRows}
      </table>`;

    // - Position news (latest headline per ticker) -
    let posNewsHTML = '';
    if (positions.length > 0) {
      const posNewsItems = [];
      for (const pos of positions) {
        try {
          const news = await getNewsForTicker(pos.ticker);
          if (news && news.length > 0) {
            const article = news[0];
            const ageHrs  = ((Date.now() - new Date(article.created_at||0).getTime()) / 3600000).toFixed(0);
            posNewsItems.push(
              `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #eee">
                <span style="font-weight:bold;font-size:11px">${pos.ticker}</span>
                <span style="font-size:10px;color:#555"> - ${article.headline}</span>
                <div style="font-size:9px;color:#999;margin-top:2px">${ageHrs}h ago</div>
              </div>`
            );
          }
        } catch(e) {}
      }
      if (posNewsItems.length > 0) {
        posNewsHTML = divider + sectionHead('Position News') + posNewsItems.join('');
      }
    }

    // - Top headlines (regardless of keyword match) -
    const allHeadlines = macro.headlines || [];
    const topStories   = macro.topStories || [];
    // Combine: credible keyword stories first, then fill with general headlines
    const storySet = new Set();
    const storyItems = [];
    for (const s of topStories.slice(0,3)) {
      if (!storySet.has(s.headline)) {
        storySet.add(s.headline);
        const tag = s.recencyMult >= 2 ? 'BREAKING' : s.recencyMult >= 1.5 ? 'RECENT' : '';
        storyItems.push(
          `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #eee">
            ${tag ? `<span style="font-size:9px;font-weight:bold;color:${s.direction==='bullish'?'#006600':'#cc0000'};letter-spacing:1px">${tag} - ${(s.source||'').toUpperCase()} - ${s.direction.toUpperCase()}</span><br>` : ''}
            <span style="font-size:11px;color:#111">${s.headline}</span>
          </div>`
        );
      }
    }
    for (const h of allHeadlines) {
      if (storyItems.length >= 5) break;
      if (!storySet.has(h)) {
        storySet.add(h);
        storyItems.push(
          `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #eee">
            <span style="font-size:11px;color:#111">${h}</span>
          </div>`
        );
      }
    }
    // Always show at least 3 recent headlines - even on quiet nights
    if (storyItems.length === 0 && allHeadlines.length > 0) {
      allHeadlines.slice(0, 3).forEach(h => {
        storyItems.push(
          `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #eee">
            <span style="font-size:11px;color:#111">${h}</span>
          </div>`
        );
      });
    }
    const headlinesHTML = storyItems.length > 0
      ? divider + sectionHead(macro.notScored ? `Newest company headlines (${macro.sourceCount || 'Alpaca'}) - not scored` : `Top Stories (${macro.sourceCount || 'Alpaca'})`) + storyItems.join('')
      : ''; // omit section entirely if truly nothing available

    // - Economic calendar -
    const todayStr   = today.toISOString().split('T')[0];
    const calEvents  = getUpcomingMacroEvents(1).filter(e => e.date === todayStr);
    const tomorrowEvents = getUpcomingMacroEvents(2).filter(e => e.date !== todayStr);
    let calHTML = '';
    if (calEvents.length > 0 || tomorrowEvents.length > 0) {
      const calItems = [];
      calEvents.forEach(e => calItems.push(
        `<div style="margin-bottom:4px">
          <span style="font-weight:bold;color:${e.impact==='high'?'#cc0000':'#333'}">TODAY</span>
          <span style="font-size:11px;margin-left:8px">${e.event}</span>
          <span style="font-size:9px;color:#999;margin-left:4px">${e.impact.toUpperCase()} IMPACT</span>
        </div>`
      ));
      tomorrowEvents.forEach(e => calItems.push(
        `<div style="margin-bottom:4px">
          <span style="color:#555">TOMORROW</span>
          <span style="font-size:11px;margin-left:8px">${e.event}</span>
          <span style="font-size:9px;color:#999;margin-left:4px">${e.impact.toUpperCase()} IMPACT</span>
        </div>`
      ));
      calHTML = divider + sectionHead("Economic Calendar") + calItems.join('');
    }

    // - Macro triggers -
    const triggersHTML = macro.triggers && macro.triggers.length
      ? divider + `<div style="font-size:10px;color:#555"><strong style="letter-spacing:1px">MACRO SIGNALS:</strong> ${macro.triggers.join(' - ')}</div>`
      : '';

    // - Footer -
    const footer = `
      <div style="border-top:3px double #333;margin-top:16px;padding-top:8px;text-align:center;font-size:9px;color:#999;letter-spacing:1px">
        APEX - Entry window 9:30am-3:45pm ET - SPY/QQQ primary - Monthly options
      </div>`;

    // - Assemble -
    const html = `
      <div style="font-family:Georgia,serif;background:#ffffff;color:#111;padding:24px;max-width:620px;border:1px solid #ccc">
        ${header}
        ${divider}
        ${agentNarrative ? sectionHead('ANALYST BRIEFING - APEX INTELLIGENCE') + '<div style="font-family:Georgia,serif;font-size:13px;color:#111;line-height:1.7;white-space:pre-wrap;padding:8px 0">' + agentNarrative + '</div>' + divider : ''}
        ${sectionHead('Open Positions - ' + positions.length + ' active')}
        ${posTable}
        ${triggersHTML}
        ${headlinesHTML}
        ${posNewsHTML}
        ${calHTML}
        ${footer}
      </div>`;

    await sendResendEmail(
      `APEX Desk - ${dateStr} | VIX ${state.vix} | ${positions.length} positions`,
      html
    );
    logEvent("scan", "Morning briefing email sent");
  } catch(e) { console.error("[EMAIL] Morning briefing error:", e.message); }
}

async function premarketAssessment() {
  // Always run - even with no positions, show macro outlook and day plan
  try {
    const macro = (await _getMacroNews()) || {};
    _marketContext.macro = macro;
    const fg   = await _getFearGreed();
    const vix  = await _getVIX();
    if (vix) state.vix = vix;
    _marketContext.fearGreed = fg;
    // 12/28 (L66): with no macro signal this printed "Macro:undefined", and the e-mail below threw on macro.signal.toUpperCase()
    // in its subject and its MACRO tile, so the pre-market e-mail was never sent, with or without positions.
    const macroLabel = macro.signal ? String(macro.signal).toUpperCase() : 'NOT SCORED';

    logEvent("scan", `[PREMARKET] Assessing ${state.positions.length} positions | VIX:${state.vix} | Macro:${macro.signal || 'not scored'}`);

    // Assess each position - build recommendation
    const assessments = [];
    for (const pos of state.positions) {
      const reasons   = [];
      const riskFlags = [];
      let recommendation = "HOLD"; // default

      // - P&L check -
      const curP  = pos.currentPrice || (pos.estimatedAH ? pos.estimatedAH.price : null) || pos.premium;
      const chg   = pos.premium > 0 ? ((curP - pos.premium) / pos.premium) * 100 : 0;
      const pnlEst= ((curP - pos.premium) * 100 * (pos.contracts||1)).toFixed(0);
      const isAH  = !pos.currentPrice && pos.estimatedAH;

      if (chg <= -20) {
        riskFlags.push(`Down ${chg.toFixed(1)}% - near stop loss`);
        recommendation = "CLOSE";
      } else if (chg <= -10) {
        riskFlags.push(`Down ${chg.toFixed(1)}% - monitor closely`);
        recommendation = "WATCH";
      } else if (chg >= 20) {
        riskFlags.push(`Up ${chg.toFixed(1)}% - consider taking profit`);
        recommendation = "WATCH";
      }

      // - Thesis check -
      try {
        const bars = await getStockBars(pos.ticker, 20);
        if (bars.length >= 14) {
          const curRSI   = calcRSI(bars);
          const entryRSI = pos.entryRSI || 70;
          if (pos.optionType === "put" && entryRSI >= 65 && curRSI < 50) {
            riskFlags.push(`RSI recovered from ${entryRSI} - ${curRSI.toFixed(0)} - put thesis degraded`);
            if (recommendation === "HOLD") recommendation = "WATCH";
          }
        }
      } catch(e) {}

      // - Macro alignment -
      if (pos.optionType === "put" && macro.mode === "aggressive") {
        riskFlags.push("Bullish macro overnight - put thesis at risk");
        recommendation = "WATCH";
      }
      if (pos.optionType === "call" && macro.mode === "defensive") {
        riskFlags.push("Bearish macro overnight - call thesis at risk");
        recommendation = "WATCH";
      }

      // - DTE checks -
      const dte = pos.expDate
        ? Math.max(0, Math.round((new Date(pos.expDate) - new Date()) / MS_PER_DAY))
        : (pos.expDays || 30);
      if (dte <= 3) {
        riskFlags.push(`${dte}DTE - expiring imminently, theta accelerating`);
        recommendation = "CLOSE";
      } else if (dte <= 7 && state.vix > 35) {
        riskFlags.push(`${dte}DTE + VIX ${state.vix} - short-dated in high vol`);
        if (recommendation === "HOLD") recommendation = "WATCH";
      }

      // - VIX extreme -
      if (state.vix > 45) {
        riskFlags.push(`VIX ${state.vix} - extreme volatility, wide spreads at open`);
      }

      assessments.push({
        ticker:         pos.ticker,
        optionType:     pos.optionType,
        strike:         pos.isSpread ? `$${pos.buyStrike}/$${pos.sellStrike}` : pos.strike,
        dte,
        chg:            parseFloat(chg.toFixed(1)),
        pnlEst:         parseFloat(pnlEst),
        curP:           parseFloat(curP.toFixed(2)),
        isAH,
        recommendation,
        riskFlags,
      });

      const emoji = recommendation === "CLOSE" ? "-" : recommendation === "WATCH" ? "-" : "-";
      logEvent(recommendation === "HOLD" ? "scan" : "warn",
        `[PREMARKET] ${emoji} ${pos.ticker} - ${recommendation} | ${chg.toFixed(1)}% | ${riskFlags.join(" | ") || "OK"}`
      );
    }

    // Always send email - show macro outlook even with no positions
    if (RESEND_API_KEY && GMAIL_USER) {
      const closes = assessments.filter(a => a.recommendation === "CLOSE");
      const watches = assessments.filter(a => a.recommendation === "WATCH");
      const holds  = assessments.filter(a => a.recommendation === "HOLD");
      const subject = assessments.length === 0
        ? `APEX Pre-Market - No Positions | Macro ${macroLabel} | ${new Date().toLocaleDateString()}`
        : closes.length
        ? `APEX Pre-Market - ${closes.length} CLOSE, ${watches.length} WATCH | ${new Date().toLocaleDateString()}`
        : `APEX Pre-Market - All Clear | ${new Date().toLocaleDateString()}`;

      const rowColor = (rec) => rec === "CLOSE" ? "#cc0000" : rec === "WATCH" ? "#cc6600" : "#006600";
      const rows = assessments.map(a => `
        <tr style="border-bottom:1px solid #eee">
          <td style="padding:6px 4px;font-weight:bold">${a.ticker}</td>
          <td style="padding:6px 4px;color:#555">${a.optionType.toUpperCase()} $${a.strike}</td>
          <td style="padding:6px 4px;color:#555">${a.dte}d</td>
          <td style="padding:6px 4px;color:${a.chg>=0?'#006600':'#cc0000'};font-weight:bold">${a.chg>=0?'+':''}${a.chg}%${a.isAH?' <small style="color:#999">(est)</small>':''}</td>
          <td style="padding:6px 4px;font-weight:bold;color:${rowColor(a.recommendation)}">${a.recommendation}</td>
          <td style="padding:6px 4px;font-size:10px;color:#555">${a.riskFlags.join(" - ") || "-"}</td>
        </tr>`
      ).join("");

      await sendResendEmail(subject, `
        <div style="font-family:Georgia,serif;background:#fff;color:#111;padding:24px;max-width:700px;border:1px solid #ccc">
          <div style="text-align:center;border-bottom:3px double #333;padding-bottom:12px;margin-bottom:16px">
            <div style="font-size:20px;font-weight:bold;letter-spacing:1px">APEX PRE-MARKET ASSESSMENT</div>
            <div style="font-size:10px;color:#555;margin-top:4px;letter-spacing:1px">${new Date().toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'}).toUpperCase()} - 8:45AM ET</div>
          </div>
          <div style="display:flex;gap:0;border:1px solid #ccc;margin-bottom:16px">
            <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
              <div style="font-size:9px;color:#555;letter-spacing:1px">VIX</div>
              <div style="font-size:18px;font-weight:bold;color:${state.vix>30?'#cc0000':'#333'}">${state.vix}</div>
            </div>
            <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
              <div style="font-size:9px;color:#555;letter-spacing:1px">MACRO</div>
              <div style="font-size:14px;font-weight:bold;color:${macro.mode==='aggressive'?'#006600':macro.mode==='defensive'?'#cc0000':'#333'}">${macroLabel}</div>
            </div>
            <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
              <div style="font-size:9px;color:#555;letter-spacing:1px">CLOSE</div>
              <div style="font-size:18px;font-weight:bold;color:${closes.length?'#cc0000':'#333'}">${closes.length}</div>
            </div>
            <div style="flex:1;text-align:center;padding:8px;border-right:1px solid #ccc">
              <div style="font-size:9px;color:#555;letter-spacing:1px">WATCH</div>
              <div style="font-size:18px;font-weight:bold;color:${watches.length?'#cc6600':'#333'}">${watches.length}</div>
            </div>
            <div style="flex:1;text-align:center;padding:8px">
              <div style="font-size:9px;color:#555;letter-spacing:1px">HOLD</div>
              <div style="font-size:18px;font-weight:bold;color:#006600">${holds.length}</div>
            </div>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:12px;font-family:monospace">
            <tr style="border-bottom:2px solid #333">
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">TICKER</th>
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">CONTRACT</th>
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">DTE</th>
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">P&amp;L</th>
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">ACTION</th>
              <th style="padding:5px 4px;text-align:left;font-size:10px;letter-spacing:1px">FLAGS</th>
            </tr>
            ${rows}
          </table>
          <div style="border-top:1px solid #ccc;margin-top:12px;padding-top:8px;font-size:10px;color:#555">
            ${macro.triggers && macro.triggers.length ? '<strong>Macro signals:</strong> ' + macro.triggers.join(' - ') + '<br>' : ''}
            <em>These are recommendations only. APEX will manage exits automatically at open.</em>
          </div>
          <div style="border-top:3px double #333;margin-top:12px;padding-top:8px;text-align:center;font-size:9px;color:#999;letter-spacing:1px">
            APEX - Market opens in ~45 minutes - Entry window 9:30am ET
          </div>
        </div>`
      );
    }
    markDirty();
  } catch(e) { console.error("[PREMARKET] Assessment error:", e.message); }
}

async function updateAfterHoursContext() {
  const et  = getETTime();
  const day = et.getDay();
  if (day === 0 || day === 6) return; // skip weekends
  if (isMarketHours()) return; // market scan handles this during hours
  try {
    // - Macro / sentiment context -
    const macro = (await _getMacroNews()) || {};
    _marketContext.macro = macro;
    // 12/28 (L66): with the stand-in macro ({}) the mode was undefined, which is "not normal", and macro.triggers.slice threw:
    // this function has stopped here on every run, so no after-hours estimate was ever written. It needs a real mode to speak.
    if (macro.mode && macro.mode !== "normal") {
      logEvent("macro", `[AH] Overnight macro: ${macro.signal} - ${(macro.triggers || []).slice(0,3).join(", ")}`);
    }
    const fg = await _getFearGreed();
    _marketContext.fearGreed = fg;
    const newVIX = await _getVIX();
    if (newVIX) state.vix = newVIX;
    if (state.positions.length > 0 && macro.mode === "aggressive") {
      logEvent("warn", `[AH] Bullish macro overnight - ${state.positions.filter(p=>p.optionType==="put").length} puts may be at risk at open`);
    }

    // - Overnight position pricing -
    // Options don't trade after hours - fetch underlying stock price instead
    // Use Black-Scholes to estimate what the option is worth at the new stock price
    // Stored separately as estimatedAH - never overwrites real currentPrice
    if (state.positions.length > 0) {
      const etHour = et.getHours() + et.getMinutes() / 60;
      // Use extended hours quotes if available (4am-9:30am ET pre-market, 4pm-8pm post-market)
      const isPreMarket  = etHour >= 4   && etHour < 9.5;
      const isPostMarket = etHour >= 16  && etHour < 20;
      const hasExtended  = isPreMarket || isPostMarket;

      // Fetch all underlying prices in parallel
      const underlyingPrices = await Promise.all(
        state.positions.map(async pos => {
          try {
            // Try extended hours snapshot first (pre/post market)
            if (hasExtended) {
              const snap = await alpacaGet(`/stocks/${pos.ticker}/snapshot`, ALPACA_DATA);
              if (snap) {
                // Pre-market: use minuteBar (most recent extended hours)
                // Post-market: use minuteBar (after-hours activity)
                const extPrice = snap.minuteBar?.c || snap.latestTrade?.p || null;
                if (extPrice && extPrice > 0) return { ticker: pos.ticker, price: extPrice, source: isPreMarket ? "pre-market" : "post-market" };
              }
            }
            // Fallback: last daily close
            const bars = await getStockBars(pos.ticker, 2);
            if (bars.length > 0) return { ticker: pos.ticker, price: bars[bars.length-1].c, source: "last-close" };
            return null;
          } catch(e) { return null; }
        })
      );

      // Estimate option value at new underlying price using Black-Scholes
      let updatedCount = 0;
      for (const pos of state.positions) {
        const underlying = underlyingPrices.find(u => u && u.ticker === pos.ticker);
        if (!underlying) continue;
        try {
          const newStockPrice = underlying.price;
          const dte           = Math.max(1, Math.round((new Date(pos.expDate) - new Date()) / MS_PER_DAY));
          const iv            = pos.iv ? pos.iv / 100 : 0.30;

          let estPrice, estPnl, estPct;

          if (pos.isSpread && pos.buyStrike && pos.sellStrike) {
            // Spread: compute delta of both legs and use net spread delta
            // This is more accurate than single-leg delta for spread AH estimates
            const buyGreeks  = calcGreeks(newStockPrice, pos.buyStrike,  dte, iv, pos.optionType);
            const sellGreeks = calcGreeks(newStockPrice, pos.sellStrike, dte, iv, pos.optionType);
            const netDelta   = (parseFloat(buyGreeks.delta) || 0) - (parseFloat(sellGreeks.delta) || 0);
            const prevStockPrice = pos.price || newStockPrice;
            const stockMove  = newStockPrice - prevStockPrice;
            const curVal     = pos.currentPrice || pos.premium;
            estPrice  = parseFloat(Math.max(0.01, curVal + (stockMove * netDelta)).toFixed(2));
            if (pos.isCreditSpread) {
              // Credit spread: profitable when value decreases (we sold premium)
              estPnl = parseFloat(((pos.premium - estPrice) * 100 * (pos.contracts || 1)).toFixed(2));
              estPct = parseFloat((((pos.premium - estPrice) / pos.premium) * 100).toFixed(1));
            } else {
              estPnl = parseFloat(((estPrice - pos.premium) * 100 * (pos.contracts || 1)).toFixed(2));
              estPct = parseFloat((((estPrice - pos.premium) / pos.premium) * 100).toFixed(1));
            }
          } else {
            // Single leg option
            const strikeForCalc = pos.strike;
            if (!strikeForCalc) continue;
            const greeks       = calcGreeks(newStockPrice, strikeForCalc, dte, iv, pos.optionType);
            const priceDelta   = newStockPrice - (pos.price || newStockPrice);
            const optionDelta  = parseFloat(pos.greeks?.delta || greeks.delta);
            estPrice = parseFloat(Math.max(0.01, (pos.currentPrice || pos.premium) + (priceDelta * optionDelta)).toFixed(2));
            estPnl   = parseFloat(((estPrice - pos.premium) * 100 * (pos.contracts || 1)).toFixed(2));
            estPct   = parseFloat((((estPrice - pos.premium) / pos.premium) * 100).toFixed(1));
          }

          // Store as estimatedAH - separate from real currentPrice
          pos.estimatedAH = {
            price:       estPrice,
            pnl:         estPnl,
            pct:         estPct,
            stockPrice:  newStockPrice,
            source:      underlying.source,
            updatedAt:   new Date().toISOString(),
          };
          pos.price = newStockPrice; // update underlying price for display
          updatedCount++;
        } catch(e) {}
      }
      if (updatedCount > 0) {
        logEvent("scan", `[AH] Updated ${updatedCount}/${state.positions.length} position estimates | ${isPreMarket ? "pre-market" : isPostMarket ? "post-market" : "last-close"} prices`);
        markDirty();
      }
    }

    // 12/28 (L66): this line used to carry a Fear & Greed of 50 that nothing had measured. Now that the function completes it
    // would also be written every 15 minutes all night, so it is logged, and state saved, only when there were positions to estimate.
    if (state.positions.length > 0) {
      logEvent("scan", `[AH] Context updated | VIX:${state.vix} | Macro:${macro.signal || 'not scored'}`);
      markDirty();
    }
  } catch(e) { console.error("[AH] Context update error:", e.message); }
}


// ─── Journal period breakdown (daily / weekly / monthly) ─────────────────────
// Pure function: buckets durable journal entries by period and rolls up P&L,
// win rate, exit-reason mix, and carries entry reasoning (trade logic) + exit
// reasoning so each period view answers "what did we trade, why, and how did it end."
function _isoWeekKey(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;          // Mon=0..Sun=6
  date.setUTCDate(date.getUTCDate() - dayNum + 3);    // nearest Thursday
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const ftDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ftDayNum + 3);
  const week = 1 + Math.round((date - firstThursday) / (7 * 86400000));
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function buildJournalBreakdown(entries, period = 'daily') {
  const all    = Array.isArray(entries) ? entries : [];
  const closed = all.filter(e => e.status === 'CLOSED');
  const open   = all.filter(e => e.status === 'OPEN');
  const keyOf  = (e) => {
    const d = new Date(e.closeDate || e.openDate || Date.now());
    if (period === 'monthly') return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (period === 'weekly')  return _isoWeekKey(d);
    return d.toISOString().split('T')[0]; // daily
  };

  const buckets = {};
  for (const e of closed) {
    const k = keyOf(e);
    if (!buckets[k]) buckets[k] = {
      period: k, trades: 0, wins: 0, losses: 0, netPnL: 0, grossWins: 0, grossLoss: 0,
      byExitReason: {}, byTicker: {}, byDirection: { put: 0, call: 0 }, entries: [],
    };
    const b   = buckets[k];
    const pnl = e.pnl_alpaca ?? e.pnl_apex ?? 0;
    b.trades++;
    if (e.isWin) { b.wins++;   b.grossWins += pnl; }
    else         { b.losses++; b.grossLoss += Math.abs(pnl); }
    b.netPnL += pnl;
    const r = e.exitReason || 'unknown';
    if (!b.byExitReason[r]) b.byExitReason[r] = { count: 0, pnl: 0, wins: 0 };
    b.byExitReason[r].count++; b.byExitReason[r].pnl += pnl; if (e.isWin) b.byExitReason[r].wins++;
    b.byTicker[e.ticker] = (b.byTicker[e.ticker] || 0) + 1;
    if (e.optionType === 'put') b.byDirection.put++; else if (e.optionType === 'call') b.byDirection.call++;
    b.entries.push({
      ticker: e.ticker, optionType: e.optionType, strike: e.strike, expDate: e.expDate,
      openDateET: e.openDateET, closeDateET: e.closeDateET, hoursHeld: e.hoursHeld,
      entryScore: e.entryScore, pnl: parseFloat(Number(pnl).toFixed(2)), pnl_pct: e.pnl_pct, isWin: e.isWin,
      entryReasons: e.entryReasons || [],   // trade logic / entry reasoning
      exitReason:   e.exitReason || null,   // exit reasoning
      entryRSI: e.entryRSI, entryDailyRSI: e.entryDailyRSI, peakPct: e.peakPct,
      entryVIX: e.entryVIX, entryIVP: e.entryIVP, entryIVR: e.entryIVR,
      entryBreadth: e.entryBreadth, entryRegimeClass: e.entryRegimeClass,
      entryRegimeDuration: e.entryRegimeDuration, regimeAtEntry: e.regimeAtEntry,
      dteBand: e.dteBand, entryADX: e.entryADX, isMeanReversion: e.isMeanReversion, entryRelStr: e.entryRelStr,   // leg / trend-strength / entry-type / rel-strength — surfaced from the journal
      // ADD (6/14): pass today's entry/exit breakdown fields through to the daily/weekly/monthly ledger
      entryPutTier: e.entryPutTier, entryWeeklyTrend: e.entryWeeklyTrend, entryBreadthLab: e.entryBreadthLab,
      exitDetail: e.exitDetail || null, exitThesis: e.exitThesis || null,
      exitTierContext: e.exitTierContext || null, exitBreadth: e.exitBreadth, exitBreadthLab: e.exitBreadthLab,
    });
  }

  const bucketList = Object.values(buckets).map(b => ({
    ...b,
    netPnL:       parseFloat(b.netPnL.toFixed(2)),
    grossWins:    parseFloat(b.grossWins.toFixed(2)),
    grossLoss:    parseFloat(b.grossLoss.toFixed(2)),
    winRate:      b.trades > 0 ? parseFloat((b.wins / b.trades * 100).toFixed(1)) : 0,
    avgWin:       b.wins   > 0 ? parseFloat((b.grossWins / b.wins).toFixed(2))   : 0,
    avgLoss:      b.losses > 0 ? parseFloat((b.grossLoss / b.losses).toFixed(2)) : 0,
    profitFactor: b.grossLoss > 0 ? parseFloat((b.grossWins / b.grossLoss).toFixed(2)) : null,
  })).sort((a, b) => (a.period < b.period ? 1 : -1)); // newest period first

  const totalNet = parseFloat(bucketList.reduce((s, b) => s + b.netPnL, 0).toFixed(2));
  return {
    period,
    bucketCount:      bucketList.length,
    closedTrades:     closed.length,
    openPositions:    open.length,
    netPnLAllPeriods: totalNet,
    buckets:          bucketList,
  };
}

module.exports = {
  sendEmail, sendResendEmail, buildEmailHTML, getBenchmarkComparison,
  buildMonthlyReport, sendMorningBriefing, premarketAssessment,
  updateAfterHoursContext, initReporting, setReportingContext,
  buildJournalBreakdown, checkFillsAgainstOutcomes, buildRecordCheckSection, buildRedisUsageLine, sleeveDays, gateShadowCSV, buildGateShadowSection, buildTrendShadowSection,
};
