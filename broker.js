// broker.js — ARGO V3.2
// All Alpaca API communication: HTTP, circuit breaker, retry.
'use strict';

// Local cache (mirrors market.js getCached/setCache — avoids circular dependency)
const _localCache = new Map();
function getCached(key, ttl=60000) { const e=_localCache.get(key); return (e&&Date.now()-e.ts<ttl)?e.data:null; }
function setCache(key, data) { _localCache.set(key,{data,ts:Date.now()}); return data; }

function getETTime() {
  return new Date(new Date().toLocaleString('en-US', {timeZone:'America/New_York'}));
}
function isMarketHours() {
  // 12/27: by the exchange calendar (tradingTime.js): closed on a holiday, and from 1:00 pm on an early close. It was weekday + clock.
  return require('./tradingTime').isOpenNow();
}
// 12/27: 9:30:00.000 ET of the current ET day, as a UTC instant. getIntradayBars built this from getETTime(), which has no
// milliseconds, so the start it sent was 9:30:00 PLUS the current fraction of a second, and Alpaca left out the bar stamped
// exactly 9:30:00: "today's bars" began at 9:31. The gap line's open was the 9:31 open (12/23: SPY 727.04 where the first
// print was 728.29; QQQ 666.53 against the momentum sleeve's 668.00), and the session VWAP, the opening range and the move
// from the open were all computed without the first and heaviest minute. The offset is rounded to the whole minute here.
function sessionOpenMs(nowMs = Date.now()) {
  const et  = new Date(new Date(nowMs).toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const off = Math.round((et.getTime() - nowMs) / 60000) * 60000;   // ET wall clock minus UTC, a whole number of minutes
  const o   = new Date(et); o.setHours(9, 30, 0, 0);
  return o.getTime() - off;
}
// 12/27: the SPY price a scan works from when the quote fails: the last 1-minute close, else the last live price, else null.
// Never a made-up number.
function spyPriceOr(quote, intraday, last) {
  if (quote > 0) return quote;
  const b = Array.isArray(intraday) && intraday.length ? intraday[intraday.length - 1] : null;
  if (b && b.c > 0) return b.c;
  return last > 0 ? last : null;
}
// 6/30 (Harrison): true while a dry-run test is active. Lazy require avoids a load-order/circular
// dependency — resolved at call time, when state is initialized. Lets the after-hours bars guards
// stand down during a deliberate dry run (which SHOULD fetch real data) while still silencing the
// automated overnight scans.
// 7/31: daily bars silently ran a week-plus stale because Alpaca's `limit` truncated the
// NEWEST end of the range (see getStockBars). Nothing noticed for days, and dailyRSI / MACD /
// 50MA / the regime call all quietly used the old series. This makes a recurrence loud.
// Lazy require mirrors _dryRunActive below — resolved at call time, avoiding a load-order
// / circular dependency on state.
function _warnIfStaleBars(ticker, bars) {
  try {
    if (!Array.isArray(bars) || !bars.length) return;
    const _t = bars[bars.length - 1].t || bars[bars.length - 1].timestamp;
    if (!_t) return;
    const _ageDays = (Date.now() - new Date(_t).getTime()) / 86400000;
    // 12/28 (L68): counted in sessions, not calendar days (the last session before a four-day gap is not stale)
    const _TT = require('./tradingTime'), _behind = _TT.dailyBarBehind(String(_t).split('T')[0]);
    if (_behind >= _TT.STALE_SESSIONS) {
      require('./state').logEvent("warn",
        `[BARS] ${ticker} newest daily bar is ${String(_t).split('T')[0]} — ${_behind} sessions behind (${_ageDays.toFixed(0)} days old). ` +
        `dailyRSI, daily MACD, the 50MA and the regime call are ALL computed off this series.`);
    }
  } catch (_) {}
}

// ── 12/22: A DAILY SERIES FETCHED AT THE OPEN ENDS AT THE PRIOR SESSION ─────────────────────
// isMarketHours() turns true at 9:30:00, so the first getStockBars of a session runs seconds after the open, before
// Alpaca has today's daily bar. That series (ending at the prior session) was then cached for 60 minutes, and every reader
// that takes "today" as the last bar and "yesterday" as the one before it was a day off until about 10:30:
//   12/18  the macro-reversal rule read 12/17's +3.3% as today's move and closed a fresh fade put eight times in nine
//          minutes (9:46-9:56), each one re-bought seconds later;
//   12/21  "[GAP-REVERSAL] Yesterday SPY moved +3.3%" (that was 12/17 against 12/16) and "SPY strong pre-market +1.8%"
//          on a +0.73% gap, 9:30-10:17.
// Three parts: (1) such a series is trusted for BARS_NO_TODAY_TTL only, then fetched again; (2) readers that need today's
// bar can ask (barsEndToday) or have it added from the live price (withToday); (3) the prior close is taken by the bars'
// dates, not by position (closeBefore).
const BARS_NO_TODAY_TTL = 2 * 60 * 1000;
const _etDayStr = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const _barT = (b) => (b ? b.t || b.timestamp : null);
// true when the newest bar of a daily series is today's session (ET). Alpaca stamps a daily bar at midnight ET of its session.
function barsEndToday(bars, nowMs = Date.now()) {
  if (!Array.isArray(bars) || !bars.length) return false;
  const t = _barT(bars[bars.length - 1]), ms = t ? new Date(t).getTime() : NaN;
  return Number.isFinite(ms) && _etDayStr(ms) === _etDayStr(nowMs);
}
// The close of the last COMPLETED session (k = 1) or of the one before it (k = 2), whether or not today's bar is in the series yet.
function closeBefore(bars, k = 1, nowMs = Date.now()) {
  if (!Array.isArray(bars)) return null;
  const b = bars[bars.length - k - (barsEndToday(bars, nowMs) ? 1 : 0)];
  return b && b.c > 0 ? b.c : null;
}
// During the session, a daily series that does not have today's bar yet gets one from what is already known: today's
// 1-minute bars when there are any, otherwise the live price when it is within 10% of the last close (a failed quote
// falls back to a made-up number in places). Without either the series is returned as it is, and barsEndToday stays
// false. Never changes the series it was given.
function withToday(bars, price, intraday, nowMs = Date.now()) {
  if (!Array.isArray(bars) || !bars.length || barsEndToday(bars, nowMs) || !isMarketHours()) return bars;
  const last = bars[bars.length - 1].c, m = Array.isArray(intraday) ? intraday.filter(x => x && x.c > 0) : [];
  let bar = null;
  if (m.length) bar = { o: m[0].o > 0 ? m[0].o : m[0].c, h: Math.max(...m.map(x => x.h > 0 ? x.h : x.c)), l: Math.min(...m.map(x => x.l > 0 ? x.l : x.c)), c: m[m.length - 1].c, v: m.reduce((a, x) => a + (+x.v || 0), 0) };
  else if (price > 0 && last > 0 && Math.abs(price / last - 1) <= 0.10) bar = { o: price, h: price, l: price, c: price, v: 0 };
  if (!bar) return bars;
  return bars.concat([Object.assign({ t: `${_etDayStr(nowMs)}T05:00:00Z`, forming: true }, bar)]);
}

function _dryRunActive() {
  try { return require('./state').state._dryRunMode === true; } catch (_) { return false; }
}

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
const {
  ALPACA_KEY, ALPACA_SECRET, ALPACA_BASE, ALPACA_DATA,
  ALPACA_OPTIONS, ALPACA_OPT_SNAP, ALPACA_NEWS,
  BARS_CACHE_TTL, MS_PER_DAY
} = require('./constants');

// ─── Auth header builder ─────────────────────────────────────────
const alpacaHeaders = () => ({
  'APCA-API-KEY-ID':     ALPACA_KEY,
  'APCA-API-SECRET-KEY': ALPACA_SECRET,
  'Content-Type':        'application/json',
});

// ─── API call tracking ───────────────────────────────────────────
let apiWindowStart     = Date.now();
let apiCallsThisMinute = 0;

// ─── Circuit breaker ─────────────────────────────────────────────
let _alpacaConsecFails       = 0;
let _alpacaCircuitOpen       = false;
const ALPACA_CONN_DROP = Symbol("alpaca-conn-drop");   // 6/30: distinct return from alpacaGet on a NETWORK/socket failure (vs null for empty/bad data). Callers use it to skip retrying other feeds on a dead connection — no shared mutable state, safe under concurrent calls.
const ALPACA_CIRCUIT_THRESHOLD = 5;

function getCircuitState() {
  return { open: _alpacaCircuitOpen, consecFails: _alpacaConsecFails };
}

// ─── Logger/alert injection (avoids circular dep) ────────────────
let _log       = (type, msg) => console.log(`[broker][${type}] ${msg}`);
let _alertFn   = null;
function setBrokerLogger(logFn, alertFn) { _log = logFn; if (alertFn) _alertFn = alertFn; }

function trackAPICall() {
  const now = Date.now();
  if (now - apiWindowStart > 60000) {
    apiCallsThisMinute = 0;
    apiWindowStart     = now;
  }
  apiCallsThisMinute++;
  return true;
}

// Timeout wrapper - kills hung API calls after 5 seconds

function withTimeout(promise, ms = 5000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("API timeout")), ms))
  ]);
}

// - SE-W1: Alpaca circuit breaker -
// Consecutive Alpaca failures pause trading to prevent state corruption
// Resets on first successful call

async function alpacaGet(endpoint, base = ALPACA_BASE) {
  let text;
  try {
    trackAPICall();
    const res = await withTimeout(fetch(`${base}${endpoint}`, { headers: alpacaHeaders() }));
    text = await res.text();
    if (text.startsWith("<")) {
      _alpacaConsecFails++;
      if (res.status === 429) { _log("warn", `Rate limit hit: ${endpoint} - slowing down`); await new Promise(r => setTimeout(r, 2000)); }
      else if (res.status === 401 || res.status === 403) { _log("error", `Auth error ${res.status} on ${endpoint} - check API keys`); }
      else { _log("warn", `API returned HTML on ${endpoint} (status ${res.status}) - skipping`); }
      if (_alpacaConsecFails >= ALPACA_CIRCUIT_THRESHOLD && !_alpacaCircuitOpen) {
        _alpacaCircuitOpen = true;
        _log("warn", `[CIRCUIT] Alpaca API degraded (${_alpacaConsecFails} consecutive failures) - new entries paused`);
        if (_alertFn) _alertFn("APEX ALERT - Alpaca API degraded",
          `<p>${_alpacaConsecFails} consecutive Alpaca failures. New entries paused. Check Railway logs.</p>`).catch(()=>{});
      }
      return null;   // completed response, just an error status — callers cascade normally
    }
  } catch(e) {
    // Network/socket failure (Premature close, ECONNRESET, timeout). Return a distinct sentinel so the
    // caller can tell a DEAD CONNECTION from empty data and skip retrying other feeds on the same socket.
    _alpacaConsecFails++;
    if (_alpacaConsecFails >= ALPACA_CIRCUIT_THRESHOLD && !_alpacaCircuitOpen) {
      _alpacaCircuitOpen = true;
      _log("warn", `[CIRCUIT] Alpaca API circuit open after network failures`);
    }
    _log("error", `alpacaGet(${endpoint}): ${e.message}`);
    return ALPACA_CONN_DROP;
  }
  // Got a real HTTP response body. Parse OUTSIDE the try so a JSON error is NOT misread as a connection
  // drop — a bad body is a data problem, not a socket problem, and callers should cascade normally.
  try {
    const parsed = JSON.parse(text);
    if (_alpacaConsecFails > 0) {
      _log("scan", `[CIRCUIT] Alpaca API recovered after ${_alpacaConsecFails} failures`);
      _alpacaConsecFails = 0;
      _alpacaCircuitOpen = false;
    }
    return parsed;
  } catch(pe) {
    _log("warn", `alpacaGet(${endpoint}): bad JSON body - ${pe.message}`);
    return null;   // completed response, unparseable — cascade like an empty result, do NOT treat as conn drop
  }
}

async function alpacaPost(endpoint, body, method = "POST") {
  try {
    const opts = { method, headers: alpacaHeaders() };
    if (body && Object.keys(body).length > 0) opts.body = JSON.stringify(body);
    const res = await withTimeout(fetch(`${ALPACA_BASE}${endpoint}`, opts), 8000);
    const text = await res.text();
    if (!text || text.trim() === "") return { ok: true }; // DELETE returns empty
    // Alpaca cancel endpoint returns plain text "Not Found" when order already gone
    if (res.status === 404 || text.trim() === "Not Found") return { status: "not_found" };
    try { return JSON.parse(text); }
    catch(e) { return { status: res.status, raw: text }; } // non-JSON fallback
  } catch(e) { _log("error", `alpacaPost(${endpoint}): ${e.message}`); return null; }
}

async function alpacaDelete(endpoint) {
  return alpacaPost(endpoint, {}, "DELETE");
}

// Get latest stock quote

async function getStockQuote(ticker) {
  const data = await alpacaGet(`/stocks/${ticker}/quotes/latest`, ALPACA_DATA);
  if (data && data !== ALPACA_CONN_DROP && data.quote) {
    // Stale data check - reject quotes older than 5 minutes during market hours
    const quoteTime = data.quote.t ? new Date(data.quote.t).getTime() : Date.now();
    const ageMs     = Date.now() - quoteTime;
    const STALE_MS  = 5 * 60 * 1000; // 5 minutes
    if (ageMs > STALE_MS && isMarketHours()) {
      _log("warn", `${ticker} quote is ${(ageMs/60000).toFixed(1)}min old - stale data, skipping`);
      return null; // return null so calling code skips this stock
    }
    // 7/1 fix: price off the bid/ask MIDPOINT, not the raw ask. The raw ask (q.ap) can sit off-NBBO on a
    // thin/one-sided quote and was skewing the mark. Two-sided → midpoint; one-sided → whichever we have.
    const bid = parseFloat(data.quote.bp || 0);
    const ask = parseFloat(data.quote.ap || 0);
    const mid = (bid > 0 && ask > 0) ? (bid + ask) / 2 : (ask > 0 ? ask : bid);
    if (mid > 0) return parseFloat(mid.toFixed(2));
  }
  // Fallback to snapshot's last executed trade (the actual print — reliable single value)
  const snap = await alpacaGet(`/stocks/${ticker}/snapshot`, ALPACA_DATA);
  if (snap && snap !== ALPACA_CONN_DROP && snap.latestTrade) return parseFloat(snap.latestTrade.p || 0);
  return null;
}

// Get stock bars for volume and MA calculation

async function getStockBars(ticker, limit = 60) {
  // Daily bars only update once per day - cache for 60 minutes
  const cacheKey = 'bars:' + ticker + ':' + limit;
  const cached = getCached(cacheKey, BARS_CACHE_TTL);
  // 12/22: during the session a cached series without today's bar is trusted for two minutes, not sixty (see barsEndToday)
  if (cached && !(isMarketHours() && !barsEndToday(cached) && !getCached(cacheKey, BARS_NO_TODAY_TTL))) return cached;
  // 6/30 (Harrison): don't fetch bars after hours. Daily bars don't change overnight, nothing that runs
  // after the close needs fresh bars, and Alpaca drops these connections at night (Premature close spam
  // + circuit trips). Serve cache if present (above), otherwise return empty without calling Alpaca.
  // EXCEPTION: a dry run is a deliberate human test — allow it to fetch real bars even after hours.
  if (!isMarketHours() && !_dryRunActive()) return cached || [];
  try {
    // Always use date range - more reliable than limit param across all Alpaca tiers
    const end   = new Date().toISOString().split("T")[0];
    const start = new Date(Date.now() - Math.ceil(limit * 1.6) * MS_PER_DAY).toISOString().split("T")[0];
    // ── 7/31: DO NOT PASS `limit` TO ALPACA. ──────────────────────────────────────────
    // Alpaca returns daily bars ASCENDING FROM `start` and caps the response at `limit`, so
    // passing limit=N over an (N*1.6)-day window truncates the NEWEST bars, not the oldest.
    // Observed 7/31: limit=60 over a 96-day window returned a series ending 2026-07-22 —
    // seven trading days stale — and limit=200 runs about thirty days behind. It looked
    // FROZEN across sessions because the window slides a day at a time, so the truncation
    // point barely moves. dailyRSI, the daily MACD, the 50MA and the regime call all fed on it.
    // Request the whole window in one page, then take the newest `limit` bars here.
    const _PAGE = 10000;   // Alpaca's max page size for bars; even a 320-day window is ~230
    const _tail = (arr) => (Array.isArray(arr) ? arr.slice(-limit) : []);
    // Try SIP feed first (Pro tier), fall back to IEX (free tier)
    const feeds = ["sip", "iex"];
    for (const feed of feeds) {
      const url  = `/stocks/${ticker}/bars?timeframe=1Day&start=${start}&end=${end}&limit=${_PAGE}&feed=${feed}`;
      const data = await alpacaGet(url, ALPACA_DATA);
      if (data === ALPACA_CONN_DROP) return cached || [];   // 6/30: connection died — next feed hits the same dead socket, don't cascade (12/22: the series held, if any, is better than none)
      if (data && data.bars && data.bars.length > 1) {
        const _bars = _tail(data.bars);
        _warnIfStaleBars(ticker, _bars);
        // Daily bars don't change intraday - cache for 60 minutes
        return setCache('bars:' + ticker + ':' + limit, _bars);
      }
    }
    // Last resort - no feed param
    const last = await alpacaGet(`/stocks/${ticker}/bars?timeframe=1Day&start=${start}&end=${end}&limit=${_PAGE}`, ALPACA_DATA);
    if (last === ALPACA_CONN_DROP) return cached || [];
    if (last && last.bars && last.bars.length) { const _lb = _tail(last.bars); _warnIfStaleBars(ticker, _lb); return _lb; }
    return cached || [];
  } catch(e) { return cached || []; }

}

// Get intraday bars - 1-minute candles for today's session
// Used for real-time RSI, MACD, VWAP, momentum signals
// 1-minute gives maximum real-time accuracy - updated every scan cycle

async function getIntradayBars(ticker, minutes = 390) {
  // OPT1: Cache intraday bars for 30s — updates every minute, 30s loses nothing
  // OPT8: For sub-390 requests, try to slice from the cached 390-min bars first
  const _intradayCacheKey = `intraday:${ticker}:${minutes}`;
  const _intradayCached   = getCached(_intradayCacheKey, 30 * 1000);
  if (_intradayCached) return _intradayCached;
  if (minutes < 390) {
    const _fullCached = getCached(`intraday:${ticker}:390`, 30 * 1000);
    if (_fullCached && _fullCached.length >= minutes) {
      const _sliced = _fullCached.slice(-minutes);
      setCache(_intradayCacheKey, _sliced);
      return _sliced; // OPT8: serve sub-window from full cached bars
    }
  }
  // 6/30 (Harrison): no intraday fetch after hours — there's no live session, the last session's bars
  // are already cached, and Alpaca drops these 1-Min connections at night. Serve cache or return empty.
  // EXCEPTION: allow it during a deliberate dry-run test.
  if (!isMarketHours() && !_dryRunActive()) return [];   // 6/30: cache already served above; nothing to fetch after hours
  try {
    const startISO    = new Date(sessionOpenMs()).toISOString();
    const endISO      = new Date().toISOString();

    const feeds = ["sip", "iex"];
    for (const feed of feeds) {
      const url  = `/stocks/${ticker}/bars?timeframe=1Min&start=${startISO}&end=${endISO}&limit=390&feed=${feed}`;
      const data = await alpacaGet(url, ALPACA_DATA);
      if (data === ALPACA_CONN_DROP) return [];   // 6/30: connection died — don't cascade to the next feed
      if (data && data.bars && data.bars.length >= 5)
        return setCache(_intradayCacheKey, data.bars);
    }
    return [];
  } catch(e) { return []; }
}

// 10/6 (Harrison): one full regular session of 1-min bars for a PAST date (YYYY-MM-DD, ET). Used once per
// ticker per day by dayContext.js to build the prior day's volume profile (point of control / value area).
// Same feed order as getIntradayBars (SIP, then IEX). Returns [] on any failure — measurement only.
async function getDayBars(ticker, dateStr) {
  try {
    const [y, m, d] = String(dateStr).split("-").map(Number);
    if (!y || !m || !d) return [];
    // ET offset for THAT date (handles DST): what hour is 12:00 UTC in New York?
    const nyNoon = parseInt(new Date(Date.UTC(y, m - 1, d, 12)).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }), 10);
    const off = 12 - nyNoon;                                   // 4 in EDT, 5 in EST
    const startISO = new Date(Date.UTC(y, m - 1, d, 9 + off, 30)).toISOString();
    const endISO   = new Date(Date.UTC(y, m - 1, d, 16 + off, 0)).toISOString();
    for (const feed of ["sip", "iex"]) {
      const data = await alpacaGet(`/stocks/${ticker}/bars?timeframe=1Min&start=${startISO}&end=${endISO}&limit=1000&feed=${feed}`, ALPACA_DATA);
      if (data === ALPACA_CONN_DROP) return [];
      if (data && Array.isArray(data.bars) && data.bars.length >= 30) return data.bars;
    }
    return [];
  } catch (e) { return []; }
}

// Get VIX - cached for 60 seconds to avoid redundant API calls
let _vixCache = { value: 15, ts: 0 };


module.exports = {
  alpacaGet, alpacaPost, alpacaDelete,
  getStockQuote, getStockBars, getIntradayBars, getDayBars, barsEndToday, closeBefore, withToday,
  sessionOpenMs, spyPriceOr, isMarketHours,
  getCircuitState, setBrokerLogger,
  alpacaHeaders, withTimeout,
  ALPACA_CONN_DROP,   // 7/1 fix: export so non-broker callers (market.js getNewsForTicker, etc.) can
                      // recognize a dead-connection return instead of misreading the truthy Symbol as
                      // "valid response, no data" and escalating (e.g. firing a Marketaux fallback).
};
