// market.js — ARGO V3.2
// Market data: macro news, breadth, VIX, sentiment, economic indicators.
'use strict';
const MARKETAUX_CACHE_MS = 60 * 60 * 1000  // 60 minutes;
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
const { alpacaGet, getStockBars, getStockQuote, withTimeout, getIntradayBars, ALPACA_CONN_DROP } = require('./broker');
const { state, logEvent, markDirty , markFresh } = require('./state');

// Macro calendar — key events that affect options pricing
// Update dates as needed; daysTo is computed live from today
const MACRO_EVENTS_2025 = [
  { date: "2026-04-29", event: "FOMC Meeting", impact: "high" },
  { date: "2026-05-07", event: "FOMC Minutes", impact: "medium" },
  { date: "2026-05-12", event: "CPI Report", impact: "high" },
  { date: "2026-05-15", event: "PPI Report", impact: "medium" },
  { date: "2026-05-30", event: "PCE Inflation", impact: "high" },
  { date: "2026-06-02", event: "Jobs Report (NFP)", impact: "high" },
  { date: "2026-06-17", event: "FOMC Meeting", impact: "high" },
  { date: "2026-06-10", event: "CPI Report", impact: "high" },
];
const { calcRSI, getETTime }                    = require('./signals');
const { getAgentMacroAnalysis }                    = require('./agent');

// Callbacks registered by scanner at boot to avoid circular dependency:
// market.js → scoring.js → market.js (would cause undefined exports)
let _checkMacroShift           = () => {};
let _applyIntradayRegimeOverride = () => {};
let _applyExitUrgency          = () => {};
function registerMacroCallbacks(cbs) {
  if (cbs.checkMacroShift)            _checkMacroShift            = cbs.checkMacroShift;
  if (cbs.applyIntradayRegimeOverride) _applyIntradayRegimeOverride = cbs.applyIntradayRegimeOverride;
  if (cbs.applyExitUrgency)           _applyExitUrgency           = cbs.applyExitUrgency;
}
const { SLOW_CACHE_TTL, BARS_CACHE_TTL, MARKETAUX_KEY, MARKETAUX_ENABLED,
        MS_PER_DAY, ALPACA_NEWS, VIX_HISTORY_URL, OPTION_FEED,
        VIX_ANCHOR_ENABLED = true, VIX_LOWBASE_SUPPRESS = false } = require('./constants');
const VIXCTX = require('./vixContext');   // 10/6: VIX anchoring + term structure

// ─── In-process cache ────────────────────────────────────────────
const _slowCache     = new Map();
let   _barsCache     = new Map();
let   _marketauxCache = { data: [], fetchedAt: 0 };
let _vixCache       = { value: 15, ts: 0 };   // cached VIX value + timestamp
let lastVIXReading  = 0;                       // 0 = uninitialized; used by checkVIXVelocity
let vixFallingPause = false;                   // true when VIX falling - suppresses put entries
let _vixLastWasReal = false;                   // 10/6: did the latest getVIX() value come from a real fetch?
let _velPrevReal    = false;                   // 10/6: realness of the PREVIOUS velocity reading
let _vixLastReading = null;                    // 10/6: last anchored()/legacy reading, for telemetry
let _vixRefInflight = null, _vixRefLastTry = 0;
let marketContext   = null;                    // set externally by scanner before calls

// ─── Constants (moved from monolith during V3.2 modular split) ──────────────
const ALPACA_DATA       = 'https://data.alpaca.markets/v2';
const ALPACA_OPT_SNAP   = 'https://data.alpaca.markets/v1beta1';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

const COMPANY_NAMES = {
  NVDA:'Nvidia', AAPL:'Apple', MSFT:'Microsoft', AMZN:'Amazon', META:'Meta',
  GOOGL:'Alphabet Google', AMD:'AMD Advanced Micro', AVGO:'Broadcom', ARM:'ARM Holdings',
  MU:'Micron', SMCI:'Super Micro', CRM:'Salesforce', NOW:'ServiceNow', SNOW:'Snowflake',
  CRWD:'CrowdStrike', PANW:'Palo Alto Networks', NET:'Cloudflare',
  JPM:'JPMorgan', BAC:'Bank of America', C:'Citigroup', MS:'Morgan Stanley',
  COIN:'Coinbase', HOOD:'Robinhood', MSTR:'MicroStrategy', SQ:'Block Square',
  TSLA:'Tesla', NFLX:'Netflix', UBER:'Uber', SHOP:'Shopify',
  DKNG:'DraftKings', NKE:'Nike', ROKU:'Roku', PLTR:'Palantir',
  WFC:'Wells Fargo', BABA:'Alibaba', TTD:'The Trade Desk',
  SPY:'S&P 500', QQQ:'Nasdaq',
};

const MACRO_BEARISH_KEYWORDS = [
  // ── Fed / rates — specific data events only ───────────────────────────
  { kw: 'fed rate hike',          w: 3 }, { kw: 'rate hike',               w: 2 },
  { kw: 'hawkish',                w: 2 }, { kw: 'quantitative tightening', w: 2 },
  // 'tightening' removed — fires on analysis/commentary, not events
  // ── Inflation — hard data prints only ────────────────────────────────
  { kw: 'inflation surge',        w: 3 }, { kw: 'cpi beat',                w: 3 },
  { kw: 'inflation hot',          w: 2 }, { kw: 'pce beat',                w: 2 },
  { kw: 'core inflation',         w: 2 },
  // ── Trade / tariffs — specific escalations ────────────────────────────
  { kw: 'tariff',                 w: 2 }, { kw: 'trade war',               w: 2 },
  { kw: 'sanctions',              w: 2 }, { kw: 'export controls',         w: 2 },
  { kw: 'chip ban',               w: 2 }, { kw: 'china tariff',            w: 3 },
  { kw: 'china tensions',         w: 1 }, { kw: 'taiwan strait',           w: 2 },
  // ── Geopolitical — reduced: priced-in background noise since 2022 ─────
  { kw: 'war',                    w: 1 }, // was 3 — priced in, chronic background noise
  { kw: 'military strike',        w: 2 }, // was 3 — still relevant as new events
  { kw: 'invasion',               w: 2 }, // was 3
  { kw: 'conflict escalation',    w: 1 }, // was 3 — too generic
  { kw: 'blockade',               w: 2 },
  // 'strait' removed — fires on geography (Strait of Hormuz), not events
  // ── Macro / growth ────────────────────────────────────────────────────
  { kw: 'recession',              w: 3 }, { kw: 'gdp miss',                w: 3 },
  { kw: 'gdp contraction',        w: 3 }, { kw: 'unemployment rise',       w: 2 },
  { kw: 'jobless claims surge',   w: 2 }, { kw: 'layoffs',                 w: 2 },
  // 'job cuts' removed — fires on any company restructuring announcement
  // ── Financial system ──────────────────────────────────────────────────
  { kw: 'bank failure',           w: 3 }, { kw: 'credit crunch',           w: 3 },
  { kw: 'debt ceiling',           w: 2 }, { kw: 'default',                 w: 3 },
  { kw: 'downgrade',              w: 1 }, // was 2 — fires on analyst rating changes too
  { kw: 'bank run',               w: 3 }, { kw: 'regional banks',          w: 1 }, // was 2 — SVB is 2023
  { kw: 'liquidity crisis',       w: 3 }, { kw: 'credit spread widening',  w: 3 }, // new
  // ── Energy / commodities ──────────────────────────────────────────────
  { kw: 'oil spike',              w: 2 }, { kw: 'energy crisis',           w: 2 },
  { kw: 'supply shock',           w: 2 },
  // 'shortage' removed — structural/chronic (labor shortage, chip shortage always present)
  { kw: 'opec cut',               w: 2 }, { kw: 'production cut',          w: 2 },
  // ── Rates / volatility ────────────────────────────────────────────────
  { kw: 'yield inversion',        w: 2 }, { kw: '10-2 spread',             w: 2 },
  { kw: 'treasury selloff',       w: 2 }, // new — specific bond market stress
  { kw: 'yield spike',            w: 2 }, // new
  { kw: 'volatility surge',       w: 2 }, { kw: 'vix spike',               w: 3 }, // new
  { kw: 'flash crash',            w: 3 }, // new
  { kw: 'circuit breaker',        w: 3 }, // new
  // 'government shutdown' kept but 'shutdown' (generic) removed
  { kw: 'government shutdown',    w: 2 },
  // 'dollar strengthening' removed — too correlated with other rate signals
  // ── Earnings ──────────────────────────────────────────────────────────
  { kw: 'earnings miss',          w: 2 }, { kw: 'guidance cut',            w: 2 },
  { kw: 'profit warning',         w: 2 },
];

const MACRO_BULLISH_KEYWORDS = [
  // ── Fed / rates ───────────────────────────────────────────────────────
  { kw: 'fed rate cut',           w: 3 }, { kw: 'rate cut',                w: 2 },
  { kw: 'dovish',                 w: 2 }, { kw: 'quantitative easing',     w: 2 },
  { kw: 'easing',                 w: 1 }, { kw: 'stimulus',                w: 2 },
  { kw: 'soft landing',           w: 2 }, { kw: 'pause rate',              w: 2 },
  { kw: 'fed pivot',              w: 3 }, // new — specific regime-change signal
  // ── Inflation ─────────────────────────────────────────────────────────
  { kw: 'inflation cooling',      w: 2 }, { kw: 'cpi miss',                w: 3 },
  { kw: 'inflation slows',        w: 2 }, { kw: 'pce miss',                w: 2 },
  { kw: 'disinflation',           w: 2 },
  // ── Labor / growth ────────────────────────────────────────────────────
  { kw: 'strong jobs',            w: 2 }, { kw: 'unemployment falls',      w: 2 },
  { kw: 'jobs report beat',       w: 2 }, // new
  { kw: 'gdp beat',               w: 3 }, { kw: 'gdp growth',              w: 2 },
  // 'beat expectations' removed — too generic, fires on any earnings recap
  { kw: 'consumer confidence rises', w: 2 },
  { kw: 'retail sales beat',      w: 2 }, { kw: 'retail beat',             w: 2 }, // new
  { kw: 'ism beat',               w: 2 }, { kw: 'pmi beat',                w: 2 }, // new
  { kw: 'consumer spending rises', w: 2 }, // new
  // ── Earnings ──────────────────────────────────────────────────────────
  { kw: 'earnings beat',          w: 2 }, { kw: 'record earnings',         w: 2 },
  { kw: 'guidance raised',        w: 2 }, { kw: 'profit beat',             w: 2 },
  { kw: 'beat and raise',         w: 3 }, // new — gold standard earnings outcome
  { kw: 'buyback',                w: 1 }, { kw: 'share repurchase',        w: 1 }, // new
  // ── Geopolitical resolution ───────────────────────────────────────────
  { kw: 'ceasefire',              w: 3 }, { kw: 'peace deal',              w: 3 },
  { kw: 'peace talks',            w: 2 }, { kw: 'truce',                   w: 3 },
  { kw: 'accord',                 w: 1 }, // was 2 — too generic, fires on any agreement
  { kw: 'end to conflict',        w: 3 }, { kw: 'deescalation',            w: 2 },
  { kw: 'de-escalation',          w: 2 },
  // 'diplomatic' removed — fires on any foreign policy headline
  // ── Trade / tariffs ───────────────────────────────────────────────────
  { kw: 'tariff pause',           w: 3 }, { kw: 'tariff suspended',        w: 3 },
  { kw: 'tariff removed',         w: 3 }, { kw: 'tariff cut',              w: 2 },
  { kw: 'trade deal',             w: 3 }, { kw: 'trade agreement',         w: 3 },
  { kw: 'trade truce',            w: 2 }, { kw: 'sanctions lifted',        w: 2 },
  { kw: 'sanctions relief',       w: 2 }, { kw: 'iran deal',               w: 3 },
  { kw: 'us-iran',                w: 2 }, { kw: 'trump deal',              w: 2 },
  { kw: 'trade resolution',       w: 2 }, { kw: 'agreement reached',       w: 2 },
  // ── China stimulus ────────────────────────────────────────────────────
  { kw: 'china stimulus',         w: 2 }, { kw: 'pboc',                    w: 2 },
  { kw: 'beijing stimulus',       w: 2 },
  // ── Fiscal ────────────────────────────────────────────────────────────
  { kw: 'debt deal',              w: 2 }, { kw: 'budget deal',             w: 2 },
  { kw: 'continuing resolution',  w: 1 },
  // ── Tech / commodities ────────────────────────────────────────────────
  { kw: 'ai breakthrough',        w: 1 }, { kw: 'nvidia beat',             w: 2 },
  { kw: 'oil falls',              w: 2 }, { kw: 'energy prices drop',      w: 2 },
  { kw: 'supply chain recovery',  w: 2 },
  // 'risk on', 'market rally', 'stocks surge' removed — retrospective reporting not signal
];

const CREDIBLE_SOURCES = [
  'reuters', 'bloomberg', 'ap ', 'associated press', 'wall street journal', 'wsj',
  'financial times', 'ft ', 'cnbc', 'federal reserve', 'fed ', 'white house',
  'treasury', 'sec ', 'imf', 'world bank', 'ecb', 'bank of england',
  'new york times', 'washington post', 'the economist'
];

const SECTOR_MACRO_IMPACT = {
  'rate hike':     { bearish: ['Technology', 'Financial'], bullish: [] },
  'rate cut':      { bearish: [], bullish: ['Technology', 'Financial'] },
  'oil spike':     { bearish: ['Consumer', 'Technology'], bullish: ['Energy'] },
  'opec cut':      { bearish: ['Consumer', 'Technology'], bullish: ['Energy'] },
  'oil falls':     { bearish: ['Energy'], bullish: ['Consumer', 'Technology'] },
  'tariff':        { bearish: ['Technology', 'Consumer'], bullish: [] },
  'china tariff':  { bearish: ['Technology', 'Consumer'], bullish: [] },
  'trade deal':    { bearish: [], bullish: ['Technology', 'Consumer'] },
  'recession':     { bearish: ['Financial', 'Consumer', 'Technology'], bullish: [] },
  'stimulus':      { bearish: [], bullish: ['Technology', 'Financial', 'Consumer'] },
  'chip ban':      { bearish: ['Technology'], bullish: [] },
  'bank failure':  { bearish: ['Financial'], bullish: [] },
  'ai breakthrough':{ bearish: [], bullish: ['Technology'] },
};
// ────────────────────────────────────────────────────────────────────────────


function getCached(key, ttl = SLOW_CACHE_TTL) {
  const entry = _slowCache.get(key);
  if (entry && Date.now() - entry.ts < ttl) return entry.data;
  return null;
}

function setCache(key, data) { _slowCache.set(key, { data, ts: Date.now() }); return data; }

// 12/28 (Harrison: "why do i keep getting emails from marketaux about hitting my daily limit"): the free plan allows 100
// requests a day, and the bot reached it by about 12:30 pm ET on every session since at least 12/8 (the vendor's e-mail each
// day), after which the Marketaux headlines were stale for the rest of the day. Nothing counted the requests, so which of the
// two callers spent them was not known. Now: every request is counted by caller and by UTC day (kept in state, so a restart
// does not lose the count), the day stops at MX_BUDGET, the per-ticker fallback has its own smaller share, and a refusal
// from the vendor (402 or 429) ends the day's requests at once instead of being asked again.
// The budget is 45 and not 90 because TWO Railway projects build and run this code, and each counts for itself: 2 x 45
// stays under the plan's 100. One process needs at most 24 (the hourly headlines) + 20 (per ticker).
const MX_BUDGET = 45, MX_TICKER_MAX = 20, MX_TICKER_TTL = 60 * 60 * 1000, MX_RETRY_MS = 10 * 60 * 1000;
function mxUse(nowMs = Date.now()) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  if (!state._mxUse || state._mxUse.day !== day) {
    const y = state._mxUse;
    if (y && y.n) console.log(`[MARKETAUX] ${y.day}: ${y.n} requests (headlines ${y.macro || 0}, per-ticker ${y.ticker || 0})${y.held ? `, ${y.held} not sent (the day's budget)` : ""}${y.stopped ? "; the vendor refused one, so the rest of the day was not asked" : ""}`);
    state._mxUse = { day, n: 0, macro: 0, ticker: 0, held: 0, stopped: false };
  }
  return state._mxUse;
}
// may this caller ("macro" | "ticker") send one request now? Counts it if so.
function mxAllow(site, nowMs = Date.now()) {
  const u = mxUse(nowMs);
  if (u.stopped || u.n >= MX_BUDGET || (site === "ticker" && u.ticker >= MX_TICKER_MAX)) { u.held++; return false; }
  u.n++; u[site] = (u[site] || 0) + 1; try { markDirty(); } catch (_) {}
  return true;
}
// the vendor said no (402 payment required, 429 too many requests): nothing more today
function mxRefused(status, nowMs = Date.now()) { if (status === 402 || status === 429) { const u = mxUse(nowMs); if (!u.stopped) { u.stopped = true; console.log(`[MARKETAUX] the vendor answered ${status} after ${u.n} requests today: no more are sent until tomorrow (UTC)`); } return true; } return false; }
const mxUsage = () => Object.assign({ budget: MX_BUDGET, per_ticker_max: MX_TICKER_MAX }, mxUse());

async function getMarketauxNews() {
  // 7/1 fix: use the reconciled module-level MARKETAUX_KEY (reads MARKETAUX_API_KEY || MARKETAUX_KEY)
  // instead of a local process.env.MARKETAUX_KEY shadow, which was keyless whenever only the
  // MARKETAUX_API_KEY name was set on Railway.
  if (!MARKETAUX_ENABLED || !MARKETAUX_KEY) return [];                     // 12/28 (L65): switched off, see constants.js
  // Return cached data if fresh enough
  // 12/28: an answer with no articles in it is an answer too (it was asked again on every call, because only a non-empty list counted as cached)
  if (_marketauxCache.fetchedAt && Date.now() - _marketauxCache.fetchedAt < MARKETAUX_CACHE_MS) {
    return _marketauxCache.data;
  }
  // 12/28: a failed or empty answer was asked again on the very next call; it now waits MX_RETRY_MS
  if (_marketauxCache.failedAt && Date.now() - _marketauxCache.failedAt < MX_RETRY_MS) return _marketauxCache.data;
  if (!mxAllow("macro")) return _marketauxCache.data;
  try {
    const url = `https://api.marketaux.com/v1/news/all?language=en&limit=20&api_token=${MARKETAUX_KEY}&filter_entities=true&must_have_entities=false`;
    const res  = await withTimeout(fetch(url), 8000);
    if (!res.ok) { mxRefused(res.status); _marketauxCache.failedAt = Date.now(); return _marketauxCache.data; } // return stale on error
    const data = await res.json();
    if (!data.data) { _marketauxCache.failedAt = Date.now(); return _marketauxCache.data; }
    _marketauxCache = {
      fetchedAt: Date.now(),
      data: data.data.map(a => ({
        headline:    a.title || "",
        summary:     a.description || "",
        source:      (a.source || "").toLowerCase(),
        publishedAt: a.published_at || new Date().toISOString(),
        url:         a.url || "",
      }))
    };
    console.log(`[MARKETAUX] Fetched ${_marketauxCache.data.length} articles`);
    return _marketauxCache.data;
  } catch(e) {
    console.log("[MARKETAUX] Fetch error:", e.message);
    _marketauxCache.failedAt = Date.now();
    return _marketauxCache.data; // return stale on error
  }
}

// 12/28 (L65): keywords were matched as substrings (text.includes). On 206 saved headlines "war" matched ten and all ten
// were other words (Hardware, Awarded, Rewards, Malware, Howard, Software); 'ft ' (Financial Times) matched "Microsoft "
// and "Shift ". A keyword now has to stand as a word or phrase of its own. With inflect, the last word may carry a plain
// ending (tariff/tariffs, downgrade/downgrades/downgraded, default/defaulted), never -ing ("accord" is not "according").
const _wordRe = new Map();
function hasWord(text, kw, inflect = true) {
  const key = (inflect ? "i:" : "x:") + kw;
  let re = _wordRe.get(key);
  if (!re) {
    const k = String(kw).trim().toLowerCase();
    const body = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const tail = !inflect ? "" : "(?:" + ["s", /(s|x|z|ch|sh)$/.test(k) ? "es" : null, /e$/.test(k) ? "d" : "ed"].filter(Boolean).join("|") + ")?";
    re = new RegExp("(?<![a-z0-9])" + body + tail + "(?![a-z0-9])");
    _wordRe.set(key, re);
  }
  return re.test(String(text || "").toLowerCase());
}

function scoreArticle(article) {
  const text       = (article.headline + " " + (article.summary || "")).toLowerCase();
  const source     = (article.source || "").toLowerCase();
  const ageMinutes = (Date.now() - new Date(article.publishedAt || 0).getTime()) / 60000;

  // Source credibility multiplier
  const isCredible    = CREDIBLE_SOURCES.some(s => hasWord(source, s, false) || hasWord(text, s, false));   // 12/28: whole words ('ft ' matched "Microsoft ")
  const sourceMult    = isCredible ? 1.5 : 1.0;

  // Recency multiplier - news within 2 hours is most relevant
  const recencyMult   = ageMinutes < 120  ? 2.0   // last 2 hours - breaking news
                      : ageMinutes < 360  ? 1.5   // last 6 hours
                      : ageMinutes < 720  ? 1.2   // last 12 hours
                      : ageMinutes < 1440 ? 1.0   // last 24 hours
                      : 0.5;                      // older - deprioritize

  let bearishScore = 0, bullishScore = 0;
  const triggers = [], sectorImpact = { bearish: new Set(), bullish: new Set() };

  for (const entry of MACRO_BEARISH_KEYWORDS) {
    if (hasWord(text, entry.kw)) {
      const pts = entry.w * sourceMult * recencyMult;
      bearishScore += pts;
      triggers.push({ kw: entry.kw, pts: parseFloat(pts.toFixed(1)), direction: "bearish" });
      const impact = SECTOR_MACRO_IMPACT[entry.kw];
      if (impact) {
        impact.bearish.forEach(s => sectorImpact.bearish.add(s));
        impact.bullish.forEach(s => sectorImpact.bullish.add(s));
      }
    }
  }

  for (const entry of MACRO_BULLISH_KEYWORDS) {
    if (hasWord(text, entry.kw)) {
      const pts = entry.w * sourceMult * recencyMult;
      bullishScore += pts;
      triggers.push({ kw: entry.kw, pts: parseFloat(pts.toFixed(1)), direction: "bullish" });
      const impact = SECTOR_MACRO_IMPACT[entry.kw];
      if (impact) {
        impact.bullish.forEach(s => sectorImpact.bullish.add(s));
        impact.bearish.forEach(s => sectorImpact.bearish.add(s));
      }
    }
  }

  return { bearishScore, bullishScore, triggers, sectorImpact,
    sourceMult, recencyMult, isCredible };
}

// ── Keyword frequency tracker — decays weight for chronic background noise ───
// Called from getMacroNews after scoreArticle runs on all articles.
// If the same keyword has appeared in every scan for 48+ hours it's background
// noise (e.g. "war" since 2022). Decay its effective weight to 0.5x.
// State key: state._keywordFrequency = { keyword: { count, firstSeen, lastSeen } }
function updateKeywordFrequency(triggers, stateRef) {
  if (!stateRef) return;
  if (!stateRef._keywordFrequency) stateRef._keywordFrequency = {};
  const now     = Date.now();
  const DECAY_AFTER_MS = 48 * 60 * 60 * 1000; // 48 hours of continuous presence

  for (const t of triggers) {
    const kw = t.kw;
    if (!stateRef._keywordFrequency[kw]) {
      stateRef._keywordFrequency[kw] = { count: 0, firstSeen: now, lastSeen: now };
    }
    const entry = stateRef._keywordFrequency[kw];
    entry.count++;
    entry.lastSeen = now;
  }

  // Prune keywords not seen in 6 hours (no longer in headlines)
  for (const kw of Object.keys(stateRef._keywordFrequency)) {
    const entry = stateRef._keywordFrequency[kw];
    if (now - entry.lastSeen > 6 * 60 * 60 * 1000) {
      delete stateRef._keywordFrequency[kw]; // headline moved on — reset decay
    }
  }
}

function getKeywordDecayMult(kw, stateRef) {
  if (!stateRef?._keywordFrequency?.[kw]) return 1.0;
  const entry    = stateRef._keywordFrequency[kw];
  const ageMs    = Date.now() - entry.firstSeen;
  const DECAY_MS = 48 * 60 * 60 * 1000;
  if (ageMs >= DECAY_MS && entry.count >= 20) {
    return 0.5; // chronic background noise — half weight
  }
  return 1.0;
}

function analyzeNews(articles) {
  if (!articles || !articles.length) return { modifier: 0, signal: "neutral", headlines: [] };
  const bullishWords = ["beat","beats","raised","upgrade","strong","surge","record","growth","positive","bullish","buy","outperform","exceeds"];
  const bearishWords = ["miss","misses","cut","downgrade","weak","falls","concern","negative","bearish","sell","underperform","below","warning","recall","investigation","lawsuit","fraud"];
  let bullCount = 0, bearCount = 0;
  const headlines = [];
  for (const article of articles.slice(0, 5)) {
    const text = (article.headline + " " + (article.summary || "")).toLowerCase();
    // 12/28 (L68): whole words ("buy" matched "buyback", "cut" matched "execute", "sell" matched "Russell")
    if (bullishWords.some(w => hasWord(text, w))) bullCount++;
    if (bearishWords.some(w => hasWord(text, w))) bearCount++;
    headlines.push(article.headline);
  }
  const net = bullCount - bearCount;
  if (net >= 2)  return { modifier: 10,  signal: "bullish",      headlines };
  if (net === 1) return { modifier: 5,   signal: "mild bullish", headlines };
  if (net <= -2) return { modifier: -15, signal: "bearish",      headlines };
  if (net === -1)return { modifier: -8,  signal: "mild bearish", headlines };
  return { modifier: 0, signal: "neutral", headlines };
}

async function getNewsForTicker(ticker) {
  const cached = getCached('news:' + ticker);
  if (cached) return cached;
  try {
    const data = await alpacaGet(`/news?symbols=${ticker}&limit=5`, ALPACA_NEWS);
    // 7/1 fix (root cause of Marketaux daily-cap breach): a dead Alpaca socket returns the
    // ALPACA_CONN_DROP sentinel — a TRUTHY Symbol, not null. A dead connection is NOT evidence that
    // "Alpaca has no news," so we must NOT fall through to the Marketaux fallback on it. Before this
    // guard, every Alpaca /news connection drop (which is what "Premature close" is) was silently
    // converted into a Marketaux API request, per ticker, per scan — blowing the daily cap. Cache a
    // short empty so a drop storm can't re-hit this ticker every 10s scan.
    if (data === ALPACA_CONN_DROP) return setCache('news:' + ticker, []);
    const articles = data && data.news ? data.news : [];
    if (articles.length > 0) return setCache('news:' + ticker, articles);

    // Alpaca genuinely returned empty (not a dead connection) - try Marketaux with company name.
    // MARKETAUX_KEY is the reconciled module-level constant (reads MARKETAUX_API_KEY || MARKETAUX_KEY).
    // 12/28: "genuinely empty" now means Alpaca ANSWERED with a news list that has nothing in it. A failed request (null:
    // an HTTP error, a timeout) is not "no news" either, and was sent on to Marketaux every 10 minutes for every ticker.
    // And one ticker is asked of Marketaux at most once an hour, whatever the answer was.
    const answered = !!data && Array.isArray(data.news);
    const mxKey = 'mxnews:' + ticker, mxHeld = getCached(mxKey, MX_TICKER_TTL);
    if (mxHeld) return setCache('news:' + ticker, mxHeld.list);
    if (MARKETAUX_ENABLED && MARKETAUX_KEY && answered && mxAllow("ticker")) {   // 12/28 (L65): switched off, see constants.js
      const name    = COMPANY_NAMES[ticker] || ticker;
      const url     = `https://api.marketaux.com/v1/news/all?search=${encodeURIComponent(name)}&language=en&limit=3&api_token=${MARKETAUX_KEY}`;
      setCache(mxKey, { list: [] });                                        // asked: not again for an hour, whatever comes back (replaced below if it had news)
      const res     = await withTimeout(fetch(url), 6000);
      if (!res.ok) mxRefused(res.status);
      if (res.ok) {
        const mxData = await res.json();
        if (mxData.data && mxData.data.length > 0) {
          // Normalize to Alpaca format
          const normalized = mxData.data.map(a => ({
            headline:   a.title || "",
            summary:    a.description || "",
            created_at: a.published_at || new Date().toISOString(),
            author:     a.source || "Marketaux",
          }));
          setCache(mxKey, { list: normalized });
          return setCache('news:' + ticker, normalized);
        }
      }
    }
    return setCache('news:' + ticker, []);
  } catch(e) { return setCache('news:' + ticker, []); }   // 7/1 fix: cache empty even on throw so a transient Marketaux/Alpaca failure can't retry this ticker every 10s scan (was the self-sustaining loop)
}

async function getMacroNews(stateRef = null) {
  // Cache for 60 seconds - news doesn't change faster than this
  // Prevents redundant fetches when both the 3-min interval and scan medium tier fire close together
  const cached = getCached("macronews:v1");
  if (cached) return cached;
  try {
    // Fetch from both sources in parallel - Alpaca + Marketaux
    const [alpacaData, marketauxArticles] = await Promise.all([
      alpacaGet(`/news?limit=50`, ALPACA_NEWS),
      getMarketauxNews(),
    ]);

    const alpacaArticles = (alpacaData && alpacaData.news ? alpacaData.news : []).map(a => ({
      headline:    a.headline || "",
      summary:     a.summary  || "",
      source:      (a.author  || "alpaca").toLowerCase(),
      publishedAt: a.created_at || new Date().toISOString(),
    }));

    // Deduplicate by headline similarity - avoid double-counting same story
    const allArticles = [...alpacaArticles];
    for (const ma of marketauxArticles) {
      const isDupe = alpacaArticles.some(a =>
        a.headline.toLowerCase().slice(0,40) === ma.headline.toLowerCase().slice(0,40)
      );
      if (!isDupe) allArticles.push(ma);
    }

    let totalBearish = 0, totalBullish = 0;
    const allTriggers  = [];
    const sectorImpact = { bearish: new Set(), bullish: new Set() };
    const headlines    = []; // for email display
    const topStories   = []; // credible/recent stories for email

    for (const article of allArticles) {
      const scored = scoreArticle(article);
      // Apply keyword recency decay — reduce weight for chronic background noise
      // keywords that have appeared in every scan for 48+ hours get 0.5x weight
      const allTriggersBefore = scored.triggers;
      let adjustedBearish = 0, adjustedBullish = 0;
      for (const t of allTriggersBefore) {
        const decay = getKeywordDecayMult(t.kw, stateRef);
        const adjusted = parseFloat((t.pts * decay).toFixed(1));
        if (t.direction === 'bearish') adjustedBearish += adjusted;
        else adjustedBullish += adjusted;
        allTriggers.push({ ...t, pts: adjusted, decayed: decay < 1.0 });
      }
      totalBearish += adjustedBearish || scored.bearishScore;
      totalBullish += adjustedBullish || scored.bullishScore;
      scored.sectorImpact.bearish.forEach(s => sectorImpact.bearish.add(s));
      scored.sectorImpact.bullish.forEach(s => sectorImpact.bullish.add(s));

      if (article.headline) headlines.push(article.headline);

      // Track top stories for email - credible sources with meaningful scores
      if (scored.isCredible && (scored.bearishScore > 0 || scored.bullishScore > 0)) {
        topStories.push({
          headline:  article.headline,
          source:    article.source,
          direction: scored.bullishScore > scored.bearishScore ? "bullish" : "bearish",
          score:     Math.max(scored.bullishScore, scored.bearishScore),
          recencyMult: scored.recencyMult,
        });
      }
    }

    // Update keyword frequency tracker for recency decay
    if (stateRef) updateKeywordFrequency(allTriggers, stateRef);

    // Sort top stories by score desc, keep top 5
    topStories.sort((a, b) => b.score - a.score);

    const net = totalBullish - totalBearish;
    let signal = "neutral", scoreModifier = 0, mode = "normal";
    // Weighted scoring needs higher threshold than count-based
    if (net <= -10)     { signal = "strongly bearish"; scoreModifier = -20; mode = "defensive"; } // raised from -6: prevents single story triggering defensive
    else if (net <= -3) { signal = "bearish";          scoreModifier = -10; mode = "cautious";  }
    else if (net <= -1) { signal = "mild bearish";     scoreModifier = -5;  mode = "cautious";  }
    else if (net >= 6)  { signal = "strongly bullish"; scoreModifier = 15;  mode = "aggressive";}
    else if (net >= 3)  { signal = "bullish";          scoreModifier = 8;   mode = "normal";    }
    else if (net >= 1)  { signal = "mild bullish";     scoreModifier = 4;   mode = "normal";    }

    // Get unique top triggers by score
    const triggerMap = {};
    for (const t of allTriggers) {
      if (!triggerMap[t.kw] || triggerMap[t.kw] < t.pts) triggerMap[t.kw] = t.pts;
    }
    // MACRO-1: Only include direction-matching triggers in the summary
    // In bearish macro, bullish keywords (e.g. "stocks surge", "accord") are noise
    const isBearishSignal  = net < 0;
    const directionTriggers = Object.entries(triggerMap)
      .filter(([kw]) => {
        // Keep only keywords that match the dominant direction
        const isBearishKw = MACRO_BEARISH_KEYWORDS.some(e => typeof e === 'object' ? e.kw === kw : e === kw);   // 12/28: was e.keyword, a field the list does not have, so nothing was ever 'bearish' here and a bullish reading listed "war, downgrade" as its triggers
        return isBearishSignal ? isBearishKw : !isBearishKw;
      })
      .sort((a,b) => b[1]-a[1])
      .slice(0, 5)
      .map(([kw]) => kw);
    const uniqueTriggers = directionTriggers.length > 0 ? directionTriggers : Object.entries(triggerMap).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([kw])=>kw);

    const sourceCount = marketauxArticles.length > 0
      ? `Alpaca(${alpacaArticles.length}) + Marketaux(${marketauxArticles.length})`
      : `Alpaca(${alpacaArticles.length})`;

    if (uniqueTriggers.length > 0) {
      // 12/28 (L65): Alpaca's feed is company items now (fiscal.ai), so this is a keyword count over company headlines. While the
      // Claude news agent is off it reaches no score (the scan reads state._agentMacro, which is neutralised), and the line says so.
      const _applied = require('./constants').AGENT_ENABLED !== false;
      logEvent("macro", `${_applied ? "Macro" : "Headline keywords (company headlines; not applied to any score)"}: ${signal} | ${sourceCount} | triggers: ${uniqueTriggers.join(", ")} | ${_applied ? "modifier" : "would-be modifier"}: ${scoreModifier > 0 ? "+" : ""}${scoreModifier}`);
    }
    // Check for macro shift even on keyword path
    _checkMacroShift(signal);
    // SCORE-1: Seed _agentMacro from keyword result when agent hasn't run yet
    // Without this, first scan after boot scores with no agent signal (neutral default)
    // even when macro is clearly bearish from keywords
    if (!state._agentMacro || !state._agentMacro.timestamp) {
      // 12/28 (L65): with the Claude news agent off nothing ever replaced this seed, so after a state reset the keyword count
      // (company headlines) was the macro signal for the next four hours. While the agent is off the seed is neutral.
      const _agentOff    = require('./constants').AGENT_ENABLED === false;
      const seededSignal = _agentOff ? "neutral" : signal; // keyword signal as temporary seed
      const seedRegime   = seededSignal === "strongly bearish" ? "trending_bear"
                         : seededSignal === "bearish"          ? "trending_bear"
                         : seededSignal === "mild bearish"     ? "choppy"
                         : seededSignal === "strongly bullish" ? "trending_bull"
                         : seededSignal === "bullish"          ? "trending_bull"
                         : "neutral";
      markDirty(); // C6: persist agent macro immediately -- drives all gate decisions
      markFresh('_agentMacro');   // 7/31: freshness registry
      state._agentMacro = {
        signal:      seededSignal,
        confidence:  "medium", // keyword is less reliable than agent - medium confidence
        regime:      seedRegime,
        entryBias:   seededSignal.includes("bearish") ? "puts_on_bounces" : seededSignal.includes("bullish") ? "calls_on_dips" : "neutral",
        tradeType:   "spread",
        vixOutlook:  state.vix >= 30 ? "spiking" : state.vix >= 25 ? "elevated_stable" : "unknown",
        timestamp:   new Date().toISOString(),
        _seededFromKeyword: !_agentOff, // flag - will be overwritten when agent runs
      };
      logEvent("scan", `[MACRO] No prior signal - ${_agentOff ? "the Claude news agent is switched off, so the macro signal starts neutral (the keyword count is not used)" : "seeding the macro signal from the keyword scorer: " + seededSignal + " (medium conf) - agent will override on next run"}`);
    }

    // - Agent enhancement - replace keyword scoring with Claude analysis -
    // Only use agent during market hours + 30min pre/post - saves ~40% API cost
    const etNow = getETTime();
    const etH = etNow.getHours() + etNow.getMinutes() / 60;
    const agentWindowOpen = etH >= 8.5 && etH <= 17.0; // 8:30am-5pm ET
    if (ANTHROPIC_API_KEY && headlines.length > 0 && agentWindowOpen) {
      try {
        if (require('./constants').AGENT_ENABLED !== false) logEvent("macro", `[AGENT] Running macro analysis (${headlines.length} headlines)...`);   // 12/10: silent while the agent is off (no request is made)
        const agentResult = await getAgentMacroAnalysis(headlines);
        if (agentResult) {
          // Store for rescore use
          state._agentMacro = {
            ...agentResult,
            timestamp: new Date().toISOString(),
            // AG-6: exitUrgency - trim/exit open positions if thesis broken
            exitUrgency:      agentResult.exitUrgency      || "hold",
            // AG-7: positionSizeMult - continuous sizing vs binary riskLevel
            positionSizeMult: agentResult.positionSizeMult || 1.0,
            // AG-9: schemaVersion - backward compat
            schemaVersion:    agentResult.schemaVersion    || 1,
          };
          markDirty(); // persist updated agent macro signal
                    const _r = state._regimeClass;
          const _s = state._agentMacro.signal;
          if (_r === "B" || _r === "C") {
            state._agentMacro.entryBias = "puts_on_bounces";
          } else if (_r === "A") {
            state._agentMacro.entryBias = "calls_on_dips";
          } else {
            if (_s.includes("bearish")) state._agentMacro.entryBias = "puts_on_bounces";
            else if (_s.includes("bullish")) state._agentMacro.entryBias = "calls_on_dips";
            else state._agentMacro.entryBias = "neutral";
          }
          // Apply intraday regime override if signal is strong enough
          _applyIntradayRegimeOverride(agentResult);
          // AG-6: Apply exit urgency signal
          _applyExitUrgency(agentResult);
          // Map agent result to expected format
          const agentModeMap = {
            "strongly bearish": { modifier: -20, mode: "defensive" },
            "bearish":          { modifier: -10, mode: "cautious"  },
            "mild bearish":     { modifier: -5,  mode: "cautious"  },
            "neutral":          { modifier: 0,   mode: "normal"    },
            "mild bullish":     { modifier: 4,   mode: "normal"    },
            "bullish":          { modifier: 8,   mode: "normal"    },
            "strongly bullish": { modifier: 15,  mode: "aggressive"},
          };
          const mapped = agentModeMap[agentResult.signal] || { modifier: 0, mode: "normal" };
          const result = {
            signal:       agentResult.signal,
            scoreModifier:mapped.modifier,
            mode:         mapped.mode, // always derive from signal - never trust agent mode field directly
            triggers:     agentResult.keyThemes || [],
            topStories:   (agentResult.topStories || []).slice(0, 5).map(s => ({
              headline:    s.headline,
              source:      s.source || "agent",
              direction:   s.direction || "neutral",
              score:       s.importance === "high" ? 10 : s.importance === "medium" ? 5 : 2,
              recencyMult: 2.0,
            })),
            sectorBearish: [...sectorImpact.bearish],
            sectorBullish: [...sectorImpact.bullish],
            headlines:     headlines.slice(0, 15),
            agentReasoning: agentResult.reasoning || "",
            agentConfidence: agentResult.confidence || "medium",
            bearishTickers: agentResult.bearishTickers || [],
            bullishTickers: agentResult.bullishTickers || [],
            sourceCount:   sourceCount + " + Claude",
            updatedAt:     new Date().toISOString(),
          };
          setCache("macronews:v1", result, 60);
          return result;
        }
      } catch(agentErr) {
        logEvent("warn", `[AGENT] Macro analysis failed, using keywords: ${agentErr.message}`);
      }
    }

    // Keyword fallback
    const kwResult = {
      signal, scoreModifier, mode,
      bearishScore: parseFloat(totalBearish.toFixed(1)),
      bullishScore: parseFloat(totalBullish.toFixed(1)),
      triggers: uniqueTriggers,
      topStories: topStories.slice(0, 5),
      sectorBearish: [...sectorImpact.bearish],
      sectorBullish: [...sectorImpact.bullish],
      headlines: headlines.slice(0, 15),
      sourceCount,
      updatedAt: new Date().toISOString(),
    };
    setCache("macronews:v1", kwResult, 60);
    return kwResult;
  } catch(e) {
    logEvent("error", `getMacroNews: ${e.message}`);
    return { signal: "neutral", scoreModifier: 0, mode: "normal", triggers: [], topStories: [], sectorBearish: [], sectorBullish: [] };
  }
}

// 12/28 (L66): what the report e-mails may show of the headline read. While the Claude news agent is off there is no macro
// signal: the keyword count over company headlines is not one (L65), so the reports get no signal, no mode and no triggers,
// and only the newest headlines when they ask for them (the morning e-mail does; the pre-market and after-hours reports do
// not, so nothing is read or logged every 15 minutes overnight). With the agent on, the reports get the full reading.
async function getMacroForReports(stateRef, opt = {}) {
  if (require('./constants').AGENT_ENABLED !== false) return getMacroNews(stateRef);
  const base = { signal: null, scoreModifier: 0, mode: "normal", triggers: [], topStories: [], sectorBearish: [], sectorBullish: [], headlines: [], sourceCount: null, notScored: true };
  if (!opt || !opt.headlines) return base;
  try { const k = await getMacroNews(stateRef); return Object.assign({}, base, { headlines: (k && k.headlines) || [], sourceCount: (k && k.sourceCount) || null }); }
  catch (_) { return base; }
}

async function getFearAndGreed() {
  const cached = getCached("feargreed:v1");
  if (cached) return cached;
  try {
    // 8/05: CNN's dataviz endpoint commonly rejects requests with no User-Agent. Every log from
    // 7/30-8/05 shows F&G:50 on literally every scan — never 49, never 51 — which is the silent
    // fallback below, not a real reading. Adding the header is the most likely fix; the logging
    // is the part that matters regardless, because the old catch made diagnosis impossible.
    const res  = await withTimeout(fetch("https://production.dataviz.cnn.io/index/fearandgreed/graphdata", {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36",
                 "Accept": "application/json" }
    }), 5000);
    if (!res || !res.ok) {
      logEvent("warn", `[F&G] fetch failed — HTTP ${res ? res.status : "no response"}. Returning null, not a fabricated 50.`);
      return null;
    }
    const data = await res.json();
    const _raw = data?.fear_and_greed?.score;
    if (_raw == null) {
      logEvent("warn", `[F&G] response shape changed — no fear_and_greed.score field. Keys: ${Object.keys(data || {}).join(",") || "(none)"}`);
      return null;
    }
    // ?? not || : a REAL score of 0 is extreme fear, the single most informative reading there
    // is, and the old `|| 50` silently converted it to neutral.
    const score  = _raw ?? 50;
    const rating = data?.fear_and_greed?.rating ?? "neutral";
    const result = { score: parseFloat(parseFloat(score).toFixed(0)), rating };
    setCache("feargreed:v1", result, 300); // 5 minute TTL - updates once per day
    return result;
  } catch(e) {
    // 8/05: was `return { score: 50, rating: "neutral" }` — indistinguishable from a real
    // neutral reading, so a permanently broken feed looked like a permanently calm market.
    logEvent("warn", `[F&G] fetch threw: ${e.message}. Returning null, not a fabricated 50.`);
    return null;
  }
}

async function getMarketBreadth() {
  // TODO #1 FIX: Use intraday bars (open vs current) instead of daily bars
  // Daily bars don't update during the session — stale during sharp intraday reversals
  // This was causing breadth to show 80% while RSI had already collapsed to 18-34
  // Fix: compare current price to open price using intraday bars — updates every scan
  try {
    const sectors = ["XLK","XLF","XLE","XLV","XLI","XLY","XLP","XLU","XLB","XLRE"];
    // Also include new data tickers for richer breadth signal
    const breadthTickers = [...sectors, "SMH", "IWM", "HYG"];
    const allBars = await Promise.all(breadthTickers.map(etf =>
      getIntradayBars(etf).catch(() => [])   // BUGFIX: full session, not getIntradayBars(etf,1) = last minute only
    ));
    let advancing = 0, declining = 0, strength = 0;
    allBars.forEach(bars => {
      if (bars && bars.length > 0) {
        const first = bars[0];                   // session open bar
        const last  = bars[bars.length - 1];     // current bar
        if (first && last && first.o > 0 && last.c > 0) {
          // BUGFIX: compare current price to SESSION OPEN (day move), not the last bar's own open (1-min flicker)
          if (last.c > first.o) { advancing++; strength += (last.c - first.o) / first.o; }
          else                  { declining++; strength -= (first.o - last.c) / first.o; }
        }
      }
    });
    const total      = advancing + declining;
    const breadthPct = total > 0 ? (advancing / total) * 100 : 50;
    // breadthStrength: magnitude of move, useful for scoring (positive = broad strength)
    const breadthStrength = parseFloat((strength * 100).toFixed(2));
    return { advancing, declining, breadthPct: parseFloat(breadthPct.toFixed(0)), breadthStrength };
  } catch(e) { return { advancing: 5, declining: 5, breadthPct: 50, breadthStrength: 0 }; }
}

// ── PARALLEL BREADTH LAB (informational only — NOT wired into scoring) ───────
// Freeze-window data gathering. Logs candidate breadth metrics next to the live
// equity breadth so distributions can be compared before any basket change.
// Each [BREADTH-LAB] line is one timestamped sample. Touches nothing in scoring.
let _internalsProbe = null;   // one-time feed probe, cached for process lifetime

async function _labDayChangePct(ticker) {
  const bars = await getIntradayBars(ticker).catch(() => []);
  if (!bars || bars.length === 0) return null;
  const first = bars[0], last = bars[bars.length - 1];
  if (!(first && last && first.o > 0 && last.c > 0)) return null;
  return ((last.c - first.o) / first.o) * 100;   // % move, session open → now
}

async function _probeInternals() {
  if (_internalsProbe) return _internalsProbe;
  // Exchange breadth-index symbols. Alpaca's /stocks path likely can't resolve
  // these — the probe records, definitively, what THIS feed actually returns.
  const candidates = ["$TICK", "TICK", "$TRIN", "TRIN", "$ADD", "ADD", "$ADSPD"];
  const found = [];
  for (const sym of candidates) {
    const bars = await getIntradayBars(sym).catch(() => []);
    if (bars && bars.length > 0) found.push(sym);
  }
  _internalsProbe = { available: found, checkedAt: new Date().toISOString() };
  return _internalsProbe;
}

async function computeBreadthLab(currentBreadthPct) {
  try {
    const [rsp, spy, qqqe, qqq] = await Promise.all([
      _labDayChangePct("RSP"),  _labDayChangePct("SPY"),
      _labDayChangePct("QQQE"), _labDayChangePct("QQQ"),
    ]);
    // equal-weight minus cap-weight: + = broad participation, − = mega-cap-led (narrow)
    const spSpread = (rsp != null && spy != null) ? parseFloat((rsp - spy).toFixed(3)) : null;
    const nqSpread = (qqqe != null && qqq != null) ? parseFloat((qqqe - qqq).toFixed(3)) : null;
    const label = (s) => s == null ? "n/a" : s > 0.05 ? "BROAD" : s < -0.05 ? "NARROW" : "flat";

    // breadth acceleration: 1-step delta of live equity breadth + existing momentum
    const hist = state._breadthHistory || [];
    const accel = hist.length >= 2
      ? parseFloat((hist[hist.length - 1].v - hist[hist.length - 2].v).toFixed(1)) : null;
    const momentum = (state._breadthMomentum != null)
      ? parseFloat(state._breadthMomentum.toFixed(1)) : null;
    const trend = state._breadthTrend || "flat";

    const probe = await _probeInternals();
    const internalsStr = probe.available.length
      ? `available:${probe.available.join(",")}`
      : "none (ETF-proxy only)";

    const eq = currentBreadthPct ?? state._breadth ?? null;
    const sp = (v) => v == null ? "n/a" : (v >= 0 ? "+" : "") + v.toFixed(2) + "%";

    const data = {
      t: Date.now(), equityBreadth: eq,
      rspChg: rsp, spyChg: spy, qqqeChg: qqqe, qqqChg: qqq,
      spSpread, nqSpread, spLabel: label(spSpread), nqLabel: label(nqSpread),
      accel, momentum, trend, internals: probe.available,
    };
    const line =
      `[BREADTH-LAB] equity:${eq ?? "?"}% | ` +
      `RSP-SPY:${sp(spSpread)} ${label(spSpread)} | ` +
      `QQQE-QQQ:${sp(nqSpread)} ${label(nqSpread)} | ` +
      `accel:${accel == null ? "n/a" : (accel >= 0 ? "+" : "") + accel} ` +
      `mom:${momentum == null ? "n/a" : momentum} (${trend}) | ` +
      `internals:${internalsStr}`;

    return { data, line };
  } catch (e) {
    return { data: null, line: `[BREADTH-LAB] error: ${e.message}` };
  }
}

async function getSyntheticPCR() {
  try {
    const cached = getCached("pcr:spy");
    if (cached) return cached;

    // Fetch SPY options chain - already have this infrastructure
    const today  = new Date().toISOString().split("T")[0];
    const expiry = new Date(Date.now() + 45 * MS_PER_DAY).toISOString().split("T")[0]; // 0-45 DTE full range
    const url    = `/options/snapshots/SPY?feed=${OPTION_FEED}&limit=1000&expiration_date_gte=${today}&expiration_date_lte=${expiry}`;
    const data   = await alpacaGet(url, ALPACA_OPT_SNAP);

    if (!data || !data.snapshots) return null;

    let putOI = 0, callOI = 0, putVol = 0, callVol = 0;
    let contractsFound = 0;
    for (const [sym, snap] of Object.entries(data.snapshots)) {
      // Alpaca snapshot fields: openInterest (not greeks.open_interest), dailyBar.v (not .volume)
      const oi  = parseFloat(snap.openInterest || snap.greeks?.open_interest || 0);
      const vol = parseFloat(snap.dailyBar?.v || snap.dailyBar?.volume || 0);
      // Option type character after the 6-digit date: SPY260419P00500000
      const optChar = sym.match(/\d{6}([CP])\d/)?.[1];
      if (optChar === "P") { putOI  += oi; putVol  += vol; }
      else if (optChar === "C") { callOI += oi; callVol += vol; }
      contractsFound++;
    }
    if (contractsFound === 0) return null;

    const oiPCR  = callOI  > 0 ? parseFloat((putOI  / callOI ).toFixed(3)) : null;
    const volPCR = callVol > 0 ? parseFloat((putVol / callVol).toFixed(3)) : null;
    // Blend OI and volume PCR - OI is more stable, vol is more current
    const pcr = oiPCR && volPCR
      ? parseFloat(((oiPCR * 0.6 + volPCR * 0.4)).toFixed(3))
      : (oiPCR || volPCR);

    const signal = !pcr ? "neutral"
      : pcr > 1.3  ? "extreme_fear"    // very strong contrarian call signal
      : pcr > 1.1  ? "fear"            // contrarian call signal
      : pcr < 0.45 ? "extreme_greed"   // very strong contrarian put signal
      : pcr < 0.6  ? "greed"           // contrarian put signal
      : "neutral";

    const result = { pcr, oiPCR, volPCR, signal };
    setCache("pcr:spy", result);
    return result;
  } catch(e) {
    return null;
  }
}

async function getVolTermStructure() {
  try {
    const cached = getCached("vol:termstruct");
    if (cached) return cached;

    const today     = new Date();
    const nearExp   = new Date(today.getTime() + 20 * MS_PER_DAY).toISOString().split("T")[0];
    const farExp    = new Date(today.getTime() + 50 * MS_PER_DAY).toISOString().split("T")[0];

    // Fetch ATM options for near and far expiry to get IV
    // Use live SPY quote if state.spyPrice not yet populated
    let spyPrice = state.spyPrice || 0;
    if (!spyPrice || spyPrice < 100) {
      const liveQ = await getStockQuote("SPY").catch(() => null);
      spyPrice = liveQ || state._liveSPY || 0;   // 12/27: was a made-up $500 that picked strikes $200 from the market
      if (!(spyPrice > 100)) return null;
    }
    const nearStrike = Math.round(spyPrice / 5) * 5; // nearest $5 strike

    const [nearData, farData] = await Promise.all([
      alpacaGet(`/options/snapshots/SPY?feed=${OPTION_FEED}&limit=50&expiration_date_gte=${nearExp}&strike_price_gte=${nearStrike - 10}&strike_price_lte=${nearStrike + 10}&type=put`, ALPACA_OPT_SNAP),
      alpacaGet(`/options/snapshots/SPY?feed=${OPTION_FEED}&limit=50&expiration_date_gte=${farExp}&strike_price_gte=${nearStrike - 10}&strike_price_lte=${nearStrike + 10}&type=put`, ALPACA_OPT_SNAP),
    ]);

    const getAvgIV = (data) => {
      if (!data?.snapshots) return null;
      const ivs = Object.values(data.snapshots)
        .map(s => parseFloat(s.greeks?.iv || s.impliedVolatility || 0))
        .filter(iv => iv > 0.05 && iv < 2.0);
      return ivs.length ? ivs.reduce((a,b)=>a+b,0)/ivs.length : null;
    };

    const nearIV = getAvgIV(nearData);
    const farIV  = getAvgIV(farData);
    if (!nearIV || !farIV) return null;

    const ratio  = parseFloat((nearIV / farIV).toFixed(3));
    // Ratio > 1.0 = backwardation (near > far = acute fear)
    // Ratio < 1.0 = contango (far > near = normal)
    const structure = ratio > 1.15 ? "steep_backwardation"  // extreme fear, sell puts
                    : ratio > 1.05 ? "mild_backwardation"    // elevated fear
                    : ratio < 0.90 ? "steep_contango"        // very calm, calls cheap
                    : ratio < 0.97 ? "mild_contango"         // normal
                    : "flat";

    const creditFavorable = ratio > 1.05; // backwardation = near-term IV elevated = good for credit
    const callFavorable   = ratio < 0.95; // contango = calls relatively cheap

    const result = { nearIV: parseFloat(nearIV.toFixed(4)), farIV: parseFloat(farIV.toFixed(4)), ratio, structure, creditFavorable, callFavorable };
    setCache("vol:termstruct", result);
    return result;
  } catch(e) { return null; }
}

async function getCBOESKEW() {
  // Synthetic SKEW — computed from SPY options chain IV smirk
  // Replaces cdn.cboe.com dependency (blocked on Railway)
  // Methodology: compare avg IV of OTM puts (delta 0.15-0.25) vs ATM puts (delta 0.45-0.55)
  // smirkRatio > 1.30 = steep smirk = market pricing heavy tail risk = "extreme"
  // smirkRatio > 1.15 = elevated smirk = good credit put environment = "elevated"
  // smirkRatio < 1.05 = flat smirk = tail risk not priced = "low"
  try {
    const cached = getCached("synth:skew");
    if (cached) return cached;

    const today  = getETTime().toISOString().split("T")[0];
    const expMax = new Date(getETTime().getTime() + 35 * 86400000).toISOString().split("T")[0];
    // Fetch SPY puts in 14-35 DTE window — liquid strikes, IV well-defined
    const data = await alpacaGet(
      `/options/snapshots/SPY?feed=${OPTION_FEED}&limit=200&type=put&expiration_date_gte=${today}&expiration_date_lte=${expMax}`,
      ALPACA_OPT_SNAP
    );
    if (!data?.snapshots) return null;

    const otmIVs = [], atmIVs = [];
    for (const snap of Object.values(data.snapshots)) {
      const delta = Math.abs(parseFloat(snap.greeks?.delta || 0));
      const iv    = parseFloat(snap.impliedVolatility || snap.greeks?.iv || 0);
      if (!delta || !iv || iv < 0.05 || iv > 3.0) continue;
      if (delta >= 0.15 && delta <= 0.25) otmIVs.push(iv);  // OTM puts
      if (delta >= 0.45 && delta <= 0.55) atmIVs.push(iv);  // ATM puts
    }

    if (otmIVs.length < 3 || atmIVs.length < 3) return null;

    const avgOTM = otmIVs.reduce((a,b)=>a+b,0) / otmIVs.length;
    const avgATM = atmIVs.reduce((a,b)=>a+b,0) / atmIVs.length;
    const smirkRatio = parseFloat((avgOTM / avgATM).toFixed(3));

    // Map smirk ratio to SKEW-equivalent signal
    // Historical calibration: CBOE SKEW 130 ~ smirkRatio 1.20, SKEW 140 ~ smirkRatio 1.30
    const signal = smirkRatio >= 1.30 ? "extreme"
                 : smirkRatio >= 1.15 ? "elevated"
                 : smirkRatio >= 1.05 ? "moderate"
                 : smirkRatio <  1.02 ? "low"
                 : "neutral";

    const creditPutIdeal = smirkRatio >= 1.15 && (state.vix || 20) >= 25;
    // Express as pseudo-SKEW index for logging (rough equivalence)
    const skewEquiv = Math.round(100 + (smirkRatio - 1.0) * 200);

    const result = { skew: skewEquiv, smirkRatio, avgOTM: parseFloat(avgOTM.toFixed(4)),
                     avgATM: parseFloat(avgATM.toFixed(4)), signal, creditPutIdeal,
                     source: "synthetic" };
    setCache("synth:skew", result);
    return result;
  } catch(e) {
    logEvent("warn", `[SKEW] Synthetic computation failed: ${e.message}`);
    return null;
  }
}

async function getCBOEPCR() { return null; }

async function getSentimentSignal() {
  try {
    const cached = getCached("sentiment:signal");
    if (cached) return cached;

    // VIX momentum: how fast is VIX moving? Spiking = fear, falling = complacency
    const vixNow  = state.vix || 20;
    const vixHist = state._vixHistory || [];
    const vix5dAgo = vixHist.length >= 5 ? vixHist[vixHist.length - 5] : vixNow;
    const vixMomentum = vixNow - vix5dAgo; // positive = rising fear, negative = falling

    // SPY drawdown from recent peak (last 20 bars)
    const spyBarsRecent = state._spyBars20 || [];
    const spyPeak = spyBarsRecent.length > 0 ? Math.max(...spyBarsRecent.map(b => b.h || b.c)) : 0;
    const spyNow  = state.spyPrice || 0;
    const spyDrawdown = spyPeak > 0 && spyNow > 0
      ? parseFloat(((spyNow - spyPeak) / spyPeak * 100).toFixed(2))
      : 0;

    // Breadth context
    const _bpRaw = marketContext?.breadth?.breadthPct;                 // 12/31: a real 0 is 0, not 50 (see scanner.js)
    const breadth = _bpRaw != null && _bpRaw !== "" && isFinite(+_bpRaw) ? +_bpRaw : 50;

    // Classify sentiment
    // extreme_bearish: VIX spiking hard AND big drawdown AND breadth collapsed
    // extreme_bullish: VIX falling fast AND breadth strong AND near highs
    let signal, bullish, bearish;

    if (vixMomentum >= 8 && spyDrawdown <= -5 && breadth <= 30) {
      signal = "extreme_bearish"; bullish = 20; bearish = 60;
    } else if (vixMomentum >= 4 && spyDrawdown <= -3) {
      signal = "bearish"; bullish = 30; bearish = 50;
    } else if (vixMomentum <= -5 && spyDrawdown >= -1 && breadth >= 65) {
      signal = "extreme_bullish"; bullish = 65; bearish = 15;
    } else if (vixMomentum <= -3 && breadth >= 55) {
      signal = "bullish"; bullish = 55; bearish = 25;
    } else {
      signal = "neutral"; bullish = 40; bearish = 40;
    }

    const result = {
      signal, bullish, bearish, spread: bullish - bearish,
      vixMomentum: parseFloat(vixMomentum.toFixed(1)),
      spyDrawdown,
      source: "synthetic",
    };
    setCache("sentiment:signal", result);
    return result;
  } catch(e) {
    return null;
  }
}

async function getAAIISentiment() {
  try {
    const cached = getCached("aaii:sentiment");
    if (cached) return cached;

    // AAII publishes weekly sentiment - try multiple endpoints
    // Primary: AAII investor sentiment page (may need HTML parsing)
    // Fallback: Use manually set value via /api/set-aaii endpoint
    if (state._aaiiManual) {
      // Manual override set by user - use it (lasts until next Thursday)
      return state._aaiiManual;
    }

    // Try fetching AAII data - endpoint may vary
    let bullish = 0, bearish = 0, neutral = 0, date = "unknown";
    const urls = [
      "https://www.aaii.com/sentimentsurvey/sent_results.js",
      "https://surveys.aaii.com/sentiment/sentiment_data.json",
    ];

    let parsed = false;
    for (const url of urls) {
      try {
        const res = await withTimeout(fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0", "Accept": "*/*" }
        }), 4000);
        if (!res.ok) continue;
        const text = await res.text();
        // Try JSON parse first
        try {
          const data = JSON.parse(text);
          const latest = Array.isArray(data) ? data[data.length-1] : data;
          bullish = parseFloat(latest?.bullish || latest?.Bullish || latest?.bull || 0);
          bearish = parseFloat(latest?.bearish || latest?.Bearish || latest?.bear || 0);
          neutral = parseFloat(latest?.neutral || latest?.Neutral || 0);
          date    = latest?.date || latest?.Date || "unknown";
          if (bullish > 0) { parsed = true; break; }
        } catch(e) {
          // Try regex extraction from JS/HTML
          const bullMatch = text.match(/[Bb]ullish["\s:]+(\d+\.?\d*)/);
          const bearMatch = text.match(/[Bb]earish["\s:]+(\d+\.?\d*)/);
          if (bullMatch && bearMatch) {
            bullish = parseFloat(bullMatch[1]);
            bearish = parseFloat(bearMatch[1]);
            neutral = Math.max(0, 100 - bullish - bearish);
            parsed = true; break;
          }
        }
      } catch(e) { continue; }
    }
    if (!bullish) return null;

    // Historical thresholds (Ned Davis Research validation):
    // Bulls < 20% = extreme pessimism = contrarian buy (call signal)
    // Bulls > 55% = extreme optimism = contrarian sell (put signal)
    // Spread (bull-bear) < -20 = strong contrarian buy signal
    const spread  = bullish - bearish;
    const signal  = bullish < 20 ? "extreme_bearish"   // strong contrarian call
                  : bullish < 30 ? "bearish"            // mild contrarian call
                  : bullish > 55 ? "extreme_bullish"    // strong contrarian put
                  : bullish > 45 ? "bullish"            // mild contrarian put
                  : "neutral";

    const result = { bullish, bearish, neutral, spread: parseFloat(spread.toFixed(1)), signal, date };
    // Cache for 24 hours - weekly data published every Thursday
    _slowCache.set("aaii:sentiment", { data: result, ts: Date.now() - (SLOW_CACHE_TTL - 24*60*60*1000) });
    return result;
  } catch(e) {
    logEvent("warn", `[AAII] Sentiment fetch failed: ${e.message}`);
    return null;
  }
}

async function getDXY() {
  try {
    const bars = await getStockBars("UUP", 5);
    if (bars.length < 2) return { trend: "neutral", change: 0 };
    const change = (bars[bars.length-1].c - bars[0].c) / bars[0].c * 100;
    return {
      trend:  change > 0.3 ? "strengthening" : change < -0.3 ? "weakening" : "neutral",
      change: parseFloat(change.toFixed(2))
    };
  } catch(e) { return { trend: "neutral", change: 0 }; }
}

async function getYieldCurve() {
  try {
    const tlt = await getStockBars("TLT", 5);
    const shy = await getStockBars("SHY", 5);
    if (!tlt.length || !shy.length) return { signal: "normal" };
    const tltChange = (tlt[tlt.length-1].c - tlt[0].c) / tlt[0].c;
    const shyChange = (shy[shy.length-1].c - shy[0].c) / shy[0].c;
    if (tltChange < shyChange - 0.005) return { signal: "steepening" };
    if (tltChange > shyChange + 0.005) return { signal: "flattening" };
    return { signal: "normal" };
  } catch(e) { return { signal: "normal" }; }
}

async function getEarningsDate(ticker) {
  // OPT2: Cache for 6 hours — earnings dates don't change intraday
  // Was: raw Alpaca corporate actions call every scan per ticker (1,080 calls/hour)
  const _earningsCacheKey = `earnings:${ticker}`;
  const _earningsCached   = getCached(_earningsCacheKey, 6 * 60 * 60 * 1000);
  if (_earningsCached !== null && _earningsCached !== undefined) return _earningsCached;
  try {
    const today = getETTime().toISOString().split("T")[0];
    const end   = new Date(Date.now() + 60 * MS_PER_DAY).toISOString().split("T")[0];
    const data  = await alpacaGet(`/corporate_actions/announcements?ca_types=Earnings&symbols=${ticker}&since=${today}&until=${end}`, ALPACA_DATA);
    if (data && data.announcements && data.announcements.length > 0) {
      return setCache(_earningsCacheKey, data.announcements[0].ex_date || null);
    }
    return setCache(_earningsCacheKey, null);
  } catch(e) { return null; }
}

async function getAnalystActivity(ticker) {
  const cached = getCached('analyst:' + ticker);
  if (cached) return cached;
  try {
    const data = await alpacaGet(`/news?symbols=${ticker}&limit=10`, ALPACA_NEWS);
    const articles = data && data.news ? data.news : [];
    const upgrades   = [];
    const downgrades = [];
    const upgradeKW  = ["upgrade", "upgraded", "outperform", "overweight", "buy rating", "price target raised", "pt raised"];
    const downgradeKW= ["downgrade", "downgraded", "underperform", "underweight", "sell rating", "price target cut", "pt cut", "pt lowered"];
    for (const a of articles) {
      const text = (a.headline + " " + (a.summary || "")).toLowerCase();
      if (upgradeKW.some(k => text.includes(k)))   upgrades.push(a.headline);
      if (downgradeKW.some(k => text.includes(k))) downgrades.push(a.headline);
    }
    return setCache('analyst:' + ticker, { upgrades, downgrades,
      signal: upgrades.length > downgrades.length ? "bullish" : downgrades.length > upgrades.length ? "bearish" : "neutral",
      modifier: (upgrades.length - downgrades.length) * 5
    });
  } catch(e) { return { upgrades: [], downgrades: [], signal: "neutral", modifier: 0 }; }
}

async function getShortInterestSignal(ticker, bars) {
  // True short interest requires paid data feed
  // Approximate squeeze potential from: price momentum + volume spike + RSI
  try {
    if (!bars || bars.length < 10) return { squeezeRisk: "low", modifier: 0 };
    const recentVol  = bars.slice(-5).reduce((s, b) => s + b.v, 0) / 5;
    const avgVol     = bars.slice(-20).reduce((s, b) => s + b.v, 0) / 20;
    const volRatio   = avgVol > 0 ? recentVol / avgVol : 1;
    const priceMove  = bars.length >= 5 ? (bars[bars.length-1].c - bars[bars.length-5].c) / bars[bars.length-5].c : 0;
    // High volume + strong upward move = potential short squeeze
    if (volRatio > 2.5 && priceMove > 0.05)  return { squeezeRisk: "high",   modifier: 15 };
    if (volRatio > 1.5 && priceMove > 0.02)  return { squeezeRisk: "medium", modifier: 8  };
    return { squeezeRisk: "low", modifier: 0 };
  } catch(e) { return { squeezeRisk: "low", modifier: 0 }; }
}

// MACRO_EVENTS_2025 moved to top


function getUpcomingMacroEvents(daysAhead = 7) {
  // Compare date strings to avoid timezone/time-of-day issues
  const todayStr = getETTime().toISOString().split("T")[0]; // "2026-03-17"
  const todayDate = new Date(todayStr);
  const events = [];
  for (const ev of MACRO_EVENTS_2025) {
    const evDate = new Date(ev.date);
    const daysTo = Math.round((evDate - todayDate) / MS_PER_DAY);
    if (daysTo >= 0 && daysTo <= daysAhead) {
      events.push({ ...ev, daysTo });
    }
  }
  return events;
}

function getMacroCalendarModifier() {
  const events = getUpcomingMacroEvents(3);
  if (!events.length) return { modifier: 0, events: [] };
  const highImpact = events.filter(e => e.impact === "high");
  // Within 3 days of FOMC - reduce position sizing, avoid new entries day-of
  if (highImpact.length > 0) {
    const soonest = highImpact.sort((a, b) => a.daysTo - b.daysTo)[0];
    if (soonest.daysTo === 0) {
      // Fix 4: FOMC day-of modifier time-gated to pre-announcement window only.
      // The -25 suppression was firing all day — from open to close.
      // FOMC announces at 2:00pm ET. Meaningful uncertainty only in the 60min before.
      // 1:00pm-2:15pm ET: hard suppression (-25). Outside that window: normal caution (-8).
      // Post-2:15pm: FOMC reaction IS the trade — don't suppress, let scoring react.
      const etNow = getETTime();
      const etH   = etNow.getHours() + etNow.getMinutes() / 60;
      const inAnnouncementWindow = etH >= 13.0 && etH < 14.25; // 1:00pm–2:15pm ET
      if (inAnnouncementWindow) {
        return { modifier: -25, events, message: `${soonest.event} announcement imminent (1-2:15pm ET) - minimal new entries` };
      } else {
        return { modifier: -8, events, message: `${soonest.event} TODAY (outside announcement window) - normal caution` };
      }
    }
    if (soonest.daysTo <= 1) return { modifier: -15, events, message: `${soonest.event} tomorrow - reduced sizing` };
    if (soonest.daysTo <= 3) return { modifier: -8,  events, message: `${soonest.event} in ${soonest.daysTo} days - caution` };
  }
  return { modifier: 0, events };
}

async function getPreMarketData(ticker) {
  const cached = getCached('premarket:' + ticker);
  if (cached) return cached;
  try {
    // Get latest quote - pre-market activity shows in extended hours
    const snap = await alpacaGet(`/stocks/${ticker}/snapshot`, ALPACA_DATA);
    if (!snap) return null;
    const prevClose   = snap.prevDailyBar  ? snap.prevDailyBar.c  : null;
    const preMarket   = snap.minuteBar     ? snap.minuteBar.c     : null;
    const dailyOpen   = snap.dailyBar      ? snap.dailyBar.o      : null;
    if (!prevClose || !preMarket) return null;
    // V2.98 FIX: Use dailyBar.o (today's official open) as the gap reference after market open.
    // Before: used minuteBar.c (live intraday price) which drifts every scan.
    // Problem: QQQ gaps +2% at open, sells off to +0.1% by 9:24 AM.
    //          minuteBar.c shows 0.1% → gate reads 0.1% → gate does NOT fire.
    //          But the gap was real — it distorted RSI at open and that distortion persists.
    // Fix: dailyBar.o is the official 9:30 AM opening price. Immutable after open.
    //      If dailyBar.o unavailable (pre-market), fall back to minuteBar.c.
    // This ensures the gap gate stays active all day on a gap-up day regardless of pullbacks.
    const gapRef  = dailyOpen || preMarket; // prefer open price; fall back to current PM price
    const gapPct  = (gapRef - prevClose) / prevClose * 100;
    return setCache('premarket:' + ticker, { prevClose, preMarket, dailyOpen, gapPct: parseFloat(gapPct.toFixed(2)) });
  } catch(e) { return null; }
}

function checkVIXVelocity(currentVIX) {
  const _prevReal = _velPrevReal; _velPrevReal = _vixLastWasReal;   // 10/6: was the previous reading a real fetch?
  if (lastVIXReading === 0) { lastVIXReading = currentVIX; return false; }
  if (!VIX_LOWBASE_SUPPRESS && !_prevReal) {
    logEvent("warn", `[VIX] previous reading ${lastVIXReading} was not a real fetch (default/cache) — rebasing to ${currentVIX}, no alert`);
    lastVIXReading = currentVIX;
    return false;
  }
  // Sanity check: if previous reading was implausibly low (< 18) and current is normal,
  // this is almost certainly a data artifact (API timeout returning stale/default data).
  // Reset the baseline silently rather than firing a false black swan alert.
  // Real VIX rarely drops below 12 in modern markets; sub-18 at a 28+ VIX regime = corrupted.
  if (VIX_LOWBASE_SUPPRESS && lastVIXReading < 18 && currentVIX > lastVIXReading) {   // 10/6: legacy rule, OFF by default
    logEvent("warn", `[VIX] Suspicious low reading ${lastVIXReading} correcting to ${currentVIX} — data artifact, resetting baseline (no alert)`);
    lastVIXReading = currentVIX;
    return false;
  }
  const delta   = currentVIX - lastVIXReading;
  const prevVIX = lastVIXReading; // save before updating
  lastVIXReading = currentVIX;
  const fallPct = prevVIX > 0 ? (delta / prevVIX) : 0;

  // Black swan: VIX spiked 8+ points — close all positions + set flash crash cooldown
  if (delta >= 8) {
    state._vixSpikeAt = Date.now(); // V3.2: 48h cooldown on debit put re-entry after spike
    markDirty();
    logEvent("circuit", `VIX VELOCITY ALERT - jumped ${delta.toFixed(1)} points to ${currentVIX} - closing all positions`);
    return true;
  }

  // VIX falling >3% = market recovering = pause new put entries
  // Falling VIX means options premiums deflating - puts entered now lose value fast
  if (delta <= -1.0 && fallPct <= -0.03) {
    if (!vixFallingPause) logEvent("filter", `VIX falling (${delta.toFixed(1)} pts) - pausing new PUT entries until VIX stabilizes`);
    vixFallingPause = true;
  } else if (delta >= 0) {
    // VIX stable or rising - resume put entries
    if (vixFallingPause) logEvent("filter", `VIX stabilized - resuming PUT entries`);
    vixFallingPause = false;
  }
  return false;
}

function getVIXReversionDays(vix) {
  // Based on G&W empirical half-life estimates by VIX regime
  if (vix >= 40) return 8;   // extreme VIX reverts fastest (mean-pull strongest)
  if (vix >= 35) return 12;  // very elevated - expect 2-3 week reversion
  if (vix >= 30) return 18;  // elevated - 3-4 week typical reversion
  if (vix >= 25) return 25;  // moderately elevated
  return 40;                  // near normal - slow reversion
}

async function getEarningsQualityScore(ticker, bars) {
  try {
    if (!bars || bars.length < 30) return { score: 50, signal: "unknown" };
    const bigMoves = [];
    for (let i = 1; i < bars.length; i++) {
      const move = Math.abs((bars[i].c - bars[i-1].c) / bars[i-1].c * 100);
      if (move > 3) bigMoves.push({ move, direction: bars[i].c > bars[i-1].c ? 1 : -1 });
    }
    if (!bigMoves.length) return { score: 50, signal: "neutral" };
    const positiveMoves = bigMoves.filter(m => m.direction > 0).length;
    const score = Math.round((positiveMoves / bigMoves.length) * 100);
    return { score, signal: score >= 65 ? "positive" : score <= 35 ? "negative" : "mixed", bigMoves: bigMoves.length, positiveReactions: positiveMoves };
  } catch(e) { return { score: 50, signal: "unknown" }; }
}

// 10/6 (Harrison): Cboe prior-day closes for VIX / VIX9D / VIX3M. Fetched when there's no reference yet, or when
// VIXY's prior daily bar is NEWER than the reference (Cboe adds each close in the evening). Throttled to one try
// per 30 min; the first call after a restart is awaited so APEX never starts on the wrong scale.
function _refreshVixRef() {
  if (_vixRefInflight) return _vixRefInflight;
  if (Date.now() - _vixRefLastTry < 30 * 60000) return Promise.resolve(VIXCTX.getRef());
  _vixRefLastTry = Date.now();
  const get = async (url) => {
    try { const r = await withTimeout(fetch(url), 8000); return (r && r.ok) ? VIXCTX.parseCboeCsv(await r.text()) : null; }
    catch (_) { return null; }
  };
  _vixRefInflight = (async () => {
    const [vix, vix9d, vix3m] = await Promise.all([get(VIXCTX.FILES.vix), get(VIXCTX.FILES.vix9d), get(VIXCTX.FILES.vix3m)]);
    const nr = VIXCTX.buildRef({ vix, vix9d, vix3m });
    if (nr) {
      VIXCTX.setRef(nr); state._vixRef = nr; markDirty();
      logEvent("scan", `[VIX-REF] Cboe closes ${nr.asOf}: VIX ${nr.vix} | VIX9D ${nr.vix9d ?? "n/a"} | VIX3M ${nr.vix3m ?? "n/a"} | 9D/VIX ${nr.term9d ?? "n/a"} | VIX/3M ${nr.term3m ?? "n/a"}`);
    } else {
      logEvent("warn", "[VIX-REF] Cboe download failed — VIX stays on carry/legacy until it succeeds (retry in 30 min)");
    }
    return nr || VIXCTX.getRef();
  })().finally(() => { _vixRefInflight = null; });
  return _vixRefInflight;
}

async function getVIX() {
  // OPT-2: 60s TTL -- VIX at 30s granularity has zero trading value, saves 1 API call/scan
  if (Date.now() - _vixCache.ts < 60000) return _vixCache.value;
  // 10/6: ONE snapshot call (same budget as the old quotes/latest) gives VIXY now AND its prior close/date.
  const snap = await alpacaGet(`/stocks/VIXY/snapshot`, ALPACA_DATA);
  if (!snap || snap === ALPACA_CONN_DROP) return _vixCache.value;   // keep last known on error
  const q = snap.latestQuote || {}, tr = snap.latestTrade || {};
  const vixyNow  = (q.ap > 0 && q.bp > 0) ? (q.ap + q.bp) / 2 : (q.ap > 0 ? q.ap : (tr.p > 0 ? tr.p : null));
  // 12/27: the prior close is the newest daily bar until today's exists (VIXCTX.prevFromSnap)
  const _pv = VIXCTX.prevFromSnap(snap, new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }));
  const vixyPrev = _pv.prev, prevDate = _pv.date;
  if (!(vixyNow > 0)) return _vixCache.value;
  try {
    if (!VIXCTX.getRef() && state._vixRef) VIXCTX.setRef(state._vixRef);          // restore after a restart
    const ref = VIXCTX.getRef();
    if (VIX_ANCHOR_ENABLED && (!ref || (prevDate && ref.asOf < prevDate))) {
      const p = _refreshVixRef();
      if (!ref && !state._vixK) await p;                                           // first ever run: don't start on VIXY scale
    }
    const prevFamily = _vixLastReading ? _vixLastReading.family : null;
    const _opts = { enabled: VIX_ANCHOR_ENABLED, carryK: state._vixK };
    let r = VIXCTX.anchored(vixyNow, vixyPrev, prevDate, _opts);
    if (r.splitSuspect) {
      // A split doesn't move the stock market; a crash that doubles VIXY does. Cross-check SPY (rare extra call).
      let spyChg = null;
      try {
        const s = await alpacaGet(`/stocks/SPY/snapshot`, ALPACA_DATA);
        const sp = s && s.latestTrade && s.latestTrade.p, sc = s && s.prevDailyBar && s.prevDailyBar.c;
        if (sp > 0 && sc > 0) spyChg = (sp - sc) / sc * 100;
      } catch (_) {}
      if (spyChg != null && Math.abs(spyChg) >= 2) {
        r = VIXCTX.anchored(vixyNow, vixyPrev, prevDate, { ..._opts, noSplitCheck: true });   // REAL volatility
        logEvent("warn", `[VIX] VIXY ${(vixyNow / vixyPrev).toFixed(2)}x is split-shaped but SPY moved ${spyChg.toFixed(1)}% — treating as REAL volatility (VIX ${r.value})`);
        state._vixSplitPend = null;
      } else {
        // Commit the split-adjusted carry factor only after 3 consecutive confirming readings (a single bad quote
        // must not permanently rescale VIX), and only once per split.
        const pend = (state._vixSplitPend && state._vixSplitPend.f === r.splitFactor && state._vixSplitPend.d === prevDate)
          ? state._vixSplitPend : { f: r.splitFactor, d: prevDate, n: 0 };
        pend.n++; state._vixSplitPend = pend;
        if (pend.n >= 3 && r.kAdj > 0 && r.source === "carry(split-pending)") {
          state._vixK = { k: r.kAdj, ts: Date.now(), splitAdj: { f: r.splitFactor, d: prevDate } }; markDirty();
          logEvent("warn", `[VIX] split confirmed (${pend.n} readings) — carry factor rescaled by 1/${r.splitFactor}`);
        }
      }
    } else if (state._vixSplitPend) { state._vixSplitPend = null; }
    if (r.source === "anchored" && r.k > 0) { state._vixK = { k: r.k, ts: Date.now() }; }
    if (r.splitSuspect && (!state._vixSplitLogAt || Date.now() - state._vixSplitLogAt > 30 * 60000)) {
      state._vixSplitLogAt = Date.now();
      logEvent("warn", `[VIX] VIXY moved ${r.ratio.toFixed(3)}x vs prior close — treated as a ${r.splitFactor >= 1 ? "1:" + r.splitFactor : 1 / r.splitFactor + ":1"} split, not volatility. VIX ${r.value} via ${r.source}.`);
    }
    if (prevFamily && r.family !== prevFamily) {
      lastVIXReading = 0;   // units changed (VIX scale <-> VIXY price): rebase velocity instead of reading it as a spike
      logEvent("warn", `[VIX] source changed ${prevFamily} -> ${r.family} (${r.source}); velocity baseline reset`);
    }
    _vixLastReading = r;
    if (!state._vixLogAt || Date.now() - state._vixLogAt > 5 * 60000) {
      state._vixLogAt = Date.now();
      logEvent("scan", `[VIX] ${r.value} via ${r.source} | VIXY ${vixyNow.toFixed(2)} (prev ${vixyPrev ?? "?"} @ ${prevDate ?? "?"})`);
    }
    if (r.value > 0) { _vixCache = { value: r.value, ts: Date.now() }; _vixLastWasReal = true; }
  } catch (e) {
    _vixCache = { value: parseFloat(vixyNow.toFixed(2)), ts: Date.now() }; _vixLastWasReal = true;   // legacy fallback
  }
  return _vixCache.value;
}
function getVixFields() { try { return VIXCTX.fields(_vixLastReading); } catch (_) { return {}; } }

// Real CBOE ^VIX daily closes — the IV-Rank baseline (pairs with VIX_DAILY_SEED in constants).
// Fetched once per trading day so IVR ranks the current REAL VIX close against a REAL one-year
// VIX window. Deliberately separate from getVIX() (10/6: Cboe-anchored VIX estimate for the risk gates) so
// the rank is real-vs-real and units-correct. Returns numeric closes oldest→newest, or null on
// any failure/garbage — the caller then keeps the existing seeded _vixDaily (self-healing).
async function getVIXDailyCloses(limit = 252) {
  try {
    const resp = await withTimeout(fetch(VIX_HISTORY_URL), 8000);
    if (!resp || !resp.ok) return null;
    const text = await resp.text();
    if (!text || text.length < 100) return null;
    const lines = text.trim().split(/\r?\n/);
    if (lines.length < 60) return null;                       // need a genuine history, not an error page
    const closes = [];
    for (let i = 1; i < lines.length; i++) {                  // skip header row
      const c = parseFloat((lines[i].split(',')[4]));
      if (Number.isFinite(c) && c > 0 && c < 200) closes.push(parseFloat(c.toFixed(2)));
    }
    if (closes.length < 60) return null;
    return closes.slice(-limit);
  } catch (e) {
    logEvent("scan", `[IVR] CBOE VIX history fetch failed: ${e.message} — keeping existing _vixDaily`);
    return null;
  }
}

function setMarketContext(ctx) { marketContext = ctx; }
module.exports = {
  getCached, setCache, getMacroNews, getMacroForReports, getFearAndGreed, getMarketBreadth, computeBreadthLab,
  getSyntheticPCR, getVolTermStructure, getCBOESKEW, getSentimentSignal,
  getDXY, getYieldCurve, getEarningsDate, getNewsForTicker, analyzeNews, getMarketauxNews, mxAllow, mxRefused, mxUsage, MX_BUDGET, MX_TICKER_MAX, MX_TICKER_TTL, MX_RETRY_MS,
  scoreArticle, hasWord, getAnalystActivity, getShortInterestSignal,
  getUpcomingMacroEvents, getMacroCalendarModifier, getPreMarketData,
  checkVIXVelocity, getVIXReversionDays, getVIX, getVixFields, getVIXDailyCloses, setMarketContext, registerMacroCallbacks,
};
