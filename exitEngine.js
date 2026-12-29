// exitEngine.js — APEX V3.0
// Exit decision engine: evaluates all open positions and returns exit decisions.
// checkExits() is a pure function — it returns decisions, never calls closePosition.
// APEX: naked options only (SPY/QQQ). TP removed. Trail floor is sole profitable exit.
'use strict';

const { state, logEvent, markDirty }           = require('./state');
const { alpacaGet, getStockBars, getStockQuote, getCached: _getCached }
                                                = require('./broker');
const { triggerRescore }                       = require('./agent');
const { calcRSI, openRisk, realizedPnL,
        getETTime, isMarketHours }             = require('./signals');
const { getCached, setCache }                  = require('./market');
const { analyzeNews }                          = require('./market');

// 7/31: the 20-minute time cut. See the [TIME-CUT] block further down for the evidence.
// TIME_CUT_MIN is the single tunable; SAMEWEEK_DTE_MAX only classifies legacy positions
// opened before pos.dteBand existed.
// 8/03: the hard stop must stay breached this long before it fires. One extra scan, so a
// single bad bid (wide spread, thin book) cannot close a position at -12.5% on noise. Measured
// in TIME rather than scans because scan cadence varies under load.
// 8/04: SHADOW-ONLY thresholds for the never-green early cut. Nothing acts on these; they
// only decide when to write a [NEVER-GREEN] observation line. Three of them so one week of
// live sessions tells us which threshold is worth acting on, instead of fitting one to the
// past sample. Change these freely — they cannot affect a trade.
const NEVER_GREEN_PCTS = [0.04, 0.06, 0.08];
const NEVER_GREEN_MIN_MINS = 1.5;   // ignore the first 90s; entry fills and spreads settle

const STOP_CONFIRM_MS  = 15000;
// 8/05: only DEFER the stop when the spread is wide enough that the bid may be an artifact.
// First live firing (8/05 09:30) deferred a stop at a 1.3% spread — a perfectly trustworthy
// quote — and the position fell -13.8% -> -16.6% during the wait, about -$30. The confirmation
// was built for the 7/29 QQQ 680C spread blowout, not for tight-book stops. Below this
// threshold the stop fires immediately, exactly as it did before 8/03.
const STOP_CONFIRM_MIN_SPREAD_PCT = 8;

const TIME_CUT_MIN     = 20;   // minutes held before the cut is evaluated
const SAMEWEEK_DTE_MAX = 10;   // DTE fallback for classifying an untagged same-week leg
const { calcThesisIntegrity, isDayTrade }      = require('./risk');
const {
  STOP_LOSS_PCT, FAST_STOP_PCT, FAST_STOP_HOURS,
  MA50_BUFFER, MS_PER_DAY,
  MONTHLY_BUDGET, IV_COLLAPSE_PCT,
  ANTHROPIC_API_KEY,
  EARNINGS_SKIP_DAYS,
  GIVEBACK_EXIT_ENABLED = false, GIVEBACK_PEAK_MIN = 0.01, GIVEBACK_FLOOR = 0, GIVEBACK_MIN_HOLD_MIN = 10,
  LIVE_WIDE_SPREAD_PCT, LEG_STOP_PCT,
  MR_SCALP_FASTCUT_MIN = 5, MR_SCALP_FASTCUT_PEAK = 0.03, MR_SCALP_GIVEBACK_PEAK = 0.08, MR_SCALP_GIVEBACK_FRAC = 0.5,
  MR_SCALP_TRAIL_ARM = 0.10, MR_SCALP_TRAIL_GIVE = 0.04, MR_SCALP_TP = 0.20,
  CP1_CRASH_ENABLED = true, CP1_CRASH_PCT = -5,   // 9/20: aligned to constants (was false — silent-OFF would disable the crash rail)
  TREND_STOP_PCT = 0.125, TREND_ATR_STOP_MULT = 3.5, TREND_USTOP_FLOOR = 0.20, TREND_USTOP_CEIL = 0.55, TREND_STALE_DAYS = 14, TREND_STALE_PEAK = 0.05, TREND_TRAIL_ARM_PCT = 0.10, TREND_TRAIL_GIVEBACK_PCT = 0.05, TREND_ROLL_DTE = 21,
  TREND_TICKERS = ["QQQ"], TREND_EXIT_MODE = "chandelier", TREND_CHANDELIER_ATR = 3.0, TREND_CHANDELIER_CHECK_ET = 15.83,
  TREND_MODE = "shadow", TREND_RETIRE_LIVE = true, TREND_RETIRE_AFTER_ET = 9.583,   // 10/14: retire live trend-swing positions
  ITREND_STOP_PCT = 0.30, ITREND_MAX_HOLD_MIN = 60, ITREND_NOARM_MIN = 20, ladderFloor,
  UNIVERSAL_NOARM_ENABLED = true, UNIVERSAL_NOARM_MIN = 25,   // 9/20: aligned to constants (was false — silent-OFF would disable the no-arm cut)
  STRADDLE_TP_PCT = 0.35, STRADDLE_MAX_HOLD_MIN = 75,
  MR_FADE_TP = 0.30, MR_FADE_MAX_HOLD_MIN = 60, MR_FADE_STOP_PCT = 0.18, MR_FADE_STOP_COOLDOWN_MIN = 15,
  BREAK_MAX_HOLD_MIN = 120, BREAK_TRAIL_ARM_PCT = 0.25, BREAK_TRAIL_GIVEBACK_PCT = 0.15,
  FASTCUT_ENABLED = false, FASTCUT_MIN = 6, FASTCUT_PEAK_SHORT = 0.03, FASTCUT_PEAK_MID = 0.02,
  FASTCUT_PEAK_LONG = 0.012,
  USTOP_ENABLED = false, USTOP_ENFORCE = false, USTOP_MOVE_PCT = 0.0035,
  USTOP_MIN_OPT_PCT = 0.05, USTOP_MAX_OPT_PCT = 0.30,
  CHECKPOINTS_ENABLED = false, CHECKPOINT_MINS = [1, 3, 6, 10, 15, 20, 30], CHECKPOINT_TOL_MIN = 1,
} = require('./constants');


// ─── Helpers ─────────────────────────────────────────────────────────────────

// 7/28: single source of truth for "is this a breakdown put or a fade put". Prefers the explicit
// flag stamped at entry (execution.js); falls back to the old RSI inference ONLY for positions
// opened before the flag existed. Previously three separate sites each inferred this with slightly
// different expressions — one used entryDailyRSI, another used the intraday entryRSI — so the same
// position could be a fade put on one exit path and a breakdown put on another.
function _isBreakdownPut(pos) {
  if (!pos || pos.optionType !== "put") return false;
  if (typeof pos.isBreakdownPut === "boolean") return pos.isBreakdownPut;
  return (pos.entryDailyRSI || pos.entryRSI || 70) < 65;      // legacy positions only
}

function getTimeOfDayAnalysis() {
  const trades = state.closedTrades || [];
  if (trades.length < 5) return { best: "insufficient data", hourly: [] };
  const hourly = {};
  for (const trade of trades) {
    if (!trade.openDate) continue;
    const hour = new Date(trade.openDate).getHours();
    if (!hourly[hour]) hourly[hour] = { wins: 0, losses: 0, pnl: 0, trades: 0 };
    hourly[hour].trades++;
    hourly[hour].pnl += trade.pnl || 0;
    if ((trade.pnl || 0) > 0) hourly[hour].wins++;
    else hourly[hour].losses++;
  }
  const sorted = Object.entries(hourly)
    .map(([h, d]) => ({ hour: parseInt(h), ...d, winRate: d.trades ? Math.round(d.wins / d.trades * 100) : 0 }))
    .sort((a, b) => b.pnl - a.pnl);
  return {
    best:   sorted[0] ? `${sorted[0].hour}:00 ET (${sorted[0].winRate}% WR, $${sorted[0].pnl.toFixed(0)} P&L)` : "insufficient data",
    worst:  sorted[sorted.length-1] ? `${sorted[sorted.length-1].hour}:00 ET` : "--",
    hourly: sorted,
  };
}

function getTimeAdjustedStop(pos) {
  const daysOpen = (Date.now() - new Date(pos.openDate).getTime()) / MS_PER_DAY;
  const chgPct   = pos.currentPrice && pos.premium
    ? (pos.currentPrice - pos.premium) / pos.premium : 0;
  const isFlat   = Math.abs(chgPct) < 0.05;
  let stopPct    = STOP_LOSS_PCT;
  if      (daysOpen >= 8) stopPct = 0.15;
  else if (daysOpen >= 6) stopPct = 0.20;
  else if (daysOpen >= 4) stopPct = 0.25;
  else if (daysOpen >= 2) stopPct = 0.30;
  if (isFlat && daysOpen >= 4) stopPct = Math.min(stopPct, 0.20);
  if (isFlat && daysOpen >= 6) stopPct = Math.min(stopPct, 0.12);
  return stopPct;
}

// getDTEExitParams — returns stop/fast-stop params only.
// takeProfitPct removed. Trail floor is the sole profitable exit mechanism.
function getDTEExitParams(dte, daysOpen = 0) {
  const label = dte <= 21 ? "SHORT-DTE" : dte <= 45 ? "MONTHLY" : "MONTHLY+";
  return {
    stopLossPct:   0.15,   // aligned to STOP_LOSS_PCT 6/29 (note: this fn is currently unused; live stop is _activeHardStop=STOP_LOSS_PCT)
    fastStopPct:   dte <= 21 ? 0.15 : 0.20,
    trailActivate: dte <= 21 ? 0.12 : 0.22,
    trailStop:     dte <= 21 ? 0.07 : 0.12,
    label,
  };
}

function applyExitUrgency(agentResult) {
  if (!agentResult || !agentResult.exitUrgency) return;
  const urgency = agentResult.exitUrgency;
  if (urgency === "hold" || urgency === "monitor") return;
  const positions = state.positions || [];
  if (positions.length === 0) return;
  if (urgency === "trim" || urgency === "exit") {
    logEvent("macro", `[AGENT] exitUrgency=${urgency} — ${urgency === "exit" ? "scheduling exit on all losing positions" : "flagging for trim review"}`);
    positions.forEach(p => { p._exitUrgencyFlag = urgency; p._exitUrgencySetAt = Date.now(); });
  }
}

// ─── Pre-fetch position data (called by scanner before checkExits) ────────────
async function fetchPositionData(positions) {
  const posNewsCache = {};
  if (positions.length > 0) {
    const posNewsFetches = await Promise.all(positions.map(p => require('./market').getNewsForTicker(p.ticker)));
    positions.forEach((p, i) => { posNewsCache[p.ticker] = posNewsFetches[i] || []; });
  }

  const posSymbols = [...new Set(positions.flatMap(p => {
    if (p.isSpread) return [p.buySymbol, p.sellSymbol].filter(Boolean);
    return p.contractSymbol ? [p.contractSymbol] : [];
  }))].join(",");

  const { ALPACA_OPT_SNAP, OPTION_FEED } = require('./constants');
  const [posSnapData, ...posQuotes] = await Promise.all([
    posSymbols ? alpacaGet(`/options/snapshots?symbols=${posSymbols}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP) : Promise.resolve({}),
    ...positions.map(p => getStockQuote(p.ticker)),
  ]);
  const posSnapshots = posSnapData?.snapshots || {};
  return { posSnapshots, posQuotes, posNewsCache };
}

// ─── Bar cache for RSI checks (per scan cycle) ───────────────────────────────
const _posBarCache = new Map();

// ─── Main exit decision function ─────────────────────────────────────────────
// Returns: ExitDecision[] = [{pi, ticker, action, reason, exitPremium, contractSym}]
// Never mutates state. Never calls closePosition. Pure decision function.
// 10/12 (Harrison): one chandelier step for a trend-swing position. Returns { reason } / { noUnderlying }.
//   stop:       a fixed underlying level set once at entry (3.5 x ATR, clamped — the same distance the option-% stop used),
//               checked every scan. Carries over through rolls.
//   chandelier: once a day at/after TREND_CHANDELIER_CHECK_ET, using the live price as the close: exit if it is
//               TREND_CHANDELIER_ATR x ATR below the highest close since entry (calls; mirror for puts). Then the
//               high-water mark takes today's close. Never loosens.
function _chandelierStep(pos, stopPct, delta, prem, atr) {
  const isCall = pos.optionType !== "put";
  const u = state._uNow && state._uNow[pos.ticker];
  const uTs = state._uNowTs && state._uNowTs[pos.ticker];
  const fresh = u > 0 && (!uTs || Date.now() - uTs < 5 * 60000);
  if (!pos._ch) {
    const entryU = (pos._entryX && pos._entryX.underlying) || (fresh ? u : null);
    if (!(entryU > 0)) return { noUnderlying: true };
    const dist = (delta > 0 && prem > 0) ? stopPct * prem / delta : entryU * 0.028;   // option-% stop -> underlying $
    const hw = fresh ? (isCall ? Math.max(entryU, u) : Math.min(entryU, u)) : entryU;
    pos._ch = { side: isCall ? "call" : "put", entryU: +entryU.toFixed(2), stopPx: +(isCall ? entryU - dist : entryU + dist).toFixed(2),
                hi: +(isCall ? hw : entryU).toFixed(2), lo: +(isCall ? entryU : hw).toFixed(2), lastDay: null, rolls: 0 };
    markDirty();
    logEvent("scan", `[TREND-CHANDELIER] ${pos.ticker} ${pos._ch.side} armed — entry $${pos._ch.entryU}, stop $${pos._ch.stopPx}, ` +
      `exit if a close is ${TREND_CHANDELIER_ATR}xATR ${isCall ? "below the highest" : "above the lowest"} close (checked ${Math.floor(TREND_CHANDELIER_CHECK_ET)}:${String(Math.round((TREND_CHANDELIER_CHECK_ET % 1) * 60)).padStart(2, "0")} ET)`);
  }
  const ch = pos._ch;
  if (!fresh) return { noUnderlying: true };
  if (isCall ? u <= ch.stopPx : u >= ch.stopPx) {
    logEvent("scan", `[TREND-STOP] ${pos.ticker} $${u.toFixed(2)} through the underlying stop $${ch.stopPx}`);
    return { reason: "trend-stop" };
  }
  const et = getETTime(), h = et.getHours() + et.getMinutes() / 60;
  const today = et.toLocaleDateString("en-CA");
  if (h >= TREND_CHANDELIER_CHECK_ET && ch.lastDay !== today && atr > 0) {
    const level = isCall ? ch.hi - TREND_CHANDELIER_ATR * atr : ch.lo + TREND_CHANDELIER_ATR * atr;
    if (isCall ? u <= level : u >= level) {
      logEvent("scan", `[TREND-CHANDELIER] ${pos.ticker} close-check $${u.toFixed(2)} ${isCall ? "<=" : ">="} level $${level.toFixed(2)} (${isCall ? "high" : "low"} $${isCall ? ch.hi : ch.lo} ${isCall ? "-" : "+"} ${TREND_CHANDELIER_ATR}x ATR $${atr}) — trend broken, exiting`);
      return { reason: "trend-chandelier" };
    }
    if (isCall) ch.hi = +Math.max(ch.hi, u).toFixed(2); else ch.lo = +Math.min(ch.lo, u).toFixed(2);
    ch.lastDay = today; markDirty();
    const next = isCall ? ch.hi - TREND_CHANDELIER_ATR * atr : ch.lo + TREND_CHANDELIER_ATR * atr;
    logEvent("scan", `[TREND-CHANDELIER] ${pos.ticker} close-check $${u.toFixed(2)} — holding. ${isCall ? "High" : "Low"} close now $${isCall ? ch.hi : ch.lo}; exit level $${next.toFixed(2)} (stop $${ch.stopPx})`);
  }
  return {};
}

async function checkExits(positions, posSnapshots, posQuotes, posNewsCache, ctx) {
  const {
    dryRunMode = false,
    scanET,
    alpacaBalance = state.alpacaCash || state.cash || 0,
    pdtCount = 0,
    marketContext = {},
  } = ctx;

  const decisions = [];
  const _closedThisCycle = new Set();

  for (let pi = 0; pi < positions.length; pi++) {
    const pos   = positions[pi];
    const price = posQuotes[pi];
    if (!price) continue;
    if (pos._dryRunWouldClose) continue;
    if (pos._permissionBlocked) {
      const _blockedMins = pos._permissionBlockedAt
        ? (Date.now() - new Date(pos._permissionBlockedAt).getTime()) / 60000
        : 999;
      if (_blockedMins < 15) {
        logEvent("warn", `${pos.ticker} exit skipped — permission blocked (40310000), retrying in ${(15 - _blockedMins).toFixed(0)}min`);
        continue;
      }
      logEvent("warn", `${pos.ticker} permission block cooldown expired (${_blockedMins.toFixed(0)}min) — clearing flag`);
      delete pos._permissionBlocked;
      delete pos._permissionBlockedAt;
      delete pos._permBlockReason;
    }
    try {

    const dte       = Math.max(1, require('./tradingTime').calendarDTE(pos.expDate, null, NaN));   // 12/29: calendar days in ET (read a day short all session)
    const hoursOpen = (new Date() - new Date(pos.openDate)) / 3600000;
    const daysOpen  = hoursOpen / 24;

    // ── Price resolution (naked options only) ────────────────────────────────
    let curP;
    if (pos.contractSymbol && posSnapshots[pos.contractSymbol]) {
      const snap   = posSnapshots[pos.contractSymbol];
      const quote  = snap?.latestQuote || {};
      const greeks = snap?.greeks || {};
      const bid    = parseFloat(quote.bp || 0);
      const ask    = parseFloat(quote.ap || 0);
      const realPrice = bid > 0 && ask > 0 ? parseFloat(((bid + ask) / 2).toFixed(2)) : null;
      if (bid > 0) { pos.bid = bid; pos._bidAt = Date.now(); }
      if (ask > 0) pos.ask = ask;
      // LIVE SPREAD MONITOR (7/29). The entry cap (MAX_SPREAD_PCT) only sees the spread at
      // ENTRY. The 7/29 QQQ 680C entered legally and then widened to ~42% during the hold:
      // mid $6.36 vs bid $5.01. APEX marked it +9.5% and logged HOLD one scan before selling
      // at -13.8%. The mid was honest (it tracked delta to the cent) - it just was not a price
      // anyone would pay. QQQ moved 0.16% over the whole trade, so the spread WAS the loss.
      if (bid > 0 && ask > 0) {
        const _mid = (bid + ask) / 2;
        if (_mid > 0) {
          pos.spreadPct = parseFloat(((ask - bid) / _mid).toFixed(4));
          if (pos._entrySpreadPct == null) pos._entrySpreadPct = pos.spreadPct;
          if (pos.spreadPct > (pos._maxSpreadPct || 0)) pos._maxSpreadPct = pos.spreadPct;
          if (pos.spreadPct >= LIVE_WIDE_SPREAD_PCT && !pos._wideSpreadLogged) {
            pos._wideSpreadLogged = true;
            logEvent("warn",
              `[WIDE-SPREAD-LIVE] ${pos.ticker} ${pos.contractSymbol || ""} spread ` +
              `${(pos.spreadPct * 100).toFixed(0)}% (bid $${bid.toFixed(2)} / ask $${ask.toFixed(2)}) ` +
              `- first seen at ${((pos._entrySpreadPct || 0) * 100).toFixed(0)}%. Mid is NOT ` +
              `realisable; profit floor suppressed while wide.`);
          }
        }
      }
      const _staleSecs = pos._currentPriceUpdatedAt ? (Date.now() - pos._currentPriceUpdatedAt) / 1000 : 9999;
      const _freshCurrentPrice = _staleSecs < 30 ? pos.currentPrice : null;
      // FIX (6/17): when there's no live quote AND the cache is stale, carry forward the
      // LAST KNOWN real price instead of pos.premium. Falling back to premium forces
      // chg=0 → the position reads FLAT → every chg-based stop tier is silently skipped,
      // so a position down 45% on a dropped quote rides untouched to the 3:15 flatten.
      // _lastRealPrice preserves the true drawdown so the existing stops still fire.
      // Only changes behavior when blinded, and only toward seeing the real loss (safe
      // direction for long premium). _priceSource/_blindScans = provenance for Part B.
      const _liveOrFresh = realPrice || _freshCurrentPrice;
      curP = _liveOrFresh || pos._lastRealPrice || pos.premium;
      if (realPrice) {
        pos.realData = true; pos._currentPriceUpdatedAt = Date.now();
        pos._lastRealPrice = realPrice; pos._lastRealAt = Date.now();
        pos._priceSource = 'real'; pos._blindScans = 0;
      } else if (_freshCurrentPrice) {
        pos._lastRealPrice = _freshCurrentPrice; pos._lastRealAt = Date.now();
        pos._priceSource = 'cache'; pos._blindScans = 0;
      } else if (pos._lastRealPrice) {
        pos._priceSource = 'lastKnown';
        pos._blindScans = (pos._blindScans || 0) + 1;
        logEvent("warn", `${pos.ticker} no live price — carrying last-known $${pos._lastRealPrice} (blind ${pos._blindScans} scan(s), age ${((Date.now() - (pos._lastRealAt || Date.now())) / 1000).toFixed(0)}s)`);
      } else {
        pos._priceSource = 'premium';
        pos._blindScans = (pos._blindScans || 0) + 1;
        logEvent("warn", `${pos.ticker} no live price and no last-known — using entry premium floor (blind ${pos._blindScans})`);
      }
      if (greeks.delta) {
        pos.greeks = {
          delta: parseFloat(greeks.delta || 0).toFixed(3),
          theta: parseFloat(greeks.theta || 0).toFixed(3),
          gamma: parseFloat(greeks.gamma || 0).toFixed(4),
          vega:  parseFloat(greeks.vega  || 0).toFixed(3),
        };
        if (snap.impliedVolatility) pos.iv = parseFloat(snap.impliedVolatility);
      }
    } else {
      const _staleSecs = pos._currentPriceUpdatedAt ? (Date.now() - pos._currentPriceUpdatedAt) / 1000 : 0;
      const _valid     = pos.currentPrice > 0 && pos.currentPrice !== pos.premium;
      curP = (_staleSecs < 300 && _valid ? pos.currentPrice : null)
          || (pos.currentPrice > 0 ? pos.currentPrice : null)
          || pos.premium;
    }

    const chg = (curP > 0 && pos.premium > 0 && !isNaN(curP))
      ? (curP - pos.premium) / pos.premium : 0;

    if (curP > (pos.peakPremium || 0)) {
      pos.peakPremium = curP;
      pos._peakTime   = Date.now();
    }
    if (!pos._peakTime) pos._peakTime = new Date(pos.openDate || Date.now()).getTime();

    // 12/11 (Harrison): an option held for the agent sleeve. The agent decides when it closes: no ladder, stop or time cut here.
    // The 3:45 flatten still closes it. Carried overnight (a failed close) it is no longer the agent's trade: close at the first scan.
    if (pos._agentHold) {
      const _agD = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const _agOp = Date.parse(pos.openDate || pos.entryTime || "");
      if (Number.isFinite(_agOp) && _agD(_agOp) < _agD(Date.now())) {
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          logEvent("warn", `[AGENT-SLEEVE] ${pos.ticker} ${pos.contractSymbol} was carried overnight — closing now`);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'agent-stale', exitPremium: null, contractSym: pos.contractSymbol || null });
        }
      } else { pos.currentPrice = curP; markDirty(); }
      continue;
    }

    // ── 8/17: EXIT-PATH CHECKPOINTS ─────────────────────────────────────────
    // The outcome row compresses the whole trajectory into five scalars (peakPct, maePct,
    // minToPeak, rung5, rung125). That tells you a position reached +9.9% at minute 27 but nothing
    // about where it stood at minute 6 — which is exactly when the fast-cut decides. Every exit
    // rule (fast-cut at 6, trail arm, time-cut at 20) is therefore unfalsifiable without a live
    // experiment. Recording the return at fixed elapsed marks makes all of them answerable from
    // one dataset: "would a 10-minute cut have beaten 6?" becomes a query, not a deploy.
    // Captured on FIRST crossing of each mark and never overwritten, so a scan gap cannot rewrite
    // history. Wrapped: this file manages live positions and a throw here costs a stop.
    if (CHECKPOINTS_ENABLED) {
      try {
        const _cpOpen = new Date(pos.openDate || pos.entryTime || Date.now()).getTime();
        const _cpMin  = (Date.now() - _cpOpen) / 60000;
        if (Number.isFinite(_cpMin) && _cpMin >= 0 && curP > 0 && pos.premium > 0) {
          if (!pos._cp) pos._cp = {};
          // TOLERANCE. Without it a scan gap back-fills every unset mark with one late price:
          // a position first seen at minute 12 would stamp cp1, cp3, cp6 and cp10 all with the
          // 12-minute return, silently claiming a level was reached six times earlier than it was.
          // Scans run ~10s, so one minute is six scans of slack; past that the mark was genuinely
          // not observed and a BLANK is the honest record. Blanks are informative anyway — a
          // 6-minute fast-cut legitimately leaves cp10 onward empty.
          for (const _m of CHECKPOINT_MINS) {
            if (_cpMin >= _m && _cpMin <= _m + CHECKPOINT_TOL_MIN && pos._cp[_m] === undefined) {
              pos._cp[_m] = parseFloat((((curP - pos.premium) / pos.premium) * 100).toFixed(2));
              // 8/17: GREEKS + IV AT THE SAME MARK. pos.greeks and pos.iv are refreshed live at
              // ~line 258, so this is free. Without them a checkpoint says the trade was down 8%
              // but not WHY — and for a long-premium book "wrong on direction" and "IV crushed"
              // are different problems with different fixes. Delta + IV at entry and at each mark
              // lets a loss be decomposed into delta / theta / vega instead of guessed at.
              if (!pos._cpG) pos._cpG = {};
              pos._cpG[_m] = {
                d:  parseFloat(pos.greeks && pos.greeks.delta) || null,
                th: parseFloat(pos.greeks && pos.greeks.theta) || null,
                v:  parseFloat(pos.greeks && pos.greeks.vega)  || null,
                iv: (typeof pos.iv === "number" && pos.iv > 0) ? parseFloat(pos.iv.toFixed(4)) : null,
              };
            }
          }
        }
      } catch (_cpErr) { /* observational — must never affect an exit decision */ }
    }

    // ── 8/09: MR-SCALP FAST EXIT REGIME ──────────────────────────────────────────
    // These positions target a fast capitulation snap (winners peak ~11-14min), so the slow-book
    // trail/time-cut/progress-check (guarded off below with !pos._mrScalp) are wrong. Override with:
    // (1) 5-min fast-cut if it hasn't earned +3% — the CORE edge, kills grinders before they bleed;
    // (2) a 50%-of-peak give-back guard once up >=8%; (3) a tight peak-4pt trail once >=+10%; (4) a
    // hard take-profit. The hard stop, delta-compression, IV-collapse and 3:15 flatten still apply.
    if (pos._mrScalp) {
      const _msHeld    = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      const _msPeakChg = pos.premium > 0 ? ((pos.peakPremium || pos.premium) - pos.premium) / pos.premium : 0;
      let _msReason = null;
      if (_msHeld >= MR_SCALP_FASTCUT_MIN && _msPeakChg < MR_SCALP_FASTCUT_PEAK) {
        _msReason = `mr-fastcut`;
        logEvent("scan", `[MR-SCALP] ${pos.ticker} fast-cut — ${_msHeld.toFixed(0)}min, peak +${(_msPeakChg*100).toFixed(1)}% < ${(MR_SCALP_FASTCUT_PEAK*100).toFixed(0)}% — not snapping`);
      } else if (_msPeakChg >= MR_SCALP_GIVEBACK_PEAK && chg <= _msPeakChg * MR_SCALP_GIVEBACK_FRAC) {
        _msReason = `mr-giveback`;
        logEvent("scan", `[MR-SCALP] ${pos.ticker} give-back — peaked +${(_msPeakChg*100).toFixed(1)}%, now +${(chg*100).toFixed(1)}% — banking the snap`);
      } else if (_msPeakChg >= MR_SCALP_TRAIL_ARM && chg <= (_msPeakChg - MR_SCALP_TRAIL_GIVE)) {
        _msReason = `mr-trail`;
        logEvent("scan", `[MR-SCALP] ${pos.ticker} trail — peak +${(_msPeakChg*100).toFixed(1)}%, now +${(chg*100).toFixed(1)}% (peak-${(MR_SCALP_TRAIL_GIVE*100).toFixed(0)}pt)`);
      } else if (chg >= MR_SCALP_TP) {
        _msReason = `mr-tp`;
        logEvent("scan", `[MR-SCALP] ${pos.ticker} take-profit +${(chg*100).toFixed(1)}%`);
      }
      if (_msReason && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: _msReason, exitPremium: null, contractSym: pos.contractSymbol || null });
        continue;
      }
    }

    // ── 8/24: LITERATURE MR-FADE EXIT ────────────────────────────────────────────
    // MR fades are underwater-first by design; the fast-cut / time-cut / progress-check / cp1-crash
    // (all guarded off with !pos._isMrFade) would exit them at max adverse. Give the reversion room:
    // hold until a take-profit OR a max-hold cap. The hard stop, delta/IV guards and the 3:15 flatten
    // still apply as safety, so a fade can never be stranded. (12/10: the underlying-LEVEL invalidation in
    // pos._mrInvalidation is a scored measurement only. These premium rules ARE the fade exit; one definition of "wrong".)
    if (pos._isMrFade) {
      // 8/24 (panel fix): mr-fade is managed ENTIRELY in this block, then continues UNCONDITIONALLY so
      // the position bypasses ALL ~15 momentum/thesis drift rails below (fast-cut, time-stop, give-back,
      // thesis-collapsed/complete/no-follow, iv-collapse, dte-urgency, etc.) — those would cut the
      // underwater-first reversion early and defeat the whole strategy. Only the hard stop (floor) + the
      // take-profit + the max-hold cap apply here; the 3:15 hard-close cron still force-flattens externally.
      const _mfHeld = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      pos._mfPeak = Math.max(typeof pos._mfPeak === "number" ? pos._mfPeak : -Infinity, chg);   // track peak for the lock
      const _mfFloor = ladderFloor(pos._mfPeak);   // 8/31: ratcheting tier ladder (replaces single arm/giveback)
      let _mfReason = null;
      if (chg <= -MR_FADE_STOP_PCT)             _mfReason = "mr-fade-stop";      // -18% clears the underwater zone
      else if (chg >= MR_FADE_TP)               _mfReason = "mr-fade-tp";        // full reversion captured
      else if (_mfFloor !== null && chg <= _mfFloor)
                                                _mfReason = "mr-fade-lock";      // 8/31: tiered ladder — lock the rung floor before it round-trips
      else if (_mfHeld >= MR_FADE_MAX_HOLD_MIN) _mfReason = "mr-fade-maxhold";   // gave it room; time up
      if (_mfReason && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("scan", `[MR-FADE] ${pos.ticker} exit — ${_mfReason} (held ${_mfHeld.toFixed(0)}min, chg ${(chg*100).toFixed(1)}%)`);
        if (_mfReason === "mr-fade-stop" && MR_FADE_STOP_COOLDOWN_MIN > 0) {   // 10/12: the level failed — no re-fade here for a while
          if (!state._mrStopAt) state._mrStopAt = {};
          state._mrStopAt[pos.ticker] = Date.now(); markDirty();
          logEvent("scan", `[MR-FADE] ${pos.ticker} stopped out — no new mr-fade on ${pos.ticker} for ${MR_FADE_STOP_COOLDOWN_MIN} min`);
        }
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: _mfReason, exitPremium: null, contractSym: pos.contractSymbol || null });
      } else {
        // HOLD: the end-of-loop HOLD bookkeeping is bypassed by the continue below, so persist the live
        // price + mark dirty here (peak/trough/checkpoints already updated above line 364).
        pos.currentPrice = curP; markDirty();
        logEvent("scan", `[MR-FADE] ${pos.ticker} HOLD — ${_mfHeld.toFixed(0)}min, chg ${(chg*100).toFixed(1)}% (underwater-first room, stop ${(-STOP_LOSS_PCT*100).toFixed(0)}% / tp ${(MR_FADE_TP*100).toFixed(0)}% / max ${MR_FADE_MAX_HOLD_MIN}min)`);
      }
      continue;   // UNCONDITIONAL — hold or exit, mr-fade never falls through to the momentum/thesis rails
    }

    // ── 8/25: NEGATIVE-GAMMA TREND SLEEVE EXIT ───────────────────────────────────
    // The OPPOSITE of the MR exit: a trend must be allowed to RUN (Clenow — let winners run, cut
    // losers). Exempt from every fast-cut/drift rail (unconditional continue). Managed by: a hard-stop
    // floor, a TRAILING stop that arms once the trade is up and locks the trend gain on a giveback, and
    // a long max-hold. The 3:15 cron still flattens. Deep-ITM + longer-DTE (execution) keeps theta off
    // the hold so the trend has room to develop.
    if (pos._isStraddle) {
      // 9/14 (pair-coupled rewrite): a long straddle is ONE non-directional position made of two legs.
      // It is managed as a PAIR, never leg-by-leg — the losing leg being deep red is the expected,
      // healthy state (it's the premium bought for the winner's convexity), NOT a stop signal. Cutting
      // a leg independently would (a) throw away the hedge and (b) leave a naked directional winner if
      // the underlying then reverses. So: combined-$ take-profit closes BOTH legs; a pair time-stop
      // closes BOTH; regime-flip closes BOTH. No per-leg stop. Orphan (incomplete fill) still closes the
      // lone leg. Legs are matched by shared signalId.
      const _stHeld = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      const _stReg  = state._gexNow && state._gexNow[pos.ticker] && state._gexNow[pos.ticker].regime;
      // 11/08: V2 hold-to-close straddle. server.js closes both legs at 3:58 / 3:59 ET; from 3:57 this engine leaves them alone
      // (so a leg closed first by the 3:58 pass never reads as an orphan here). Carried overnight by a failed exit = no longer
      // the trade -> close at the next session's first scan.
      if (pos._straddleHold) {
        const _sEt = getETTime(), _sH = _sEt.getHours() + _sEt.getMinutes() / 60;
        const _etD = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const _op = Date.parse(pos.openDate || pos.entryTime || "");
        if (Number.isFinite(_op) && _etD(_op) < _etD(Date.now())) {
          if (!_closedThisCycle.has(pi)) {
            _closedThisCycle.add(pi);
            logEvent("warn", `[STRADDLE] ${pos.ticker} ${pos.contractSymbol} was carried overnight (opened ${_etD(_op)}) — closing now`);
            decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'straddle-stale', exitPremium: null, contractSym: pos.contractSymbol || null });
          }
          continue;
        }
        if (_sH >= 15.95) { pos.currentPrice = curP; try { require('./straddleStrategy').trackLeg(state, pos, curP); } catch (_) {} markDirty(); continue; }
      }

      // orphan (only one leg ever filled) — close this lone leg, never hold naked-directional
      if (pos._straddleOrphan && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("scan", `[VOL-STRADDLE] ${pos.ticker} ${pos.optionType||""} — ORPHAN close (incomplete straddle, not held naked)`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "straddle-orphan", exitPremium: null, contractSym: pos.contractSymbol || null });
        continue;
      }

      // find the sibling leg (same signalId, opposite option type). If missing → treat as orphan.
      const _sibIdx = state.positions.findIndex((q, qi) => qi !== pi && q._isStraddle
                        && q.signalId && pos.signalId && q.signalId === pos.signalId);
      if (_sibIdx === -1) {
        // sibling already closed/never existed → this leg is now naked; close it.
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          logEvent("scan", `[VOL-STRADDLE] ${pos.ticker} ${pos.optionType||""} — sibling gone, closing lone leg (no naked-directional)`);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "straddle-orphan", exitPremium: null, contractSym: pos.contractSymbol || null });
        }
        continue;
      }
      const _sib = state.positions[_sibIdx];

      // COMBINED dollar P&L across both legs = (curr - entry) * contracts * 100 for each leg.
      const _legPnl = (p, cur) => (((cur || p.currentPrice || p.premium) - p.premium) * (p.contracts || 1) * 100);
      const _thisPnl = _legPnl(pos, curP);
      const _sibCur  = _sib.currentPrice || _sib.premium;
      const _sibPnl  = _legPnl(_sib, _sibCur);
      const _pairPnl = _thisPnl + _sibPnl;
      const _pairCost = ((pos.cost || pos.premium * (pos.contracts||1) * 100) + (_sib.cost || _sib.premium * (_sib.contracts||1) * 100)) || 1;
      const _pairPct  = _pairPnl / _pairCost;   // combined return on total premium paid

      // 11/08: V2 holds to 3:58 by design — no take-profit, time stop or regime exit (the orphan rules above still apply)
      if (pos._straddleHold) { pos.currentPrice = curP; try { require('./straddleStrategy').trackLeg(state, pos, curP); } catch (_) {} markDirty(); continue; }   // 11/10: + pair path tracker
      // decide on the PAIR; act on BOTH legs at once (only the lower-index leg drives, to avoid double-firing)
      let _stReason = null;
      if (_pairPct >= STRADDLE_TP_PCT)             _stReason = "straddle-tp";         // combined move paid — harvest both
      else if (_stHeld >= STRADDLE_MAX_HOLD_MIN)   _stReason = "straddle-timestop";   // vol didn't show in the window — dump both
      else if (_stReg === "pos")                   _stReason = "straddle-regimeflip"; // amplifying regime gone — exit both

      if (_stReason) {
        // close BOTH legs together (guard each against double-close)
        for (const _li of [pi, _sibIdx]) {
          if (_closedThisCycle.has(_li)) continue;
          _closedThisCycle.add(_li);
          const _lp = state.positions[_li];
          decisions.push({ pi: _li, ticker: _lp.ticker, action: 'close', reason: _stReason, exitPremium: null, contractSym: _lp.contractSymbol || null });
        }
        logEvent("scan", `[VOL-STRADDLE] ${pos.ticker} PAIR exit — ${_stReason} (held ${_stHeld.toFixed(0)}min, combined ${(_pairPct*100).toFixed(1)}% / $${_pairPnl.toFixed(0)})`);
      } else {
        pos.currentPrice = curP; markDirty();
      }
      continue;   // straddle legs managed entirely here (as a pair)
    }

    if (pos._isStructBreak) {
      const _bHeld = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      pos._breakPeakChg = Math.max(typeof pos._breakPeakChg === "number" ? pos._breakPeakChg : -Infinity, chg);
      let _bReason = null;
      if (chg <= -STOP_LOSS_PCT)                                                                   _bReason = "break-stop";      // hard floor
      else if (pos._breakPeakChg >= BREAK_TRAIL_ARM_PCT && chg <= pos._breakPeakChg - BREAK_TRAIL_GIVEBACK_PCT) _bReason = "break-trail";  // lock the trend gain
      else if (UNIVERSAL_NOARM_ENABLED && _bHeld >= UNIVERSAL_NOARM_MIN && pos.trailFloorPct == null)
                                                                                                  _bReason = "break-noarm";   // 9/14: 54% of breakout trades never armed (+5%) & bled to maxhold. Cut on TIME+unarmed (like intraday no-arm), NOT on P&L — a dud at 25min is a dud at -3% or -10%.
      else if (_bHeld >= BREAK_MAX_HOLD_MIN)                                                       _bReason = "break-maxhold";
      if (_bReason && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("scan", `[BREAK] ${pos.ticker} exit — ${_bReason} (held ${_bHeld.toFixed(0)}min, chg ${(chg*100).toFixed(1)}%, peak ${(pos._breakPeakChg*100).toFixed(1)}%)`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: _bReason, exitPremium: null, contractSym: pos.contractSymbol || null });
      } else {
        pos.currentPrice = curP; markDirty();   // HOLD bookkeeping (the end-of-loop HOLD section is bypassed by the continue)
      }
      continue;   // UNCONDITIONAL — trend sleeve managed entirely here
    }

    // ── 8/27: TREND-SWING (multi-day) ────────────────────────────────────────────
    // Incremental profit-lock (trail) + -12.5% hard floor + roll before the theta cliff. NO intraday
    // time-cut/max-hold — this holds overnight (exempt from the 3:15 flatten in server.js; the exit
    // engine resumes managing it at next open). Unconditional continue, like the other sleeve blocks.
    if (pos._isTrend) {
      // 10/14 (Harrison): TREND-SWING RETIRED TO SHADOW. Any live trend-swing position still open is closed at the
      // first exit check from 9:35 ET (market hours only). No roll carry is written, so nothing is re-bought.
      if (TREND_MODE === "shadow" && TREND_RETIRE_LIVE) {
        const _rEt = getETTime(), _rH = _rEt.getHours() + _rEt.getMinutes() / 60;
        if (_rH >= TREND_RETIRE_AFTER_ET && isMarketHours()) {
          if (!_closedThisCycle.has(pi)) {
            _closedThisCycle.add(pi);
            logEvent("scan", `[TREND] ${pos.ticker} exit — trend-retired (trend-swing is shadow-only from 10/14; chg ${(chg*100).toFixed(1)}%, ${dte}DTE)`);
            decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'trend-retired', exitPremium: null, contractSym: pos.contractSymbol || null });
          }
          continue;
        }
      }
      pos._trendPeakChg = Math.max(typeof pos._trendPeakChg === "number" ? pos._trendPeakChg : -Infinity, chg);
      const _tDTE = dte;   // 8/27: LIVE dte (line ~198, from expDate) — decrements daily so trend-roll actually fires
      // 9/09 (Harrison): ATR-BASED UNDERLYING STOP. Flat -12.5% premium = ~0.85% underlying on a 0.65-delta call —
      // a normal down-day, not a trend break; it stopped -$654 & -$602 this week on noise. Clenow: stop on the
      // UNDERLYING at a volatility multiple. Convert 3.5*ATR into this leg's option-% each scan, clamped.
      let _tStopPct = TREND_STOP_PCT;
      const _tAtr   = (state._dailyMA && state._dailyMA[pos.ticker]) ? state._dailyMA[pos.ticker].atr : null;
      const _tDelta = Math.abs(parseFloat(pos.greeks && pos.greeks.delta) || 0) || 0.65;
      const _tPrem  = pos.premium || 0;
      if (_tAtr > 0 && _tDelta > 0 && _tPrem > 0) {
        const _moveUnder = TREND_ATR_STOP_MULT * _tAtr;
        const _rawOptPct = (_tDelta * _moveUnder) / _tPrem;
        _tStopPct        = Math.min(TREND_USTOP_CEIL, Math.max(TREND_USTOP_FLOOR, _rawOptPct));
        if (!pos._tStopLogged) {
          pos._tStopLogged = true;
          logEvent("scan", `[TREND-STOP] ${pos.ticker} ${_tDTE}DTE d${_tDelta.toFixed(2)} atr$${_tAtr.toFixed(2)} — ${TREND_ATR_STOP_MULT}xATR ($${_moveUnder.toFixed(1)} underlying) = ${(_rawOptPct*100).toFixed(0)}% option (clamped ${(_tStopPct*100).toFixed(0)}%) vs old ${(TREND_STOP_PCT*100).toFixed(0)}%`);
        }
      }
      let _tReason = null;
      // 10/12 (Harrison): CHANDELIER MODE (QQQ). Stop + chandelier are judged on the UNDERLYING (as in the backtest),
      // trail and stale are off, and a 21-DTE roll re-buys at once carrying this trade's stop + high-water mark.
      const _chMode = TREND_EXIT_MODE === "chandelier" && (TREND_TICKERS || []).includes(pos.ticker);
      if (_chMode) {
        const _ch = _chandelierStep(pos, _tStopPct, _tDelta, _tPrem, _tAtr);
        if (!_ch.noUnderlying && pos._chNoUSince) delete pos._chNoUSince;
        if (_ch.reason) _tReason = _ch.reason;
        else if (_ch.noUnderlying) {
          // 10/15 FIX: the option-% fallback fired at 9:30:07 on 10/15 (QQQ 734C, −$1,888) with QQQ at $729 — nowhere near
          // the $720.33 underlying stop. The underlying was simply not refreshed yet for the session, and the opening
          // option quote was wide. The stop is on the UNDERLYING; an option-% stand-in now applies only after the
          // underlying has been missing for 10 straight minutes AND it is 9:45 ET or later.
          if (!pos._chNoUSince) { pos._chNoUSince = Date.now(); logEvent("scan", `[TREND-STOP] ${pos.ticker} no fresh underlying price — holding on the underlying stop (option-% fallback only after 10 min and 9:45 ET)`); }
          const _nuEt = getETTime(), _nuH = _nuEt.getHours() + _nuEt.getMinutes() / 60;
          if (Date.now() - pos._chNoUSince >= 10 * 60000 && _nuH >= 9.75 && chg <= -_tStopPct) {
            _tReason = "trend-stop";
            logEvent("warn", `[TREND-STOP] ${pos.ticker} underlying missing ${((Date.now() - pos._chNoUSince) / 60000).toFixed(0)} min — option-% fallback stop (${(chg * 100).toFixed(0)}% <= -${(_tStopPct * 100).toFixed(0)}%)`);
          }
        }
        else if (_tDTE <= TREND_ROLL_DTE) {
          _tReason = "trend-roll";
          if (!state._trendRollCarry) state._trendRollCarry = {};
          state._trendRollCarry[pos.ticker] = { side: pos.optionType, ch: { ...pos._ch }, at: Date.now(), from: pos.contractSymbol || null };
          logEvent("scan", `[TREND-ROLL] ${pos.ticker} ${_tDTE}DTE — closing ${pos.contractSymbol || ""} and re-buying a fresh ~60-DTE contract; stop $${pos._ch.stopPx} and high-water $${pos._ch.side === "call" ? pos._ch.hi : pos._ch.lo} carry over`);
        }
      }
      else if (chg <= -_tStopPct)                                                                             _tReason = "trend-stop";
      else if (pos._trendPeakChg >= TREND_TRAIL_ARM_PCT && chg <= pos._trendPeakChg - TREND_TRAIL_GIVEBACK_PCT) _tReason = "trend-trail";
      else if (_tDTE <= TREND_ROLL_DTE)                                                                        _tReason = "trend-roll";
      else {
        // 9/14 (Harrison): STALE-TREND cut. Momentum has a horizon (Jegadeesh-Titman / Moskowitz-Pedersen);
        // a trade that never peaked +TREND_STALE_PEAK within TREND_STALE_DAYS calendar days is a signal that
        // didn't fire — exit rather than pay theta to wait. PEAK (not chg): a trade that ran +8% then faded is
        // handled by the trail; stale = never moved.
        const _tAgeDays = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / MS_PER_DAY;
        if (_tAgeDays >= TREND_STALE_DAYS && (pos._trendPeakChg || -Infinity) < TREND_STALE_PEAK) {
          _tReason = "trend-stale";
          logEvent("scan", `[TREND-STALE] ${pos.ticker} ${_tAgeDays.toFixed(1)}d old, peak only ${((pos._trendPeakChg||0)*100).toFixed(1)}% (<${(TREND_STALE_PEAK*100).toFixed(0)}%) — failed signal, cutting`);
        }
      }
      if (_tReason && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("scan", `[TREND] ${pos.ticker} exit — ${_tReason} (chg ${(chg*100).toFixed(1)}%, peak ${(pos._trendPeakChg*100).toFixed(1)}%, ${_tDTE}DTE)`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: _tReason, exitPremium: null, contractSym: pos.contractSymbol || null });
      } else {
        pos.currentPrice = curP; markDirty();
      }
      continue;   // UNCONDITIONAL — swing sleeve, holds overnight
    }

    // ── 8/28: INTRADAY-TREND (same-day) ──────────────────────────────────────────
    // Trail + hard stop. Intraday class — flattens at 3:15 via the cron (not exempt). No overnight,
    // no DTE roll. Own block before the generic rails, unconditional continue.
    // 10/29: END-OF-DAY MOMENTUM — held to the close by design (Baltussen et al.: last-30-min return). No stop, no ladder,
    // no time cut here; server.js closes it at 3:58 / 3:59pm ET. Only the market-wide emergency exits elsewhere apply.
    if (pos._eodMom) {
      pos.currentPrice = curP; markDirty();
      // 10/29 bug check: if the 3:58/3:59 exits failed and it was carried overnight, it is no longer the trade the
      // papers describe — close it at the first scan of the next session instead of holding it until 3:58 again.
      const _etD = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const _opened = Date.parse(pos.openDate || pos.entryTime || "");
      if (Number.isFinite(_opened) && _etD(_opened) < _etD(Date.now()) && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("warn", `[EOD-MOM] ${pos.ticker} ${pos.contractSymbol} was carried overnight (opened ${_etD(_opened)}) — closing now`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'eodm-stale', exitPremium: null, contractSym: pos.contractSymbol || null });
      }
      continue;
    }
    if (pos._iTrend) {
      pos._iTrendPeak = Math.max(typeof pos._iTrendPeak === "number" ? pos._iTrendPeak : -Infinity, chg);
      const _iHeld = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      const _iFloor = ladderFloor(pos._iTrendPeak);   // 8/31: ratcheting tier ladder
      let _iReason = null;
      if (chg <= -ITREND_STOP_PCT)               _iReason = "itrend-stop";
      else if (_iFloor !== null && chg <= _iFloor) _iReason = "itrend-lock";
      else if (_iHeld >= ITREND_NOARM_MIN && _iFloor === null) _iReason = "itrend-noarm";   // 9/02: never reached +5% in 20 min = dud, cut early
      else if (_iHeld >= ITREND_MAX_HOLD_MIN)     _iReason = "itrend-maxhold";
      if (_iReason && !_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        logEvent("scan", `[INTRADAY-TREND] ${pos.ticker} exit — ${_iReason} (chg ${(chg*100).toFixed(1)}%, peak ${(pos._iTrendPeak*100).toFixed(1)}%, floor ${_iFloor===null?"-":(_iFloor*100).toFixed(1)+"%"}, ${_iHeld.toFixed(0)}min)`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: _iReason, exitPremium: null, contractSym: pos.contractSymbol || null });
      } else { pos.currentPrice = curP; markDirty(); }
      continue;   // UNCONDITIONAL — intraday-trend sleeve managed here; 3:15 flatten closes survivors
    }

    // ── 8/11: GENERALIZED FAST-CUT ───────────────────────────────────────────────
    // Runs for every NON-scalp position. NOTE: the scalp block above only `continue`s when it
    // actually fires an exit, so a live scalp DOES fall through to here — the !pos._mrScalp
    // guard below is load-bearing, not belt-and-braces. Threshold scales with DTE
    // because a 40-DTE leg cannot print +3% on the same underlying move that moves a 1-DTE leg
    // 60%+ — judging both against one bar would just close every standard leg on schedule.
    // Deliberately placed BEFORE the trail/progress-check/time-cut so it gets first say on the
    // trades those rails would otherwise hold ~20 more minutes.
    // 8/24: CP1 CRASH RAIL. The fast-cut is a DRIFT detector (6-min, peak<bar) and is blind to an
    // INSTANT collapse — the -39.7% on 8/19 was closed before minute 6 ever looked. cp1 flagged all
    // four worst losses. Validated on the deduped set: a cut at cp1 <= -5% killed ZERO eventual +5%
    // recoverers (their cp1 never fell below -4.3%) while catching the fast crashes. Placed BEFORE the
    // fast-cut so it gets first say. Narrow by design: catches collapse, not drift.
    // 9/14: straddle legs exempt from cp1-crash. One leg of a straddle is ALWAYS red by design; cp1-crash
    // would amputate the losing leg within minutes, leaving a naked directional position (the trade we avoid).
    if (CP1_CRASH_ENABLED && !pos._mrScalp && !pos._isMrFade && !pos._isStraddle && !pos._cp1CrashFired && pos._cp && typeof pos._cp[1] === "number") {
      if (pos._cp[1] <= CP1_CRASH_PCT && !_closedThisCycle.has(pi)) {
        pos._cp1CrashFired = true;
        _closedThisCycle.add(pi);
        logEvent("scan", `[CP1-CRASH] ${pos.ticker} cp1 ${pos._cp[1].toFixed(1)}% <= ${CP1_CRASH_PCT}% — instant collapse, cutting before the fast-cut (min 6) can`);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'cp1-crash', exitPremium: null, contractSym: pos.contractSymbol || null });
        continue;
      }
    }

    if (FASTCUT_ENABLED && !pos._mrScalp && !pos._isMrFade && !pos._fastCutFired) {
      const _fcHeld = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      if (_fcHeld >= FASTCUT_MIN) {
        const _fcDTE  = pos.expiryDays ?? pos.expDays ?? 30;
        const _fcBar  = _fcDTE <= 8 ? FASTCUT_PEAK_SHORT : _fcDTE <= 21 ? FASTCUT_PEAK_MID : FASTCUT_PEAK_LONG;
        const _fcPeak = pos.premium > 0 ? ((pos.peakPremium || pos.premium) - pos.premium) / pos.premium : 0;
        if (_fcPeak < _fcBar) {
          pos._fastCutFired = true;
          if (!_closedThisCycle.has(pi)) {
            _closedThisCycle.add(pi);
            logEvent("scan", `[FAST-CUT] ${pos.ticker} ${_fcHeld.toFixed(0)}min held, peak +${(_fcPeak*100).toFixed(1)}% < ${(_fcBar*100).toFixed(1)}% bar (${_fcDTE}DTE) — not moving, cutting before it bleeds`);
            decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'fast-cut', exitPremium: null, contractSym: pos.contractSymbol || null });
            continue;
          }
        }
      }
    }

    // ── 7/30: TROUGH RATCHET, mirroring the peak above. ───────────────────────
    // pos.troughPremium feeds mae_pct in the close record (closeEngine:448). It was
    // previously only written by the RECONCILER (reconciler:665), which runs on Alpaca
    // sync cycles roughly every 5 minutes — so a trade held 7 minutes got one sample or
    // none, and max adverse excursion was unusable for sizing a tighter stop. Ratcheting
    // it here puts it on the same 10-second cadence as the peak. The reconciler write is
    // left in place: it is the same one-way min, so whichever fires first simply wins.
    if (curP > 0 && !isNaN(curP) && curP < (pos.troughPremium ?? Infinity)) {
      pos.troughPremium = curP;
      pos._troughTime   = Date.now();
    }
    if (pos.troughPremium == null && curP > 0 && !isNaN(curP)) {
      pos.troughPremium = curP;
      pos._troughTime   = Date.now();
    }

    // ── Confirmed peak (bolt-on 2: anti-whipsaw) ──────────────────────────────
    // The trail floor ratchets off _confirmedPeak, NOT the raw peakPremium above.
    // A new high must be corroborated by a SECOND consecutive scan (price still at/
    // above the staged high, within 2%) before it can raise the floor. This filters
    // single-print premium spikes / bid-ask wicks that would otherwise arm a floor we
    // immediately whipsaw through. In a genuine rally each new high confirms one scan
    // later, so the floor lags real moves by ~1 cycle but is never set by a lone wick.
    // _confirmedPeak is monotonic non-decreasing → the floor only ever ratchets up.
    // 7/29: when the live spread is WIDE the mid is not a sellable price, so it must not
    // ratchet a profit floor - that is exactly how the 680C armed a floor off a +9.8% MID peak
    // the bid never supported. NARROW spreads are untouched: the trail floor is a working
    // mechanism (114 trades, 51.8% win, avg +$39.44) and this leaves it exactly as it was.
    const _spreadWide = (pos.spreadPct || 0) >= LIVE_WIDE_SPREAD_PCT;
    const _peakMark   = (_spreadWide && pos.bid > 0) ? pos.bid : curP;
    if (pos._confirmedPeak == null) pos._confirmedPeak = pos.premium;
    if (_peakMark > pos._confirmedPeak) {
      if (pos._peakStaged && _peakMark >= (pos._peakStagedValue || 0) * 0.98) {
        // Second scan: the new high held → confirm it (to the higher of staged/current).
        pos._confirmedPeak   = Math.max(pos._peakStagedValue || _peakMark, _peakMark);
        pos._peakStaged      = false;
        pos._peakStagedValue = null;
      } else {
        // First scan seeing this new high (or price slipped vs the stage) — stage, don't act.
        pos._peakStaged      = true;
        pos._peakStagedValue = _peakMark;
      }
    } else if (pos._peakStaged) {
      // Price fell back below the confirmed peak before confirming → discard the spike.
      pos._peakStaged      = false;
      pos._peakStagedValue = null;
    }

    const curCash = state.cash + openRisk() + realizedPnL();
    if (curCash > (state.peakCash || MONTHLY_BUDGET)) state.peakCash = curCash;

    // ── Trigger 1: Rapid loss ─────────────────────────────────────────────────
    if (ANTHROPIC_API_KEY && isMarketHours()) {
      const prevChg  = pos._prevScanChg || chg;
      const scanDrop = chg - prevChg;
      if (scanDrop <= -0.05 && chg < 0) triggerRescore(pos, `rapid-loss: ${(scanDrop*100).toFixed(1)}% this scan`);
      pos._prevScanChg = chg;

      // ── Trigger 2: RSI reversal ───────────────────────────────────────────
      const lastRSICheck = pos._lastRSITriggerCheck || 0;
      if (Date.now() - lastRSICheck > 5 * 60 * 1000) {
        pos._lastRSITriggerCheck = Date.now();
        try {
          const rsiB = _posBarCache.get(pos.ticker) || await getStockBars(pos.ticker, 20);
          if (!_posBarCache.has(pos.ticker) && rsiB.length) _posBarCache.set(pos.ticker, rsiB);
          if (rsiB.length >= 14) {
            const liveRSI  = calcRSI(rsiB);
            const entryRSI = pos.optionType === "put"
              ? (pos.entryDailyRSI || pos.entryRSI || 70)
              : (pos.entryRSI || 70);
            const prevRSI  = pos._prevRSI || liveRSI;
            pos._prevRSI   = liveRSI;
            const putThesisDegrading  = pos.optionType === "put"  && entryRSI >= 65 && liveRSI > 60 && prevRSI <= 55;
            // BREAKDOWN-PUT MIRROR (7/25): a put entered on an intraday breakdown enters at LOW
            // RSI, so entryRSI>=65 never matches it and it had NO thesis exit at all. Its thesis
            // is "the downtrend continues", so it degrades when the tape BOUNCES — same shape as
            // callRSIDegrading. entryRSI < 65 cleanly separates breakdown puts from fade puts.
            const putBreakdownDegrading = _isBreakdownPut(pos) && liveRSI > 55 && prevRSI <= 50;
            const callRSIDegrading    = pos.optionType === "call" && entryRSI <= 40 && liveRSI > 55 && prevRSI <= 50;
            const _liveMACD           = pos._lastMACD || pos.entryMACD || "";
            const callMACDDegrading   = pos.optionType === "call" && _liveMACD.includes("bearish crossover") && !(pos.entryMACD||"").includes("bearish");
            if (putThesisDegrading || putBreakdownDegrading || callRSIDegrading || callMACDDegrading) {
              const reason = callMACDDegrading ? "macd-crossover-bearish" : `rsi-reversal: entry ${entryRSI} → now ${liveRSI.toFixed(0)}`;
              triggerRescore(pos, reason);
            }
          }
        } catch(e) {}
      }
    }

    // ── Delta compression stop ────────────────────────────────────────────────
    if (pos.contractSymbol) {
      const liveSnap = posSnapshots[pos.contractSymbol];
      if (liveSnap?.greeks) {
        const liveDelta = Math.abs(parseFloat(liveSnap.greeks.delta || 0));
        if (liveDelta > 0 && liveDelta < 0.12 && chg <= -0.15) {
          logEvent("scan", `${pos.ticker} delta compression stop — delta ${liveDelta.toFixed(3)} < 0.12, down ${(chg*100).toFixed(0)}%`);
          if (!_closedThisCycle.has(pi)) {
            _closedThisCycle.add(pi);
            decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "delta-compression", exitPremium: null, contractSym: pos.contractSymbol }); continue;
          }
        }
      }
    }

    // ── 50% premium floor stop ────────────────────────────────────────────────
    if (pos.premium > 0 && curP > 0) {
      const premiumFloor = pos.premium * 0.50;
      if (curP <= premiumFloor) {
        logEvent("scan", `${pos.ticker} 50% premium floor stop — entry $${pos.premium} floor $${premiumFloor.toFixed(2)} cur $${curP}`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "premium-floor", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Thesis integrity check ────────────────────────────────────────────────
    const _thesisCheckHours = hoursOpen < 24 ? 1 : 48;
    if (hoursOpen >= _thesisCheckHours && pos.optionType) {
      const curRSI      = pos._prevRSI      || pos.entryRSI      || 52;
      const curMACD     = pos._lastMACD     || pos.entryMACD     || "neutral";
      const curMomentum = pos._lastMomentum || pos.entryMomentum || "steady";
      const curMacro    = (state._agentMacro || {}).signal || "neutral";
      const integrity   = calcThesisIntegrity(pos, curRSI, curMACD, curMomentum, curMacro);

      pos.entryThesisScore = integrity.score;
      if (!pos.thesisHistory) pos.thesisHistory = [];
      if (!pos.thesisHistory.length || pos.thesisHistory[pos.thesisHistory.length-1]?.score !== integrity.score) {
        pos.thesisHistory.push({ time: new Date().toISOString(), score: integrity.score, notes: integrity.reasons.join("; ") });
        if (pos.thesisHistory.length > 10) pos.thesisHistory = pos.thesisHistory.slice(-10);
      }

      if (integrity.score < 20) {
        logEvent("warn", `[THESIS] ${pos.ticker} integrity collapsed ${integrity.score}/100 — closing`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "thesis-collapsed", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      } else if (integrity.score < 40) {
        logEvent("warn", `[THESIS] ${pos.ticker} integrity degraded ${integrity.score}/100`);
        if ((pos.fastStopPct || FAST_STOP_PCT) > 0.25) {
          pos.fastStopPct = 0.25;
          logEvent("warn", `[THESIS] ${pos.ticker} stop tightened to 25%`);
        }
      }

      const adjStop = getTimeAdjustedStop(pos);
      if (adjStop < STOP_LOSS_PCT && chg < -adjStop) {
        logEvent("warn", `[THESIS] ${pos.ticker} time-adjusted stop ${(adjStop*100).toFixed(0)}% hit after ${daysOpen.toFixed(1)} days`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "time-stop", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── DTE expiry urgency ────────────────────────────────────────────────────
    const dteDaysLeft = pos.expDate ? Math.max(0, require('./tradingTime').calendarDTE(pos.expDate, null, 30)) : 30;   // 12/29: calendar days in ET; the day before expiry used to read 0 and escape this rule
    if (dteDaysLeft <= 5 && dteDaysLeft > 0 && chg < -0.15) {
      logEvent("warn", `${pos.ticker} DTE urgency: ${dteDaysLeft}d remaining, ${(chg*100).toFixed(0)}% — closing`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "dte-urgency", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── Give-back exit (D3): worked, then round-tripped the whole move
    // Flag-gated. If premium peaked >= GIVEBACK_PEAK_MIN above entry and has given it
    // all back to <= GIVEBACK_FLOOR (curP basis, same as the peak), exit — independent
    // of the tiered stop. Min-hold filters early-noise round-trips. Catches the
    // "green then red" bleed the tiered stop only stops at -25%.
    if (GIVEBACK_EXIT_ENABLED) {
      const _gbHeldMin = (Date.now() - new Date(pos.openDate || pos.entryTime || Date.now()).getTime()) / 60000;
      const _gbPeakChg = ((pos.peakPremium || pos.premium) - pos.premium) / pos.premium;
      if (_gbHeldMin >= GIVEBACK_MIN_HOLD_MIN && _gbPeakChg >= GIVEBACK_PEAK_MIN && chg <= GIVEBACK_FLOOR) {
        logEvent("scan", `${pos.ticker} give-back exit — peaked +${(_gbPeakChg*100).toFixed(0)}% now ${(chg*100).toFixed(0)}% after ${_gbHeldMin.toFixed(0)}min`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "give-back", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Intraday tiered stop (day-trade loss schedule) ────────────────────────
    // Primary intraday loss control. Active from ENTRY (after a 2-min stale-
    // snapshot guard), measured from entry, evaluated on the BID (realizable
    // sell-side price). Tightens as the session runs; the hard -35% stop and the
    // -50% premium floor below remain always-on backstops. This replaces the old
    // hoursOpen>=2 fast-stop arming gap that left a day trade protected only by
    // the -35% hard stop for its first ~2 hours.
    {
      const _entryMsTS      = new Date(pos.openDate || pos.entryTime || Date.now()).getTime();
      const _minsSinceEntry = (Date.now() - _entryMsTS) / 60000;
      const _etDecimalTS    = scanET.getHours() + scanET.getMinutes() / 60;
      const _bidChg = (pos.bid > 0 && pos.premium > 0)
        ? (pos.bid - pos.premium) / pos.premium : chg;       // realizable (sell-side), fall back to mid
      let _tierStop;                                          // tightest applicable rung wins
      if      (_etDecimalTS >= 14.75) _tierStop = 0.12;       // after 2:45pm ET — tighten into the 3:15 flatten
      else if (_minsSinceEntry >= 90) _tierStop = 0.18;
      else if (_minsSinceEntry >= 60) _tierStop = 0.22;
      else if (_minsSinceEntry >= 30) _tierStop = 0.25;
      else                            _tierStop = 0.30;       // 0–30 min: room for the dip-buy to breathe
      if (_minsSinceEntry >= 2 && _bidChg <= -_tierStop) {
        const _tierLabel = _etDecimalTS >= 14.75 ? "after-2:45pm" : `${_minsSinceEntry.toFixed(0)}min`;
        logEvent("scan", `${pos.ticker} tiered-stop ${(_bidChg*100).toFixed(0)}% (bid) — tier ${_tierLabel} threshold -${(_tierStop*100).toFixed(0)}%`);
        pos._tierStopContext = {                              // instrumentation for rung calibration
          minsSinceEntry: Math.round(_minsSinceEntry),
          etDecimal: parseFloat(_etDecimalTS.toFixed(2)),
          tierStop: _tierStop,
          bidChg: parseFloat(_bidChg.toFixed(3)),
          peakChg: parseFloat((((pos.peakPremium || pos.premium) - pos.premium) / pos.premium).toFixed(3)),
        };
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "tiered-stop", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Fast stop (weekly / legacy only — day trades use the tiered stop above) ─
    const isWeeklyPos    = pos.expiryType === "weekly" || (pos.expDays || 30) <= 21;
    const fastStopWindow = isWeeklyPos ? FAST_STOP_HOURS : 120;
    const _agentBearish  = (state._agentMacro?.signal || "").includes("bearish");
    const _macroFastStop = (!pos.isSpread && pos.optionType === "call" && _agentBearish && chg <= -0.10)
      ? 0.12 : (pos.fastStopPct || FAST_STOP_PCT);
    const activeFastStop   = isWeeklyPos ? _macroFastStop : Math.min(0.15, _macroFastStop);
    const fastStopEligible = isWeeklyPos && hoursOpen >= 2 && hoursOpen <= fastStopWindow;
    if (fastStopEligible && chg <= -activeFastStop) {
      logEvent("scan", `${pos.ticker} fast-stop ${(chg*100).toFixed(0)}% in ${hoursOpen.toFixed(1)}hrs (threshold ${(activeFastStop*100).toFixed(0)}%)`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "fast-stop", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── IV collapse exit ──────────────────────────────────────────────────────
    if (pos.entryIV && pos.iv && pos.iv > 0) {
      const ivDrop = (pos.entryIV - pos.iv) / pos.entryIV;
      if (!(pos.optionType === "put" && chg > 0) && ivDrop >= IV_COLLAPSE_PCT && chg > -0.20) {
        logEvent("warn", `${pos.ticker} IV collapse: entry ${(pos.entryIV*100).toFixed(0)}% → current ${(pos.iv*100).toFixed(0)}% (${(ivDrop*100).toFixed(0)}% drop)`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "iv-collapse", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Hard stop ─────────────────────────────────────────────────────────────
    const _isOvernightCarry = hoursOpen >= 16 && pos.premium > 0;
    // 8/05: the hard stop is now PER LEG. LEG_STOP_PCT maps dteBand -> threshold; anything not
    // in the table (i.e. "standard") keeps STOP_LOSS_PCT unchanged. The overnight-carry widening
    // still takes precedence — a position held overnight is a different risk and keeps 28%.
    // Legacy positions with no dteBand fall back to DTE so pre-8/03 holdings are still covered.
    const _legBand = pos.dteBand
      || (Number.isFinite(dte) ? (dte <= 8 ? "sameweek" : (dte <= 16 ? "biweekly" : "standard")) : "standard");
    const _legStop = (LEG_STOP_PCT && LEG_STOP_PCT[_legBand] != null) ? LEG_STOP_PCT[_legBand] : STOP_LOSS_PCT;
    // ── 8/11 ITEM 1: UNDERLYING-REFERENCED STOP ───────────────────────────────
    // Converts "stop on a 0.35% adverse move in SPY/QQQ" into the option-percent this leg would
    // show for that move:  dP/P = delta * (move * underlying) / premium.
    // Uses CURRENT delta (pos.greeks is refreshed live at ~line 254), not entry delta — a 1DTE
    // option can go 0.42 -> 0.15 in twenty minutes, and converting on the stale value would
    // drift the stop exactly when it matters most. Clamped both ways so a delta collapse cannot
    // translate into an unbounded stop. SHADOW until USTOP_ENFORCE.
    let _uStopPct = null;
    if (USTOP_ENABLED) {
      const _uDelta = Math.abs(parseFloat(pos.greeks && pos.greeks.delta) || 0);
      const _uUnder = pos.price || 0;
      const _uPrem  = pos.premium || 0;
      if (_uDelta > 0 && _uUnder > 0 && _uPrem > 0) {
        const _raw = (_uDelta * (USTOP_MOVE_PCT * _uUnder)) / _uPrem;
        _uStopPct  = Math.min(USTOP_MAX_OPT_PCT, Math.max(USTOP_MIN_OPT_PCT, _raw));
        if (!pos._uStopLogged) {
          pos._uStopLogged = true;
          logEvent("scan", `[U-STOP] ${pos.ticker} ${dte}DTE d${_uDelta.toFixed(3)} — a ${(USTOP_MOVE_PCT*100).toFixed(2)}% underlying move = ${(_raw*100).toFixed(1)}% option move (clamped ${(_uStopPct*100).toFixed(1)}%) vs leg stop ${(_legStop*100).toFixed(1)}%${USTOP_ENFORCE ? "" : " | SHADOW"}`);
        }
      }
    }
    const _activeHardStop   = _isOvernightCarry && chg <= -0.10 ? 0.28
                            : (USTOP_ENFORCE && _uStopPct != null ? _uStopPct : _legStop);
    if (!pos._legStopLogged && _legStop !== STOP_LOSS_PCT) {
      pos._legStopLogged = true;
      logEvent("scan", `[LEG-STOP] ${pos.ticker} ${_legBand} ${dte}DTE — hard stop ${(_legStop*100).toFixed(1)}% (default ${(STOP_LOSS_PCT*100).toFixed(1)}%)`);
    }
    // 8/03: recovery above the stop cancels a pending breach. Placed BEFORE the breach test so
    // a position that dips and recovers inside the confirmation window is released cleanly.
    if (chg > -_activeHardStop && pos._stopBreachAt) {
      const _heldFor = ((Date.now() - pos._stopBreachAt) / 1000).toFixed(1);
      logEvent("scan", `[STOP-AVERTED] ${pos.ticker} was ${(_activeHardStop*100).toFixed(0)}% breached for ${_heldFor}s, now ${(chg*100).toFixed(1)}% — bad quote or a wick, not a real stop; position kept`);
      pos._stopBreachAt = null;
    }

    if (chg <= -_activeHardStop) {
      const _minsOpen = hoursOpen * 60;
      if (_minsOpen < 2 && chg <= -0.50) {
        logEvent("warn", `${pos.ticker} stop skipped — only ${_minsOpen.toFixed(1)}min old, ${(chg*100).toFixed(0)}% likely stale snapshot`);
      } else if (pos._stopBreachAt == null &&
                 (() => {
                   // Trust a tight book. Only a wide (or unknown) spread earns a second look.
                   const _sp = (pos.ask > 0 && pos.bid > 0) ? ((pos.ask - pos.bid) / pos.ask * 100) : null;
                   if (_sp != null && _sp < STOP_CONFIRM_MIN_SPREAD_PCT) {
                     logEvent("scan", `[STOP] ${pos.ticker} ${(chg*100).toFixed(1)}% — spread ${_sp.toFixed(1)}% is tight, bid trusted, closing immediately (no confirmation)`);
                     return false;   // fall through to the close branch below
                   }
                   return true;      // wide or unknown spread — confirm
                 })()) {
        // FIRST scan at or below the stop. Do NOT close yet — the -12.5% may be a momentarily
        // wide spread rather than a real move (cf. the 7/29 QQQ 680C spread blowout). Record
        // the breach and require it to survive STOP_CONFIRM_MS. The risk cap is unchanged; the
        // position is not being held for recovery, only checked twice.
        pos._stopBreachAt = Date.now();
        const _spreadPct = (pos.ask > 0 && pos.bid > 0) ? ((pos.ask - pos.bid) / pos.ask * 100) : null;
        logEvent("scan", `[STOP-PENDING] ${pos.ticker} ${(chg*100).toFixed(1)}% <= -${(_activeHardStop*100).toFixed(0)}% — confirming over ${STOP_CONFIRM_MS/1000}s before closing${_spreadPct != null ? ` | spread ${_spreadPct.toFixed(1)}%` : ""}`);
      } else if ((Date.now() - pos._stopBreachAt) < STOP_CONFIRM_MS) {
        // still inside the confirmation window and still breached — wait one more scan
      } else {
        const _stopLabel = _activeHardStop < STOP_LOSS_PCT
          ? `overnight-tightened-stop (${(_activeHardStop*100).toFixed(0)}%)` : `stop-loss`;
        logEvent("scan", `${pos.ticker} ${_stopLabel} ${(chg*100).toFixed(0)}%`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "stop", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Progress check ────────────────────────────────────────────────────────
    if (!pos._progressCheckFired && !pos._mrScalp && !pos._isMrFade) {   // 8/09: MR-scalp; 8/24: mr-fade holds for reversion
      const _entryTime   = new Date(pos.openDate || pos.entryTime || Date.now()).getTime();
      const _minsOpen    = (Date.now() - _entryTime) / 60000;
      const peakChgForPC = pos.premium > 0 ? (pos.peakPremium - pos.premium) / pos.premium : 0;
      const _entryRSI    = pos.entryRSI || 50;
      let _checkMins     = 90;
      if (_entryRSI < 20) _checkMins = 120;
      else if ((pos.macroSignal || '').includes('bearish') || pos._isGapDayEntry) _checkMins = 60;

      if (_minsOpen >= _checkMins && peakChgForPC < 0.05) {
        pos._progressCheckFired = true;
        logEvent("scan", `[PROGRESS-CHECK] ${pos.ticker} — held ${_minsOpen.toFixed(0)}min, peak only +${(peakChgForPC*100).toFixed(1)}% — thesis not gaining traction, exiting`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'progress-check', exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Trail floor — sole profitable exit (Schedule A) ───────────────────────
    // One-way profit-protection ratchet. NO fixed take-profit: the floor lifts as
    // the (confirmed) peak grows, banking more of the gain while the rest runs.
    // Persisted on pos.trailFloorPct; it only moves up, never down.
    //
    // Floor is measured off ENTRY premium and selected from the CONFIRMED peak.
    // Schedule A — floor sits 5pts behind peak at the bottom two rungs, then 2.5pts
    // behind from +12.5% upward:
    //   confirmed peak ≥ +5%    → floor   0%   (breakeven — don't give back once up 5%)
    //   confirmed peak ≥ +10%   → floor  +5%
    //   confirmed peak ≥ +12.5% → floor +10%
    //   confirmed peak ≥ +15%   → floor +12.5%
    //   confirmed peak ≥ +17.5% → floor +15%
    //   confirmed peak ≥ +20%   → floor +17.5%
    //   confirmed peak ≥ +22.5% → floor +20%   … +2.5pt per +2.5pt peak, no ceiling
    //   (e.g. peak +40% → floor +37.5%)
    // Above +12.5% the rung is floor% = floor(peakChg/0.025) * 0.025 − 0.025, i.e.
    // peak rounded down to the 2.5pt grid, minus 2.5pts. The +1e-9 nudge defeats a
    // float-floor error where e.g. 0.15/0.025 == 5.9999999999 → would mis-round down.
    const peakChg       = pos.premium > 0 ? ((pos._confirmedPeak || pos.premium) - pos.premium) / pos.premium : 0;
    const _entryPremium = pos.premium || curP;

    // 1. Candidate floor% from the confirmed peak (Schedule A)
    let _candidateFloorPct = null;
    if      (peakChg >= 0.125) _candidateFloorPct = Math.floor(peakChg / 0.025 + 1e-9) * 0.025 - 0.025;
    else if (peakChg >= 0.10)  _candidateFloorPct = 0.05;   // +10–12.5% band → lock +5%
    else if (peakChg >= 0.05)  _candidateFloorPct = 0.00;   // +5–10%  band → breakeven
    // peakChg < 5%: no profit floor yet — hard stop governs

    // 2. Ratchet up only — never lower an existing floor
    if (_candidateFloorPct != null &&
        (pos.trailFloorPct == null || _candidateFloorPct > pos.trailFloorPct)) {
      pos.trailFloorPct = parseFloat(_candidateFloorPct.toFixed(4));
      const _lbl = _candidateFloorPct === 0 ? "breakeven" : `+${(_candidateFloorPct*100).toFixed(1)}%`;
      if (!pos[`_floorLogged_${_lbl}`]) {
        pos[`_floorLogged_${_lbl}`] = true;
        logEvent("scan", `[TRAIL-FLOOR] ${pos.ticker} confirmed peak +${(peakChg*100).toFixed(1)}% — floor raised to ${_lbl} of entry`);
      }
    }

    // 3. Enforce the active floor against the BID (bolt-on 1: realizable sell price,
    //    not mid). A "+5% floor" should be +5% you can actually fill — selling at the
    //    bid after crossing the spread. Falls back to mid when no live bid is present.
    if (pos.trailFloorPct != null) {
      const _floorPrice = _entryPremium * (1 + pos.trailFloorPct);
      const _exitMark   = (pos.bid > 0) ? pos.bid : curP;
      const _markLabel  = (pos.bid > 0) ? "bid" : "mark";
      if (_exitMark <= _floorPrice && !_closedThisCycle.has(pi)) {
        const _floorTxt = pos.trailFloorPct === 0 ? "breakeven" : `+${(pos.trailFloorPct*100).toFixed(1)}%`;
        logEvent("scan",
          `[TRAIL-EXIT] ${pos.ticker} ${_markLabel} $${_exitMark.toFixed(2)} <= floor $${_floorPrice.toFixed(2)} ` +
          `(${_floorTxt} of entry, confirmed peak +${(peakChg*100).toFixed(1)}%) — banking gain`
        );
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'trail-floor', exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── 7/31: TIME CUT ON POSITIONS THAT HAVE NOT DONE ANYTHING ───────────────
    // Sits AFTER the ladder ratchet (so trailFloorPct reflects this scan's confirmed peak)
    // and AFTER floor enforcement (so the designed trail-floor exit gets first refusal).
    // Only catches what survives both.
    //
    // Corrected week 7/27-7/31: the whole book was 14 trades that cleared the +12.5% rung
    // (+$1,768). The other 43 netted -$1,081, and the deepest hole was the 18 whose peak
    // never reached +5% at all (-$1,065). Motivation is HEAT as much as P&L — an unarmed
    // position still counts in openRisk() and blocks better entries.
    // ── 8/04: NEVER-GREEN SHADOW TRACKER. OBSERVATION ONLY — NEVER CLOSES ANYTHING. ──
    // Records the first instant a position is BOTH past a drawdown threshold AND has never
    // traded above its entry. closeEngine prints the comparison against the real exit when the
    // position closes. This is how the threshold gets chosen from forward data rather than a
    // guess. Whole block is try/catch wrapped so an observation can never disturb a scan.
    try {
      const _ngMins = pos.openDate ? (Date.now() - new Date(pos.openDate).getTime()) / 60000 : 0;
      // "never green" = the peak premium has never exceeded the entry premium.
      const _everGreen = (pos.peakPremium || 0) > (_entryPremium || pos.premium || 0);
      if (!_everGreen && _ngMins >= NEVER_GREEN_MIN_MINS) {
        if (!pos._ngShadow) pos._ngShadow = {};
        for (const _t of NEVER_GREEN_PCTS) {
          const _key = String(Math.round(_t * 100));
          if (pos._ngShadow[_key] == null && chg <= -_t) {
            pos._ngShadow[_key] = { pct: parseFloat((chg * 100).toFixed(1)), mins: parseFloat(_ngMins.toFixed(1)) };
            logEvent("scan",
              `[NEVER-GREEN] ${pos.ticker} ${pos.dteBand || "?"} would cut at -${_key}% — ` +
              `${_ngMins.toFixed(1)}min in, now ${(chg * 100).toFixed(1)}%, never traded above entry | SHADOW ONLY, position kept`);
          }
        }
      }
    } catch (_ngErr) { /* observation only — never disturb the scan */ }

    if (!pos._timeCutFired && !pos._mrScalp && !pos._isMrFade) {   // 8/09: MR-scalp; 8/24: mr-fade holds for reversion (own exit below)
      const _tcEntry = new Date(pos.openDate || pos.entryTime || Date.now()).getTime();
      const _tcMins  = (Date.now() - _tcEntry) / 60000;

      if (_tcMins >= TIME_CUT_MIN) {
        // trailFloorPct IS the ladder's own record of what the confirmed peak achieved:
        //   null -> never reached +5%  ·  0 -> reached +5%  ·  0.05 -> reached +10%
        //   >= 0.10 -> reached +12.5%, the tight rung
        // So both rules read one field and introduce no new computation.
        const _armed     = pos.trailFloorPct != null;
        const _tightRung = _armed && pos.trailFloorPct >= 0.10;
        const _isSameWk  = pos.dteBand === "sameweek" ||
                           (pos.dteBand == null && Number.isFinite(dte) && dte <= SAMEWEEK_DTE_MAX);

        let _tcReason = null;
        // RULE B — both legs. Cannot touch a winner: anything that eventually peaked
        // >=12.5% passed through +5% early, so a floor is armed well before minute 20.
        if (!_armed) {
          _tcReason = "no floor armed — peak never reached +5%";
        }
        // SAME-WEEK ONLY — higher bar, and deliberately NOT applied to the standard leg:
        // all seven >20-minute winners that week were standard (+$769), none were same-week.
        else if (_isSameWk && !_tightRung) {
          _tcReason = "same-week leg has not cleared the +12.5% rung";
        }

        if (_tcReason && !_closedThisCycle.has(pi)) {
          pos._timeCutFired = true;
          logEvent("scan",
            `[TIME-CUT] ${pos.ticker} ${pos.dteBand || (_isSameWk ? "sameweek?" : "standard?")} — ` +
            `held ${_tcMins.toFixed(0)}min, peak +${(peakChg*100).toFixed(1)}%, ` +
            `floor ${_armed ? (pos.trailFloorPct*100).toFixed(1)+"%" : "none"} — ${_tcReason}; freeing the capital`
          );
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'time-cut', exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── Thesis complete — RSI normalization ───────────────────────────────────
    const _entryRSITC   = pos.entryRSI || 50;
    const _curRSI       = pos._prevRSI || _entryRSITC;
    const _callFulfilled = pos.optionType === "call" && _entryRSITC <= 45 && _curRSI > 55;
    const _entryDRSI    = pos.entryDailyRSI || pos.entryRSI || 50;
    const _curDRSI      = pos.dailyRsi || _curRSI;
    const _putFulfilled  = pos.optionType === "put"  && _entryDRSI >= 65 && _curDRSI < 50;
    // BREAKDOWN-PUT MIRROR: a fade put is fulfilled when RSI normalizes DOWN from overbought.
    // A breakdown put is fulfilled when the fall has DELIVERED — intraday RSI now deeply oversold.
    const _putBDFulfilled = _isBreakdownPut(pos) && _curRSI <= 30;

    if ((_callFulfilled || _putFulfilled || _putBDFulfilled) && !pos._thesisFulfilled) {
      pos._thesisFulfilled   = true;
      pos._thesisFulfilledAt = Date.now();
      logEvent("scan", `[THESIS FULFILLED] ${pos.ticker} RSI ${_entryRSITC}→${_curRSI.toFixed(0)} | gain: ${chg >= 0 ? '+' : ''}${(chg*100).toFixed(1)}%`);
    }

    if (pos._thesisFulfilled && !pos._thesisAutoClose && hoursOpen >= 0.5) {
      if (chg >= 0.03) {
        pos._thesisAutoClose = true;
        logEvent("scan", `[THESIS COMPLETE] ${pos.ticker} RSI normalized | gain: +${(chg*100).toFixed(1)}% — closing`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'thesis-complete', exitPremium: null, contractSym: pos.contractSymbol || null });
        }
        if (!state._dailyThesisComplete) state._dailyThesisComplete = {};
        state._dailyThesisComplete[pos.ticker] = {
          entryRSI:   pos.optionType === "put" ? _entryDRSI : _entryRSITC,
          closedAt:   new Date().toISOString(),
          optionType: pos.optionType,
        };
        markDirty();
        continue;
      } else if (chg > -0.05) {
        const _hrsAfter = (Date.now() - (pos._thesisFulfilledAt || Date.now())) / 3600000;
        if (_hrsAfter >= 4) {
          pos._thesisAutoClose = true;
          logEvent("scan", `[THESIS COMPLETE] ${pos.ticker} RSI normalized ${_hrsAfter.toFixed(1)}h ago, flat — closing`);
          if (!_closedThisCycle.has(pi)) {
            _closedThisCycle.add(pi);
            decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: 'thesis-no-follow', exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
          }
        }
      }
    }

    // ── Hourly thesis degradation ─────────────────────────────────────────────
    if (hoursOpen >= 1 && Math.floor(hoursOpen) > (pos._lastThesisCheck || 0)) {
      pos._lastThesisCheck = Math.floor(hoursOpen);
      try {
        const tBars = _posBarCache.get(pos.ticker) || await getStockBars(pos.ticker, 20);
        if (!_posBarCache.has(pos.ticker) && tBars.length) _posBarCache.set(pos.ticker, tBars);
        if (tBars.length >= 15) {
          const curRSI  = calcRSI(tBars);
          const entryRSI = pos.entryRSI || (pos.optionType === "put" ? 75 : 30);
          // BREAKDOWN-PUT MIRROR: fade put degrades when RSI falls back from overbought; a
          // breakdown put degrades when RSI RECOVERS (the breakdown failed). Both lock to breakeven.
          // Classify with the SAME expression block A uses (prefers entryDailyRSI) so the two
          // exit paths cannot disagree about whether a put is a breakdown or a fade. Leaves the
          // pre-existing intraday `entryRSI` (and the fade condition below) untouched.
          const _bdPutDegrade = _isBreakdownPut(pos) && curRSI > 55 && !pos.partialClosed && chg < 0.10;
          if (_bdPutDegrade || (pos.optionType === "put" && entryRSI >= 65 && curRSI < 50 && !pos.partialClosed && chg < 0.10)) {
            logEvent("scan", `${pos.ticker} PUT thesis degradation — RSI ${entryRSI}→${curRSI.toFixed(0)}`);
            if (pos.trailFloorPct == null || pos.trailFloorPct < 0) {
              pos.trailFloorPct = 0; // lock to breakeven on degradation
              logEvent("scan", `${pos.ticker} trail floor set to breakeven on PUT degradation`);
            }
          }
          if (pos.optionType === "call" && entryRSI <= 40 && curRSI > 55 && chg < -0.10) {
            const curMacro = (state._agentMacro || {}).signal || "neutral";
            if (!curMacro.includes("bullish") && curMacro !== "neutral") {
              logEvent("scan", `${pos.ticker} CALL degradation — RSI recovered but down ${(chg*100).toFixed(0)}% bearish macro`);
              if (pos.trailFloorPct == null || pos.trailFloorPct < 0) pos.trailFloorPct = 0;
            }
          }
        }
      } catch(e) {}
    }

    // ── Time stop ─────────────────────────────────────────────────────────────
    if (daysOpen >= 7 && Math.abs(chg) < 0.05) {
      logEvent("scan", `${pos.ticker} time-stop — ${daysOpen.toFixed(0)}d, only ${(chg*100).toFixed(1)}% move`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "time-stop", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── Expiry roll ───────────────────────────────────────────────────────────
    // 7/1 (Harrison): exempt the same-week twin leg. It is OPENED at ~3-4 DTE by design, so it is
    // born inside this dte<=7 window and was insta-closing on its first green tick (held ~0.02h,
    // realizing the open/close spread as a ~-0.3% loss) — which silently killed the same-week side of
    // every data-gather A/B pair. This guard is meant to roll a MONTHLY position that has AGED down to
    // <=7 DTE, not a leg that started there. Aged standard/monthly legs (dteBand !== "sameweek") still roll.
    if (dte <= 7 && chg > 0 && pos.dteBand !== "sameweek") {
      logEvent("scan", `${pos.ticker} expiry-roll — ${dte}DTE with profit`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "expiry-roll", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── 50MA break ────────────────────────────────────────────────────────────
    if (hoursOpen >= 2 && !(pos.dteLabel && pos.dteLabel.includes("RECONCIL"))) {
      try {
        const _maCacheKey = `ma55:${pos.ticker}`;
        const maBars = getCached(_maCacheKey, 10 * 60 * 1000)
          || setCache(_maCacheKey, await getStockBars(pos.ticker, 55));
        if (maBars.length >= 50) {
          const ma50 = maBars.slice(-50).reduce((s, b) => s + b.c, 0) / 50;
          const ma50Break = pos.optionType === "put"
            ? price > ma50 * (1 + MA50_BUFFER)
            : price < ma50 * (1 - MA50_BUFFER);
          if (ma50Break) {
            logEvent("scan", `${pos.ticker} 50ma-break | price $${price.toFixed(2)} | 50MA $${ma50.toFixed(2)} | held ${hoursOpen.toFixed(1)}h`);
            if (!_closedThisCycle.has(pi)) {
              _closedThisCycle.add(pi);
              decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "50ma-break", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
            }
          }
        }
      } catch(e) {}
    }

    // ── Earnings close ────────────────────────────────────────────────────────
    if (pos.earningsDate) {
      const daysToE = Math.round((new Date(pos.earningsDate) - new Date()) / MS_PER_DAY);
      if (daysToE >= 0 && daysToE <= EARNINGS_SKIP_DAYS) {
        logEvent("scan", `${pos.ticker} earnings in ${daysToE}d — closing`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "earnings-close", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── News exit ─────────────────────────────────────────────────────────────
    const newsArts = posNewsCache[pos.ticker] || [];
    const newsSent = analyzeNews(newsArts);
    if (pos.optionType === "put"  && newsSent.signal === "strongly bullish" && chg <= -0.15) {
      logEvent("scan", `${pos.ticker} news-exit — strongly bullish news vs losing put`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "news-exit", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }
    if (pos.optionType === "call" && newsSent.signal === "strongly bearish" && chg <= -0.15) {
      logEvent("scan", `${pos.ticker} news-exit — strongly bearish news vs losing call`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "news-exit", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }

    // ── Overnight risk ────────────────────────────────────────────────────────
    const etHourNow = scanET.getHours() + scanET.getMinutes() / 60;
    if (etHourNow >= 15.0 && state.vix >= 25 && chg <= -0.20) {
      logEvent("scan", `${pos.ticker} overnight-risk TIER1 — severely losing ${(chg*100).toFixed(0)}% at 3pm | VIX ${state.vix}`);
      if (!_closedThisCycle.has(pi)) {
        _closedThisCycle.add(pi);
        decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "overnight-risk", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
      }
    }
    if (etHourNow >= 15.5 && state.vix >= 30) {
      if (chg <= -0.08) {
        logEvent("scan", `${pos.ticker} overnight-risk TIER2 — losing ${(chg*100).toFixed(0)}% into close VIX ${state.vix}`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "overnight-risk", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
      if (dte <= 3) {
        logEvent("scan", `${pos.ticker} overnight-risk TIER2 — ${dte}DTE too short for overnight hold`);
        if (!_closedThisCycle.has(pi)) {
          _closedThisCycle.add(pi);
          decisions.push({ pi, ticker: pos.ticker, action: 'close', reason: "overnight-risk", exitPremium: null, contractSym: pos.contractSymbol || null }); continue;
        }
      }
    }

    // ── HOLD — update and log ─────────────────────────────────────────────────
    pos.price        = price;
    pos.currentPrice = curP;
    const _floorStr  = pos.trailFloorPct != null ? `+${(pos.trailFloorPct*100).toFixed(1)}%` : 'none';
    // 7/30: trough + minutes-held added. This line is written EVERY scan for EVERY open
    // position and the daily log is already persisted to Redis (argo:logs:<date>), so with
    // these two fields it becomes a complete per-position trajectory at 10s granularity —
    // enough to answer "what was this worth at minute 20" without a new telemetry stream.
    const _minsHeld = pos.openDate ? Math.round((Date.now() - new Date(pos.openDate).getTime()) / 60000) : 0;
    const _troughStr = pos.troughPremium != null ? `$${Number(pos.troughPremium).toFixed(2)}` : 'n/a';
    logEvent("scan", `${pos.ticker} | chg:${(chg*100).toFixed(1)}% | cur:$${curP} | peak:$${(pos.peakPremium||curP).toFixed(2)} | trough:${_troughStr} | mins:${_minsHeld} | DTE:${dte} | floor:${_floorStr} | HOLD`);
    markDirty();

    } catch(posErr) {
      logEvent("error", `Position scan error for ${pos?.ticker || "unknown"}: ${posErr.message}`);
    }
  }

  return decisions;
}

module.exports = {
  checkExits,
  fetchPositionData,
  getTimeAdjustedStop,
  getDTEExitParams,
  applyExitUrgency,
  getTimeOfDayAnalysis,
};
