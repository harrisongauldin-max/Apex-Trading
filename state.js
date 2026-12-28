// state.js — ARGO V3.2
// State schema, Redis persistence, and logging.
'use strict';

function getETTime() {
  return new Date(new Date().toLocaleString('en-US', {timeZone:'America/New_York'}));
}
const BACKUP_FILE = require('path').join(__dirname, 'state-backup.json');
const fs   = require('fs');
const path = require('path');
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
const REDISIO = require('./redisIO');   // 10/12: compression + metering under every Upstash call
const redisFetch = REDISIO.redisFetch;
const { TELEMETRY_HEADER } = require('./telemetry');
const { OUTCOME_HEADER } = require('./outcomes');
const { REDIS_URL, REDIS_TOKEN, REDIS_KEY, REDIS_SAVE_INTERVAL, STATE_FILE, MONTHLY_BUDGET,
  IS_PAPER_ACCOUNT, APEX_PAPER_EXPERIMENT,
} = require('./constants');

let lastRedisSave = 0;
let stateDirty    = false;
let _lastStateSig = null, _lastStateSigAt = 0;   // 10/12: last uploaded state record (skip identical uploads)
// 10/12: day keys this process has already merged with Redis. After that first merge the in-memory buffer holds the
// whole day, so later checkpoints upload without re-downloading. Cleared when an end-of-day save empties a buffer
// (a thin buffer must merge again, never overwrite the day).
const _mergedThisProc = new Set();
function markDirty() { stateDirty = true; }

function defaultState() {
  return {
    cash:             MONTHLY_BUDGET,
    extraBudget:      0,
    customBudget:     0,
    totalRevenue:     0,
    positions:        [],
    stockPositions:   [],
    closedTrades:     [],
    tradeLog:         [],
    tradeJournal:     [],
    todayTrades:      0,
    consecutiveLosses:0,
    dayTrades:        [],
    monthStart:       new Date().toLocaleDateString(),
    weekStartCash:    MONTHLY_BUDGET,
    dayStartCash:     MONTHLY_BUDGET,
    circuitOpen:      true,
    weeklyCircuitOpen:true,
    monthlyProfit:    0,
    peakCash:         MONTHLY_BUDGET,
    lastScan:         null,
    vix:              15,
    dataQuality:      { realTrades: 0, estimatedTrades: 0, totalTrades: 0 },
    tickerBlacklist:  [],
    exitStats:        {},
    agentAutoExitEnabled: false,
    // PAPER DATA MODE — runtime UI flag. Seeded from APEX_PAPER_EXPERIMENT so behavior is continuous
    // at cutover; once the user toggles, the persisted value overrides this on load (Object.assign
    // order in server boot). Only ACTIVE on a paper account — see paperDataActive().
    paperDataMode:        APEX_PAPER_EXPERIMENT,
    _lastEntryAt:       null,
    _yesterdayGapPct:   null,
    _gapReversalDay:    false,
    _todayMaxGap:       0,
    _todayGapDirection: null,
    _dailyThesisComplete: {},
    _gldMacdCrossoverAt: null,
    _agentRescoreHour:   {},
    _agentRescoreMinute: {},
    _avoidUntil:         null,
    _agentHealth:        { calls: 0, successes: 0, timeouts: 0, parseErrors: 0, lastSuccess: null },
    _macroReversalAt:    null,
    _macroReversalCount: 0,
    _macroReversalSPY:   null,
    _postCrisisLock:     false,
    _postCrisisLockExpiry: null,
    _vixSpikeAt:         null,
    _regimeSubClass:     null,
    _lastLoggedSubClass: null,
    _dayPlan:            null,
    _dayPlanDate:        null,
    _recentLosses:       {},
    _agentHistory:       {},
    portfolioSnapshots: [],
    _pendingOrder:       null,
    _oversoldCount:      {},
    _oversoldDate:       {},
    _rsiHistory:         {},
    _intradayOversoldScans: {},
    // C1 Sunday 6/8 — daily loss lock (C1-A)
    _dailyLossLockActive:     false,
    _dailyLossLockTriggeredAt: null,
    // C1 Sunday 6/8 — per-instrument loss count (C1-B)
    _instrumentLossCount:     {},
    // 7/31: parallel freshness registry — see markFresh() below. Deliberately NOT an
    // updatedAt on each value: four of the five untracked scoring inputs are primitives
    // (_regimeClass string, _breadth/_vixSustained numbers, _creditStress boolean) and
    // wrapping them to carry a timestamp would change their type for every consumer.
    _freshness:               {},
    // C1 Sunday 6/8 — weekly/monthly hard halts (C1-G)
    _weeklyLossLockActive:    false,
    _monthlyLossLockActive:   false,
    _weeklyRealizedPnL:       0,
    _weekStartTimestamp:      null,
  };
}

async function writeLocalBackup(data) {
  try {
    const critical = {
      positions:      data.positions      || [],
      dayTrades:      data.dayTrades      || [],
      cash:           data.cash           || 0,
      dayStartCash:   data.dayStartCash   || 0,
      weekStartCash:  data.weekStartCash  || 0,
      peakCash:       data.peakCash       || 0,
      closedTrades:   (data.closedTrades  || []).slice(-50),
      scoreBrackets:  data.scoreBrackets  || {},
      consecutiveLosses: data.consecutiveLosses || 0,
      _savedAt:       new Date().toISOString(),
      _backup:        true,
    };
    fs.writeFileSync(BACKUP_FILE, JSON.stringify(critical));
  } catch(e) {}
}

async function redisSave(data) {
  await writeLocalBackup(data);
  const slim = {
    ...data,
    tradeJournal: (data.tradeJournal || []).slice(0, 100).map(function(t) {
      return {
        time: t.time, ticker: t.ticker, action: t.action, strike: t.strike,
        expDate: t.expDate, premium: t.premium, contracts: t.contracts,
        cost: t.cost, score: t.score, delta: t.delta, iv: t.iv, vix: t.vix,
        optionType: t.optionType, pnl: t.pnl, pct: t.pct, reason: t.reason,
        washSaleFlag: t.washSaleFlag || false,
        scoreReasons: (t.scoreReasons || []).slice(0, 8),
      };
    }),
    tradeLog: (data.tradeLog || []).slice(0, 1000),
    // 8/05 fix: closedTrades is appended newest-LAST (.push), so slice(0,200) kept the OLDEST 200
    // and silently dropped the most recent trades on every Redis save — and Redis is the load-of-
    // record. slice(-200) keeps the newest 200, matching flushStateIfDirty's own trim convention.
    closedTrades: (data.closedTrades || []).slice(-200),
  };
  delete slim._marketContextCache;
  delete slim._dailyLogBuffer;   // saved separately via saveDailyLogToRedis — keep it out of the state payload
  delete slim._telemetryBuffer;  // saved separately via saveTelemetryToRedis
  delete slim._outcomeBuffer;    // saved separately via saveOutcomesToRedis
  delete slim._telemetryLast;    // transient material-change tracker
  // 8/11: chain snapshots are ~400 entries x up to 60 contract rows ≈ 5MB. The Redis payload
  // warns at 8MB against a 10MB ceiling, so persisting these would push a healthy state blob
  // toward the limit for data that is only needed within the session that produced it (the EOD
  // CSV is built from memory before the reset). Strip it, same as the other in-memory buffers.
  delete slim._chainSnaps;
  delete slim._gexChain;        // 8/24 (panel): transient near-money chains for GEX — recomputed each scan, keep out of the durable blob (same reason as _chainSnaps)
  delete slim._chainSnapLast;   // 8/24 (panel): the chainSnaps 1/min throttle timestamps — transient
  delete slim._nearMiss;      // 8/17: same reason — in-memory ledger, consumed by the EOD CSV
  // 8/24: _entryFwd is deliberately NOT deleted — it is small (one row per signal, ~dozens/day,
  // capped at 2000) and persisting it lets pending forward stamps survive a mid-session restart.

  try { fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2)); } catch(e) {}

  if (!REDIS_URL || !REDIS_TOKEN) return;
  // 11/08: a process held for a deploy hand-off must not overwrite the previous process's state (handoff.js)
  try { if (require('./handoff').isHeld()) return; } catch (_) {}

  try {
    const serialized = JSON.stringify(slim);
    // 10/12: nothing changed since the last upload (markDirty is called liberally) -> don't re-send it. The meter
    // (_redisUsage) changes on every request, so it's left out of the comparison. Forced through every 30 min.
    const _sig = require('crypto').createHash('md5').update(JSON.stringify({ ...slim, _redisUsage: null })).digest('hex');
    if (_sig === _lastStateSig && Date.now() - _lastStateSigAt < 30 * 60000) return;
    const sizeKB = Math.round(serialized.length / 1024);
    if (sizeKB > 8000) {
      console.error(`[REDIS] WARNING: Payload ${sizeKB}KB approaching 10MB limit`);
    }
    const _redisController = new AbortController();
    const _redisTimeout = setTimeout(() => _redisController.abort(), 5000);
    let res;
    try {
      res = await redisFetch(`${REDIS_URL}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${REDIS_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify([["set", REDIS_KEY, serialized]]),
        signal: _redisController.signal,
      });
    } finally { clearTimeout(_redisTimeout); }
    const result = await res.json();
    if (result[0] && result[0].error) {
      console.error("[REDIS] Save error:", result[0].error);
    } else {
      console.log(`[REDIS] Saved OK (${sizeKB}KB raw)`);
      _lastStateSig = _sig; _lastStateSigAt = Date.now();
    }
  } catch(e) { console.error("[REDIS] Save error:", e.message); }
}

async function redisLoad() {
  if (!REDIS_URL || !REDIS_TOKEN) {
    try {
      if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    } catch(e) {}
    return null;
  }
  const MAX_RETRIES  = 3;
  const RETRY_DELAY  = 2000;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const _loadCtrl  = new AbortController();
      const _loadTimer = setTimeout(() => _loadCtrl.abort(), 5000);
      let res;
      try {
        res = await redisFetch(`${REDIS_URL}/pipeline`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${REDIS_TOKEN}`,
            "Content-Type": "application/json"
          },
          body:   JSON.stringify([["get", REDIS_KEY]]),
          signal: _loadCtrl.signal,
        });
      } finally { clearTimeout(_loadTimer); }
      const data = await res.json();
      const raw = data && data[0] && data[0].result;
      if (raw) {
        if (attempt > 1) console.log(`[REDIS] Loaded on attempt ${attempt}`);
        let parsed = JSON.parse(raw);
        if (typeof parsed === 'string') {
          console.log("[REDIS] Detected double-encoded string - parsing again");
          parsed = JSON.parse(parsed);
        }
        if (parsed && typeof parsed === 'object' && typeof parsed.value === 'string' && !parsed.cash) {
          console.log("[REDIS] Detected old wrapped format - unwrapping");
          parsed = JSON.parse(parsed.value);
        }
        return parsed;
      }
      return null;
    } catch(e) {
      console.error(`[REDIS] Load attempt ${attempt}/${MAX_RETRIES} failed: ${e.message}`);
      if (attempt < MAX_RETRIES) {
        console.log(`[REDIS] Retrying in ${RETRY_DELAY/1000}s...`);
        await new Promise(r => setTimeout(r, RETRY_DELAY));
      }
    }
  }
  console.error("[REDIS] CRITICAL: All load attempts failed - starting with saved file or defaults");
  console.error("[REDIS] If live trading, check Upstash connection immediately");
  try {
    if (fs.existsSync(STATE_FILE)) {
      console.log("[REDIS] Using local file fallback");
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    }
  } catch(e) {
    console.log("[REDIS] Load failed:", e.message, "- trying local backup");
    try {
      if (fs.existsSync(BACKUP_FILE)) {
        const backup = JSON.parse(fs.readFileSync(BACKUP_FILE, "utf8"));
        if (backup._backup && backup.positions) {
          console.log(`[REDIS] Loaded local backup (${backup.positions.length} positions)`);
          return backup;
        }
      }
    } catch(be) { console.log("[REDIS] Backup load failed:", be.message); }
    return null;
  }
}

async function saveState() {
  stateDirty = true;
  const now = Date.now();
  if (now - lastRedisSave >= REDIS_SAVE_INTERVAL) {
    try {
      await redisSave(state);
      lastRedisSave = now;
      stateDirty    = false;
    } catch(e) { console.error("saveState error:", e.message); }
  }
}

async function saveStateNow() {
  try {
    await redisSave(state);
    lastRedisSave = Date.now();
    stateDirty    = false;
  } catch(e) { console.error("saveStateNow error:", e.message); }
}

async function flushStateIfDirty() {
  if (stateDirty && Date.now() - lastRedisSave >= REDIS_SAVE_INTERVAL) {
    if (state.closedTrades && state.closedTrades.length > 250)
      state.closedTrades = state.closedTrades.slice(-200);
    if (state._gateAudit && state._gateAudit.length > 150)
      state._gateAudit = state._gateAudit.slice(-100);
    if (state._agentAccuracy && state._agentAccuracy.pending && state._agentAccuracy.pending.length > 100)
      state._agentAccuracy.pending = state._agentAccuracy.pending.slice(-50);
    try {
      await redisSave(state);
      lastRedisSave = Date.now();
      stateDirty    = false;
    } catch(e) { console.error("flushStateIfDirty error:", e.message); }
  }
}

const _logDedup = {};
const LOG_DEDUP_MS = 5 * 60 * 1000;  // collapse byte-identical non-event lines within 5 min
function logEvent(type, message) {
  const now = Date.now();
  // Collapse identical, rapidly-repeating boilerplate. Never touches trade/error/warn,
  // and the per-scan heartbeat survives because it carries live VIX/breadth (never identical).
  if (type !== 'trade' && type !== 'error' && type !== 'warn') {
    const last = _logDedup[message];
    if (last && (now - last) < LOG_DEDUP_MS) { _logDedup[message] = now; return; }
    _logDedup[message] = now;
    if (Object.keys(_logDedup).length > 3000) {
      for (const k in _logDedup) if (now - _logDedup[k] > LOG_DEDUP_MS) delete _logDedup[k];
    }
  }
  const entry = { time: new Date().toISOString(), type, message };
  state.tradeLog.unshift(entry);
  if (state.tradeLog.length > 1000) state.tradeLog = state.tradeLog.slice(0, 1000);
  if (!state._dailyLogBuffer) state._dailyLogBuffer = [];
  // 9/30 (Harrison): DAY-ROLLOVER GUARD. If the ET date changed since the last log, the buffer holds a
  // PRIOR day's entries (EOD cron reset didn't run / a restart reloaded stale state) — which the "Download
  // full day" export then serves under a "today" header (9/29 under 9/30). Clear it on the first log of a
  // new ET day so the buffer is always TODAY-only. (Prior day's log is already durable in Redis from EOD.)
  const _etDay = getETDateStr();
  _rollLogBuffer(_etDay);    // 10/12: clear a prior day's log FIRST ...
  rolloverBuffers(_etDay);   // ... then the data buffers, so the [DAY-ROLLOVER] line lands in TODAY's log (was erased)
  state._dailyLogBuffer.push(entry);
  if (state._dailyLogBuffer.length > 30000)
    state._dailyLogBuffer = state._dailyLogBuffer.slice(-30000);
  console.log(`[${type.toUpperCase()}] ${message}`);
}

function getETDateStr() {
  const etStr = new Date().toLocaleString('en-US', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit' });
  const [m, d, y] = etStr.split('/');
  return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
}

// Tolerant parse for day-log / telemetry / analytics blobs stored in Redis.
// Correct format stores the payload object's JSON directly. A prior bug wrote the
// /set body as {"value":"<json>","ex":N}, which Upstash stored literally — so reads
// found no .entries/.rows. Detect that exact wrapper shape and unwrap the real payload
// so keys written during the buggy window remain readable.
function parseRedisBlob(rawResult) {
  if (!rawResult) return null;
  let p;
  try { p = JSON.parse(rawResult); } catch (_) { return null; }
  if (p && typeof p.value === 'string' && p.ex !== undefined && Object.keys(p).length <= 2) {
    try { const inner = JSON.parse(p.value); if (inner && typeof inner === 'object') return inner; } catch (_) {}
  }
  return p;
}

async function saveDailyLogToRedis(isEOD = false) {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  try {
    const dateStr  = getETDateStr();
    const logKey   = `argo:logs:${dateStr}`;
    const buffer   = state._dailyLogBuffer || [];

    // Merge-on-save: never overwrite a populated Redis day-log with a thinner buffer.
    // The in-memory buffer is wiped on every restart/redeploy and cleared at EOD, so a
    // blind SET (esp. from save-now after the buffer empties) would clobber the real day.
    // Read the existing key, union with the buffer, dedup by time|type|message, write the superset.
    let existing = [], _merged = _mergedThisProc.has(logKey) && !isEOD;
    if (!_merged) try {
      const gr = await redisFetch(`${REDIS_URL}/get/${logKey}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) { const p = parseRedisBlob(gd.result); if (p && Array.isArray(p.entries)) existing = p.entries; }
      _merged = true;
    } catch(_) { /* if the read fails, fall through and write the buffer rather than lose this save */ }
    if (_merged && existing.length) {   // fold anything only Redis had into the live buffer (in place, no await) so later saves needn't re-read
      const _have = new Set((state._dailyLogBuffer || []).map(e => `${e.time}|${e.type}|${e.message}`));
      const _miss = existing.filter(e => !_have.has(`${e.time}|${e.type}|${e.message}`));
      if (_miss.length && Array.isArray(state._dailyLogBuffer)) state._dailyLogBuffer.unshift(..._miss);
    }

    const seen = new Set();
    let merged = [];
    for (const e of existing.concat(buffer)) {
      const k = `${e.time}|${e.type}|${e.message}`;
      if (seen.has(k)) continue;
      seen.add(k); merged.push(e);
    }
    merged.sort((a, b) => new Date(a.time) - new Date(b.time));
    if (merged.length > 30000) merged = merged.slice(-30000);

    const logData  = JSON.stringify({
      date:     dateStr,
      entries:  merged,
      summary: {
        totalEntries: merged.length,
        trades:       merged.filter(e => e.type === "trade").length,
        errors:       merged.filter(e => e.type === "error").length,
        warns:        merged.filter(e => e.type === "warn").length,
        closedToday:  (state.closedTrades || []).filter(t => t.closeTime && new Date(t.closeTime).toISOString().slice(0,10) === dateStr).length,
        cashEOD:      state.cash,
        positionsEOD: state.positions.length,
      }
    });
    const res = await redisFetch(`${REDIS_URL}/pipeline`, {
      method:  "POST",
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
      body:    JSON.stringify([["set", logKey, logData, "EX", 7776000]]),
    });
    if (res.ok) {
      logEvent("scan", `[EOD LOG] Daily log saved to Redis: ${logKey} | ${merged.length} entries (buffer ${buffer.length} + existing ${existing.length})`);
      if (_merged) _mergedThisProc.add(logKey);
      if (isEOD) {
        state._dailyLogBuffer = [];
        _mergedThisProc.delete(logKey);
        markDirty();
      }
    } else {
      console.error("[EOD LOG] Redis save failed:", res.status);
    }
  } catch(e) {
    console.error("[EOD LOG] Daily log save error:", e.message);
  }

  try {
    const dateStr   = getETDateStr();
    const analyticsKey = `argo:analytics:${dateStr}`;
    const trades    = state.closedTrades || [];
    const todayTrades = trades.filter(t => {
      const d = t.closeTime || t.date;
      return d && new Date(d).toISOString().slice(0,10) === dateStr;
    });
    const wins      = trades.filter(t => (t.pnl||0) > 0);
    const losses    = trades.filter(t => (t.pnl||0) <= 0);
    const grossW    = wins.reduce((s,t) => s+(t.pnl||0), 0);
    const grossL    = Math.abs(losses.reduce((s,t) => s+(t.pnl||0), 0));
    const todayWins = todayTrades.filter(t => (t.pnl||0) > 0);

    const brackets  = {};
    trades.forEach(t => {
      const s = t.score || 0;
      const b = s >= 95 ? '95-100' : s >= 90 ? '90-94' : s >= 85 ? '85-89' :
                s >= 80 ? '80-84' : s >= 75 ? '75-79' : s >= 70 ? '70-74' : '<70';
      if (!brackets[b]) brackets[b] = { trades: 0, wins: 0, pnl: 0 };
      brackets[b].trades++;
      if ((t.pnl||0) > 0) brackets[b].wins++;
      brackets[b].pnl += (t.pnl||0);
    });

    const byExit = {};
    trades.forEach(t => {
      const r = t.reason || 'unknown';
      if (!byExit[r]) byExit[r] = { count: 0, wins: 0, pnl: 0 };
      byExit[r].count++;
      if ((t.pnl||0) > 0) byExit[r].wins++;
      byExit[r].pnl += (t.pnl||0);
    });

    const analyticsData = JSON.stringify({
      date:       dateStr,
      savedAt:    new Date().toISOString(),
      isEOD,
      account: {
        cash:           state.cash,
        budget:         state.customBudget || 30000,
        openPositions:  (state.positions || []).length,
        realizedPnL:    state._alpacaTruth ? state._alpacaTruth.realizedPnL  : (state.realizedPnL || 0),
        unrealizedPnL:  state._alpacaTruth ? state._alpacaTruth.unrealizedPnL : 0,
        totalPnL:       state._alpacaTruth ? state._alpacaTruth.totalPnL      : 0,
        currentEquity:  state._alpacaTruth ? state._alpacaTruth.currentEquity : state.cash,
        dayOpenEquity:  state._alpacaTruth ? state._alpacaTruth.dayOpenEquity : state.cash,
        alpacaTruthAt:  state._alpacaTruth ? new Date().toISOString() : null,
        monthlyPnL:     state.monthlyProfit || 0,
        peakCash:       state.peakCash || state.cash,
        drawdownPct:    state.peakCash > 0 ? parseFloat(((state.cash - state.peakCash) / state.peakCash * 100).toFixed(2)) : 0,
      },
      performance: {
        totalTrades:  trades.length,
        wins:         wins.length,
        losses:       losses.length,
        winRate:      trades.length > 0 ? parseFloat((wins.length / trades.length * 100).toFixed(1)) : 0,
        avgWin:       wins.length > 0 ? parseFloat((grossW / wins.length).toFixed(2)) : 0,
        avgLoss:      losses.length > 0 ? parseFloat((-grossL / losses.length).toFixed(2)) : 0,
        profitFactor: grossL > 0 ? parseFloat((grossW / grossL).toFixed(2)) : null,
        totalPnL:     parseFloat((grossW - grossL).toFixed(2)),
        expectancy:   trades.length > 0 ? parseFloat(((grossW - grossL) / trades.length).toFixed(2)) : 0,
      },
      today: {
        trades:   todayTrades.length,
        wins:     todayWins.length,
        winRate:  todayTrades.length > 0 ? parseFloat((todayWins.length / todayTrades.length * 100).toFixed(1)) : 0,
        pnl:      state._alpacaTruth ? state._alpacaTruth.totalPnL
                : parseFloat(todayTrades.reduce((s,t) => s+(t.pnl||0), 0).toFixed(2)),
      },
      scoreBrackets: brackets,
      exitBreakdown: byExit,
      vix:       state.vix || null,
      regime:    state._regimeClass || 'A',
      agentSignal: (state._agentMacro || {}).signal || 'unknown',
      journal:   (state.tradeJournal || []).slice(0, 50).map(t => ({
        time: t.time, ticker: t.ticker, action: t.action,
        optionType: t.optionType, score: t.score,
        pnl: t.pnl, pct: t.pct, reason: t.reason,
        strike: t.strike, expDate: t.expDate,
        tradeType: t.tradeType,
      })),
    });

    const aRes = await redisFetch(`${REDIS_URL}/pipeline`, {
      method:  "POST",
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
      body:    JSON.stringify([["set", analyticsKey, analyticsData, "EX", 15552000]]),
    });
    if (aRes.ok) {
      const _logPnL = state._alpacaTruth ? state._alpacaTruth.totalPnL : (grossW - grossL);
      logEvent("scan", `[ANALYTICS] Snapshot saved: ${analyticsKey} | ${trades.length} trades | WR:${trades.length > 0 ? (wins.length/trades.length*100).toFixed(0) : 0}% | PnL:$${_logPnL.toFixed(0)} (${state._alpacaTruth ? 'Alpaca truth' : 'journal estimate'})`);
    } else {
      console.error("[ANALYTICS] Save failed:", aRes.status);
    }
  } catch(e) {
    console.error("[ANALYTICS] Snapshot error:", e.message);
  }

  await saveTelemetryToRedis(isEOD);
  await saveChainSnapsToRedis(isEOD);   // 8/25: persist chain snaps so a restart doesn't gut the vol surface
  await saveOutcomesToRedis(isEOD);
  // 8/11: chain snapshots are in-memory only (stripped from the Redis payload above) and are
  // consumed by the EOD vol-surface CSV, which is built BEFORE this runs. Without a daily reset
  // they accumulate across sessions and tomorrow's surface CSV would carry today's rows.
  if (isEOD) {
    state._chainSnaps = []; state._volLogged = {}; state._sparseLogged = {};
    state._ivMissingLogged = {};
    // 8/12: the CALL-MOMO ledger is consumed by the EOD section + CSV, which are built BEFORE
    // this runs (and from a snapshot taken in sendEmail's synchronous window). Reset daily or
    // tomorrow's gate report carries today's blocks.
    state._momoBlocks = []; state._momoShadow = []; state._momoLastMin = {};
    state._nearMiss = []; state._nmLastMin = {};
    state._entryFwd = [];
    state._standDownTally = { brk: {}, mrf: {}, trend: {}, itrend: {}, eodm: {} };   // 8/25 reset daily; 8/27 +trend; 8/28 +itrend
    state._vfSkip = [];
    state._gateShadow = [];   // 10/14
    state._holdShadow = [];   // 10/15
    state._vetoBlocks = [];
    markDirty();
  }
}

// Compact score-telemetry persistence — mirrors saveDailyLogToRedis. Rides its cadence
// (hourly checkpoint + EOD), so no new timers. Buffer flushed only at EOD.
// 8/25: chain snapshots were IN-MEMORY ONLY, so an intraday process restart (Railway cycling the
// container, OOM, redeploy) wiped the whole morning and the EOD vol-surface CSV kept only the post-
// restart tail (the "late-day volsurface" bug — telemetry survived only because IT is persisted).
// Fix: persist chainSnaps to Redis (throttled, chunked; they are large) and restore on boot, exactly
// like telemetry. Overwrite is safe because boot-restore makes the in-memory buffer authoritative.
async function saveChainSnapsToRedis(isEOD = false) {
  rolloverBuffers();
  if (!REDIS_URL || !REDIS_TOKEN) return;
  const snaps = state._chainSnaps || [];
  if (snaps.length === 0) return;
  const now = Date.now();
  const _csMin = (() => { try { return +require('./constants').REDIS_CHAINSNAP_SAVE_MIN || 60; } catch (_) { return 60; } })();
  if (!isEOD && state._chainSnapsSaveLast && (now - state._chainSnapsSaveLast) < _csMin * 60000) return;  // 10/12: hourly (was ~3 min) — the biggest blob
  state._chainSnapsSaveLast = now;
  try {
    const dateStr = getETDateStr();
    const base = `argo:chainsnaps:${dateStr}`;
    const CH = 500;                                    // snaps/chunk (~7k rows, under the REST cap)
    const nChunks = Math.ceil(snaps.length / CH);
    const _set = async (key, val) => {
      try {
        const r = await redisFetch(`${REDIS_URL}/pipeline`, {
          method: "POST",
          headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify([["set", key, val, "EX", 604800]]),   // 10/12: 7 days (was 90) — restart recovery only
        });
        return r.ok;
      } catch (_) { return false; }
    };
    for (let i = 0; i < nChunks; i++) await _set(`${base}:${i}`, JSON.stringify(snaps.slice(i * CH, (i + 1) * CH)));
    await _set(base, JSON.stringify({ date: dateStr, chunks: nChunks, count: snaps.length }));
    logEvent("scan", `[CHAINSNAPS] persisted ${snaps.length} snaps in ${nChunks} chunk(s) → ${base}`);
  } catch (e) { console.error("[CHAINSNAPS] save error:", e.message); }
}

// 10/7 (Harrison): DAY-ROLLOVER for the day-scoped data buffers (telemetry rows, option-chain snapshots, outcome
// rows). They were cleared ONLY by the end-of-day save — when that didn't complete on 10/6, the next morning's 9:30
// checkpoint wrote 10/6's rows into the 10/7 Redis keys (10/7 files: 41% of telemetry, 52% of volsurface were 10/6).
// Called from every write AND save path (the 9:30 checkpoint runs before the day's first telemetry row exists).
// Prior-day rows are already durable in Redis from that day's checkpoints. The first call after a deploy only stamps
// the day (never clears), so deploying mid-session can't wipe the current day's buffers.
// 10/12: the log buffer's day guard, shared by logEvent and rolloverBuffers (a save path can trigger the data
// rollover before the day's first log line — the old log must be cleared before the rollover line is written).
function _rollLogBuffer(etDay) {
  if (!state._dailyLogBuffer) state._dailyLogBuffer = [];
  if (state._dailyLogDay && state._dailyLogDay !== etDay && state._dailyLogBuffer.length) state._dailyLogBuffer = [];
  state._dailyLogDay = etDay;
}

function rolloverBuffers(etDay = getETDateStr()) {
  const prev = state._buffersDay;
  if (prev && prev !== etDay) {
    const n = { tel: (state._telemetryBuffer || []).length, snaps: (state._chainSnaps || []).length, out: (state._outcomeBuffer || []).length };
    state._telemetryBuffer = []; state._telemetryLast = {};
    state._chainSnaps = []; state._volLogged = {}; state._sparseLogged = {}; state._ivMissingLogged = {};
    state._outcomeBuffer = [];
    const eod = state._lastEodSave;
    const eodTxt = eod && eod.day === prev ? `${eod.ok ? "completed" : "FAILED"} at ${eod.at} (${eod.ms}ms)` : "NOT RECORDED — the end-of-day save did not finish";
    const msg = `[DAY-ROLLOVER] ${prev} -> ${etDay}: cleared stale buffers (telemetry ${n.tel}, chain snaps ${n.snaps}, outcomes ${n.out}). Previous end-of-day save: ${eodTxt}`;
    state._buffersDay = etDay;
    try { _rollLogBuffer(etDay); state._dailyLogBuffer.push({ time: new Date().toISOString(), type: (eod && eod.day === prev && eod.ok) ? "scan" : "warn", message: msg }); } catch (_) {}   // 10/14 FIX: was `msg` (printed "undefined")
    console.log(msg);
    markDirty();
    return;
  }
  state._buffersDay = etDay;
}

async function saveTelemetryToRedis(isEOD = false) {
  rolloverBuffers();
  if (!REDIS_URL || !REDIS_TOKEN) return;
  const rows = state._telemetryBuffer || [];
  if (rows.length === 0) return;
  try {
    const dateStr = getETDateStr();
    const key     = `argo:telemetry:${dateStr}`;
    // Merge-on-save: union existing Redis rows with the buffer, dedup exact rows.
    // A restart wipes the buffer; without merging, the next checkpoint would overwrite
    // the key with only post-restart rows and lose the morning. existing+buffer preserves
    // chronological order (existing = earlier saves, buffer = since).
    let existing = [], _merged = _mergedThisProc.has(key) && !isEOD;   // 10/12: merge once per process
    if (!_merged) try {
      const gr = await redisFetch(`${REDIS_URL}/get/${key}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) { const p = parseRedisBlob(gd.result); if (p && Array.isArray(p.rows)) existing = p.rows; }
      _merged = true;
    } catch(_) { /* read failure: write the buffer rather than lose this save */ }
    // 8/24 (panel): drop retained rows whose width != the current header. On a schema-change deploy
    // (we add telemetry columns often), same-day pre-deploy rows are narrower; merging them under the
    // new header produced a RAGGED tape. Better to lose the pre-deploy hours of that one day than to
    // emit misaligned rows. Self-heals next day (fresh key, all new-width).
    const _telCols = TELEMETRY_HEADER.split(",").length;
    existing = existing.filter(r => typeof r === "string" && r.split(",").length === _telCols);
    const seen = new Set();
    let merged = [];
    for (const r of existing.concat(rows)) { if (seen.has(r)) continue; seen.add(r); merged.push(r); }
    if (merged.length > 6000) merged = merged.slice(-6000);
    if (existing.length && Array.isArray(state._telemetryBuffer)) {   // 10/12: fold Redis-only rows into the live buffer (in place)
      const _have = new Set(state._telemetryBuffer); const _miss = existing.filter(r => !_have.has(r));
      if (_miss.length) state._telemetryBuffer.unshift(..._miss);
    }
    const payload = JSON.stringify({ date: dateStr, header: TELEMETRY_HEADER, rows: merged });
    const res = await redisFetch(`${REDIS_URL}/pipeline`, {
      method:  "POST",
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
      body:    JSON.stringify([["set", key, payload, "EX", 7776000]]),
    });
    if (res.ok) {
      logEvent("scan", `[TELEMETRY] Saved ${merged.length} rows → ${key} (buffer ${rows.length} + existing ${existing.length})`);
      if (_merged) _mergedThisProc.add(key);
      if (isEOD) { state._telemetryBuffer = []; state._telemetryLast = {}; _mergedThisProc.delete(key); markDirty(); }
    } else {
      console.error("[TELEMETRY] Redis save failed:", res.status);
    }
  } catch(e) {
    console.error("[TELEMETRY] save error:", e.message);
  }
}

// Outcome-joined table persistence — mirrors saveTelemetryToRedis exactly (merge-on-save,
// dedup, EOD-flush), keyed argo:outcomes:<date>. Rides the same cadence, so no new timers.
async function saveOutcomesToRedis(isEOD = false) {
  rolloverBuffers();
  if (!REDIS_URL || !REDIS_TOKEN) return;
  const rows = state._outcomeBuffer || [];
  if (rows.length === 0) return;
  try {
    const dateStr = getETDateStr();
    const key     = `argo:outcomes:${dateStr}`;
    let existing = [], _merged = _mergedThisProc.has(key) && !isEOD;   // 10/12: merge once per process
    if (!_merged) try {
      const gr = await redisFetch(`${REDIS_URL}/get/${key}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) { const p = parseRedisBlob(gd.result); if (p && Array.isArray(p.rows)) existing = p.rows; }
      _merged = true;
    } catch(_) { /* read failure: write the buffer rather than lose this save */ }
    const _ocCols = OUTCOME_HEADER.split(",").length;   // 8/24 (panel): same ragged-merge guard as telemetry — drop old-schema-width rows
    existing = existing.filter(r => typeof r === "string" && r.split(",").length === _ocCols);
    const seen = new Set();
    let merged = [];
    for (const r of existing.concat(rows)) { if (seen.has(r)) continue; seen.add(r); merged.push(r); }
    if (merged.length > 4000) merged = merged.slice(-4000);
    if (existing.length && Array.isArray(state._outcomeBuffer)) {   // 10/12: fold Redis-only rows into the live buffer (in place)
      const _have = new Set(state._outcomeBuffer); const _miss = existing.filter(r => !_have.has(r));
      if (_miss.length) state._outcomeBuffer.unshift(..._miss);
    }
    const payload = JSON.stringify({ date: dateStr, header: OUTCOME_HEADER, rows: merged });
    const res = await redisFetch(`${REDIS_URL}/pipeline`, {
      method:  "POST",
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
      body:    JSON.stringify([["set", key, payload, "EX", 7776000]]),
    });
    if (res.ok) {
      logEvent("scan", `[OUTCOMES] Saved ${merged.length} trade rows → ${key} (buffer ${rows.length} + existing ${existing.length})`);
      if (_merged) _mergedThisProc.add(key);
      if (isEOD) { state._outcomeBuffer = []; _mergedThisProc.delete(key); markDirty(); }
    } else {
      console.error("[OUTCOMES] Redis save failed:", res.status);
    }
  } catch(e) {
    console.error("[OUTCOMES] save error:", e.message);
  }
}

// Concatenate the last `days` sessions of outcome rows from Redis (+ today's live buffer) for the
// efficacy report. Lists argo:outcomes:* keys, takes the most recent N, dedups exact rows, keeps
// chronological order. Falls back to the in-memory buffer if Redis is unavailable.
async function fetchRecentOutcomeRows(days = 20) {
  const out = { header: OUTCOME_HEADER, rows: [], days: 0 };
  const seen = new Set();
  const addBuffer = () => { for (const r of (state._outcomeBuffer || [])) { if (!seen.has(r)) { seen.add(r); out.rows.push(r); } } };
  if (!REDIS_URL || !REDIS_TOKEN) { addBuffer(); out.days = out.rows.length ? 1 : 0; return out; }
  try {
    const kr = await redisFetch(`${REDIS_URL}/keys/argo:outcomes:*`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
    const kd = await kr.json();
    const keys = (kd.result || []).sort().reverse().slice(0, Math.max(1, days));   // newest N keys
    for (const key of keys.slice().reverse()) {                                    // fetch oldest-first so rows stay chronological
      try {
        const gr = await redisFetch(`${REDIS_URL}/get/${key}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
        const gd = await gr.json();
        if (!gd || !gd.result) continue;
        const p = parseRedisBlob(gd.result);
        if (p && Array.isArray(p.rows)) { for (const r of p.rows) { if (!seen.has(r)) { seen.add(r); out.rows.push(r); } } out.days++; }
      } catch(_) { /* skip a bad day, keep the rest */ }
    }
    addBuffer();   // today's not-yet-flushed closes
  } catch(e) { addBuffer(); }
  return out;
}


const state = defaultState();
try { const _C = require('./constants'); REDISIO.attach(state, { compress: _C.REDIS_COMPRESS !== false, fetch }); } catch (_) { REDISIO.attach(state, { fetch }); }

async function loadJournalDay(dateStr) {
  if (!REDIS_URL || !REDIS_TOKEN) return [];
  try {
    const res = await redisFetch(`${REDIS_URL}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['get', `argo:journal:${dateStr}`]]),
    });
    const data = await res.json();
    const raw = data[0]?.result;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed.value === 'string') {
        const inner = JSON.parse(parsed.value);
        return Array.isArray(inner) ? inner : [];
      }
      return [];
    } catch(e) { return []; }
  } catch(e) { return []; }
}

async function saveJournalDay(dateStr, entries) {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  try {
    const serialized = JSON.stringify(entries);
    const TTL = 90 * 24 * 3600;
    const res = await redisFetch(`${REDIS_URL}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['set', `argo:journal:${dateStr}`, serialized, 'EX', TTL]]),
    });
    const data = await res.json();
    if (data[0]?.error) console.error('[JOURNAL] Save error:', data[0].error);
  } catch(e) { console.error('[JOURNAL] Save failed:', e.message); }
}

async function writeJournalEntry(entry) {
  const dateStr = entry.openDate
    ? entry.openDate.split('T')[0]
    : new Date().toISOString().split('T')[0];
  const entries = await loadJournalDay(dateStr);
  const idx = entries.findIndex(e => e.id === entry.id);
  if (idx >= 0) {
    entries[idx] = { ...entries[idx], ...entry };
  } else {
    entries.unshift(entry);
  }
  await saveJournalDay(dateStr, entries);
}

async function updateJournalExit(contractSymbol, exitFields, descriptor) {
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
  const d = descriptor || {};
  const hasDesc = d.ticker || d.strike != null;
  const matchesDesc = (e) =>
    e.status === 'OPEN' &&
    (!d.ticker     || e.ticker === d.ticker) &&
    (!d.optionType || e.optionType === d.optionType) &&
    (d.strike == null || Number(e.strike) === Number(d.strike)) &&
    (!d.expDate    || e.expDate === d.expDate);
  for (const dateStr of [today, yesterday]) {
    const entries = await loadJournalDay(dateStr);
    // 1) exact contract-symbol match (the normal path)
    let idx = contractSymbol
      ? entries.findIndex(e => e.contractSymbol === contractSymbol && e.status === 'OPEN')
      : -1;
    // 2) structural fallback when the symbol is missing/null/mismatched (prevents orphaned OPEN + duplicate)
    if (idx < 0 && hasDesc) idx = entries.findIndex(matchesDesc);
    if (idx >= 0) {
      entries[idx] = { ...entries[idx], ...exitFields, status: 'CLOSED' };
      await saveJournalDay(dateStr, entries);
      return true;
    }
  }
  return false;
}

// Backstop: close any journal entry still marked OPEN whose contract is not in the live
// Alpaca position set. Enforces the invariant "no live position ⇒ no OPEN journal row".
// liveSymbolSet must come from a SUCCESSFUL Alpaca positions fetch (empty = genuinely flat).
async function closeOrphanJournalOpens(liveSymbolSet) {
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
  let closed = 0;
  for (const dateStr of [today, yesterday]) {
    const entries = await loadJournalDay(dateStr);
    let changed = false;
    for (const e of entries) {
      // Only sweep entries that carry a real contractSymbol and are absent from Alpaca.
      // (Entries without a stored symbol are left alone — the structural fallback above
      //  is what keeps them from orphaning in the first place.)
      if (e.status === 'OPEN' && e.contractSymbol && !liveSymbolSet.has(e.contractSymbol)) {
        e.status      = 'CLOSED';
        e.exitReason  = e.exitReason || 'reconcile-orphan-closed';
        e.closeDate   = new Date().toISOString();
        e.closeDateET = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
        e._orphanClosed = true;
        if (e.pnl_alpaca == null && e.pnl_apex == null && e.pnl == null) e.pnl = 0;
        closed++; changed = true;
      }
    }
    if (changed) await saveJournalDay(dateStr, entries);
  }
  return closed;
}

async function getJournalRange(fromDate, toDate) {
  const results = [];
  const start = new Date(fromDate), end = new Date(toDate);
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const entries = await loadJournalDay(dateStr);
    results.push(...entries);
  }
  return results.sort((a, b) => new Date(b.openDate) - new Date(a.openDate));
}

// PAPER DATA MODE gate — the single runtime check for the data-gathering posture.
// HARD INTERLOCK: returns true ONLY on a paper account (IS_PAPER_ACCOUNT), regardless of the
// toggle. So even if state.paperDataMode were somehow true on a live account, every read site
// (loss-lock lifts, entry-floor loosening) still no-ops. Defense in depth with the endpoint's 403.
function paperDataActive(st = state) {
  return IS_PAPER_ACCOUNT === true && !!(st && st.paperDataMode === true);
}

// Boot-restore: repopulate today's in-memory buffers from Redis so a redeploy/restart
// doesn't leave "Download full day" / telemetry empty (and so merge-on-save has the
// morning to merge against). Only fills a buffer that's currently empty.
async function restoreBuffersFromRedis() {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  const dateStr = getETDateStr();
  try {
    if (!state._dailyLogBuffer || state._dailyLogBuffer.length === 0) {
      const gr = await redisFetch(`${REDIS_URL}/get/argo:logs:${dateStr}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) {
        const p = parseRedisBlob(gd.result);
        if (p && Array.isArray(p.entries) && p.entries.length) {
          state._dailyLogBuffer = p.entries.slice(-30000);
          console.log(`[BOOT] Restored ${state._dailyLogBuffer.length} daily-log entries from Redis (${dateStr})`);
        }
      }
    }
  } catch(e) { console.error("[BOOT] daily-log restore failed:", e.message); }
  try {
    if (!state._telemetryBuffer || state._telemetryBuffer.length === 0) {
      const gr = await redisFetch(`${REDIS_URL}/get/argo:telemetry:${dateStr}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) {
        const p = parseRedisBlob(gd.result);
        if (p && Array.isArray(p.rows) && p.rows.length) {
          state._telemetryBuffer = p.rows.slice(-6000);
          console.log(`[BOOT] Restored ${state._telemetryBuffer.length} telemetry rows from Redis (${dateStr})`);
        }
      }
    }
  } catch(e) { console.error("[BOOT] telemetry restore failed:", e.message); }
  try {
    // 8/25: restore chain snapshots (in-memory only otherwise) so a restart keeps the whole session's
    // surface, not just the post-restart tail.
    if (!state._chainSnaps || state._chainSnaps.length === 0) {
      const base = `argo:chainsnaps:${dateStr}`;
      const mr = await redisFetch(`${REDIS_URL}/get/${base}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const md = await mr.json();
      const man = (md && md.result) ? parseRedisBlob(md.result) : null;
      if (man && man.chunks > 0) {
        const restored = [];
        for (let i = 0; i < man.chunks; i++) {
          const cr = await redisFetch(`${REDIS_URL}/get/${base}:${i}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
          const cd = await cr.json();
          const chunk = (cd && cd.result) ? parseRedisBlob(cd.result) : null;
          if (Array.isArray(chunk)) restored.push(...chunk);
        }
        if (restored.length) { state._chainSnaps = restored; console.log(`[BOOT] Restored ${restored.length} chain snapshots from Redis (${dateStr})`); }
      }
    }
  } catch(e) { console.error("[BOOT] chainsnaps restore failed:", e.message); }
  try {
    if (!state._outcomeBuffer || state._outcomeBuffer.length === 0) {
      const gr = await redisFetch(`${REDIS_URL}/get/argo:outcomes:${dateStr}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const gd = await gr.json();
      if (gd && gd.result) {
        const p = parseRedisBlob(gd.result);
        if (p && Array.isArray(p.rows) && p.rows.length) {
          state._outcomeBuffer = p.rows.slice(-4000);
          console.log(`[BOOT] Restored ${state._outcomeBuffer.length} outcome rows from Redis (${dateStr})`);
        }
      }
    }
  } catch(e) { console.error("[BOOT] outcome restore failed:", e.message); }
}

// 6/30 (Harrison): runtime resolver for the data-gather A/B switch. Returns the live state override
// if it has been set via /api/data-gather, otherwise the DATA_GATHER_MODE constant default. Persists
// in state (Redis-backed) so a toggle survives restarts/redeploys. Every read-site calls this instead
// of the raw constant so the switch is flippable without a code change.
function recordStandDown(strat, rawReason) {   // 8/25: tally why breaks/MR-fades did/didn't fire (regime-starved vs gate-starved)
  if (state._observeOnly) return;   // 10/5: 3:15-4:00 ET observe-only scans don't count toward stand-down tallies
  try {
    if (!state._standDownTally) state._standDownTally = { brk: {}, mrf: {}, trend: {}, itrend: {}, eodm: {} };
    const book = strat === "brk" ? state._standDownTally.brk : strat === "trend" ? state._standDownTally.trend : strat === "itrend" ? state._standDownTally.itrend : state._standDownTally.mrf;
    const key = String(rawReason || "other").replace(/[0-9]+(\.[0-9]+)?/g, "N").replace(/\s+/g, " ").trim().slice(0, 60);
    book[key] = (book[key] || 0) + 1;
  } catch (_) {}
}
function mrFadeActive(defaultVal) {   // 8/24: runtime kill switch for the literature MR fade (dashboard toggle overrides the constant)
  return (state._mrFadeOverride === true || state._mrFadeOverride === false)
    ? state._mrFadeOverride
    : !!defaultVal;
}
function dataGatherActive(defaultVal) {
  return (state._dataGatherMode === true || state._dataGatherMode === false)
    ? state._dataGatherMode
    : !!defaultVal;
}

// ── 7/31: FRESHNESS REGISTRY ────────────────────────────────────────────────────────
// The daily-bar truncation bug fed a week-old dailyRSI / MACD / 50MA / regime into scoring
// for nine days and nothing caught it, because most scoring inputs carry no timestamp at all.
// markFresh() is called at each write site; auditFreshness() is called once per scan and
// complains about anything past its expected refresh interval. Cheap, and it converts a
// silent wrong number into a log line.
function markFresh(key) {
  try {
    if (!state._freshness) state._freshness = {};
    state._freshness[key] = Date.now();
  } catch (_) {}
}

// Expected max age in MINUTES per input. scoring:true means scoring.js reads it, so staleness
// moves real numbers rather than just a display. Generous by design — these are fault
// thresholds, not refresh targets.
const FRESHNESS_EXPECT = {
  _agentMacro:    { max: 120,   scoring: true  },   // agent macro signal
  _breadth:       { max: 15,    scoring: true  },   // market breadth, recomputed per scan
  _creditStress:  { max: 120,   scoring: true  },   // HYG/TLT relative strength
  _regimeClass:   { max: 1440,  scoring: true  },   // regime A/B/C, changes rarely
  _vixSustained:  { max: 120,   scoring: true  },   // rolling VIX mean
};

// 12/28 (L66): THE STORED MACRO SIGNAL EXPIRES. state._agentMacro is the old Claude news agent's last output. On 12/28 it was
// still the reading of 7/20: signal "mild bearish", mode "cautious", tradeType "none", vixOutlook "elevated_stable",
// positionSizeMult 0.75, SPY levels 740/751. The scan's own macro context neutralises it for age (8/12), but about thirty
// other lines read the object directly (the index score's vixOutlook and signal, the call fast-stop and thesis checks in
// the exit engine, the VIX call gate, trade records) and none of those looks at its age. Checking age in thirty places is
// thirty chances to miss one, so the object itself is replaced once it is older than maxAgeMin: every field carries the
// value its readers already fall back to when the field is missing. The timestamp is kept, so the age shown on the
// dashboard stays true, and what was replaced is kept in _was. A fresh agent result simply overwrites it.
const AGENT_MACRO_NEUTRAL = Object.freeze({ signal: "neutral", confidence: "low", regime: "neutral", entryBias: "neutral", tradeType: "spread",
  vixOutlook: "unknown", mode: "normal", modifier: 0, exitUrgency: "hold", positionSizeMult: 1.0 });
function expireAgentMacro(maxAgeMin = 240, nowMs = Date.now()) {
  try {
    const m = state._agentMacro;
    if (!m || m._expired || !m.timestamp) return false;
    const t = Date.parse(m.timestamp);
    if (!Number.isFinite(t) || (nowMs - t) / 60000 <= maxAgeMin) return false;
    const was = {}; for (const k of ["signal", "confidence", "regime", "entryBias", "tradeType", "vixOutlook", "mode", "modifier", "exitUrgency", "positionSizeMult"]) if (m[k] !== undefined) was[k] = m[k];
    state._agentMacro = Object.assign({}, AGENT_MACRO_NEUTRAL, { catalysts: [], timestamp: m.timestamp, _expired: true, _expiredAt: new Date(nowMs).toISOString(), _was: was });
    const days = (nowMs - t) / 864e5;
    logEvent("warn", `[MACRO] the stored macro signal is ${days >= 2 ? days.toFixed(0) + " days" : ((nowMs - t) / 36e5).toFixed(1) + " hours"} old (from ${String(m.timestamp).slice(0, 10)}): replaced with neutral values for every reader. It was: ${Object.entries(was).map(([k, v]) => k + " " + v).join(", ")}`);
    markDirty();
    return true;
  } catch (_) { return false; }
}

let _lastFreshnessWarnAt = 0;
function auditFreshness() {
  try {
    const now = Date.now();
    if (now - _lastFreshnessWarnAt < 5 * 60 * 1000) return;   // at most one report per 5 min
    const bad = [];
    let _agentOn = true; try { _agentOn = require('./constants').AGENT_ENABLED !== false; } catch (_) {}
    for (const [k, cfg] of Object.entries(FRESHNESS_EXPECT)) {
      if (k === "_agentMacro" && !_agentOn) continue;   // 10/15: the agent is switched off — its output is expected to be old
      if (state[k] === undefined || state[k] === null) continue;   // never set — not stale
      const ts = (state._freshness || {})[k];
      if (!ts) { bad.push(`${k}=UNSTAMPED`); continue; }
      const ageMin = (now - ts) / 60000;
      if (ageMin > cfg.max) bad.push(`${k}=${ageMin < 1440 ? ageMin.toFixed(0)+'m' : (ageMin/1440).toFixed(1)+'d'} (max ${cfg.max}m)`);
    }
    if (bad.length) {
      _lastFreshnessWarnAt = now;
      logEvent("warn", `[FRESHNESS] SCORING INPUTS STALE — ${bad.join(' · ')}. Scores are being computed from old data.`);
    }
  } catch (_) {}
}

module.exports = { state, markDirty, saveStateNow, flushStateIfDirty, logEvent, dataGatherActive, mrFadeActive, recordStandDown,
                   markFresh, auditFreshness, expireAgentMacro, AGENT_MACRO_NEUTRAL,
                   redisSave, redisLoad, defaultState, saveDailyLogToRedis, saveTelemetryToRedis, saveOutcomesToRedis, fetchRecentOutcomeRows, getETDateStr,
                   restoreBuffersFromRedis, parseRedisBlob, rolloverBuffers,
                   writeJournalEntry, updateJournalExit, loadJournalDay, saveJournalDay, getJournalRange,
                   closeOrphanJournalOpens, paperDataActive };
