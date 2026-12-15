// execution.js — ARGO V3.2
// Order execution: credit spreads, debit spreads, single-leg options.
// Handles order submission, fill confirmation, position state updates.
'use strict';

let dryRunMode = false; // set by scanner via setDryRunMode()
function setDryRunMode(v) { dryRunMode = v; }
const fmt = (n) => '$' + (n||0).toFixed(2);
const MAX_LOSS_PER_TRADE = 900;
const MAX_CONTRACTS = 1;   // 6/30 (Harrison): 3→1. Single contract per position keeps per-leg heat minimal so twin-entry pairs aren't throttled by MAX_HEAT; also makes the same-week vs standard legs directly comparable (equal contract count).
const VIX_REDUCE50 = 35;
const VIX_REDUCE25 = 28;

const { alpacaGet, alpacaPost, alpacaDelete, getStockBars } = require('./broker');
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
const { state, logEvent, markDirty, saveStateNow, dataGatherActive }          = require('./state');
const { calcGreeks, getETTime,
        openRisk, heatPct, getDeployableCash, effectiveHeatCap,
        calcCreditSpreadTP , sipOpenRisk,
  totalCap
}                                 = require('./signals');
const { CAPITAL_FLOOR, MIN_OPTION_PREMIUM, MIN_OI,
        MAX_SPREAD_PCT, EARLY_SPREAD_PCT, TARGET_DELTA_MIN,
        TARGET_DELTA_MAX, MONTHLY_BUDGET, INDIVIDUAL_STOCKS_ENABLED,
        WATCHLIST, ALPACA_OPT_SNAP, ALPACA_OPTIONS, OPTION_FEED,
        MAX_HEAT, STOP_LOSS_PCT, TAKE_PROFIT_PCT, DATA_GATHER_MODE,
        MR_SCALP_TARGET_DTE = 1, MR_SCALP_DELTA = 0.42,
        BREAK_DELTA = 0.70, BREAK_DELTA_MIN = 0.55, BREAK_DELTA_MAX = 0.85, BREAK_TARGET_DTE = 7,
        TREND_DELTA = 0.65, TREND_DELTA_MIN = 0.55, TREND_DELTA_MAX = 0.75, TREND_TARGET_DTE = 60, TREND_RISK_BUDGET = 0.01,
        ITREND_DELTA = 0.50, ITREND_DELTA_MIN = 0.42, ITREND_DELTA_MAX = 0.60, ITREND_TARGET_DTE = 14,
        ITREND_COST_SELECT = false, ITREND_SELECT_DTE_MIN = 1, ITREND_SELECT_DTE_MAX = 21, ITREND_SELECT_HOLD_MIN = 20, ITREND_SELECT_STRIKE_BAND = 0.02, EODM_HOLD_MIN = 28,
        VOL_INFRA_ENABLED = false, CHAIN_RETAIN_ENABLED = false, CHAIN_RETAIN_MAX = 60,
        SLIPPAGE_LOG_ENABLED = false, DECISION_SPLIT_LOG = false,
        SPREAD_COST_LOG = false, FEASIBILITY_ENABLED = false, FEASIBILITY_ENFORCE = false,
        FEASIBILITY_MAX_RATIO = 1.0, FEASIBILITY_HOLD_MIN = 20, FLAT_SIZING_ENABLED = false,
        GEX_V2_ENABLED = true, GEX_V2_MAX_EXPIRIES = 6, GEX_V2_MAX_DAYS = 35, GEX_V2_STRIKE_BAND = 0.05, GEX_V2_SNAP_CONCURRENCY = 6,
        ITREND_ADX_SIZE_ENABLED = false, ITREND_ADX_SIZE_MIN = 40, ITREND_ADX_SIZE_CONTRACTS = 2, GEX_V2_INCLUDE_MONTHLY = false,
        GEX_0DTE_MODE = "live",
        TREND_SIZE_AT_STOP = false, TREND_MAX_RISK_PCT = 0.03, TREND_ATR_STOP_MULT = 3.5, TREND_USTOP_FLOOR = 0.20, TREND_USTOP_CEIL = 0.55,
}                                          = require('./constants');
const { confirmPendingOrder } = require('./closeEngine');
const { writeJournalEntry } = require('./state');
const { getDTEExitParams } = require('./exitEngine');

// ─── Injected dependencies ───────────────────────────────────────
let _dryRunMode    = false;
let _sendAlert     = async () => {};
let _syncCash      = async () => {};
let _checkFilters  = () => ({ allowed: true });
let _getDrawdown   = () => ({ level: 'normal', sizeMult: 1 });

function initExecution({ dryRunMode, sendAlert, syncCash,
                         checkAllFilters, getDrawdownProtocol } = {}) {
  if (dryRunMode      !== undefined) _dryRunMode   = dryRunMode;
  if (sendAlert)      _sendAlert   = sendAlert;
  if (syncCash)       _syncCash    = syncCash;
  if (checkAllFilters) _checkFilters = checkAllFilters;
  if (getDrawdownProtocol) _getDrawdown = getDrawdownProtocol;
}

function bsStrikeForDelta(price, targetDelta, T, sigma, optionType = "put", r = 0.05) {
  const d = Math.max(0.01, Math.min(0.99, targetDelta));
  const q = Math.min(d, 1 - d);
  const t = Math.sqrt(-2 * Math.log(q));
  const normInvD = (d < 0.5 ? -1 : 1) * (t - (2.515517 + 0.802853*t + 0.010328*t*t) /
                   (1 + 1.432788*t + 0.189269*t*t + 0.001308*t*t*t));
  const d1 = optionType === "put" ? -normInvD : normInvD;
  const lnSK = d1 * sigma * Math.sqrt(T) - (r + sigma*sigma/2) * T;
  const strikeRaw = price * Math.exp(-lnSK);
  const inc = price < 200 ? 0.5 : 1;
  return Math.round(strikeRaw / inc) * inc;
}

async function getOptionsPrice(symbol) {
  try {
    const data = await alpacaGet(`/options/snapshots?symbols=${symbol}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP);
    if (!data || !data.snapshots || !data.snapshots[symbol]) return null;
    const snap  = data.snapshots[symbol];
    const quote = snap.latestQuote || snap.latest_quote || snap.quote || {};
    const bid   = parseFloat(quote.bp || quote.bid_price || quote.b || 0);
    const ask   = parseFloat(quote.ap || quote.ask_price || quote.a || 0);
    return bid > 0 && ask > 0 ? (bid + ask) / 2 : null;
  } catch(e) { return null; }
}

// Two open contracts on the same ticker+optionType+expiry within this many strikes are the SAME
// trade, not two signals. Twin-leg legs differ by EXPIRY so they are unaffected.
const MIN_STRIKE_DISTINCT = 5;

// 10/7 (Harrison): ONE definition of the delta window an entry will ACCEPT, used by both findContract (selection) and
// executeTrade (final check). They used to disagree: findContract picked the strike closest to the target from its own
// wider window, then executeTrade rejected it if it sat a hair outside the acceptance band. mr-fade targets 0.42 = the
// TOP of its 0.22-0.42 band, so whenever the closest strike was 0.427 the whole trade was discarded (~40% of mr-fade
// FIRE decisions in recent logs). Now findContract only SELECTS among strikes the entry will accept.
function _acceptDeltaRange(stock) {
  const min = (stock && stock._straddle) ? 0.40 : (stock && (stock._iTrend || stock._eodMom)) ? ITREND_DELTA_MIN : (stock && stock._isTrend) ? TREND_DELTA_MIN : (stock && stock._structBreak) ? BREAK_DELTA_MIN : TARGET_DELTA_MIN;
  const max = (stock && stock._straddle) ? 0.60 : (stock && (stock._iTrend || stock._eodMom)) ? ITREND_DELTA_MAX : (stock && stock._isTrend) ? TREND_DELTA_MAX : (stock && stock._structBreak) ? BREAK_DELTA_MAX : TARGET_DELTA_MAX;
  return [min, max];
}

// 10/15: a successful GEX fetch (every ~2 min per ticker) is logged only when its shape changes, or every 15 min.
// Failures still log every time.
const _gexFetchSig = new Map();
function _gexFetchLog(ticker, sig, msg) {
  const p = _gexFetchSig.get(ticker), now = Date.now();
  if (!p || p.sig !== sig || now - p.at >= 15 * 60000) { _gexFetchSig.set(ticker, { sig, at: now }); logEvent("scan", msg); }
}

async function findContract(ticker, optionType, targetDelta, targetDTE, vix, stock, fixedExpiry = null) {
  try {
    const today = getETTime();
    const sigma = (stock && stock._realIV && stock._realIV > 0.05) ? stock._realIV : vix / 100;
    const T     = Math.max(0.01, targetDTE / 365);

    const targetStrike = bsStrikeForDelta(stock ? stock.price || 0 : 0, targetDelta, T, sigma, optionType);
    if (!targetStrike || targetStrike <= 0) return null;

    let fetchMin, fetchMax;
    // 10/28: cost-based selection (intraday-trend only) — wide DTE window, narrow strike band, cheapest exposure wins
    const _costSel = !fixedExpiry && !!(stock && (stock._iTrend || stock._eodMom)) && ITREND_COST_SELECT === true;   // 10/29: + end-of-day momentum
    const _etToday = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });   // YYYY-MM-DD (ET)
    let _strikeQ = "";
    if (_costSel) {
      const _d0 = (k) => { const t = new Date(Date.parse(_etToday + "T12:00:00Z") + k * 86400000); return t.toISOString().slice(0, 10); };
      fetchMin = _d0(Math.max(1, ITREND_SELECT_DTE_MIN));   // never 0DTE
      fetchMax = _d0(ITREND_SELECT_DTE_MAX);
      const _spot = stock ? (stock.price || 0) : 0;
      if (_spot > 0) _strikeQ = `&strike_price_gte=${(_spot * (1 - ITREND_SELECT_STRIKE_BAND)).toFixed(2)}&strike_price_lte=${(_spot * (1 + ITREND_SELECT_STRIKE_BAND)).toFixed(2)}`;
    } else if (fixedExpiry) {
      fetchMin = fixedExpiry;
      fetchMax = fixedExpiry;
    } else {
      // 6/30: band-aware window. Same-week profile (small targetDTE) → 0-8 DTE. Monthly profile → ±10 (30-50).
      // 8/03: biweekly gets an EXPLICIT 9-16 window. The generic targetDTE±10 would give 3-23,
      // which overlaps the same-week band and would let the two legs resolve to the same contract.
      const _isBiweekly = targetDTE > 10 && targetDTE <= 20;
      // 8/14: TIGHTEN THE SHORT WINDOW. targetDTE<=10 used to open a 0-8 day window, and because the
      // contract sort ranks by STRIKE distance first (DTE only breaks ties within a cent), a "3 DTE"
      // request could fill anywhere from 0 to 8 days — a 5x spread in rung-reachability masquerading
      // as one treatment. +/-2 pins it. The floor of 1 deliberately excludes 0DTE: at 2:30pm a 0DTE
      // contract loses ~3.4% to theta in the fast-cut's first six minutes, so it would trip the +3%
      // bar on decay alone with no adverse price move at all.
      const minDays = _isBiweekly ? 9 : (targetDTE <= 10 ? Math.max(1, targetDTE - 2) : Math.max(0, targetDTE - 10));
      const maxDays = _isBiweekly ? 16 : (targetDTE <= 10 ? targetDTE + 2 : Math.min(120, targetDTE + 10));
      fetchMin = new Date(today.getTime() + minDays * 86400000).toISOString().split("T")[0];
      fetchMax = new Date(today.getTime() + maxDays * 86400000).toISOString().split("T")[0];
    }

    const baseUrl = `/options/contracts?underlying_symbol=${ticker}&expiration_date_gte=${fetchMin}&expiration_date_lte=${fetchMax}&type=${optionType}&limit=200${_strikeQ}`;
    let allC = [], tok = null, pages = 0;
    do {
      const pg = await alpacaGet(tok ? `${baseUrl}&page_token=${tok}` : baseUrl, ALPACA_OPTIONS);
      if (!pg || !pg.option_contracts) break;
      allC = allC.concat(pg.option_contracts);
      tok = pg.next_page_token || null;
      pages++;
    } while (tok && pages < 5);

    if (!allC.length) {
      logEvent("filter", `${ticker} findContract: no contracts ${fetchMin}->${fetchMax}`);
      return null;
    }

    allC.sort((a, b) => {
      const da = Math.abs(parseFloat(a.strike_price) - targetStrike);
      const db = Math.abs(parseFloat(b.strike_price) - targetStrike);
      if (Math.abs(da - db) > 0.01) return da - db;
      const aDTE = Math.round((new Date(a.expiration_date) - today) / 86400000);
      const bDTE = Math.round((new Date(b.expiration_date) - today) / 86400000);
      return Math.abs(aDTE - targetDTE) - Math.abs(bDTE - targetDTE);
    });

    const _evalN = _costSel ? 100 : 50;   // 10/28: ~3-4 strikes x every expiry in the window
    if (_costSel) allC = allC.filter(c => String(c.expiration_date) > _etToday);   // belt and braces: no 0DTE
    const symbols = allC.slice(0, _evalN).map(c => c.symbol);
    const batches = [];
    for (let i = 0; i < symbols.length; i += 25) batches.push(symbols.slice(i, i+25).join(","));
    const snapResults = await Promise.all(
      batches.map(b => alpacaGet(`/options/snapshots?symbols=${b}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP).catch(() => null))
    );
    const snaps = snapResults.reduce((acc, r) => ({ ...acc, ...(r?.snapshots || {}) }), {});

    const deltaMin = Math.max(0.05, targetDelta - 0.12);
    const deltaMax = Math.min(0.65, targetDelta + 0.12);

    let _best = null, _bestDist = Infinity, _bestRawIV = 0;   // BUG-1 fix: closest-to-target delta
    // 8/11 ITEM 1: RETAIN THE CHAIN. Every contract below is already priced, greeked and quoted;
    // the loop kept ONE and dropped the rest. Collecting them costs nothing extra on the wire and
    // yields the IV surface — skew across strikes, term structure across expiries.
    const _chainRows = [];
    let _ivWin = { withIV: 0, total: 0 };   // Q3.1: measure indicative-feed IV coverage across the evaluated window
    let _cBest = null, _cBestScore = Infinity, _cRef = null, _cRefDist = Infinity;   // 10/28: cheapest + the old-rule reference
    const _holdMin = (stock && stock._eodMom) ? EODM_HOLD_MIN : ITREND_SELECT_HOLD_MIN;   // 10/29: EOD trade holds ~28 min to the close
    const _holdFrac = Math.max(1, _holdMin) / 390;
    for (const c of allC.slice(0, _evalN)) {
      const snap = snaps[c.symbol];
      if (!snap) continue;
      const q   = snap.latestQuote || {};
      const g   = snap.greeks || {};
      const bid = parseFloat(q.bp || 0);
      const ask = parseFloat(q.ap || 0);
      const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : 0;
      if (mid <= 0) continue;
      const delta = Math.abs(parseFloat(g.delta || 0));
      if (delta < deltaMin || delta > deltaMax) continue;
      const strike = parseFloat(c.strike_price);
      const expDTE = Math.round((new Date(c.expiration_date) - today) / 86400000);
      // Cap derives from the requested band: a same-week request (targetDTE<=10) caps at 8; a standard
      // request caps at 55 (covers 30-50). Keeps each twin-entry leg inside its own band.
      // 8/03: biweekly caps at 16 so it cannot drift up into the standard band.
      const _bwBand = targetDTE > 10 && targetDTE <= 20;
      const _swingBand = targetDTE > 45;   // 9/02 FIX: trend-swing (60-DTE, ±15) was hitting the 55 standard cap
                                           // and NEVER filling — the gate passed but every 57-58DTE contract got skipped.
      const DTE_ENTRY_CAP = _costSel ? ITREND_SELECT_DTE_MAX : (targetDTE <= 10 ? 8 : (_bwBand ? 16 : (_swingBand ? (targetDTE + 15) : 55)));
      const _bandName = targetDTE <= 10 ? "same-week" : (_bwBand ? "biweekly" : (_swingBand ? "swing" : "standard"));
      if (expDTE > DTE_ENTRY_CAP) {
        logEvent("filter", `${ticker} findContract: skipping $${strike} ${expDTE}DTE — exceeds ${DTE_ENTRY_CAP}DTE entry cap (${_bandName} band)`);
        continue;
      }
      const _rawIV = parseFloat(snap.impliedVolatility || 0);   // Q3.1: raw feed IV (pre sigma-fallback)
      _ivWin.total++; if (_rawIV > 0) _ivWin.withIV++;

      // 8/11 ITEM 1: capture EVERY evaluated contract. Raw IV only — never the sigma fallback,
      // or the surface fills with a VIX-derived constant posing as a per-strike measurement.
      if (CHAIN_RETAIN_ENABLED && _chainRows.length < CHAIN_RETAIN_MAX) {
        _chainRows.push({
          symbol: c.symbol, strike, dte: expDTE,
          delta: parseFloat(g.delta || 0), iv: _rawIV > 0 ? _rawIV : null,
          bid, ask, mid: parseFloat(mid.toFixed(2)),
          spreadPct: ask > 0 ? (ask - bid) / ask : null,
          oi: parseInt(snap.openInterest || 0),
          theta: parseFloat(g.theta || 0), gamma: parseFloat(g.gamma || 0), vega: parseFloat(g.vega || 0),
        });
      }
      const _dist = Math.abs(delta - targetDelta);
      const [_accMin, _accMax] = _acceptDeltaRange(stock);   // 10/7: select only what executeTrade will accept
      // 10/28: cost per unit of exposure for the planned hold. Needs a real quote and a real (negative) theta.
      const _mkCand = () => ({
          symbol: c.symbol, strike, expDate: c.expiration_date, expDays: expDTE, premium: parseFloat(mid.toFixed(2)),
          bid, ask, spread: ask > 0 ? (ask - bid) / ask : 1,
          greeks: { delta: parseFloat(g.delta || 0).toFixed(3), theta: parseFloat(g.theta || 0).toFixed(3),
                    gamma: parseFloat(g.gamma || 0).toFixed(4), vega: parseFloat(g.vega || 0).toFixed(3) },
          oi: parseInt(snap.openInterest || 0), iv: parseFloat(snap.impliedVolatility || sigma) });
      if (_costSel && delta >= _accMin && delta <= _accMax && bid > 0 && ask > bid) {
        const _th = parseFloat(g.theta || 0);
        if (_th < 0 && expDTE >= Math.max(1, ITREND_SELECT_DTE_MIN)) {
          const _score = ((ask - bid) + Math.abs(_th) * _holdFrac) / delta;   // $ per share of underlying exposure
          if (_score < _cBestScore) { _cBestScore = _score; _cBest = { ..._mkCand(), _costPerShare: _score, _rawIV }; }
          // reference: what the old fixed rule would have bought (closest delta inside the old 9-16 DTE band)
          if (expDTE >= 9 && expDTE <= 16 && _dist < _cRefDist) { _cRefDist = _dist; _cRef = { symbol: c.symbol, expDays: expDTE, strike, score: _score, spread: ask - bid, premium: mid }; }
        }
      }
      if (delta >= _accMin && delta <= _accMax && _dist < _bestDist) {
        _bestDist = _dist;
        _bestRawIV = _rawIV;
        _best = {
          symbol:  c.symbol,
          strike,
          expDate: c.expiration_date,
          expDays: expDTE,
          premium: parseFloat(mid.toFixed(2)),
          bid, ask,
          spread:  ask > 0 ? (ask - bid) / ask : 1,
          greeks:  { delta: parseFloat(g.delta || 0).toFixed(3),
                     theta: parseFloat(g.theta || 0).toFixed(3),
                     gamma: parseFloat(g.gamma || 0).toFixed(4),
                     vega:  parseFloat(g.vega  || 0).toFixed(3) },
          oi:      parseInt(snap.openInterest || 0),
          iv:      parseFloat(snap.impliedVolatility || sigma),
        };
      }
    }

    // 10/28: cost-based selection wins when it found a priced candidate; otherwise the closest-delta pick stands
    if (_costSel) {
      if (_cBest) {
        const _rawSel = _cBest._rawIV; delete _cBest._rawIV;
        _best = _cBest; _bestRawIV = _rawSel;
        const _f = (v) => "$" + v.toFixed(3);
        const _ref = _cRef ? ` vs old rule ${_cRef.expDays}DTE $${_cRef.strike} ${_f(_cRef.score)}/sh (saves ~$${Math.max(0, (_cRef.score - _cBestScore) * 100 * Math.abs(parseFloat(_best.greeks.delta))).toFixed(2)}/contract)` : " (no old-rule contract in the chain to compare)";
        logEvent("filter", `[ITREND-SELECT] ${ticker} ${optionType.toUpperCase()} → ${_best.expDays}DTE $${_best.strike} Δ${Math.abs(parseFloat(_best.greeks.delta)).toFixed(2)} mid $${_best.premium} spread $${(_best.ask - _best.bid).toFixed(2)} θ${_best.greeks.theta}/day | cost ${_f(_cBestScore)}/share of exposure for ${_holdMin}min${_ref}`);
      } else {
        logEvent("filter", `[ITREND-SELECT] ${ticker} ${optionType.toUpperCase()} — no priced candidate with theta in ${fetchMin}..${fetchMax}; using closest-delta pick${_best ? ` ${_best.expDays}DTE $${_best.strike}` : " (none)"}`);
      }
    }

    if (_best) {
      // 8/11 ITEM 1+3: collapse the retained chain into surface stats and stash on the chosen
      // contract. Wrapped — a surface failure must never block an otherwise valid trade.
      // 8/12: WRITE _realIV AT THE SOURCE. It was only assigned at scanner.js:2820, inside the
      // options prefetch gated on `scored.length > 0`. findContract has FOUR call sites and runs
      // constantly regardless of whether anything clears the floor — so on a session where nothing
      // scores, _realIV stayed empty all day and the VRP was suppressed even though [IV-COVERAGE]
      // was reporting 100% real feed IV on every single scan. Setting it here covers every path.
      if (stock && _bestRawIV > 0) stock._realIV = _bestRawIV;

      if (CHAIN_RETAIN_ENABLED && VOL && _chainRows.length) {
        try {
          _best._surface = VOL.surfaceStats(_chainRows);
          _best._chainN  = _chainRows.length;
          if (!state._chainSnaps) state._chainSnaps = [];
          // 8/24: throttle to ~1/min per (ticker,side,DTE) and hold a full session. The old 400-cap
          // FIFO'd all but the last ~45min out before the EOD flush — the whole trading day was
          // computed and discarded, leaving volsurface unusable for backtesting (only ~2:45-3:30pm
          // survived). ~1/min x ~12 keys x 390min ~= 4.7k rows; cap 6000 keeps the day. In-memory only.
          if (!state._chainSnapLast) state._chainSnapLast = {};
          const _csKey = `${ticker}|${optionType}|${targetDTE}`;
          if ((Date.now() - (state._chainSnapLast[_csKey] || 0)) >= 60000) {
            state._chainSnapLast[_csKey] = Date.now();
            try { require('./state').rolloverBuffers(); } catch (_) {}   // 10/7: never append to a prior day's buffer
            if (!state._chainSnaps) state._chainSnaps = [];
            state._chainSnaps.push({ ts: Date.now(), ticker, side: optionType, targetDTE, rows: _chainRows });
            if (state._chainSnaps.length > 6000) state._chainSnaps.shift();
          }
          // 8/24: stash the chain BY SIDE so GEX (dealer-gamma regime) can be computed from both
          // sides at telemetry time. findContract runs per-side, so each pass fills one side.
          // 8/24 (panel): only NEAR-TERM chains feed GEX — 0DTE gamma drives intraday pinning; the
          // 40-DTE standard leg's chain gives a different, wrong regime. Tag the DTE so the scanner
          // nets calls+puts from the SAME expiry only (mixing expiries = meaningless net GEX).
          const _cdte = (_chainRows[0] && _chainRows[0].dte != null) ? _chainRows[0].dte : null;
          // 10/6 (Harrison): BUG FIX — this pre-v2 path wrote ONE side's single-expiry chain (~24 rows) over GEX v2's
          // full-book chain whenever a short-dated contract was evaluated, so GEX mixed full-book calls with a sliver of
          // puts until the next v2 fetch (10/2 QQQ: 186 corrupted readings, regime swinging +2,000M <-> -950M). Only
          // write here when the stored chain is NOT from v2 (i.e., v2 is off or fell back to v1).
          const _isV2Chain = !!(state._gexChain && state._gexChain[ticker] && state._gexChain[ticker].v2);
          // 10/28: a cost-selection chain spans many expiries — never let it stand in for a single-expiry GEX chain
          if (_cdte != null && _cdte <= 7 && !_isV2Chain && !_costSel) {
            if (!state._gexChain) state._gexChain = {};
            if (!state._gexChain[ticker]) state._gexChain[ticker] = {};
            state._gexChain[ticker][optionType] = { rows: _chainRows, dte: _cdte, spot: (stock && (stock.price || stock.lastPrice)) || 0, ts: Date.now() };
          }
        } catch (_sErr) {
          logEvent("scan", `[SURFACE] ${ticker} surface failed — ${_sErr.message} (trade unaffected)`);
        }
      }
      // Q3.1: track whether the indicative feed returned real IV for the contract we would actually use.
      if (!state._ivCoverage) state._ivCoverage = { withIV: 0, total: 0 };
      state._ivCoverage.total++; if (_bestRawIV > 0) state._ivCoverage.withIV++;
      const _covPct = (100 * state._ivCoverage.withIV / state._ivCoverage.total).toFixed(0);
      // 10/15: on change (feed IV present/missing) or every 15 min per ticker — was every call (3,198 lines on 10/15)
      if (!state._ivCovLog) state._ivCovLog = {};
      const _icK = ticker + "|" + (_bestRawIV > 0 ? "iv" : "miss"), _icP = state._ivCovLog[ticker];
      if (!_icP || _icP.k !== _icK || Date.now() - _icP.at >= 15 * 60000) {
        state._ivCovLog[ticker] = { k: _icK, at: Date.now() };
        logEvent("filter", `[IV-COVERAGE] ${ticker} chosen ${_bestRawIV > 0 ? `feed IV ${_bestRawIV.toFixed(3)}` : "feed IV MISSING (realized-vol proxy)"} | window ${_ivWin.withIV}/${_ivWin.total} | session ${_covPct}% (${state._ivCoverage.withIV}/${state._ivCoverage.total})`);
      }
      logEvent("filter", `${ticker} findContract: ${optionType} $${_best.strike} | ${_best.expDays}DTE | delta${Math.abs(parseFloat(_best.greeks.delta)).toFixed(3)} | $${_best.premium} | target delta${targetDelta} strike $${targetStrike} (closest in-window)`);
      // ── MATERIAL-DISTINCTNESS GATE (7/28) ────────────────────────────────────────────────
      // With data-gather live, scanner's same-ticker-same-direction block is BYPASSED by design
      // (state._dataGatherMode overrides DATA_GATHER_MODE=false), so consecutive signals can stack
      // near-identical contracts. 7/28: QQQ 701C and 702C, SAME expiry 9/04, both ~37 DTE, both
      // score 95 — one idea bought twice for double the premium, together -$127. That is not a
      // second data point, it is the same trade. The twin-leg A/B is preserved because its legs
      // use DIFFERENT expiries (sameweek vs standard); only same-expiry near-strikes are rejected.
      const _dupOpen = (state.positions || []).find(p =>
        p.ticker === ticker
        && p.optionType === optionType
        && String(p.expDate || "") === String(_best.expDate || "")
        && Math.abs((parseFloat(p.strike) || 0) - (parseFloat(_best.strike) || 0)) <= MIN_STRIKE_DISTINCT
      );
      if (_dupOpen) {
        logEvent("filter", `${ticker} findContract: ${optionType} $${_best.strike} exp ${_best.expDate} REJECTED — within ${MIN_STRIKE_DISTINCT} strikes of open ${_dupOpen.contractSymbol || _dupOpen.strike} (same expiry; one idea, not two)`);   // 10/28: was an empty message — the block was invisible
        return null;
      }

      return _best;
    }

    logEvent("filter", `${ticker} findContract: no valid ${optionType} found (target delta${targetDelta} strike $${targetStrike} window ${fetchMin}->${fetchMax})`);
    return null;
  } catch(e) {
    logEvent("error", `findContract(${ticker}): ${e.message}`);
    return null;
  }
}

function calcPositionSize(premium, score, vix) {
  const recentTrades = (state.closedTrades || []).slice(-30);   // BUG-3 fix: closedTrades is push-ordered (oldest-first); slice(-30) = newest 30. Was slice(0,30) = OLDEST 30, so Kelly never saw recent performance.
  let kellyBase;

  const totalFills = (state.dataQuality || {}).realTrades || 0;
  const preCalibration = totalFills < 30;

  if (recentTrades.length >= 10) {
    const wins    = recentTrades.filter(t => t.pnl > 0);
    const losses  = recentTrades.filter(t => t.pnl <= 0);
    const winRate = wins.length / recentTrades.length;
    const avgWin  = wins.length   ? wins.reduce((s,t) => s+t.pnl,0) / wins.length   : TAKE_PROFIT_PCT * premium * 100;
    const avgLoss = losses.length ? Math.abs(losses.reduce((s,t) => s+t.pnl,0) / losses.length) : STOP_LOSS_PCT * premium * 100;
    const payoff  = avgLoss > 0 ? avgWin / avgLoss : 1;
    const kelly   = winRate - (1 - winRate) / payoff;
    kellyBase     = Math.max(0.05, Math.min(preCalibration ? 0.12 : 0.25, kelly * 0.5));
  } else {
    kellyBase = preCalibration ? 0.07 : 0.08;
  }

  const preCalibCap = preCalibration ? 3 : 99;
  // 8/11 ITEM 5: FLAT SIZING. convictionMult scaled the bet by the entry score (1.25x at >=85
  // down to 0.60x below 70). The score correlates -0.07..-0.19 with winning, so weighting size by
  // it adds variance with no expected return — flat strictly dominates. It compounded a second
  // error: puts skew high on this scorer, so the side holding the most points was sized UP by a
  // multiplier carrying no information. Kelly is negative at 37%/1.36x regardless — size to
  // gather signal, not to bet. Flag-gated so the old behaviour is one edit away.
  const convictionMult = FLAT_SIZING_ENABLED
    ? 1.0
    : (score >= 85 ? 1.25 : score >= 75 ? 1.0 : score >= 70 ? 0.80 : 0.60);

  const etNow  = getETTime();
  const minsSinceOpen = (etNow.getHours() - 9) * 60 + etNow.getMinutes() - 30;
  const openingMult   = minsSinceOpen < 30 ? 0.75 : 1.0;

  const vixMult = vix >= 40  ? 0.35
                : vix >= 35  ? 0.60
                : 1.0;

  const ddMult = (_getDrawdown()?.sizeMultiplier) || (_getDrawdown()?.sizeMult) || 1.0;

  const effectiveFraction = kellyBase * convictionMult * vixMult * ddMult * openingMult;
  const maxCost           = Math.min(
    state.cash * effectiveFraction,
    state.cash * 0.20,
    MAX_LOSS_PER_TRADE / STOP_LOSS_PCT
  );

  const contracts = Math.max(1, Math.min(Math.min(MAX_CONTRACTS, preCalibCap), Math.floor(maxCost / (premium * 100))));

  const singleContractCost = premium * 100;
  const riskCap = MAX_LOSS_PER_TRADE / STOP_LOSS_PCT;
  if (singleContractCost > riskCap) {
    if (score >= 85 && singleContractCost < state.cash * 0.20 && premium < 25) {
      return 1;
    }
    return 0;
  }

  return contracts;
}

async function executeTrade(stock, price, score, scoreReasons, vix, optionType = "call", isMeanReversion = false, sizeMod = 1.0, dteBand = null, targetCost = null, signalId = null) {
  // 10/5 (Harrison): observe-only window (3:15-4:00 ET) — scan keeps running for telemetry, but NO entries.
  // Checks the CLOCK as well as the flag: if the watchdog force-resets a stuck scan, two scans can overlap and
  // one can clear the flag while the other is still past 3:15. The clock check can't be cleared. (Before this
  // change no entry could ever happen after 3:15 — scans stopped there — so refusing by clock removes nothing.)
  // 11/25 (Harrison): the options side had no market calendar (weekday + clock only). No option entry on a holiday, and none on
  // an early-close day: the 3:45 flatten and the 3:58 straddle exit are fixed times, so anything opened on a 1:00 pm close
  // (Fri 11/27) would be carried over the weekend. Exits are untouched. The share sleeves read the calendar themselves.
  try {
    const _dX = getETTime();   // ET wall-clock fields
    const _sessMin = require('./tradingTime').sessionMinutes(`${_dX.getFullYear()}-${String(_dX.getMonth() + 1).padStart(2, '0')}-${String(_dX.getDate()).padStart(2, '0')}`);
    if (_sessMin !== 390 && !_dryRunMode) {
      if (!state._calSkipLogAt || Date.now() - state._calSkipLogAt > 900000) {
        state._calSkipLogAt = Date.now();
        logEvent("skip", `${stock && stock.ticker} — entry refused: ${_sessMin === 0 ? "market holiday" : "early-close day (1:00 pm ET)"} — no option entries today`);
      }
      return false;
    }
  } catch (_calErr) { /* calendar unavailable: fall through to the normal checks */ }
  const _etNowX = getETTime(); const _etHX = _etNowX.getHours() + _etNowX.getMinutes() / 60;
  // 10/29: the end-of-day momentum trade enters at 3:30 by design — it is the one entry allowed in the observe window
  if (!(stock && stock._eodMom) && (state._observeOnly || (!_dryRunMode && _etHX >= 15.25 && _etHX < 16))) {
    if (!state._obsSkipLogAt || Date.now() - state._obsSkipLogAt > 60000) {
      state._obsSkipLogAt = Date.now();
      logEvent("skip", `${stock && stock.ticker} — entry refused: observe-only after 3:15 ET`);
    }
    return false;
  }
  const estimatedMinCost = price * 0.03 * 100;
  if (state.cash - estimatedMinCost < CAPITAL_FLOOR) {
    logEvent("skip", `${stock.ticker} - insufficient cash pre-check (est. min cost ${fmt(estimatedMinCost)})`);
    return false;
  }

  // 8/09: MR-SCALP forces the lowest-vega structure — 0-1 DTE + 0.42Δ — to dodge the IV-collapse-on-
  // bounce trap while keeping the gamma that captures the fast snap. Detected via stock._mrScalp
  // (set in the scanner detector). Otherwise the normal MR/momentum profile applies.
  const _mrScalp = stock && stock._mrScalp === true;
  const targetDelta = (stock && stock._straddle) ? 0.50 : (stock && (stock._iTrend || stock._eodMom)) ? ITREND_DELTA : (stock && stock._isTrend) ? TREND_DELTA : (stock && stock._structBreak) ? BREAK_DELTA : (_mrScalp ? MR_SCALP_DELTA : (isMeanReversion ? 0.42 : 0.35));   // 9/16: straddle legs ATM 0.50 (symmetric = delta-neutral). 8/25 break; 8/27 trend-swing; 8/28 intraday-trend=ATM
  // 6/30 (Harrison): DTE resolution.
  //   dteBand === "sameweek" → force 0-8 DTE leg.  dteBand === "standard" → force the 30-50 momentum band.
  //   dteBand === null (normal call) → DATA_GATHER_MODE forces same-week; otherwise per-profile default.
  // Twin-entry A/B (data-gather on) calls this TWICE with each band so both expiries open on one signal.
  const _dgm = dataGatherActive(DATA_GATHER_MODE);
  // 8/03: THIRD BAND. 13 sits mid-window of an empty 9-16 DTE gap between the two existing
  // legs — 20 sessions produced literally zero trades there, so its behaviour is unknown.
  const targetDTE = (stock && (stock._iTrend || stock._eodMom)) ? ITREND_TARGET_DTE
                  : (stock && stock._isTrend) ? TREND_TARGET_DTE
                  : (stock && stock._structBreak) ? BREAK_TARGET_DTE
                  : _mrScalp ? MR_SCALP_TARGET_DTE
                  : dteBand === "sameweek" ? 3
                  : dteBand === "biweekly" ? 13
                  : dteBand === "standard" ? 40
                  // 8/14: DEFAULT SHORTENED 40 -> 3. Across 247 forward-move windows on 3 sessions,
                // ZERO reached the move a 29- or 43-DTE leg needs to hit the +12.5% rung (0.419%
                // / 0.513%); 25% reached 1DTE's 0.078% and 16% reached 3DTE's 0.115%. The old
                // default was structurally incapable of paying, and because targetDTE=40 drove a
                // 30-50 fetch window, APEX had never even LOOKED at a short contract — 30,782
                // surface rows across two sessions contained nothing under 27 DTE.
                : (_dgm ? 3 : 3);
  const _sameWeekLeg = (dteBand === "sameweek") || (dteBand === null && _dgm);
  // Twin-entry: the prefetch caches ONE contract. Only the same-week leg may use it; the standard leg
  // must select its own (else it would inherit the same-week cache). Validate the cache against the band.
  let contract;
  if (stock && stock._straddle === "hold" && stock._cachedContract) {
    // 11/08: hold-to-close straddle — both legs were chosen together (same strike, lowest-IV expiry); never re-selected
    contract = stock._cachedContract;
  } else if (dteBand === "standard") {
    contract = await findContract(stock.ticker, optionType, targetDelta, targetDTE, vix, stock);
  } else if (stock && (stock._iTrend || stock._eodMom) && ITREND_COST_SELECT === true) {
    // 10/28: intraday-trend always selects fresh by cost — a prefetched contract (chosen by another rule) is ignored
    contract = await findContract(stock.ticker, optionType, targetDelta, targetDTE, vix, stock);
  } else {
    contract = stock._cachedContract || await findContract(stock.ticker, optionType, targetDelta, targetDTE, vix, stock);
    // 8/17: VALIDATE THE CACHE AGAINST targetDTE, ALWAYS. This guard previously ran only when
    // _sameWeekLeg was true — and _sameWeekLeg is (dteBand === "sameweek") || (dteBand === null &&
    // _dgm). With data-gather off the scanner calls executeTrade with NO dteBand argument, so it is
    // `undefined` (not null), both clauses are false, and the cache was never checked. The prefetch
    // at scanner.js:2835 was seeding a 38-DTE contract and it won every time, silently overriding
    // the targetDTE computed above. The 40->3 default shipped and changed nothing for three days.
    // Now: any cached contract more than TOL days from target is rejected and re-selected,
    // whatever the leg. TOL mirrors the fetch window (+/-2 short, +/-10 long).
    if (contract && stock._cachedContract === contract) {
      const _cDTE = contract.expDays || contract.dte ||
        (contract.expiration_date ? Math.round((new Date(contract.expiration_date) - new Date()) / 86400000) : 0);
      // 8/17 FIX: was `targetDTE <= 10 ? 2 : 10`. The prefetch now caches a 3-DTE contract, and the
      // biweekly leg targets 13 — |3-13| = 10, which is NOT > 10, so it silently accepted the 3-DTE
      // cache. Two of the three A/B/C legs would have been the same contract and the DTE experiment
      // would have collapsed into a duplicate. Proportional tolerance instead: a leg may deviate by
      // 2 days or 25% of its target, whichever is larger. 3->2, 13->3.25, 40->10.
      const _tol  = Math.max(2, targetDTE * 0.25);
      if (Number.isFinite(_cDTE) && Math.abs(_cDTE - targetDTE) > _tol) {
        logEvent("filter", `${stock.ticker} - cached ${_cDTE}DTE contract rejected (target ${targetDTE}DTE, tol ±${_tol}) — re-selecting`);
        contract = await findContract(stock.ticker, optionType, targetDelta, targetDTE, vix, stock);
      }
    }
  }
  delete stock._cachedContract;

  // 12/11: the agent sleeve keeps its own option positions, and the broker holds ONE net position per contract.
  // A contract the agent holds (or has an order out for) is not opened here as well: the two books could not be told apart.
  try {
    if (contract && contract.symbol && require('./agentSleeve').ownsOption(state, contract.symbol)) {
      logEvent("skip", `${stock.ticker} - ${contract.symbol} is held by the agent sleeve - entry skipped (one net position per contract at the broker)`);
      return false;
    }
  } catch (_) {}

  if (!contract) {
    // ── 7/30: THE BLACK-SCHOLES ESTIMATE FALLBACK THAT LIVED HERE IS REMOVED. DO NOT RESTORE. ──
    // It fabricated a contract with symbol:null when findContract came back empty. Because the
    // Alpaca submit block is gated on contract.symbol, no order was ever sent — yet the position
    // was still pushed to state.positions and cash was still debited. Three separate failures
    // traced to it: (a) phantom positions exitEngine cannot price (it skips positions with no
    // contractSymbol), (b) cash drift — 7/30 logged "[CASH SYNC] Drift $2851.66", (c) worst, on
    // 7/30 it armed state._pendingOrder and could never clear it, so scanner:248 blocked EVERY
    // entry for 78+ minutes. The premium it invents is not even close: $28.51 against a real
    // $13.04 contract on the same scan. A trade we cannot price is not a trade — abort.
    logEvent("skip", `${stock.ticker} - no tradeable contract from findContract - entry aborted (synthetic fallback removed)`);
    return false;
  } else {
    if (!state.dataQuality) state.dataQuality = { realTrades: 0, estimatedTrades: 0, totalTrades: 0 };
    state.dataQuality.totalTrades++;
  }

  // 7/30: NO SYMBOL, NO TRADE. The post-submit abort further down reads
  //   if (contract.symbol && !_dryRunMode && alpacaOrderId === null && contract.symbol)
  // i.e. it only fires when a symbol EXISTS — so a symbol-less contract slips past both the submit
  // block and that abort and opens a position with no broker order behind it. That is the phantom
  // shape that caused the 7/29 zombie positions and the 7/30 entry deadlock. Rejecting here makes
  // the whole class structurally impossible regardless of what produced the contract.
  if (!contract.symbol) {
    logEvent("skip", `${stock.ticker} - contract has no tradeable symbol - entry aborted`);
    return false;
  }

  if (contract.premium < MIN_OPTION_PREMIUM) {
    logEvent("skip", `${stock.ticker} - premium $${contract.premium} below minimum $${MIN_OPTION_PREMIUM} (penny option — spread risk too high)`);
    return false;
  }

  let contracts = calcPositionSize(contract.premium, score, vix);
  if (stock && stock._isTrend) {
    // 8/27: TREND-SWING vol-scaled sizing (Moskowitz-Pedersen) — overrides flat MAX_CONTRACTS=1.
    // contracts ~ risk_budget / (delta × daily ATR × 100): fewer in high vol, more in calm.
    const _dma = state._dailyMA && state._dailyMA[stock.ticker];
    const _atr = (_dma && _dma.atr > 0) ? _dma.atr : price * 0.01;
    const _equity = state.equity || state.cash || 90000;
    let _riskPerContract = Math.max(1, TREND_DELTA * _atr * 100);
    if (TREND_SIZE_AT_STOP) {
      // 10/6: risk = the loss AT THE EXIT STOP — same formula exitEngine uses for "trend-stop":
      //   stopPct = clamp(delta x TREND_ATR_STOP_MULT x ATR / premium, TREND_USTOP_FLOOR, TREND_USTOP_CEIL)
      const _d = Math.abs(parseFloat(contract.greeks && contract.greeks.delta)) || Math.abs(parseFloat(contract.delta)) || TREND_DELTA;
      const _stopPct = Math.min(TREND_USTOP_CEIL, Math.max(TREND_USTOP_FLOOR, (_d * TREND_ATR_STOP_MULT * _atr) / contract.premium));
      _riskPerContract = Math.max(1, _stopPct * contract.premium * 100);
      contracts = Math.max(1, Math.min(5, Math.floor((TREND_RISK_BUDGET * _equity) / _riskPerContract)));
      const _riskPct = (contracts * _riskPerContract) / _equity;
      if (_riskPct > TREND_MAX_RISK_PCT) {
        logEvent("skip", `[TREND-SIZE] ${stock.ticker} skipped — 1 contract risks $${_riskPerContract.toFixed(0)} (${(_riskPct * 100).toFixed(1)}% of equity) at its ${(_stopPct * 100).toFixed(0)}% stop; cap ${(TREND_MAX_RISK_PCT * 100).toFixed(1)}%`);
        return false;
      }
    } else {
      contracts = Math.max(1, Math.min(5, Math.round((TREND_RISK_BUDGET * _equity) / _riskPerContract)));
    }
    logEvent("scan", `[TREND-SIZE] ${stock.ticker} ${contracts}x (budget $${(TREND_RISK_BUDGET*_equity).toFixed(0)} / $${_riskPerContract.toFixed(0)}/ct, atr $${_atr})`);
  }
  // 10/6 (Harrison): intraday-trend ADX tier — strong trends (ADX >= 40) carry the sleeve's edge; size them up.
  // Cash and heat caps below still apply to the larger order.
  if (ITREND_ADX_SIZE_ENABLED && stock && stock._iTrend && typeof stock.adx === "number" && stock.adx >= ITREND_ADX_SIZE_MIN) {
    const _prev = contracts;
    contracts = Math.max(contracts, ITREND_ADX_SIZE_CONTRACTS);
    if (contracts !== _prev) logEvent("scan", `[ITREND-SIZE] ${stock.ticker} ADX ${stock.adx.toFixed(0)} >= ${ITREND_ADX_SIZE_MIN} -> ${contracts} contracts (was ${_prev})`);
  }
  if (stock && stock._straddle === "hold") contracts = Math.max(1, Math.round(require('./constants').STRADDLE_CONTRACTS || 1));   // 11/08: fixed per leg
  if (sizeMod < 1.0) {
    contracts = Math.max(1, Math.floor(contracts * sizeMod));
    logEvent("scan", `[SIZING] ${stock.ticker} sizeMod ${sizeMod}x applied - ${contracts} contracts (oversold bear trend)`);
  }
  // 7/7 (Harrison): COST-MATCH the same-week twin leg to the standard leg's dollar cost. The A/B compares
  // same-week vs standard on EQUAL CAPITAL, not equal contract count — a 3-DTE option is far cheaper than a
  // 40-DTE one, so 1 contract each deployed lopsided capital. When targetCost (the standard leg's finalCost)
  // is passed for the same-week leg, size to match it, buying more of the cheaper weekly. Still bounded by
  // the normal per-trade risk caps and a hard contract cap so a very cheap weekly can't blow up the count.
  if (targetCost && targetCost > 0 && _sameWeekLeg) {
    const _perContract = contract.premium * 100;
    if (_perContract > 0) {
      const _riskCap   = MAX_LOSS_PER_TRADE / STOP_LOSS_PCT;                       // max $ cost/trade
      const _dollarCap = Math.min(targetCost * 1.15, _riskCap, state.cash * 0.20); // don't exceed standard by >15%, or the normal caps
      const _capN      = Math.max(1, Math.floor(_dollarCap / _perContract));
      const _matchN    = Math.max(1, Math.round(targetCost / _perContract));
      contracts        = Math.min(_matchN, _capN, 25);                            // 25 = hard sanity cap (liquidity/slippage on cheap weeklies)
      logEvent("scan", `[COST-MATCH] ${stock.ticker} same-week sized ${contracts}x @ $${contract.premium} ≈ $${(contracts*_perContract).toFixed(0)} to match standard leg cost $${targetCost.toFixed(0)}`);
    }
  }
  if (contracts < 1) {
    logEvent("skip", `${stock.ticker} - position size too small`);
    return false;
  }

  const cost      = parseFloat((contract.premium * 100 * contracts).toFixed(2));
  const target    = parseFloat((contract.premium * (1 + TAKE_PROFIT_PCT)).toFixed(2));
  const stop      = parseFloat((contract.premium * (1 - STOP_LOSS_PCT)).toFixed(2));
  const breakeven = optionType === "put"
    ? parseFloat((contract.strike - contract.premium).toFixed(2))
    : parseFloat((contract.strike + contract.premium).toFixed(2));

  if (cost > state.cash - CAPITAL_FLOOR) {
    logEvent("skip", `${stock.ticker} - insufficient cash after floor (need ${fmt(cost)})`);
    return false;
  }

  // 8/05 fix (orphan-position bug): heat was ONLY checked post-fill (below, ~L540), where a
  // failed check tried to cancel an already-filled order (a no-op) and returned false without
  // recording the position — leaving a live contract in NO state.positions entry (no stop/exit
  // ever touches it) and overstating cash. Gate heat HERE, before any order is submitted, using
  // the pre-fill cost estimate. Mirrors the pre-submit cash check directly above.
  if (!_dryRunMode) {
    const _projHeatPre = (openRisk() + sipOpenRisk() + cost) / totalCap();   // 11/05: + open share-sleeve risk
    if (_projHeatPre > effectiveHeatCap()) {
      logEvent("filter", `${stock.ticker} - projected heat ${(_projHeatPre*100).toFixed(0)}% would exceed ${(effectiveHeatCap()*100).toFixed(0)}% max - skipping before submit`);
      return false;
    }
  }

  const delta = parseFloat(contract.greeks.delta || 0);
  const [_dMin, _dMaxShared] = _acceptDeltaRange(stock);   // 10/7: same window findContract selected from
  const _dMax = _dMaxShared;   // 9/20: straddle legs are ATM 0.50 — the momentum band (0.22-0.42) was rejecting every straddle PUT (delta 0.499 > 0.42) → the real orphan cause
  if (Math.abs(delta) < _dMin || Math.abs(delta) > _dMax) {
    logEvent("filter", `${stock.ticker} - delta ${delta} outside ${stock && stock._structBreak ? "break" : "target"} range`);
    return false;
  }

  // 10/28 (bug check): the OI and spread gates used to run AFTER the order filled and the position was recorded, so
  // they never prevented a buy — they just returned false on a trade APEX already owned (fired 9/09, 9/17, 9/22, 9/23).
  // They now run here, before anything is sent. The post-fill copies below are warnings only.
  if (!_dryRunMode && contract.oi > 0 && contract.oi < MIN_OI) {
    logEvent("filter", `${stock.ticker} BLOCKED - OI:${contract.oi} below minimum ${MIN_OI} - unfillable in live trading (pre-submit)`);
    return false;
  }
  if (!_dryRunMode && contract.spread > MAX_SPREAD_PCT) {
    logEvent("filter", `[WIDE-SPREAD] ${stock.ticker} BLOCKED — spread ${(contract.spread*100).toFixed(1)}% exceeds ${(MAX_SPREAD_PCT*100).toFixed(0)}% max (pre-submit, nothing sent)`);
    return false;
  }
  if (!_dryRunMode && !(stock && stock._straddle) && state._pendingOrder && state._pendingOrder.ticker === stock.ticker) {
    logEvent("filter", `${stock.ticker} pending order exists - skipping naked/MR submission`);
    return false;   // 9/20: straddle legs EXEMPT — a straddle is intentionally 2 same-ticker orders back-to-back; the single-entry lock would reject leg 2 and orphan the straddle
  }
  // 7/30: arm the pending-order flag ONLY when an order will really be sent. This condition is
  // DELIBERATELY BYTE-IDENTICAL to the submit guard below (contract.symbol && contract.ask > 0 &&
  // !_dryRunMode). If the two ever diverge, a contract that passes here but fails there arms the
  // flag with no submission to clear it, and scanner:248 blocks every entry for the session —
  // exactly the 7/30 deadlock. Keep them in lockstep.
  if (contract.symbol && contract.ask > 0 && !_dryRunMode) {
    state._pendingOrder = {
      orderId:        `argo-naked-${stock.ticker}-${Date.now()}`,
      ticker:         stock.ticker,
      optionType,
      isCreditSpread: false,
      isNaked:        true,
      submittedAt:    Date.now(),
      _preSubmit:     true,
      strike:         contract.strike,
      expDate:        contract.expDate || contract.exp,
      expDays:        contract.dte || contract.expDays,
      contractSymbol: contract.symbol,
      premium:        contract.ask,
      delta:          contract.delta,
      iv:             contract.iv,
      score:          stock._lastScore || stock.score || 0,
      reasons:        stock._lastReasons || [],
      rsi:            stock.rsi || stock.liveRSI,
      dailyRsi:       stock.dailyRsi,
      macd:           stock.macd,
      momentum:       stock.momentum,
      dte:            contract.dte,
      isMeanReversion: stock.isMeanReversion || false,
    };
    markDirty();
  }
  let alpacaOrderId = null;
  if (contract.symbol && contract.ask > 0 && !_dryRunMode) {
    try {
      const askPrice = parseFloat(contract.ask.toFixed(2));
      const midPrice = contract.bid > 0 ? parseFloat(((contract.bid + contract.ask) / 2).toFixed(2)) : askPrice;
      // 10/27: EXECUTION AT THE MID (midExec.js). Ladder = mid -> halfway -> ask -> pay-up when EXEC_MID_ENABLED,
      // else the old [ask, pay-up] (BUG-5: never retreat below the ask once crossing). Each rung keeps the
      // cancel-race re-read below, so a rung that fills during its cancel is never re-bought.
      // 10/28: mark this contract as an entry IN FLIGHT. The reconciler runs on its own timer and on 10/26 11:17 it
      // "reconstructed" QQQ 715C in the same second this order filled -> ADDON MERGE doubled it to 2 contracts and the
      // trade lost its strategy label. The reconciler skips a symbol stamped here for 120s (the stamp just expires).
      if (!state._entryInFlight) state._entryInFlight = {};
      for (const [_k, _v] of Object.entries(state._entryInFlight)) { const _t = typeof _v === "number" ? _v : (_v && _v.at) || 0; if (Date.now() - _t > 86400000) delete state._entryInFlight[_k]; }   // 10/28: prune (>1 day)
      // 10/28: carry the strategy so a reconcile that does rebuild this contract (after the 120s skip) restores its label
      state._entryInFlight[contract.symbol] = { at: Date.now(),
        strategy: stock._eodMom ? "eod-momentum" : stock._straddle ? "vol-straddle" : stock._iTrend ? "intraday-trend" : stock._isTrend ? "trend-swing" : stock._structBreak ? "struct-break" : (stock._mrFade ? "mr-fade-lit" : (_mrScalp ? "mr-scalp" : (stock._mrStrong ? "mr" : "breakout-or-context"))),
        iTrend: !!stock._iTrend, eodMom: !!stock._eodMom, isTrend: !!stock._isTrend, mrFade: !!stock._mrFade, straddle: !!stock._straddle, structBreak: !!stock._structBreak,
        straddleHold: stock._straddle === "hold", signalId: signalId || null,   // 11/08: a rebuilt straddle leg keeps its pair id
        mrInv: stock._mrFade && typeof stock._mrFade.invalidationPx === "number" ? stock._mrFade.invalidationPx : null };
      const _MX = require('./midExec');
      const _steps = _MX.entrySteps(contract.bid, contract.ask);
      const concessionPrices = _steps.map(s => s.price);
      const _q = { bid: contract.bid, ask: contract.ask };   // the quote the ladder was priced from
      let limitPrice = askPrice;
      let fillConfirmed = false;
      let fillPrice = null;
      alpacaOrderId = null;

      for (let attempt = 0; attempt < concessionPrices.length && !fillConfirmed; attempt++) {
        limitPrice = concessionPrices[attempt];
        if (attempt > 0) {
          logEvent("trade", `Order concession attempt ${attempt+1}/${concessionPrices.length} (${_steps[attempt].label}): limit $${limitPrice}`);
        }
        const orderBody = {
          symbol:          contract.symbol,
          qty:             contracts,
          side:            "buy",
          type:            "limit",
          time_in_force:   "day",
          limit_price:     limitPrice,
          position_intent: "buy_to_open",
          // 10/6: unique per attempt — makes every order traceable to its attempt in Alpaca's history
          client_order_id: `apex-${contract.symbol}-${Date.now()}-a${attempt + 1}`.slice(0, 48),
        };
        const orderResp = await alpacaPost("/orders", orderBody);
        if (!orderResp || !orderResp.id) {
          logEvent("warn", `Alpaca order failed (attempt ${attempt+1}): ${JSON.stringify(orderResp)?.slice(0,150)}`);
          continue;
        }
        alpacaOrderId = orderResp.id;
        logEvent("trade", `Alpaca order submitted: ${orderResp.id} | ${contract.symbol} | ${contracts}x @ $${limitPrice} (attempt ${attempt+1})`);

        const FILL_TIMEOUT  = _steps[attempt].timeoutMs;
        const POLL_INTERVAL = 1000;
        const pollStart = Date.now();

        if (orderResp.status === "filled" && orderResp.filled_avg_price) {
          fillConfirmed = true;
          fillPrice = parseFloat(parseFloat(orderResp.filled_avg_price).toFixed(2));
          logEvent("trade", `Order ${alpacaOrderId} filled immediately @ $${fillPrice}`);
        } else {
          while (!fillConfirmed && Date.now() - pollStart < FILL_TIMEOUT) {
            await new Promise(r => setTimeout(r, POLL_INTERVAL));
            try {
              const pollResp = await alpacaGet(`/orders/${alpacaOrderId}`);
              if (pollResp && pollResp.status === "filled" && pollResp.filled_avg_price) {
                fillConfirmed = true;
                fillPrice = parseFloat(parseFloat(pollResp.filled_avg_price).toFixed(2));
                logEvent("trade", `Order ${alpacaOrderId} fill confirmed @ $${fillPrice} (${((Date.now()-pollStart)/1000).toFixed(1)}s, attempt ${attempt+1})`);
              } else if (pollResp && ["canceled","expired","rejected"].includes(pollResp.status)) {
                logEvent("warn", `Order ${alpacaOrderId} ${pollResp.status}`);
                break;
              }
            } catch(e) { logEvent("warn", `Fill poll error: ${e.message}`); break; }
          }
          if (!fillConfirmed) {
            try { await alpacaDelete(`/orders/${alpacaOrderId}`); } catch(e) {}
            // 10/6 (Harrison): THE CANCEL CAN LOSE THE RACE WITH A FILL. If the order filled between the last poll
            // and the cancel, the cancel fails silently and the next attempt buys AGAIN -> a duplicate position APEX
            // never recorded (10/6 SPY 781C: 1 recorded, 2 held). Re-read the order's final state before moving on.
            try {
              await new Promise(r => setTimeout(r, 500));
              const _fin = await alpacaGet(`/orders/${alpacaOrderId}`);
              const _fq  = _fin ? parseInt(_fin.filled_qty || 0) : 0;
              if (_fin && _fq > 0 && parseFloat(_fin.filled_avg_price) > 0) {
                fillConfirmed = true;
                fillPrice = parseFloat(parseFloat(_fin.filled_avg_price).toFixed(2));
                if (_fq < contracts) { logEvent("warn", `Order ${alpacaOrderId} partially filled ${_fq}/${contracts} before cancel — keeping ${_fq}`); contracts = _fq; }
                logEvent("trade", `Order ${alpacaOrderId} FILLED during cancel (${_fin.status}) @ $${fillPrice} — not re-sending (prevents a duplicate fill)`);
                break;
              }
            } catch (_finErr) { logEvent("warn", `Post-cancel order check failed: ${_finErr.message} — the reconciler will catch any extra fill`); }
            logEvent("warn", `Order not filled in ${FILL_TIMEOUT/1000}s at $${limitPrice} — ${attempt < concessionPrices.length-1 ? 'trying concession' : 'all attempts exhausted'}`);
            alpacaOrderId = null;
          }
        }
      }

      if (fillConfirmed && fillPrice) {
        const _ri = Math.max(0, concessionPrices.indexOf(limitPrice));
        logEvent("trade", _MX.execLine("BUY", stock.ticker, contract.symbol, _q.bid, _q.ask, fillPrice, _ri, concessionPrices.length, _steps[_ri] ? _steps[_ri].label : "?"));
      } else {
        logEvent("warn", `[EXEC-MISS] ${stock.ticker} BUY ${contract.symbol} bid ${(+_q.bid||0).toFixed(2)} ask ${(+_q.ask||0).toFixed(2)} — no fill on ${concessionPrices.length} rungs (${concessionPrices.join(" / ")}) — entry skipped`);
      }
      if (!fillConfirmed) {
          state._pendingOrder = null;
          markDirty();
          alpacaOrderId = null;
      } else if (fillPrice) {
          // ── 8/11 ITEM 3: CAPTURE THE MID BEFORE IT IS DESTROYED ───────────────────
          // contract.premium holds the decision-time MID until the line below replaces it with
          // the actual fill. The cost basis, stop and target that follow are all computed from
          // the fill, which is correct — but once overwritten the mid is gone and implementation
          // shortfall can never be reconstructed. NOTE: Alpaca PAPER fills are simulated and do
          // not model real queue position, so this number is a FLOOR on live slippage, not a
          // prediction of it. The outcome column is named accordingly.
          contract._midAtDecision = contract.premium;
          if (SLIPPAGE_LOG_ENABLED && contract._midAtDecision > 0) {
            const _slip = (fillPrice - contract._midAtDecision) / contract._midAtDecision;
            contract._slipPct = parseFloat((_slip * 100).toFixed(3));
            logEvent("trade", `[SLIPPAGE] ${stock.ticker} mid $${contract._midAtDecision.toFixed(2)} → fill $${fillPrice.toFixed(2)} = ${_slip >= 0 ? "+" : ""}${(_slip*100).toFixed(2)}% (paper-simulated)`);
          }
          contract.premium = fillPrice;
          state._pendingOrder = null;
          markDirty();
          if (!state.dataQuality) state.dataQuality = { realTrades: 0, estimatedTrades: 0, totalTrades: 0 };
          state.dataQuality.realTrades++;
          logEvent("trade", `Live fill confirmed - real trade count: ${state.dataQuality.realTrades}/30 before Kelly activates`);
      }
    } catch(e) {
      logEvent("error", `Alpaca order submission error: ${e.message}`);
    }
  }

  if (contract.symbol && !_dryRunMode && alpacaOrderId === null && contract.symbol) {
    logEvent("skip", `${stock.ticker} - trade aborted, order not filled`);
    return false;
  }

  const finalCost     = parseFloat((contract.premium * 100 * contracts).toFixed(2));
  const exitParams    = getDTEExitParams(contract.expDays || 30, 0, optionType);
  const finalTarget   = parseFloat((contract.premium * (1 + exitParams.takeProfitPct)).toFixed(2));
  const finalStop     = parseFloat((contract.premium * (1 - exitParams.stopLossPct)).toFixed(2));
  const finalBreakeven = optionType === "put"
    ? parseFloat((contract.strike - contract.premium).toFixed(2))
    : parseFloat((contract.strike + contract.premium).toFixed(2));

  if (finalCost > state.cash - CAPITAL_FLOOR) {
    if (alpacaOrderId) {
      // Order already FILLED (alpacaOrderId is non-null only when fillConfirmed). Canceling a
      // filled order is a no-op — we own the contract. Record it so it gets stops/exits and cash
      // is debited; do NOT return false (that orphaned it). Cash may dip below the floor for one
      // position, which the exit engine will resolve — strictly safer than an untracked position.
      logEvent("warn", `${stock.ticker} - filled above estimate, cash tight (need ${fmt(finalCost)}) — recording position anyway; cannot un-buy filled order ${alpacaOrderId}`);
    } else {
      logEvent("skip", `${stock.ticker} - insufficient cash after fill price adjustment`);
      return false;
    }
  }

  if (_dryRunMode) {
    logEvent("dryrun", `WOULD BUY ${stock.ticker} ${optionType.toUpperCase()} $${contract.strike} | ${contracts}x @ $${contract.premium} | cost ${fmt(finalCost)} | score ${score} | delta ${contract.greeks.delta}`);
    return { filled: true, cost: finalCost, contracts, premium: contract.premium };   // 7/7: return cost so twin-entry can size the same-week leg to match (object is truthy → all existing `if (entered)` / `_leg || _leg` checks still work)
  }

  // Post-fill heat is now a safety net only — the primary gate runs pre-submit (above). If it
  // still trips here the order has already FILLED, so record the position rather than orphan it.
  const projectedHeat = (openRisk() + sipOpenRisk() + finalCost) / totalCap();   // 11/05: + open share-sleeve risk
  if (projectedHeat > effectiveHeatCap()) {
    if (alpacaOrderId) {
      logEvent("warn", `${stock.ticker} - projected heat ${(projectedHeat*100).toFixed(0)}% over ${(effectiveHeatCap()*100).toFixed(0)}% cap but order already filled — recording position rather than orphaning it`);
    } else {
      logEvent("filter", `${stock.ticker} - projected heat ${(projectedHeat*100).toFixed(0)}% would exceed ${MAX_HEAT*100}% max - skipping`);
      return false;
    }
  }

  state.cash = parseFloat((state.cash - finalCost).toFixed(2));
  state.todayTrades++;

  const position = {
    signalId:       signalId || null,   // 9/14: store on the position (was only on the telemetry row) — needed for straddle leg-pair matching
    _iCvdTag:       stock._iCvdTag || null,   // 9/28: CVD agree/conflict measurement tag
    _iOrTag:        stock._iOrTag || null,    // 10/6: opening-range context at entry (APEX + textbook range)
    _iMeta:         stock._iMeta || null,     // 10/7: meta-label features at entry (ADX tier, gamma, skipBy)
    _mrMeta:        stock._mrMeta || null,    // 10/7: mr-fade measurement stamps (z-score, ATR stretch, wall distance, gamma)
    _driftFlow:     (stock._driftFlow != null) ? stock._driftFlow : null,   // 10/5: mr-fade drift-day tag (measure-only)
    _driftVwap:     (stock._driftVwap != null) ? stock._driftVwap : null,
    _ctx:           (() => { try { return require('./dayContext').entryContext(state, stock.ticker, price); } catch (_) { return null; } })(),   // 10/6: day context at entry (measure-only)
    _flow:          (() => { try { return require('./flows').snapshot(state, stock.ticker); } catch (_) { return null; } })(),   // 10/15: flow state at entry (measurement)
    _mkt:           (() => { try { const v = require('./market').getVixFields(), i = require('./marketInternals').fields(state); return { vixSrc: v.vixSrc, term9d: v.term9d, term3m: v.term3m, intAdvPct: i.intAdvPct, intVwapPct: i.intVwapPct, intCumTick: i.intCumTick }; } catch (_) { return null; } })(),   // 10/6: VIX source/term + internals at entry
    ticker:         stock.ticker,
    sector:         stock.sector,
    assetClass:     ["GLD","SLV","USO","TLT","GDX"].includes(stock.ticker) ? "commodity" : "equity",
    strike:         contract.strike,
    premium:        contract.premium,
    contracts,
    expDate:        contract.expDate,
    expiryDays:     contract.expDays,
    target:         finalTarget,
    stop:           finalStop,
    breakeven:      finalBreakeven,
    cost:           finalCost,
    takeProfitPct:  exitParams.takeProfitPct,
    trailActivate:  exitParams.trailActivate,
    trailStop:      exitParams.trailStop,
    fastStopPct:    exitParams.fastStopPct,
    dteLabel:       exitParams.label,
    isMeanReversion: isMeanReversion,
    entryStrategy:  stock._eodMom ? "eod-momentum" : stock._straddle ? "vol-straddle" : stock._iTrend ? "intraday-trend" : stock._isTrend ? "trend-swing" : stock._structBreak ? "struct-break" : (stock._mrFade ? "mr-fade-lit" : (_mrScalp ? "mr-scalp" : (stock._mrStrong ? "mr" : "breakout-or-context"))),   // 8/28: +intraday-trend
    _mrScalp:       _mrScalp,                                              // 8/09: routes the fast scalp exits in exitEngine
    _mrEntryVWAP:   _mrScalp ? (stock._mrEntryVWAP || price || null) : null,   // reversion target = reclaim of entry VWAP
    dteBand:        dteBand || (_sameWeekLeg ? "sameweek" : "standard"),   // 6/30: A/B leg tag for twin-entry comparison
    isTier3:        (contract.expDays || contract.dte || 0) > 45 && !isMeanReversion,
    entryVIX:       vix,
    partialClosed:  false,
    openDate:       new Date().toISOString(),
    ivr:            stock.ivr,
    iv:             contract.iv,
    greeks:         contract.greeks,
    beta:           stock.beta || 1,
    peakPremium:    contract.premium,
    breakevenLocked: false,
    score,
    halfPosition:   false,
    price,
    optionType,
    expiryType:      contract.expiryType,
    currentPrice:    contract.premium,
    contractSymbol:  contract.symbol,
    alpacaOrderId:   alpacaOrderId,
    bid:             contract.bid,
    ask:             contract.ask,
    realData:        !!contract.symbol,
    entryRSI:        stock.rsi || 52,
    entryDailyRSI:   stock.dailyRsi || stock.rsi || 52,
    entryMomentum:   stock.momentum || "steady",
    entryMACD:       stock.macd || "neutral",
    entryMacro:      (state._agentMacro || {}).signal || "neutral",
    entryRegime:     state._regimeClass || "A",
    entryRelStr:     stock._relStrength || 1.0,
    entryADX:        stock._adx ?? stock.adx ?? 0,   // 8/09 FIX: was `stock._adx || 0` but liveStock carries `.adx` (from signals.adx, scanner:1565), no underscore — so entryADX (and the outcome table's eADX) was 0 on every trade. Mirrors the journal stamp at ~L775.
    entryThesisScore: 100,
    thesisHistory:   [],
    agentHistory:    [],
  };

  // ── ADDON MERGE (fix: duplicate-position → fabricated close/reconcile P&L) ──
  // state.positions holds only OPEN positions (closed are spliced in closeEngine),
  // so a match here means we're scaling into a live contract. A 2nd buy must
  // blend into it (weighted-avg premium, summed contracts) — NOT push a duplicate.
  // Duplicates are what the reconciler inflates (contracts→Alpaca qty on every copy)
  // and what orphan-close later force-closes into phantom P&L.
  const _openSame = state.positions.find(p => p.contractSymbol === position.contractSymbol);
  if (_openSame) {
    const _oldQty = _openSame.contracts || 0;
    const _addQty = position.contracts || 0;
    const _newQty = _oldQty + _addQty;
    const _oldPrem = _openSame.premium;
    if (_newQty > 0) {
      _openSame.premium   = parseFloat((((_openSame.premium * _oldQty) + (position.premium * _addQty)) / _newQty).toFixed(4));
      _openSame.contracts = _newQty;
      _openSame.cost      = parseFloat(((_openSame.cost || 0) + (position.cost || 0)).toFixed(2));
      _openSame.partialClosed = false;
      // 8/17: THE COST BASIS JUST MOVED. Every checkpoint is (curP - pos.premium) / pos.premium,
      // so marks recorded before this merge are relative to the OLD premium and marks after are
      // relative to the weighted average. Keeping both in one series produces a P&L attribution
      // curve that mixes two denominators and looks like a price move that never happened.
      // Clear them and flag the position: an addon has no single clean entry, so the honest
      // record is blank checkpoints plus a marker that says why. Same reason _entryX below is
      // already known to carry the SECOND signal's context rather than the original entry's.
      _openSame._cp = {}; _openSame._cpG = {};
      _openSame._addonMerged = true;
      logEvent("scan", `[ADDON MERGE] ${position.contractSymbol}: +${_addQty}@$${position.premium} → ${_newQty}@avg $${_openSame.premium} (was ${_oldQty}@$${_oldPrem})`);
    }
  } else {
    state.positions.push(position);
  }

  const _singleSlipEst = parseFloat((0.08 * (contracts || 1)).toFixed(2));   // 7/7: was contract.contracts (never set → always 1); now uses the real (possibly cost-matched) contract count so paper-slippage isn't undercounted on multi-contract legs
  if (!state._paperSlippage) state._paperSlippage = { trades: 0, totalEst: 0 };
  state._paperSlippage.trades++;
  state._paperSlippage.totalEst = parseFloat((state._paperSlippage.totalEst + _singleSlipEst).toFixed(2));
  state._paperSlippage.avgEst   = parseFloat((state._paperSlippage.totalEst / state._paperSlippage.trades).toFixed(2));
  logEvent("trade", `[SLIPPAGE EST] $${_singleSlipEst} this trade | $${state._paperSlippage.totalEst} cumulative across ${state._paperSlippage.trades} trades (paper mid-fill assumption)`);
  const isEarningsPlay = scoreReasons.some(r => r.includes("Earnings play"));
  // 7/28: stamp breakdown-vs-fade EXPLICITLY at entry. exitEngine previously inferred it from
  // entryDailyRSI < 65, but the breakdown channel does not require low RSI — a put entering on an
  // opening-range break with dRSI 68 would be misread as a FADE put and given the wrong thesis
  // exits. The "Breakdown put -" reason is emitted by scoring ONLY when a breakdown tier fired,
  // so it is true by construction. (All 7/27 puts had dRSI ~61, just under the line — luck.)
  const isBreakdownPut = optionType === "put" && (scoreReasons || []).some(r => r.startsWith("Breakdown put"));
  if (isEarningsPlay) (_openSame || position).earningsPlay = true;  // live position (merged or pushed) — not the discarded local on an addon merge

  // 8/05: entry-feature snapshot for the outcome-joined table (outcomes.js) — the handful of
  // decision inputs NOT already on the position, captured at DECISION time because state drifts
  // by the close. Observation only; stamped on the live position (merged or freshly pushed).
  // ── 8/11 ITEM 3: FEASIBILITY ──────────────────────────────────────────
  // The desk question: does THIS contract need a bigger move than the tape actually delivers
  // in the holding window? ratio > 1 means no. Measured on 8/11 data, every 40-DTE leg sat
  // above 1.0 at every range regime APEX has traded — which is the structural reason that leg
  // drags, derived from first principles rather than from corrupted journal P&L.
  // LOGGED ONLY until FEASIBILITY_ENFORCE.
  // ── 8/11 ITEM 5: DECISION SPLIT (LOG-ONLY) ─────────────────────────────────
  // Emit the three decisions a desk keeps separate — what the view is, which contract expresses
  // it, and how much — as independent records. The score still gates everything exactly as
  // before; this changes nothing at runtime. The point is ATTRIBUTION: when a day goes badly,
  // these three tell you whether alpha picked the wrong side, the instrument could not reach
  // the rung, or sizing was wrong. Today all three failures produce an identical symptom.
  if (DECISION_SPLIT_LOG) {
    try {
      const _alpha = { side: optionType,
                       source: stock._mrScalp ? "mr-scalp"
                             : stock._breakSide ? "break-" + stock._breakSide
                             : "score",
                       score, isMR: !!isMeanReversion,
                       horizonMin: stock._mrScalp ? 15 : null };
      const _instr = { dte: contract.expDays, delta: parseFloat(contract.greeks && contract.greeks.delta) || null,
                       strike: contract.strike, premium: contract.premium,
                       spreadPct: contract.spread != null ? parseFloat(contract.spread.toFixed(4)) : null };
      const _size  = { contracts, cost: parseFloat((contract.premium * 100 * contracts).toFixed(2)),
                       flat: !!FLAT_SIZING_ENABLED };
      logEvent("trade", `[DECISION] ${stock.ticker} alpha=${_alpha.side}/${_alpha.source}(${_alpha.score}) | instrument=${_instr.dte}DTE d${_instr.delta} $${_instr.premium} sprd${_instr.spreadPct != null ? (_instr.spreadPct*100).toFixed(1)+"%" : "?"} | size=${_size.contracts}x $${_size.cost}${_size.flat ? " flat" : ""}`);
    } catch (_dsErr) { /* attribution logging must never affect a trade */ }
  }

  let _feas = null, _rrOut = null;
  if (FEASIBILITY_ENABLED && VOL) {
    try {
      // stock._intraRangePct is range SO FAR, so the observation window is the elapsed session,
      // not 390. Passing it is what makes the ratio honest in the morning.
      const _feasElapsed = (typeof state._sessionMinsNow === "number" && state._sessionMinsNow > 0)
        ? state._sessionMinsNow : 390;
      _feas = VOL.moveFeasibility(
        contract.premium, parseFloat(contract.greeks && contract.greeks.delta) || 0,
        price, stock._intraRangePct, FEASIBILITY_HOLD_MIN, _feasElapsed
      );
      // ── 8/18: RANGE REGIME COMPUTED HERE, NOT IN THE SCAN LOOP ───────────────────────
      // It was computed at scanner.js:~1838 off `stock._cachedContract`, and produced BLANK on all
      // 68 rows of 8/18. Three reasons, any one fatal: the cache is written onto `liveStock` (the
      // ephemeral spread copy built fresh each scan at scanner.js:1853 and pushed at :2848), while
      // the scan loop reads the PERSISTENT watchlist object destructured at :1449 — different
      // objects; the prefetch that writes it is gated on `scored.length > 0` so it may never run;
      // and execution.js:403 DELETES it after use, so it cannot survive to the next scan anyway.
      // Feasibility populated correctly all day because it uses the REAL `contract` in hand here.
      // Same inputs, same site — requiredMovePct is already computed inside moveFeasibility above.
      if (_feas && _feas.requiredPct != null) {
        try {
          _rrOut = VOL.rangeRegime(stock._intraRangePct, _feasElapsed, _feas.requiredPct, FEASIBILITY_HOLD_MIN);
        } catch (_rrErr) { /* observational */ }
      }
      if (_feas && _feas.ratio != null) {
        logEvent("filter", `[FEASIBILITY] ${stock.ticker} ${contract.expDays}DTE needs ${(_feas.requiredPct*100).toFixed(3)}% vs ${(_feas.availablePct*100).toFixed(3)}% available — ratio ${_feas.ratio.toFixed(2)} ${_feas.feasible ? "OK" : "NEEDS OUTSIZED MOVE"}${FEASIBILITY_ENFORCE ? "" : " | SHADOW"}`);
      }
    } catch (_fErr) { /* feasibility is observational — never block a trade on it */ }
  }

  // 8/24: MR-FADE invalidation — the level where the fade thesis is dead. 12/10: it is recorded and scored only; the exit engine
  // does NOT cut here (it uses the premium stop / take-profit / max hold). Tag the position so the exit recognises a fade.
  if (stock._mrFade) {
    (_openSame || position)._isMrFade = true;
    (_openSame || position)._mrInvalidation = (typeof stock._mrFade.invalidationPx === "number") ? stock._mrFade.invalidationPx : null;
  }
  if (stock._straddle) {
    (_openSame || position)._isStraddle = true;
    if (stock._straddle === "hold") {   // 11/08
      const _sp = _openSame || position;
      _sp._straddleHold = true; _sp._stradIvRv = stock._stradIvRv != null ? stock._stradIvRv : null;
      _sp._stradBid = contract && contract.bid != null ? contract.bid : null; _sp._stradAsk = contract && contract.ask != null ? contract.ask : null;   // entry quote -> spread paid
      _sp._stradRule = stock._stradRule || null;   // 11/10: which RV gate opened it ("har" | "session") — the pass line counts "har" only
    }
  }
  if (stock._structBreak) { (_openSame || position)._isStructBreak = true; }
  if (stock._isTrend) { (_openSame || position)._isTrend = true; }
  if (stock._eodMom) { (_openSame || position)._eodMom = true; (_openSame || position)._eodmRet = stock._eodmRet; }   // 10/29: end-of-day momentum
  // 10/12: a 21-DTE roll continues the same trade — carry the chandelier state (stop level, high-water mark) over
  if (stock._isTrend && stock._trendCarry && stock._trendCarry.ch) {
    (_openSame || position)._ch = { ...stock._trendCarry.ch, rolls: (stock._trendCarry.ch.rolls || 0) + 1, rolledFrom: stock._trendCarry.from || null };
  }
  if (stock._iTrend) { (_openSame || position)._iTrend = true; }
  if (stock._iCvdTag) { (_openSame || position)._iCvdTag = stock._iCvdTag; }
  if (stock._iOrTag && !(_openSame && _openSame._iOrTag)) { (_openSame || position)._iOrTag = stock._iOrTag; }
  if (stock._iMeta && !(_openSame && _openSame._iMeta)) { (_openSame || position)._iMeta = stock._iMeta; }   // 10/7: keep the FIRST entry's labels
  if (stock._mrMeta && !(_openSame && _openSame._mrMeta)) { (_openSame || position)._mrMeta = stock._mrMeta; }   // 10/6: keep the FIRST entry's range context   // 9/28: CVD agree/conflict tag (measure-only) → flows to outcome
  if (stock._driftFlow != null) { (_openSame || position)._driftFlow = stock._driftFlow; }   // 10/5: drift tag -> outcome
  if (stock._driftVwap != null) { (_openSame || position)._driftVwap = stock._driftVwap; }
  (_openSame || position)._entryX = {
    mrInvalidation: (stock._mrFade && typeof stock._mrFade.invalidationPx === "number") ? parseFloat(stock._mrFade.invalidationPx.toFixed(2)) : null,
    breadth:    (typeof state._breadth === "number") ? state._breadth : null,
    breadthMom: (typeof state._breadthMomentum === "number") ? state._breadthMomentum : null,
    ivp:        (typeof stock.ivPercentile === "number") ? stock.ivPercentile
                : (typeof state._ivRank === "number" ? state._ivRank : null),
    vwapDist:   (stock.intradayVWAP > 0 && price > 0)
                ? parseFloat((((price - stock.intradayVWAP) / stock.intradayVWAP) * 100).toFixed(3)) : null,
    buActive:   !!(state._buEpisode && state._buEpisode[stock.ticker] && state._buEpisode[stock.ticker].active),
    gapState:   stock._gapState || null,
    underlying: (typeof price === "number") ? parseFloat(price.toFixed(2)) : null,   // entry underlying (pos.price drifts to latest during the hold)
    rangePct:   (typeof stock._intraRangePct === "number") ? stock._intraRangePct : null,
    // ── 8/11: VOL INFRA (X-side). Measurements, not forecasts — every one of these was
    // observable at entry and none of them existed in the table before today.
    rv:         (typeof stock._rv === "number") ? parseFloat(stock._rv.toFixed(4)) : null,
    rvMethod:   stock._rvMethod || null,
    rvSparse:   stock._rvSparse === true ? 1 : (stock._rvSparse === false ? 0 : null),
    vrp:        (typeof stock._vrp === "number") ? parseFloat(stock._vrp.toFixed(4)) : null,
    ivrvRatio:  (typeof stock._ivrvRatio === "number") ? parseFloat(stock._ivrvRatio.toFixed(3)) : null,
    volRegime:  stock._volRegime || null,
    rangeRegime: (_rrOut && _rrOut.regime && _rrOut.regime !== "unknown") ? _rrOut.regime
               : (stock._rangeRegime || null),
    // ── 8/17: SIGNAL CLUSTERING ────────────────────────────────────────────
    // In data-gather the A/B/C fan-out turns ONE decision into THREE rows. Without a shared id
    // they are indistinguishable from three independent trades, and every N computed on the
    // outcome table inflates ~3x — the same error that made 2,320 telemetry rows look like a
    // sample until they collapsed to 112 independent windows. 8/11 read as "22 trades"; it was 7
    // decisions. Cluster on signalId before computing anything.
    signalId:   signalId || null,
    // minutes since the last close in the SAME ticker and direction. Data-gather removes the
    // post-close and post-stop cooldowns, so a re-entry 30s after a stop is path-dependent on the
    // trade before it, not a fresh observation. Blank means no prior close today.
    minSincePrior: (() => {
      try {
        // 8/17 FIX: the field is `optionType`, not `side` (closeEngine.js:501). Reading _rl.side
        // gave `undefined !== "call"` — always true — so this returned null on EVERY row and the
        // column would have been silently empty forever. The reconciler variant (reconciler.js:196)
        // omits the field entirely, so treat a missing optionType as "same ticker, side unknown"
        // and still report the gap rather than discarding it — a reconcile-removed position is
        // exactly the kind of prior close worth knowing about.
        const _rl = (state._recentLosses || {})[stock.ticker];
        if (!_rl || !_rl.closedAt) return null;
        if (_rl.optionType && _rl.optionType !== optionType) return null;
        return parseFloat(((Date.now() - _rl.closedAt) / 60000).toFixed(1));
      } catch (_e) { return null; }
    })(),
    rangeProj:  (_rrOut && _rrOut.projRange != null) ? parseFloat(_rrOut.projRange.toFixed(3))
              : (typeof stock._rangeProj === "number") ? parseFloat(stock._rangeProj.toFixed(3)) : null,
    rangeRatio: (_rrOut && _rrOut.ratio != null) ? parseFloat(_rrOut.ratio.toFixed(3))
              : (typeof stock._rangeRatio === "number") ? parseFloat(stock._rangeRatio.toFixed(3)) : null,
    atmIV:      (contract._surface && contract._surface.atmIV != null) ? parseFloat(contract._surface.atmIV.toFixed(4)) : null,
    skew:       (contract._surface && contract._surface.skew != null) ? parseFloat(contract._surface.skew.toFixed(4)) : null,
    termSlope:  (contract._surface && contract._surface.termSlope != null) ? parseFloat(contract._surface.termSlope.toExponential(3)) : null,
    chainN:     (contract._chainN != null) ? contract._chainN : null,
    medSpread:  (contract._surface && contract._surface.medSpreadPct != null) ? parseFloat(contract._surface.medSpreadPct.toFixed(4)) : null,
    spreadPct:  (typeof contract.spread === "number") ? parseFloat(contract.spread.toFixed(4)) : null,
    // spread as a share of the +12.5% target — the same 5% ceiling is ~43% of the prize on a
    // $1.86 1DTE contract and ~10% on an $8.26 40DTE one. Flat ceilings hide that.
    spreadCostShare: (typeof contract.spread === "number") ? parseFloat(((contract.spread / 0.125) * 100).toFixed(1)) : null,
    midAtDecision: (typeof contract._midAtDecision === "number") ? contract._midAtDecision : null,
    slipPct:    (typeof contract._slipPct === "number") ? contract._slipPct : null,
    reqMovePct: _feas && _feas.requiredPct  != null ? parseFloat((_feas.requiredPct  * 100).toFixed(4)) : null,
    availMovePct: _feas && _feas.availablePct != null ? parseFloat((_feas.availablePct * 100).toFixed(4)) : null,
    feasRatio:  _feas && _feas.ratio != null ? parseFloat(_feas.ratio.toFixed(3)) : null,   // 8/09: intraday range-so-far — the range-governor signal
    volPace:    (stock.hasIntraday && typeof stock.volPaceRatio === "number") ? parseFloat(stock.volPaceRatio.toFixed(3)) : null,   // 8/24: continuous volume pace at entry — the direction signal. null (not the ||1 default) when no intraday tape.
    arm:        stock._arm || null,   // 8/24: volPace split-book arm tag (vf | ctl)
  };

  // 8/24: ENTRY FORWARD-MOVE LEDGER — mirrors the near-miss/momo forward stamp. Records the
  // underlying at entry so a later scan stamps where it went at MOMO_SHADOW_MINS, independent of
  // when THIS position exits. Joined to outcomes on signalId. Observation only; wrapped so it can
  // never disturb the trade path.
  try {
    if (!Array.isArray(state._entryFwd)) state._entryFwd = [];
    // One row per SIGNAL. The A/B/C triple calls executeTrade 3x with a shared signalId; the
    // forward move is a property of ticker+time (identical for all legs) and outcomes join on
    // signalId, so dedupe here rather than write 3 near-identical rows.
    if (!signalId || !state._entryFwd.some(e => e.signalId === signalId)) {
      state._entryFwd.push({
        signalId: signalId || null, ticker: stock.ticker, side: optionType,
        at: Date.now(), px: price, score,
        volPace: (stock.hasIntraday && typeof stock.volPaceRatio === "number") ? parseFloat(stock.volPaceRatio.toFixed(3)) : null,
        fwdPct: null, fwdMins: null,
        // 10/12 (Harrison): mr-fade POST-EXIT SHADOW. The fade's own invalidation level and its reversion target (session
        // VWAP) are tracked for MR_SHADOW_TRACK_MIN after ENTRY, regardless of when the position exits — the in-position
        // shadow could never fire because the -18% premium stop exits first (~0.2% underlying on 3-4 DTE). Measure-only.
        ...((stock._mrFade && typeof stock._mrFade.invalidationPx === "number") ? {
          mrInv: stock._mrFade.invalidationPx, mrTgt0: (stock.intradayVWAP > 0 ? stock.intradayVWAP : null),
          mrInvMin: null, mrTgtMin: null, mrMfe: 0, mrMae: 0, mr60: null, mrTrack: 0, mrDone: false } : {}),
      });
      while (state._entryFwd.length > 500) state._entryFwd.shift();   // bounded: it now rides the Redis payload
    }
  } catch (_efErr) { /* observation only — never disturb an entry */ }

  state.tradeJournal.unshift({
    time:          new Date().toISOString(),
    ticker:        stock.ticker,
    action:        "OPEN",
    optionType,
    strike:        contract.strike,
    expDate:       contract.expDate,
    premium:       contract.premium,
    contracts,
    cost:          finalCost,
    score,
    scoreReasons:  scoreReasons,
    isBreakdownPut,                 // explicit: drives exitEngine's breakdown-vs-fade thesis exits
    delta:         contract.greeks.delta,
    iv:            parseFloat(((contract.iv||0.3)*100).toFixed(1)),
    vix,
    washSaleFlag:  stock._washSaleWarning || false,
    reasoning:     `Score ${score}/100. ${scoreReasons.slice(0,3).join(". ")}.${stock._washSaleWarning ? " - WASH SALE WARNING." : ""}`,
  });
  if (state.tradeJournal.length > 100) state.tradeJournal = state.tradeJournal.slice(0,100);

  const typeLabel = optionType === "put" ? "P" : "C";
  const dataLabel = contract.symbol ? "REAL" : "EST";

  // 10/28: post-fill — informational only (the real gates run pre-submit; the position is already owned here)
  if (!_dryRunMode && contract.spread > MAX_SPREAD_PCT) {
    const slippageEst = parseFloat((contract.premium * contract.spread * 0.5 * 100 * contracts).toFixed(2));
    logEvent("warn", `[WIDE-SPREAD] ${stock.ticker} filled with spread ${(contract.spread*100).toFixed(0)}% > ${(MAX_SPREAD_PCT*100).toFixed(0)}% (quote moved after the pre-submit check) - est. slippage $${slippageEst}`);
  }
  if (contract.oi > 0 && contract.oi < 50) {
    logEvent("warn", `- ${stock.ticker} LOW OI: ${contract.oi} - fill may be slow`);
  } else if (contract.oi === 0) {
    logEvent("warn", `- ${stock.ticker} OI UNKNOWN - treat as potentially illiquid`);
  }
  if (contract.spread > 0.15) {
    const slippageEst = parseFloat((contract.premium * contract.spread * 0.5 * 100 * contracts).toFixed(2));
    logEvent("warn", `- ${stock.ticker} WIDE SPREAD: ${(contract.spread*100).toFixed(0)}% - est. slippage $${slippageEst}`);
  }

  await saveStateNow();

  // ADD (6/14): one grep-able structured line per entry — slices put fires by tier/breadth/lab
  {
    const _lab = state._breadthLab;
    const _labStr = _lab
      ? `RSP-SPY:${_lab.spSpread ?? '?'}(${_lab.spLabel || '?'}) QQQE-QQQ:${_lab.nqSpread ?? '?'}(${_lab.nqLabel || '?'}) accel:${_lab.accel ?? '?'}`
      : 'lab:n/a';
    const _wt = stock._weeklyTrend;
    const _wkStr = _wt ? `${_wt.trendContext || '?'}/above10wk:${_wt.above10wk}` : 'weekly:n/a';
    const _tierStr = optionType === 'put'
      ? (((stock.dailyRsi || 0) >= 75) ? 'full' : ((stock.dailyRsi || 0) >= 70) ? 'soft' : 'standard')
      : 'call';
    logEvent('filter', `[ENTRY-FIRED] ${stock.ticker} ${optionType.toUpperCase()} score:${score} tier:${_tierStr} | RSI:${stock.rsi ?? '?'} dailyRSI:${stock.dailyRsi ?? '?'} | breadth:${state._breadth ?? '?'}% | ${_labStr} | wk:${_wkStr} | regime:${state._regimeClass || '?'} | reasons:${(scoreReasons||[]).slice(0,4).join(' · ')}`);
  }

  writeJournalEntry({
    id:             `${contract.symbol}_${Date.now()}`,
    contractSymbol: contract.symbol,
    ticker:         stock.ticker,
    optionType,
    strike:         contract.strike,
    expDate:        contract.expDate || contract.exp,
    tradeType:      'naked',
    isMeanReversion: isMeanReversion || false,
    openDate:       new Date().toISOString(),
    openDateET:     new Date().toLocaleString('en-US', {timeZone:'America/New_York'}),
    entryPrice:     contract.premium,
    entryContracts: contracts,
    entryCost:      finalCost,
    entryScore:     score,
    entryReasons:   scoreReasons || [],
    entryRSI:       optionType === 'put'
                      ? (stock.dailyRsi || stock.rsi || null)
                      : (stock.rsi || stock.liveRSI || null),
    entryDailyRSI:  stock.dailyRsi || null,
    entryDelta:     contract.greeks?.delta || contract.delta || null,
    entryIV:        contract.iv || null,
    entryVIX:       vix || null,
    entryIVR:       state._ivRank || null,
    entryIVP:            stock.ivPercentile ?? null,
    entryBreadth:        state._breadth ?? null,
    entryRegimeClass:    state._regimeClass || null,
    entryRegimeDuration: state._regimeDuration || 0,
    // ADD (6/14): put-validation slicing context for [ENTRY-FIRED] / journal breakdown
    entryPutTier:    optionType === 'put'
                       ? (((stock.dailyRsi || 0) >= 75) ? 'full' : ((stock.dailyRsi || 0) >= 70) ? 'soft' : 'standard')
                       : null,
    entryWeeklyTrend: stock._weeklyTrend
                       ? { above10wk: stock._weeklyTrend.above10wk, trendContext: stock._weeklyTrend.trendContext }
                       : null,
    entryBreadthLab: state._breadthLab
                       ? { spSpread: state._breadthLab.spSpread, spLabel: state._breadthLab.spLabel,
                           nqSpread: state._breadthLab.nqSpread, nqLabel: state._breadthLab.nqLabel,
                           accel: state._breadthLab.accel, trend: state._breadthLab.trend }
                       : null,
    entryMACD:      stock.macd || null,
    entryMomentum:  stock.momentum || null,
    dteBand:         dteBand || (_sameWeekLeg ? "sameweek" : "standard"),   // leg tag — was missing from the journal (needed for the leg A/B)
    entryADX:        stock._adx ?? stock.adx ?? 0,                            // intraday trend strength at entry — was missing from the journal
    entryRelStr:     stock._relStrength || 1.0,                              // relative strength at entry — for the SPY/QQQ divergence
    entryIntradayScore: (() => {                                             // 7/28: logging-only intraday score, for ranking validation vs the legacy score
      const _is = (state._intradayScore || {})[stock.ticker];
      return _is && _is[optionType] ? _is[optionType].score : null;
    })(),
    entryIntradayReasons: (() => {
      const _is = (state._intradayScore || {})[stock.ticker];
      return _is && _is[optionType] ? _is[optionType].reasons.join(" · ") : null;
    })(),
    macroSignal:    (state._agentMacro || {}).signal || 'neutral',
    _isGapDayEntry: (state._todayGapAbs || 0) >= 1.5,
    regimeAtEntry:  (state._marketRegime || {}).regime || 'unknown',
    peakPrice:      contract.premium,
    peakPct:        0,
    peakTime:       new Date().toISOString(),
    minsToPeak:     0,
    maxAdverseMove: 0,
    _thesisFulfilled: false,
    _thesisFailure:   false,
    closeDate:      null,
    closeDateET:    null,
    exitPrice:      null,
    exitReason:     null,
    exitRSI:        null,
    exitVIX:        null,
    pnl_apex:       null,
    pnl_alpaca:     null,
    pnl_pct:        null,
    hoursHeld:      null,
    isWin:          null,
    status:         'OPEN',
  }).catch(e => {});

  logEvent("trade",
    `BUY ${stock.ticker} $${contract.strike}${typeLabel} exp ${contract.expDate} | ${contracts}x @ $${contract.premium} | ` +
    `cost ${fmt(finalCost)} | score ${score} | delta ${contract.greeks.delta} | ${isMeanReversion ? "MEAN-REV" : exitParams.label} | [${dataLabel}] | ` +
    `OI:${contract.oi} spread:${(contract.spread*100).toFixed(1)}% | cash ${fmt(state.cash)} | heat ${(heatPct()*100).toFixed(0)}%`
  );
  return { filled: true, cost: finalCost, contracts, premium: contract.premium };   // 7/7: return cost so twin-entry can cost-match the same-week leg
}

function executeCreditSpread() {
  logEvent("warn", "executeCreditSpread called but APEX trades naked options only — returning null");
  return null;
}

// 8/26: DEDICATED GEX CHAIN FETCH. The incidental _gexChain stash in findContract captured only ONE
// side (the traded optionType) at ONE DTE, so GEX — which needs BOTH call+put at the SAME near expiry,
// fresh — almost never had both, and the regime switch ran blind. This pulls the FULL near-expiry call
// AND put chain (all strikes, no delta filter) and stamps both sides with the same DTE + timestamp.
// 9/30 (Harrison): GEX v2 dispatcher — full-book chain (multi-expiry, strike-bounded). Falls back to the
// v1 single-expiry fetch if v2 is disabled or comes back empty, so the regime is never lost.
async function fetchGexChain(ticker, spot) {
  if (GEX_V2_ENABLED && spot > 0) {
    const ok = await _fetchGexChainV2(ticker, spot);
    if (ok) return true;
    logEvent("scan", `[GEX-FETCH] ${ticker} v2 empty — falling back to v1 (single expiry)`);
  }
  return _fetchGexChainV1(ticker, spot);
}

async function _fetchGexChainV2(ticker, spot) {
  const _t0 = Date.now();
  try {
    const today = getETTime();
    const todayStr = today.toISOString().split("T")[0];
    const gte = todayStr;
    const lte = new Date(today.getTime() + GEX_V2_MAX_DAYS * 86400000).toISOString().split("T")[0];
    const sLo = (spot * (1 - GEX_V2_STRIKE_BAND)).toFixed(2);
    const sHi = (spot * (1 + GEX_V2_STRIKE_BAND)).toFixed(2);
    const _list = async (type) => {
      let out = [], tok = null;
      const base = `/options/contracts?underlying_symbol=${ticker}&expiration_date_gte=${gte}&expiration_date_lte=${lte}` +
                   `&strike_price_gte=${sLo}&strike_price_lte=${sHi}&type=${type}&limit=1000`;
      for (let p = 0; p < 8; p++) {
        const pg = await alpacaGet(tok ? `${base}&page_token=${tok}` : base, ALPACA_OPTIONS);
        if (!pg || !pg.option_contracts) break;
        out = out.concat(pg.option_contracts);
        tok = pg.next_page_token || null;
        if (!tok) break;
      }
      return out;
    };
    const [callsAll, putsAll] = await Promise.all([_list("call"), _list("put")]);
    // first N FUTURE expiries. 11/04: plus TODAY's expiry (0DTE) unless GEX_0DTE_MODE is "off" — Alpaca gives no greeks
    // for it, so its gamma is priced here from the mid quote (gex.js impliedVol + bsGamma). Open interest comes from the
    // contracts endpoint (yesterday's close), the same source as every other expiry.
    const _allExps = [...new Set([...callsAll, ...putsAll].map(c => c.expiration_date))].filter(e => e > todayStr).sort();
    const exps = _allExps.slice(0, GEX_V2_MAX_EXPIRIES);
    const _etOffH = (() => { try { const m = /GMT([+-]\d+)/.exec(new Date().toLocaleString("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })); return m ? +m[1] : -5; } catch (_) { return -5; } })();
    const _closeMs = Date.parse(`${todayStr}T16:00:00${_etOffH < 0 ? "-" : "+"}${String(Math.abs(_etOffH)).padStart(2, "0")}:00`);
    const _want0 = GEX_0DTE_MODE !== "off" && [...callsAll, ...putsAll].some(c => c.expiration_date === todayStr) && _closeMs - Date.now() > 60000;
    if (GEX_V2_INCLUDE_MONTHLY) {   // 10/6: always include the monthly (third-Friday) expiration inside the window
      try {
        const DC = require('./dayContext');
        const [yy, mm] = todayStr.split("-").map(Number);
        for (const [y, m] of [[yy, mm], [mm === 12 ? yy + 1 : yy, mm === 12 ? 1 : mm + 1]]) {
          const mo = DC.monthlyOpex(y, m);
          if (_allExps.includes(mo) && !exps.includes(mo)) exps.push(mo);
        }
        exps.sort();
      } catch (_moErr) { /* monthly is a bonus — never fail the fetch over it */ }
    }
    if (!exps.length) return false;
    const expSet = new Set(exps);
    if (_want0) expSet.add(todayStr);
    const calls = callsAll.filter(c => expSet.has(c.expiration_date));
    const puts  = putsAll.filter(c => expSet.has(c.expiration_date));
    if (!calls.length || !puts.length) return false;

    // snapshots in batches of 25 (Alpaca cap), limited concurrency so we don't burst the API
    const _snaps = async (contracts) => {
      const syms = contracts.map(c => c.symbol), batches = [];
      for (let i = 0; i < syms.length; i += 25) batches.push(syms.slice(i, i + 25).join(","));
      const snaps = {};
      for (let i = 0; i < batches.length; i += GEX_V2_SNAP_CONCURRENCY) {
        const chunk = batches.slice(i, i + GEX_V2_SNAP_CONCURRENCY);
        const res = await Promise.all(chunk.map(b =>
          alpacaGet(`/options/snapshots?symbols=${b}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP)
            .catch(e => { logEvent("scan", `[GEX-FETCH] ${ticker} v2 snapshot batch failed — ${e && e.message}`); return null; })));
        for (const r of res) Object.assign(snaps, (r && r.snapshots) || {});
      }
      return snaps;
    };
    // sides run sequentially so GEX_V2_SNAP_CONCURRENCY is the TOTAL in-flight cap, not per side
    const cSnap = await _snaps(calls);
    const pSnap = await _snaps(puts);
    const GEXM = require('./gex');
    let _n0 = 0, _n0skip = 0;
    // 0DTE implied vol per STRIKE from the out-of-the-money side (standard practice: an in-the-money option's price is mostly
    // intrinsic value, so a one-cent quote error swings its implied vol wildly). Both sides at a strike share that vol.
    const _iv0 = new Map();
    if (_want0) {
      const T0 = Math.max(15 * 60000, _closeMs - Date.now()) / (365 * 86400000);
      const _mid = (sn) => { const q = (sn && sn.latestQuote) || {}, bp = +q.bp || 0, ap = +q.ap || 0; return bp > 0 && ap >= bp ? (bp + ap) / 2 : 0; };
      for (const c of [...calls, ...puts]) {
        if (c.expiration_date !== todayStr) continue;
        const K = parseFloat(c.strike_price), isCall = c.type === "call" || /C\d{8}$/.test(c.symbol);
        if (isCall !== (K >= spot)) continue;   // OTM side only: calls at/above spot, puts below
        const sn = (isCall ? cSnap : pSnap)[c.symbol];
        const iv = (sn && +sn.impliedVolatility > 0) ? +sn.impliedVolatility : GEXM.impliedVol(_mid(sn), spot, K, T0, isCall ? "call" : "put");
        if (iv > 0) _iv0.set(K, iv);
      }
    }
    const _rows = (contracts, snaps, type) => {
      const rows = [];
      for (const c of contracts) {
        const snap = snaps[c.symbol]; if (!snap) continue;
        if (c.expiration_date === todayStr) {   // 0DTE: price the gamma ourselves
          const oi0 = parseInt((c.open_interest != null ? c.open_interest : 0) || 0, 10);
          const K = parseFloat(c.strike_price);
          const T0 = Math.max(15 * 60000, _closeMs - Date.now()) / (365 * 86400000);   // floor 15 min: gamma -> infinity at expiry
          const q = snap.latestQuote || {}, bp = +q.bp || 0, ap = +q.ap || 0;
          const mid = bp > 0 && ap >= bp ? (bp + ap) / 2 : 0;
          // no usable OTM quote at this strike (far wings quote 0.00): borrow the nearest strike's out-of-the-money vol
          const _near = () => { let best = null, bd = Infinity; for (const [k, v] of _iv0) { const d = Math.abs(k - K); if (d < bd) { bd = d; best = v; } } return best; };
          let iv0 = _iv0.get(K) || _near() || parseFloat(snap.impliedVolatility || 0);
          if (!(iv0 > 0)) iv0 = GEXM.impliedVol(mid, spot, K, T0, type) || 0;
          const gamma0 = iv0 > 0 ? GEXM.bsGamma(spot, K, T0, iv0) : 0;
          if (gamma0 > 0 && oi0 > 0) { rows.push({ strike: K, gamma: gamma0, oi: oi0, iv: iv0, T: T0, exp: todayStr, z0: true }); _n0++; }
          else _n0skip++;
          continue;
        }
        const g = snap.greeks || {};
        const gamma = parseFloat(g.gamma || 0);
        const oi = parseInt((c.open_interest != null ? c.open_interest : (snap.openInterest || snap.open_interest || 0)) || 0, 10);
        const iv = parseFloat(snap.impliedVolatility || 0);
        const T = Math.max(1 / 365, (new Date(c.expiration_date + "T16:00:00-04:00").getTime() - Date.now()) / (365 * 86400000));
        if (gamma || oi) rows.push({ strike: parseFloat(c.strike_price), gamma, oi, iv, T, exp: c.expiration_date });
      }
      return rows;
    };
    let callRows = _rows(calls, cSnap, "call"), putRows = _rows(puts, pSnap, "put");
    // shadow mode: keep 0DTE rows out of the regime but report what they would have done
    let _z0shadow = null;
    if (GEX_0DTE_MODE === "shadow") {
      _z0shadow = { call: callRows.filter(r => r.z0), put: putRows.filter(r => r.z0) };
      callRows = callRows.filter(r => !r.z0); putRows = putRows.filter(r => !r.z0);
    }
    if (!callRows.length || !putRows.length) return false;

    const nearExp = exps[0];
    const dte = Math.max(0, Math.round((new Date(nearExp + "T16:00:00-04:00").getTime() - Date.now()) / 86400000));
    const farDte = Math.max(0, Math.round((new Date(exps[exps.length - 1] + "T16:00:00-04:00").getTime() - Date.now()) / 86400000));
    const ts = Date.now();
    if (!state._gexChain) state._gexChain = {};
    state._gexChain[ticker] = {
      call: { rows: callRows, dte, spot, ts },
      put:  { rows: putRows,  dte, spot, ts },
      v2: true, exps, farDte, z0: _want0 ? { mode: GEX_0DTE_MODE, rows: _n0, skipped: _n0skip, shadow: _z0shadow } : null,
    };
    _gexFetchLog(ticker, `v2|${exps.length}|${dte}-${farDte}`, `[GEX-FETCH] ${ticker} v2 ${exps.length} exp (${dte}-${farDte}DTE)${_want0 ? ` + 0DTE (${_n0} priced, ${_n0skip} skipped, ${GEX_0DTE_MODE})` : ""} strikes ±${(GEX_V2_STRIKE_BAND*100).toFixed(0)}%: ${callRows.length}c/${putRows.length}p rows in ${Date.now() - _t0}ms`);
    return true;
  } catch (e) {
    logEvent("scan", `[GEX-FETCH] ${ticker} v2 failed — ${e && e.message}`);
    return false;
  }
}

async function _fetchGexChainV1(ticker, spot) {
  try {
    const today = getETTime();
    const gte = today.toISOString().split("T")[0];
    const lte = new Date(today.getTime() + 7 * 86400000).toISOString().split("T")[0];
    const _sideContracts = async (type) => {
      let out = [], tok = null;
      const base = `/options/contracts?underlying_symbol=${ticker}&expiration_date_gte=${gte}&expiration_date_lte=${lte}&type=${type}&limit=200`;
      for (let p = 0; p < 3; p++) {
        const pg = await alpacaGet(tok ? `${base}&page_token=${tok}` : base, ALPACA_OPTIONS);
        if (!pg || !pg.option_contracts) break;
        out = out.concat(pg.option_contracts);
        tok = pg.next_page_token || null;
        if (!tok) break;
      }
      return out;
    };
    const [calls, puts] = await Promise.all([_sideContracts("call"), _sideContracts("put")]);
    if (!calls.length || !puts.length) { logEvent("scan", `[GEX-FETCH] ${ticker} no contracts (${calls.length}c/${puts.length}p) — window ${gte}..${lte}`); return false; }
    // 8/27 FIX: skip 0DTE — Alpaca's snapshot returns no greeks/OI for the same-day expiry (findContract
    // never uses 0DTE either, only 1-5DTE). Pick the nearest FUTURE expiry, which has populated greeks/OI.
    const _todayStr = today.toISOString().split("T")[0];
    const _allExp = [...new Set([...calls, ...puts].map(c => c.expiration_date))].sort();
    const _nearExp = _allExp.find(e => e > _todayStr) || _allExp[0];
    const _nc = calls.filter(c => c.expiration_date === _nearExp);
    const _np = puts.filter(c => c.expiration_date === _nearExp);
    const _snapRows = async (contracts) => {
      const syms = contracts.map(c => c.symbol);
      const batches = [];
      for (let i = 0; i < syms.length; i += 25) batches.push(syms.slice(i, i + 25).join(","));   // 8/27 FIX: 100-symbol batches exceed Alpaca's snapshot cap and failed silently; findContract uses 25
      const results = await Promise.all(batches.map(b => alpacaGet(`/options/snapshots?symbols=${b}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP).catch(e => { logEvent("scan", `[GEX-FETCH] ${ticker} snapshot batch failed — ${e && e.message}`); return null; })));
      const snaps = results.reduce((acc, r) => ({ ...acc, ...((r && r.snapshots) || {}) }), {});
      const rows = [];
      for (const c of contracts) {
        const snap = snaps[c.symbol]; if (!snap) continue;
        const g = snap.greeks || {};
        const gamma = parseFloat(g.gamma || 0);
        // 8/27 FIX: open interest is on the CONTRACT (/options/contracts open_interest), NOT the snapshot.
        // snap.openInterest was always undefined -> oi=0 -> netGEX=0. Read c.open_interest; fall back to snap.
        const oi = parseInt((c.open_interest != null ? c.open_interest : (snap.openInterest != null ? snap.openInterest : (snap.open_interest || 0))) || 0, 10);
        if (gamma || oi) rows.push({ strike: parseFloat(c.strike_price), gamma, oi });
      }
      return rows;
    };
    const [callRows, putRows] = await Promise.all([_snapRows(_nc), _snapRows(_np)]);
    if (!callRows.length || !putRows.length) { logEvent("scan", `[GEX-FETCH] ${ticker} empty greeks/OI rows (${callRows.length}c/${putRows.length}p from ${_nc.length}/${_np.length} contracts @ ${_nearExp})`); return false; }
    const _dte = Math.max(0, Math.round((new Date(_nearExp + "T16:00:00-04:00").getTime() - Date.now()) / 86400000));
    const _ts = Date.now();
    if (!state._gexChain) state._gexChain = {};
    state._gexChain[ticker] = {
      call: { rows: callRows, dte: _dte, spot: spot || 0, ts: _ts },
      put:  { rows: putRows,  dte: _dte, spot: spot || 0, ts: _ts },
    };
    _gexFetchLog(ticker, `v1|${_nearExp}`, `[GEX-FETCH] ${ticker} ${_nearExp} (${_dte}DTE): ${callRows.length}c/${putRows.length}p`);
    return true;
  } catch (e) { logEvent("scan", `[GEX-FETCH] ${ticker} failed — ${e && e.message}`); return false; }
}

// 11/08: the straddle chain — both types, strikes within STRADDLE_STRIKE_BAND of spot, every 1-7 DTE expiry, with quotes,
// greeks and feed IV. Returns rows for straddleStrategy.pickPair (which picks the expiry and strike).
// opts.band (12/11): a wider strike window for the agent sleeve's spreads; the straddle's own callers pass nothing and get what they always got
async function fetchStraddleRows(ticker, spot, opts) {
  const C = require('./constants');
  const sameDay = !!(opts && opts.sameDay);   // 12/15: the agent sleeve may ask for today's expiry as well; every other caller gets what it always got
  const band = (opts && opts.band > 0 ? opts.band : null) || C.STRADDLE_STRIKE_BAND || 0.01, dMin = sameDay ? 0 : Math.max(1, C.STRADDLE_DTE_MIN || 1), dMax = C.STRADDLE_DTE_MAX || 7;
  const etToday = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const d0 = (k) => new Date(Date.parse(etToday + "T12:00:00Z") + k * 86400000).toISOString().slice(0, 10);
  const dte = (exp) => Math.round((Date.parse(exp + "T12:00:00Z") - Date.parse(etToday + "T12:00:00Z")) / 86400000);
  const rows = [];
  for (const type of ["call", "put"]) {
    const base = `/options/contracts?underlying_symbol=${ticker}&expiration_date_gte=${d0(dMin)}&expiration_date_lte=${d0(dMax)}&type=${type}&limit=200` +
                 `&strike_price_gte=${(spot * (1 - band)).toFixed(2)}&strike_price_lte=${(spot * (1 + band)).toFixed(2)}`;
    let all = [], tok = null, pages = 0;
    do {
      const pg = await alpacaGet(tok ? `${base}&page_token=${tok}` : base, ALPACA_OPTIONS);
      if (!pg || !pg.option_contracts) break;
      all = all.concat(pg.option_contracts); tok = pg.next_page_token || null; pages++;
    } while (tok && pages < 5);
    all = all.filter(c => String(c.expiration_date) > etToday || (sameDay && String(c.expiration_date) === etToday));   // never 0DTE, unless asked for
    const syms = all.map(c => c.symbol), snaps = {};
    for (let i = 0; i < syms.length; i += 25) {
      const r = await alpacaGet(`/options/snapshots?symbols=${syms.slice(i, i + 25).join(",")}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP).catch(() => null);
      Object.assign(snaps, (r && r.snapshots) || {});
    }
    for (const c of all) {
      const sn = snaps[c.symbol]; if (!sn) continue;
      const q = sn.latestQuote || {}, g = sn.greeks || {};
      rows.push({ symbol: c.symbol, type, strike: parseFloat(c.strike_price), exp: String(c.expiration_date), dte: dte(String(c.expiration_date)),
                  bid: parseFloat(q.bp || 0), ask: parseFloat(q.ap || 0), iv: parseFloat(sn.impliedVolatility || 0),
                  delta: parseFloat(g.delta || 0), theta: parseFloat(g.theta || 0), gamma: parseFloat(g.gamma || 0), vega: parseFloat(g.vega || 0),
                  oi: parseInt(sn.openInterest || c.open_interest || 0) });
    }
  }
  return rows;
}

// 12/11: the latest quote of each option contract -> { SYM: { bid, ask, mid } } (the agent sleeve marks its own option positions with this)
async function fetchOptionSnaps(symbols) {
  const out = {};
  for (let i = 0; i < (symbols || []).length; i += 25) {
    const r = await alpacaGet(`/options/snapshots?symbols=${symbols.slice(i, i + 25).join(",")}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP).catch(() => null);
    for (const [sym, sn] of Object.entries((r && r.snapshots) || {})) {
      const q = (sn && sn.latestQuote) || {}, b = parseFloat(q.bp || 0), a = parseFloat(q.ap || 0);
      const g = (sn && sn.greeks) || {}, num = (v) => (v != null && Number.isFinite(+v) ? +v : null);       // 12/12: greeks for the agent sleeve's risk view (per share, as Alpaca sends them)
      out[sym] = { bid: b, ask: a, mid: b > 0 && a > 0 ? +((a + b) / 2).toFixed(4) : 0, delta: num(g.delta), gamma: num(g.gamma), theta: num(g.theta), vega: num(g.vega), iv: num(sn && sn.impliedVolatility) };
    }
  }
  return out;
}

module.exports = {
  executeTrade, fetchStraddleRows, fetchOptionSnaps,
  fetchGexChain,
  executeCreditSpread,
  findContract, bsStrikeForDelta, getOptionsPrice,
  initExecution,
  calcPositionSize,
};
