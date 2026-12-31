// server.js — APEX
// Express API shell, schedulers, and boot sequence (~600 lines).
'use strict';

const express = require('express');
const { redisFetch } = require('./redisIO');   // 10/12: compressed + metered Upstash calls
const HANDOFF = require('./handoff');            // 11/08: one trading process at a time across a deploy overlap
const cron    = require('node-cron');
const path    = require('path');
const fs      = require('fs');

const { state, markDirty, saveStateNow, flushStateIfDirty,
        logEvent, redisSave, redisLoad, defaultState,
        saveDailyLogToRedis, fetchRecentOutcomeRows, getETDateStr, restoreBuffersFromRedis, parseRedisBlob,
        writeJournalEntry, updateJournalExit,
        loadJournalDay, saveJournalDay, getJournalRange }              = require('./state');
const { alpacaGet, alpacaPost, alpacaDelete,
        getCircuitState, setBrokerLogger,
        getStockQuote, getStockBars, getIntradayBars,
        alpacaHeaders, withTimeout }                      = require('./broker');
const { openRisk, openCostBasis, heatPct, realizedPnL,
        totalCap, stockValue, effectiveHeatCap, getAccountPhase,
        getETTime, isMarketHours, isEntryWindow, calcCreditSpreadTP,
        calcBetaWeightedDelta, calcDrawdownDuration,
        calcRiskOfRuin, calcSharpeRatio, calcVaR,
        setSignalsLogger, calcMAE }                       = require('./signals');
const { runScan, getScannerState, setDryRunMode,
        forceResetScanLock }                              = require('./scanner');
const { runReconciliation, syncPositionPnLFromAlpaca,
        initReconciler }                                  = require('./reconciler');
const { closePosition, syncCashFromAlpaca }               = require('./closeEngine');

async function getAlpacaTruth() {
  try {
    const todayET    = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York',
      year:'numeric', month:'2-digit', day:'2-digit'}).split('/');
    const todayStr   = `${todayET[2]}-${todayET[0]}-${todayET[1]}`;

    const [acct, positions, activities] = await Promise.all([
      alpacaGet("/account"),
      alpacaGet("/positions"),
      alpacaGet(`/account/activities?activity_type=FILL&date=${todayStr}&direction=desc&page_size=100`),
    ]);
    if (!acct) return null;

    const currentCash   = parseFloat(acct.cash || 0);
    const currentEquity = parseFloat(acct.equity || acct.portfolio_value || currentCash);
    const alpacaLastEquity = parseFloat(acct.last_equity || acct.last_portfolio_value || currentEquity);
    // 10/12 (Harrison): DAY BASELINE = APEX's own after-close equity snapshot from the prior day, not Alpaca's last_equity.
    // Alpaca re-marks the prior close overnight (10/9: last_equity $87,917 vs $86,765 read at 16:03 on 10/8), so
    // "today's change" mixed two marking bases and showed -$548 on a ~+$604 day. Fallback = Alpaca's figure, labeled.
    const _snap = state._eodEquitySnap;
    const _useSnap = !!(_snap && _snap.day && _snap.day < todayStr && _snap.equity > 0);
    const dayOpenEquity = _useSnap ? _snap.equity : alpacaLastEquity;
    const dayBaselineSource = _useSnap ? `apex-snapshot ${_snap.day} ${_snap.at || ""}`.trim() : "alpaca-last-equity";
    const equityDelta   = parseFloat((currentEquity - dayOpenEquity).toFixed(2));
    const alpacaDayChange = parseFloat((currentEquity - alpacaLastEquity).toFixed(2));
    try {   // after the close (ET >= 16:00, weekdays): record today's equity as tomorrow's baseline (latest read wins)
      const _et = getETTime(), _dow = _et.getDay();
      if (_et.getHours() >= 16 && _dow >= 1 && _dow <= 5 && currentEquity > 0) {
        state._eodEquitySnap = { day: todayStr, equity: currentEquity, at: _et.toTimeString().slice(0, 5) + " ET" };
        markDirty();
      }
    } catch (_snErr) { /* baseline snapshot is best-effort */ }
    const unrealizedPnL = Array.isArray(positions)
      ? positions.reduce((sum, p) => sum + parseFloat(p.unrealized_pl || 0), 0)
      : 0;
    const realizedPnL = parseFloat((equityDelta - unrealizedPnL).toFixed(2));
    const totalPnL    = equityDelta;

    const openPositions = Array.isArray(positions) ? positions.map(p => ({
      symbol:        p.symbol,
      qty:           parseInt(p.qty || 0),
      side:          p.side,
      marketValue:   parseFloat(p.market_value || 0),
      avgEntry:      parseFloat(p.avg_entry_price || 0),
      costBasis:     parseFloat(p.cost_basis || 0),
      unrealizedPnL: parseFloat(p.unrealized_pl || 0),
      unrealizedPct: parseFloat(p.unrealized_plpc || 0) * 100,
      todayPnL:      parseFloat(p.unrealized_intraday_pl || 0),
      todayPct:      parseFloat(p.unrealized_intraday_plpc || 0) * 100,
    })) : [];

    // ── 8/17: STAMP BROKER UNREALISED ONTO EACH OPEN POSITION ───────────────────────
    // NOTE: this is UNREALIZED P&L on an open position — it is NOT what the outcome row uses.
    // The outcome row derives broker truth from the actual entry and exit FILL prices, because
    // unrealized-at-last-fetch and realized-at-close are different quantities and comparing them
    // would show a delta on every trade. This stamp exists for live monitoring: an open position
    // whose broker unrealized diverges from the journal mark is drifting NOW, not at close.
    try {
      for (const _op of openPositions) {
        const _pos = (state.positions || []).find(p => p.contractSymbol === _op.symbol);
        if (_pos && Number.isFinite(_op.unrealizedPnL)) _pos._alpacaPnl = _op.unrealizedPnL;
      }
    } catch (_atErr) { /* observational — never break the truth fetch */ }

    logEvent("scan",
      `[ALPACA TRUTH] realized:$${realizedPnL.toFixed(0)} ` +
      `unrealized:$${unrealizedPnL.toFixed(0)} ` +
      `total:$${totalPnL.toFixed(0)} ` +
      `| baseline:$${dayOpenEquity.toFixed(0)} (${dayBaselineSource}) currentEquity:$${currentEquity.toFixed(0)} | alpaca last_equity:$${alpacaLastEquity.toFixed(0)} (alpaca day change $${alpacaDayChange.toFixed(0)})`
    );

    return {
      currentCash,
      currentEquity,
      dayOpenEquity,
      dayBaselineSource,          // 10/12
      alpacaLastEquity,
      alpacaDayChange,
      realizedPnL,
      unrealizedPnL:   parseFloat(unrealizedPnL.toFixed(2)),
      totalPnL,
      openPositions,
      fillCount:       Array.isArray(activities) ? activities.length : 0,
    };
  } catch(e) {
    logEvent("warn", `[ALPACA TRUTH] Failed to fetch: ${e.message}`);
    return null;
  }
}

const { runBacktest }                                     = require('./backtest');
const { sendEmail, sendMorningBriefing, sendResendEmail,
        initReporting, setReportingContext,
        buildMonthlyReport, premarketAssessment,
        updateAfterHoursContext, buildJournalBreakdown }  = require('./reporting');
const { getAgentMacroAnalysis, initAgent,
        getAgentRescore, getAgentDayPlan, getAgentOvernightScan,
        getAgentPostMarketAssessment, getAgentPreEntryCheck } = require('./agent');
const { getRegimeRulebook, INSTRUMENT_CONSTRAINTS }       = require('./entryEngine');
const { executeCreditSpread }                             = require('./execution');
const { getTimeAdjustedStop, getTimeOfDayAnalysis }       = require('./exitEngine');
const { getMacroNews, getMacroForReports, getUpcomingMacroEvents } = require('./market');
const { getDrawdownProtocol, getPnLByTicker,
        getPnLBySector, getPnLByScoreRange, getTaxLog,
        getStreakAnalysis, countRecentDayTrades, isDayTrade,
        calcThesisIntegrity }                             = require('./risk');
const { calcRSI }                                         = require('./signals');

const {
  ALPACA_KEY, ALPACA_SECRET, ALPACA_BASE, ALPACA_DATA, ALPACA_OPTIONS,
  ALPACA_OPT_SNAP, MONTHLY_BUDGET, CAPITAL_FLOOR, IS_PAPER_ACCOUNT,
  REDIS_URL, REDIS_TOKEN, REDIS_KEY, REDIS_SAVE_INTERVAL,
  ANTHROPIC_API_KEY, RESEND_API_KEY, GMAIL_USER, MARKETAUX_KEY,
  WATCHLIST, PDT_RULE_ACTIVE, PDT_LIMIT, MAX_HEAT, STOP_LOSS_PCT,
  TAKE_PROFIT_PCT, FAST_STOP_HOURS, MS_PER_DAY, SCAN_INTERVAL,
  TRIGGER_COOLDOWN_MS, SAME_DAY_INTERVAL, OVERNIGHT_INTERVAL,
  MACRO_REVERSAL_PCT, SCAN_WATCHDOG_MS: _SCAN_WATCHDOG_MS,
  INDIVIDUAL_STOCKS_ENABLED, INDIVIDUAL_STOCK_WATCHLIST, STATE_FILE,
  VIX_DAILY_SEED,
} = require('./constants');

const app  = express();
const PORT = process.env.PORT || 3000;
let isShuttingDown = false;
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

setBrokerLogger((type, msg) => logEvent(type, msg), null);

const ARGO_SECRET = process.env.ARGO_SECRET || "";
function requireSecret(req, res, next) {
  if (!ARGO_SECRET) {
    logEvent("warn", "[AUTH] ARGO_SECRET not set -- destructive endpoints unprotected");
    return next();
  }
  const provided = req.headers["x-argo-secret"] || req.body?.secret || "";
  if (provided !== ARGO_SECRET) {
    logEvent("warn", `[AUTH] Unauthorized request to ${req.path} from ${req.ip}`);
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

async function initState() {
  const saved = await redisLoad();
  if (saved) {
    const isValid = (
      typeof saved.cash === 'number' && saved.cash >= 0 &&
      Array.isArray(saved.positions) &&
      Array.isArray(saved.closedTrades)
    );

    if (!isValid) {
      console.error("[STATE] CRITICAL: Loaded state failed validation - fields missing or corrupt");
      console.error("[STATE] Raw loaded cash:", saved.cash, "| positions type:", typeof saved.positions);
      console.error("[STATE] Starting fresh - check Redis data integrity");
    } else {
      const hasTradeHistory = saved.closedTrades && saved.closedTrades.length > 0;
      const cashMatchesDefault = Math.abs(saved.cash - MONTHLY_BUDGET) < 1;
      const noPositions = !saved.positions || saved.positions.length === 0;
      if (hasTradeHistory && cashMatchesDefault && noPositions) {
        console.warn("[STATE] WARNING: State has trade history but cash reset to default - possible accidental reset");
        console.warn("[STATE] Cash: $" + saved.cash + " | Trades: " + saved.closedTrades.length + " | Positions: 0");
        console.warn("[STATE] Loading anyway - verify dashboard looks correct");
      }

      Object.assign(state, defaultState(), saved);
      console.log("[STATE] Loaded | cash: $" + state.cash + " | positions: " + state.positions.length + " | trades: " + (state.closedTrades||[]).length);
    }
  } else {
    console.log("[STATE] No saved state found - starting fresh with $" + MONTHLY_BUDGET);
  }

  if (state.customBudget && state.customBudget > 0 && state.customBudget !== MONTHLY_BUDGET) {
    const isFreshState = (state.closedTrades || []).length === 0 && (state.positions || []).length === 0;
    if (isFreshState) {
      state.cash = state.customBudget;
      console.log("[STATE] Fresh account - setting cash to custom budget: $" + state.customBudget);
    } else {
      console.log("[STATE] Custom budget: $" + state.customBudget + " | Current cash: $" + state.cash + " (preserved from Redis)");
    }
  }

  if (state.positions) {
    // NAKED_ONLY (7/27): APEX trades naked options only. Any spread flag restored from Redis is
    // a legacy ghost — neutralize it at boot so the UI and every downstream consumer see a naked
    // position immediately, not after the first Alpaca reconcile. Clearing maxProfit/maxLoss also
    // kills the bogus "% of max profit" display (P&L / maxProfit -> +$94 / $4 = 2350%).
    let _deghosted = 0;
    for (const p of state.positions) {
      if (p.isSpread || p.isCreditSpread) {
        p.isSpread = false; p.isCreditSpread = false;
        delete p.maxProfit; delete p.maxLoss; delete p.buySymbol; delete p.sellSymbol;
        delete p.buyStrike; delete p.sellStrike;
        _deghosted++;
      }
    }
    if (_deghosted > 0) console.log(`[STARTUP] NAKED_ONLY: neutralized ${_deghosted} legacy spread flag(s) on restored positions`);

    const creditSpreads = state.positions.filter(p => p.isCreditSpread);
    const seen = new Map();
    const toRemove = new Set();
    for (let i = 0; i < creditSpreads.length; i++) {
      const pos = creditSpreads[i];
      const key = `${pos.ticker}|${pos.optionType}|${pos.buyStrike}|${pos.sellStrike}|${pos.expDate}`;
      if (seen.has(key)) {
        const first = seen.get(key);
        first.contracts = (first.contracts || 1) + (pos.contracts || 1);
        first.cost      = parseFloat(((first.cost || 0) + (pos.cost || 0)).toFixed(2));
        toRemove.add(state.positions.indexOf(pos));
        console.log(`[STARTUP] Merging duplicate credit spread: ${pos.ticker} $${pos.sellStrike}/$${pos.buyStrike} into ${first.contracts}x`);
      } else {
        seen.set(key, pos);
      }
    }
    if (toRemove.size > 0) {
      state.positions = state.positions.filter((_, i) => !toRemove.has(i));
      console.log(`[STARTUP] Removed ${toRemove.size} duplicate credit spread position(s)`);
    }
  }

  if (state.positions) {
    for (const pos of state.positions) {
      if (pos.isCreditSpread && pos.premium && pos.buyStrike && pos.sellStrike) {
        const width = Math.abs(pos.buyStrike - pos.sellStrike);
        const contracts = pos.contracts || 1;
        const correctMaxProfit = parseFloat((pos.premium * 100 * contracts).toFixed(2));
        const correctMaxLoss   = parseFloat(((width - pos.premium) * 100 * contracts).toFixed(2));
        if (Math.abs(pos.maxProfit - correctMaxProfit) > 10) {
          console.log(`[STARTUP] Fixing maxProfit for ${pos.ticker} credit spread: ${pos.maxProfit} - ${correctMaxProfit}`);
          pos.maxProfit = correctMaxProfit;
          pos.maxLoss   = correctMaxLoss;
        }
      }
      if (pos.isSpread && !pos.isCreditSpread && pos.premium && pos.buyStrike && pos.sellStrike) {
        const width = Math.abs(pos.buyStrike - pos.sellStrike);
        const contracts = pos.contracts || 1;
        const correctMaxProfit = parseFloat(((width - pos.premium) * 100 * contracts).toFixed(2));
        const correctMaxLoss   = parseFloat((pos.premium * 100 * contracts).toFixed(2));
        if (pos.maxProfit && Math.abs(pos.maxProfit - correctMaxProfit) > 10) {
          pos.maxProfit = correctMaxProfit;
          pos.maxLoss   = correctMaxLoss;
        }
      }
    }
  }

  if (state.positions) {
    for (const pos of state.positions) {
      if (pos.isCreditSpread && pos.currentPrice && pos.premium) {
        const width = Math.abs((pos.buyStrike||0) - (pos.sellStrike||0));
        if (pos.currentPrice > width) {
          console.log(`[STARTUP] Resetting stale currentPrice for ${pos.ticker} credit spread: $${pos.currentPrice} - $${pos.premium}`);
          pos.currentPrice = pos.premium;
          pos.peakPremium  = pos.premium;
        }
      }
    }
  }

  require('./state').expireAgentMacro(require('./constants').MACRO_MAX_AGE_MIN || 240);   // 12/28 (L66): before anything reads it
  if (state._agentMacro?.signal) {
    const modeMap = {
      "strongly bearish": "defensive", "bearish": "cautious", "mild bearish": "cautious",
      "neutral": "normal", "mild bullish": "normal", "bullish": "normal", "strongly bullish": "aggressive",
    };
    const correctedMode = modeMap[state._agentMacro.signal] || "normal";
    if (state._agentMacro.mode !== correctedMode) {
      console.log(`[STARTUP] Correcting stale agentMacro mode: ${state._agentMacro.mode} - ${correctedMode} (signal: ${state._agentMacro.signal})`);
      state._agentMacro.mode = correctedMode;
    }
  }

  if (ALPACA_KEY) {
    try {
      const _allOpen = await alpacaGet("/orders?status=open&limit=500");
      // 11/02: the stocks-in-play sleeve's resting entries and protective stops (client_order_id "sip-...") survive a restart
      const openOrders = Array.isArray(_allOpen) ? _allOpen.filter(o => !require('./stocksInPlay').isSipOrder(o)) : _allOpen;
      if (Array.isArray(openOrders) && openOrders.length > 0) {
        console.log(`[STARTUP] Cancelling ${openOrders.length} open order(s) from previous session`);
        for (const ord of openOrders) {
          await alpacaPost(`/orders/${ord.id}/cancel`, {}).catch(() => {});
          console.log(`[STARTUP] Cancelled order ${ord.id} (${ord.symbol || 'mleg'} ${ord.status})`);
        }
      }
    } catch(e) { console.log("[STARTUP] Could not cancel open orders:", e.message); }

    try {
      const startupActiveTickers = new Set([
        ...WATCHLIST.map(w => w.ticker),
        ...(INDIVIDUAL_STOCKS_ENABLED ? INDIVIDUAL_STOCK_WATCHLIST.map(w => w.ticker) : []),
      ]);
      const allAlpacaPos = await alpacaGet("/positions");
      if (Array.isArray(allAlpacaPos)) {
        for (const alpPos of allAlpacaPos) {
          if (!/^[A-Z]+\d{6}[CP]\d{8}$/.test(alpPos.symbol)) continue;
          const underlyingTicker = alpPos.symbol.match(/^([A-Z]+)\d{6}[CP]/)?.[1];
          if (underlyingTicker && !startupActiveTickers.has(underlyingTicker)) {
            console.log(`[STARTUP] Closing stale position for removed ticker ${underlyingTicker} (${alpPos.symbol})`);
            const qty    = Math.abs(parseInt(alpPos.qty || 1));
            const side   = parseInt(alpPos.qty) > 0 ? "sell" : "buy";
            const intent = parseInt(alpPos.qty) > 0 ? "sell_to_close" : "buy_to_close";
            await alpacaPost("/orders", { symbol: alpPos.symbol, qty, side, type: "market",
              time_in_force: "day", position_intent: intent,
            }).catch(e => console.log(`[STARTUP] Could not close ${alpPos.symbol}: ${e.message}`));
          }
        }
      }
    } catch(e) { console.log("[STARTUP] Could not clean stale positions:", e.message); }
  }
  state._pendingOrder = null;

  // ── IV-Rank baseline seed (real CBOE VIX) ────────────────────────────────────
  // Seed _vixDaily from the embedded real one-year VIX window so IV Rank is correct from the
  // first boot. The scanner refreshes it daily from CBOE (getVIXDailyCloses) and ranks the
  // latest real close against it. This is REAL VIX, deliberately separate from getVIX() (the
  // VIXY share price used by the risk gates) — IVR must rank real-vs-real to be units-correct.
  // Replaces the old VIXY/0.85 seed + `range<15` re-seed loop, which manufactured a phantom
  // high-VIX baseline (P5~28) and perpetually re-injected it on every restart.
  // Reseed if missing/short OR holding legacy VIXY-price data (median > 40 ⇒ VIXY units, not real
  // VIX). A length-only check let the persisted 261-elem VIXY array survive and mask the ranking.
  let _bootVixStale = !Array.isArray(state._vixDaily) || state._vixDaily.length < 60;
  if (!_bootVixStale) {
    const _m = [...state._vixDaily].sort((a, b) => a - b)[Math.floor(state._vixDaily.length / 2)];
    _bootVixStale = !(_m > 0) || _m > 40;
  }
  if (_bootVixStale) {
    state._vixDaily = (VIX_DAILY_SEED || []).slice(-252);
    if (state._vixDaily.length >= 60) {
      const _ss   = [...state._vixDaily].sort((a, b) => a - b);
      const _sP5  = _ss[Math.floor(_ss.length * 0.05)] || _ss[0];
      const _sP95 = _ss[Math.floor(_ss.length * 0.95)] || _ss[_ss.length - 1];
      const _cur  = state._vixDaily[state._vixDaily.length - 1];
      const _cl   = Math.min(Math.max(_cur, _sP5), _sP95);
      state._ivRank = _sP95 > _sP5 ? parseFloat(((_cl - _sP5) / (_sP95 - _sP5) * 100).toFixed(1)) : 50;
      state._ivEnv  = state._ivRank >= 70 ? "high" : state._ivRank >= 50 ? "elevated" : state._ivRank >= 30 ? "normal" : "low";
      console.log(`[IVR SEED] Seeded _vixDaily with ${state._vixDaily.length} real CBOE closes | P5-P95:[${_sP5.toFixed(1)}-${_sP95.toFixed(1)}] | realVIX ${_cur} -> IVR ${state._ivRank} (${state._ivEnv})`);
      markDirty();
    } else {
      console.log("[IVR SEED] VIX_DAILY_SEED missing/short — IVR will hold until the daily CBOE refresh populates _vixDaily");
    }
  }

  await runReconciliation();
}

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[SHUTDOWN] ${signal} received - saving state before exit`);
  // 10/15: also into the SESSION log (console lines never reach it), so a restart reads as a deploy, not a crash.
  try {
    state._lastShutdown = { signal, at: Date.now(), deploy: process.env.RAILWAY_DEPLOYMENT_ID || null, bootId: HANDOFF.BOOT_ID };
    logEvent("scan", `[SHUTDOWN] ${signal} — clean shutdown (deploy ${(process.env.RAILWAY_DEPLOYMENT_ID || "local").slice(0, 8)}, up ${(process.uptime() / 60).toFixed(0)} min) — saving state, log and telemetry`);
  } catch (_) {}
  let saved = false;
  // 11/08: a process still HELD for a deploy hand-off never traded and holds the stale copy of state — don't save it
  const _wasHeld = HANDOFF.isHeld();
  if (_wasHeld) { console.log("[SHUTDOWN] held for a deploy hand-off — state NOT saved (the stale copy); hand-off mark only"); saved = true; }
  for (let i = 1; i <= 3 && !_wasHeld; i++) {
    try {
      await redisSave(state);
      saved = true;
      console.log(`[SHUTDOWN] State saved to Redis (attempt ${i}) | cash: $${state.cash} | positions: ${state.positions.length}`);
      break;
    } catch(e) {
      console.error(`[SHUTDOWN] Redis save attempt ${i} failed: ${e.message}`);
      if (i < 3) await new Promise(r => setTimeout(r, 1000));
    }
  }
  // 11/08: tell a new process waiting on the hand-off that the final state is in Redis (time-capped)
  try {
    const _okMark = await Promise.race([HANDOFF.writeMark(redisFetch, REDIS_URL, REDIS_TOKEN, { signal, deploy: process.env.RAILWAY_DEPLOYMENT_ID || null, saved }), new Promise(r => setTimeout(() => r(false), 3000))]);
    console.log(`[SHUTDOWN] hand-off mark ${_okMark ? "written" : "NOT written (the new process waits up to 90 s, then reloads anyway)"}`);
  } catch (e) { console.error("[SHUTDOWN] hand-off mark failed:", e.message); }
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    console.log("[SHUTDOWN] State saved to local file backup");
  } catch(e) {
    console.error("[SHUTDOWN] Local file save failed:", e.message);
  }
  if (!saved) {
    console.error("[SHUTDOWN] CRITICAL: Could not save state to Redis - positions may be lost on restart");
  }
  // 10/6 (Harrison): also flush the daily log + telemetry + outcome rows (+ chain snaps). Before this, a deploy lost
  // everything since the last checkpoint (10/6: three restarts, ~2.2 hours of log/telemetry/outcomes gone).
  // Time-capped so a slow Redis can't hold the restart hostage.
  try {
    const _t0 = Date.now();
    await Promise.race([saveDailyLogToRedis(false), new Promise(r => setTimeout(r, 7000))]);
    console.log(`[SHUTDOWN] Daily log/telemetry/outcomes flush finished in ${Date.now() - _t0}ms`);
  } catch (e) { console.error("[SHUTDOWN] Log flush failed:", e.message); }
  console.log("[SHUTDOWN] Complete - exiting");
  process.exit(0);
}

setInterval(() => {
  if (isShuttingDown || HANDOFF.isHeld()) return;   // 11/08: no scans while shutting down or held for a deploy hand-off
  const day = getETTime().getDay();
  if (day >= 1 && day <= 5) runScan();
}, 10000);

setInterval(async () => {
  const et  = getETTime();
  const day = et.getDay();
  const h   = et.getHours();
  const m   = et.getMinutes();
  if (day < 1 || day > 5) return;
  if (h < 9 || h > 16) return;
  if (h === 9 && m < 30) return;
  try {
    let _qmPL = null, _qmSeq0 = 0;
    try { _qmPL = require('./qqqMomentum'); _qmSeq0 = _qmPL.flightSeq(); } catch (_) { _qmPL = null; }
    const truth = await getAlpacaTruth();
    if (truth) {
      state._alpacaTruth = truth;
      try {
        // 11/25: the shadow keeps the basis it has had since 11/11 (options + the stocks sleeve). The QQQ momentum sleeve's
        // P&L is taken out; a reading taken across one of its fills is skipped.
        let _plTruth = truth;
        if (_qmPL) {
          if (_qmPL.inFlight(state) || _qmPL.flightSeq() !== _qmSeq0) _plTruth = null;
          else { const _q = _qmPL.dayPnL(state, truth.openPositions); if (_q.real || _q.unreal) _plTruth = Object.assign({}, truth, { totalPnL: truth.totalPnL - _q.real - _q.unreal, realizedPnL: truth.realizedPnL - _q.real, unrealizedPnL: truth.unrealizedPnL - _q.unreal }); }
        }
        // 12/10: the agent sleeve's SPY shares are left out too, so the shadow keeps its 11/11 basis.
        if (_plTruth) { try { const _a = require('./agentSleeve').dayPnL(state, truth.openPositions); if (_a.real || _a.unreal) _plTruth = Object.assign({}, _plTruth, { totalPnL: _plTruth.totalPnL - _a.real - _a.unreal, realizedPnL: _plTruth.realizedPnL - _a.real, unrealizedPnL: _plTruth.unrealizedPnL - _a.unreal }); } catch (_) {} }
        if (_plTruth) require("./profitLock").observe(state, _plTruth, Date.now(), logEvent);
      } catch (_plErr) { logEvent("warn", `[PROFIT-LOCK] shadow skipped: ${_plErr.message}`); }   // 11/11: shadow only
      if (truth.openPositions && truth.openPositions.length > 0) {
        const alpacaBySymbol = {};
        truth.openPositions.forEach(ap => { alpacaBySymbol[ap.symbol] = ap; });
        let priceUpdates = 0;
        for (const pos of (state.positions || [])) {
          const sym = pos.contractSymbol || pos.buySymbol;
          const ap  = alpacaBySymbol[sym];
          if (!ap) continue;
          const mktVal  = parseFloat(ap.marketValue || 0);
          const qty     = parseInt(ap.qty || pos.contracts || 1);
          if (mktVal > 0 && qty > 0) {
            const alpacaPrice = parseFloat((mktVal / (qty * 100)).toFixed(2));
            if (alpacaPrice > 0 && alpacaPrice !== pos.currentPrice) {
              pos.currentPrice = alpacaPrice;
              pos._currentPriceUpdatedAt = Date.now();
              if (alpacaPrice > (pos.peakPremium || 0)) pos.peakPremium = alpacaPrice;
              if (qty !== pos.contracts) {
                // 10/6 (Harrison): keep contracts, premium and cost consistent (this path used to change contracts only).
                const _wasQty = pos.contracts || 0;
                if (qty > _wasQty) logEvent("warn", `[ALPACA TRUTH] ⚠ POSSIBLE DUPLICATE FILL — ${pos.ticker} ${sym}: Alpaca holds ${qty}, APEX recorded ${_wasQty}. Check Alpaca order history.`);
                pos.contracts = qty;
                if (ap.avgEntry > 0) pos.premium = ap.avgEntry;
                pos.cost = parseFloat((pos.premium * 100 * pos.contracts).toFixed(2));
                pos._qtySynced = { from: _wasQty, to: qty, at: Date.now() };
              }
              priceUpdates++;
            }
          }
        }
        if (priceUpdates > 0) {
          logEvent("scan", `[ALPACA TRUTH] Updated ${priceUpdates} position price(s) from Alpaca`);
        }
      }
      logEvent("scan",
        `[ALPACA TRUTH] realized:$${truth.realizedPnL.toFixed(0)} ` +
        `unrealized:$${truth.unrealizedPnL.toFixed(0)} ` +
        `total:$${truth.totalPnL.toFixed(0)} | ` +
        `cash:$${truth.currentCash.toFixed(0)} ` +
        `positions:${truth.openPositions.length}`
      );
    }
  } catch(e) {
    logEvent("warn", `[ALPACA TRUTH] refresh error: ${e.message}`);
  }
}, 5 * 60 * 1000);

setInterval(() => {
  const day = getETTime().getDay();
  if (day >= 1 && day <= 5) updateAfterHoursContext();
}, 15 * 60 * 1000);

setInterval(() => {
  flushStateIfDirty().catch(e => console.error("Flush interval error:", e.message));
}, 30000);

setInterval(async () => {
  const et  = getETTime();
  const day = et.getDay();
  if (day === 0 || day === 6) return;
  const etH = et.getHours() + et.getMinutes() / 60;
  if (etH < 9.5 || etH > 16.1) return;
  if (isShuttingDown || HANDOFF.isHeld()) return;   // 11/08
  try { await runReconciliation(); } catch(e) { logEvent('warn', `[RECONCILE] Interval error: ${e.message}`); }
}, 3 * 60 * 1000);

const SCAN_WATCHDOG_MS = 90 * 1000;
setInterval(() => {
  const _scanState = getScannerState();
  const lastStart = _scanState.lastScanStart || 0;
  if (_scanState.scanRunning && lastStart > 0 && (Date.now() - lastStart) > SCAN_WATCHDOG_MS) {
    logEvent("warn", `[WATCHDOG] Scan stuck ${((Date.now()-lastStart)/1000).toFixed(0)}s — force-resetting lock`);
    forceResetScanLock();
  }
}, 15 * 1000);

setInterval(() => {
  // 6/30 (Harrison): gate cash-sync to market hours. Previously ran every 5 min around the clock,
  // polling /account overnight — Alpaca's paper-api drops those connections at night (Premature close
  // + circuit trips). Sibling getAlpacaTruth poll already gates this way; this one was missing it.
  const et  = getETTime();
  const day = et.getDay();
  if (day < 1 || day > 5) return;
  const h = et.getHours();
  if (h < 9 || h > 16) return;
  syncCashFromAlpaca();
}, 5 * 60 * 1000);

let _lastAgentInterval = 0;

async function _runMacroAgent(forceRun = false) {
  try {
    const headlines = await getMacroNews(state);
    const headlineList = (headlines?.headlines || headlines?.topStories || []);
    if (!headlineList.length) return;
    const result = await getAgentMacroAnalysis(headlineList, forceRun);
    if (result) {
      const sc = getScannerState();
      sc.marketContext.macro = {
        signal:        result.signal,
        scoreModifier: result.modifier || 0,
        mode:          result.mode || 'normal',
        macroAuthority:'agent',
        confidence:    result.confidence,
        agentLastUpdated: result.timestamp || new Date().toISOString(),
        triggers:      result.catalysts || [],
      };
      state._agentMacro = {
        ...result,
        updatedAt:  new Date().toISOString(),
        timestamp:  new Date().toISOString(),
      };
      markDirty();
    }
  } catch(e) { logEvent("warn", `[AGENT] Macro interval failed: ${e.message}`); }
}

setTimeout(async () => {
  const et  = getETTime();
  const etH = et.getHours() + et.getMinutes() / 60;
  const day = et.getDay();
  if (day >= 1 && day <= 5 && etH >= 8.5 && etH <= 17.0) {
    logEvent("macro", require("./constants").AGENT_ENABLED === false ? "[MACRO] Startup headline read (keyword scorer only; the Claude agent is switched off, no Anthropic call)" : "[AGENT] Running initial macro analysis on startup...");   // 12/10
    await _runMacroAgent(true);
    _lastAgentInterval = Date.now();
  }
}, 5000);

let _agentStalenessCheck = 0;
setInterval(async () => {
  const et  = getETTime();
  const day = et.getDay();
  if (day === 0 || day === 6) return;
  const etH = et.getHours() + et.getMinutes() / 60;
  if (etH < 8.5 || etH > 17.0) return;
  const agentAge = state._agentMacro?.fetchedAt ? Date.now() - state._agentMacro.fetchedAt : Infinity;
  if (agentAge < 90 * 60 * 1000) return;
  if (Date.now() - _agentStalenessCheck < 20 * 60 * 1000) return;
  _agentStalenessCheck = Date.now();
  logEvent("macro", require("./constants").AGENT_ENABLED === false ? "[MACRO] Headline refresh (keyword scorer only; the Claude agent is switched off, no Anthropic call)" : `[AGENT] Signal stale ${Math.round(agentAge/60000)}min — running refresh`);   // 12/10: it read "stale Infinitymin — running refresh" every 20 min with the agent off
  await _runMacroAgent(true);
}, 5 * 60 * 1000);

cron.schedule("0 10,11 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 6 && et.getMinutes() === 0) {
    logEvent("macro", "[DAY PLAN] 6:00am ET deep scan starting...");
    await getAgentDayPlan("6am-deep");
  }
});

cron.schedule("30 11,12 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 7 && et.getMinutes() === 30) {
    logEvent("macro", "[DAY PLAN] 7:30am ET brief starting...");
    await getAgentDayPlan("7:30am-brief");
  }
});

cron.schedule("30 12,13 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 8 && et.getMinutes() === 30) {
    logEvent("macro", "[DAY PLAN] 8:30am ET (7:30am CT) final assessment + pre-market compute starting...");
    await getAgentDayPlan("8:30am-final");
    await new Promise(r => setTimeout(r, 3000));
    await getAgentOvernightScan("premarket-compute");
  }
});

cron.schedule("45 12,13 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 8 && et.getMinutes() === 45) {
    await premarketAssessment();
  }
});

cron.schedule("32 11,12 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 7 && et.getMinutes() === 32) {
    logEvent("scan", "[PRE-MARKET] 6:32am CT (7:32am ET) bar seeding — fetching daily bars for RSI pre-computation");
    const _primaryETFs = ["SPY","QQQ","GLD","TLT","XLE","SMH","IYR","HYG"];
    const tickers = WATCHLIST.filter(w => _primaryETFs.includes(w.ticker)).map(w => w.ticker);
    let seeded = 0;
    for (const ticker of tickers) {
      try {
        const bars = await getStockBars(ticker, 60);
        if (bars && bars.length >= 15) {
          const rsi = calcRSI(bars);
          if (rsi !== null) {
            if (!state._rsiHistory) state._rsiHistory = {};
            const todayStr = getETDateStr();
            let hist = state._rsiHistory[ticker] || [];
            if (hist.length === 0 || hist[hist.length - 1]?.date !== todayStr) {
              hist.push({ date: todayStr, rsi });
              if (hist.length > 5) hist.shift();
              state._rsiHistory[ticker] = hist;
              seeded++;
            }
          }
        }
      } catch(e) {
        logEvent("warn", `[PRE-MARKET] Bar seed failed for ${ticker}: ${e.message}`);
      }
    }
    markDirty();
    logEvent("scan", `[PRE-MARKET] Bar seeding complete — ${seeded}/${tickers.length} tickers seeded with daily RSI`);
  }
});

// 9:00am ET morning reset + briefing
cron.schedule("0 13,14 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() !== 9 || et.getMinutes() !== 0) return;
  state.dayStartCash      = state.cash;
  const eodET = getETTime();
  if (eodET.getDay() === 5) {
    state.prevWeekClose = state.cash + openCostBasis();
    logEvent("scan", `[EOD] Friday close stored: $${state.prevWeekClose.toFixed(2)} - used for weekly P&L baseline`);
  }
  if (eodET.getDay() === 1 && state.prevWeekClose) {
    state.weekStartCash = state.prevWeekClose;
    logEvent("scan", `[SOW] Week start set from Friday close: $${state.weekStartCash.toFixed(2)}`);
  }
  state.todayTrades       = 0;
  state.consecutiveLosses = 0;
  state.circuitOpen       = true;
  state.tickerBlacklist   = [];
  state._agentRescoreHour   = {};
  state._agentRescoreMinute = {};
  state._macroReversalAt    = null;
  state._macroReversalCount = 0;
  state._macroReversalSPY   = null;
  const todayStr = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York'});
  if (state._dayPlanDate && state._dayPlanDate !== todayStr) {
    state._dayPlan     = null;
    state._dayPlanDate = null;
    logEvent("scan", "[DAY PLAN] Cleared stale day plan from previous session");
  }
  if (state._oversoldCount) {
    const watchTickers = new Set(WATCHLIST.map(s => s.ticker));
    Object.keys(state._oversoldCount).forEach(t => { if (!watchTickers.has(t)) delete state._oversoldCount[t]; });
  }
  if (state.portfolioSnapshots && state.portfolioSnapshots.length > 2500) {
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    state.portfolioSnapshots = state.portfolioSnapshots.filter(s => new Date(s.t).getTime() > cutoff);
  }
  await saveStateNow();
  if (state.positions && state.positions.length > 0) {
    logEvent("scan", `[MORNING REVIEW] Reviewing ${state.positions.length} overnight position(s) before open...`);
    for (const pos of state.positions) {
      try {
        const rescore = await getAgentRescore(pos);
        if (rescore && rescore.recommendation === "EXIT" && rescore.confidence === "high") {
          pos._morningExitFlag = true;
          pos._morningExitReason = rescore.reasoning;
          logEvent("warn", `[MORNING REVIEW] ${pos.ticker} flagged for immediate exit at open - ${rescore.reasoning}`);
        } else if (rescore) {
          logEvent("scan", `[MORNING REVIEW] ${pos.ticker}: ${rescore.label} (${rescore.score}/95) - ${rescore.reasoning}`);
        }
      } catch(e) {
        logEvent("warn", `[MORNING REVIEW] ${pos.ticker} rescore failed: ${e.message}`);
      }
    }
    await saveStateNow();
  }
  await sendMorningBriefing();
  sendEmail("morning").catch(e => logEvent("error", `[EMAIL] Morning briefing failed: ${e.message}`));
});

cron.schedule("5 20,21 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 16 && et.getMinutes() === 5) {
    sendEmail("eod").catch(e => logEvent("error", `[EMAIL] EOD email failed: ${e.message}`));
    // 10/7: record completion — the next morning's [DAY-ROLLOVER] line reports it (logs after 16:05 aren't emailed)
    const _eodT0 = Date.now(); let _eodOk = false;
    try { await saveDailyLogToRedis(true); _eodOk = true; } catch (e) { console.error("[EOD-SAVE] failed:", e.message); }
    state._lastEodSave = { day: getETDateStr(), at: getETTime().toTimeString().slice(0, 8), ms: Date.now() - _eodT0, ok: _eodOk };
    console.log(`[EOD-SAVE] ${_eodOk ? "completed" : "FAILED"} in ${Date.now() - _eodT0}ms`);
  }
});

cron.schedule("*/5 13-21 * * 1-5", async () => {   // 10/6: every LOG_CHECKPOINT_MIN min (was hourly at :30)
  const _ckMin = [5, 10, 15, 20, 30, 60].includes(+require("./constants").LOG_CHECKPOINT_MIN) ? +require("./constants").LOG_CHECKPOINT_MIN : 10;
  const et = getETTime();
  const etH = et.getHours();
  const etM = et.getMinutes();
  if (etM % _ckMin !== 0 || etH < 9 || etH > 15 || (etH === 9 && etM < 30)) return;
  if (etH === 16) return;
  const bufLen = (state._dailyLogBuffer || []).length;
  if (bufLen === 0) return;
  logEvent("scan", `[AUTO-SAVE] ${_ckMin}-min log checkpoint: saving ${bufLen} entries to Redis...`);
  await saveDailyLogToRedis(false);
});

// 3:55pm ET insurance checkpoint (2:55 CT) — an independent save ~10 min before the
// 4:05 ET EOD save, so the full day is durably in Redis even if the EOD save misfires.
// Non-EOD (isEOD=false): does NOT wipe the buffer — EOD still does the final save+wipe.
// Merge-on-save makes it safe even if the buffer is thin. 19:55/20:55 UTC covers EDT/EST;
// the ET-guard fires it exactly once at 15:55 ET.
cron.schedule("55 19,20 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() !== 15 || et.getMinutes() !== 55) return;
  const bufLen = (state._dailyLogBuffer || []).length;
  logEvent("scan", `[AUTO-SAVE] 3:55 PM insurance checkpoint: saving ${bufLen} entries to Redis...`);
  await saveDailyLogToRedis(false);
});

// 3:45pm ET hard close — pure intraday (9/21: moved 3:15 → 3:45; entries still cut at 3:15, giving
// positions opened before 3:15 an extra 30min to work before the flatten)
// 10/28 (Harrison, bug check): THE FLATTEN NOW RETRIES. It used to run once at 3:45; a sell that did not fill was
// cancelled ("position preserved") and nothing tried again, so an intraday position that was up and still rising
// (no exit rule fires) could be carried overnight. Pass 2 at 3:50 re-tries anything still open; pass 3 at 3:55
// prices the sell to cross (a few cents under the live bid) so it fills.
async function runEodFlatten(pass) {
  if (state._overnightCutDisabled) {
    if (pass === 1) logEvent("scan", "[EOD CLOSE] Disabled for this session — skipping the 3:45pm hard close");
    return { closed: 0, left: 0, skipped: true };
  }
  const { isFlattenExempt } = require('./constants');
  const _allPos = state.positions || [];
  // 8/27: label-driven flatten. swing-class positions (trend-swing) hold overnight; the exit engine
  // resumes managing them at next open. Everything intraday still hard-closes.
  // 10/29: end-of-day momentum positions are closed by their own 3:58 exit (they exist to hold into the close)
  // 11/08: + the hold-to-close straddle (closed by its own 3:58 exit)
  const _isEod = (p) => !!(p && (p._eodMom || p.entryStrategy === "eod-momentum" || p._straddleHold));
  const positions = _allPos.filter(p => !isFlattenExempt(p.entryStrategy) && !_isEod(p));
  const _held = _allPos.length - positions.length;
  const _heldEod = _allPos.filter(_isEod).length, _heldSwing = _held - _heldEod;
  const _heldTxt = [_heldSwing ? `${_heldSwing} swing position(s) HELD overnight` : "", _heldEod ? `${_heldEod} held to their own 3:58 exit` : ""].filter(Boolean).join(", ");
  const _label = pass === 1 ? "3:45pm" : pass === 2 ? "3:50pm RETRY" : "3:55pm FINAL (crossing)";
  if (positions.length === 0) {
    if (pass === 1 && _held > 0) logEvent("scan", `[EOD CLOSE] 3:45pm — ${_heldTxt}, 0 intraday to close.`);   // 11/08: was "N swing HELD overnight" for 3:58-exit positions too
    return { closed: 0, left: 0 };
  }
  logEvent(pass === 1 ? "scan" : "warn", `[EOD CLOSE] ${_label} — closing ${positions.length} intraday position(s)${_held ? `; ${_heldTxt}` : ""}.`);
  for (const pos of [...positions]) {
    const _curPrice = (pos.currentPrice != null && !isNaN(pos.currentPrice) && pos.currentPrice > 0)
      ? pos.currentPrice : pos.premium;
    const chg    = pos.premium > 0 ? (_curPrice - pos.premium) / pos.premium : 0;
    const reason = chg > 0 ? "eod-profit-close" : "eod-close";
    logEvent("scan",
      `[EOD CLOSE] ${_label} Closing ${pos.ticker} — reason:${reason} chg:${(chg*100).toFixed(0)}% ` +
      `premium:$${pos.premium} current:$${_curPrice.toFixed(2)}`
    );
    try {
      await closePosition(pos.ticker, reason, null, pos.contractSymbol || pos.buySymbol, pass >= 3 ? { aggressive: true } : {});
    } catch(e) {
      logEvent("error", `[EOD CLOSE] Failed to close ${pos.ticker}: ${e.message}`);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  const left = (state.positions || []).filter(p => !isFlattenExempt(p.entryStrategy) && !_isEod(p));
  if (left.length) logEvent(pass >= 3 ? "error" : "warn", `[EOD CLOSE] ${_label} — ${left.length} intraday position(s) STILL OPEN: ${left.map(p => p.contractSymbol || p.ticker).join(", ")}${pass >= 3 ? " — CHECK ALPACA, will be carried overnight" : " — retrying at the next pass"}`);
  return { closed: positions.length - left.length, left: left.length };
}
// 10/29 (Harrison): END-OF-DAY MOMENTUM (eodMomentum.js) — negative gamma only. Entry 3:30pm ET (retries each minute to
// 3:34 if an entry doesn't complete), exit 3:58pm at the live bid, 3:59pm crossing retry.
const EODM = require('./eodMomentum');
for (const min of [30, 31, 32, 33, 34]) {
  cron.schedule(`${min} 19,20 * * 1-5`, async () => {
    const et = getETTime();
    if (!(et.getHours() === 15 && et.getMinutes() === min)) return;
    if (isShuttingDown) return;
    await HANDOFF.waitReady(45000);   // 11/08: a deploy hand-off in progress -> wait for it (then go ahead regardless)
    try {
      const { executeTrade } = require('./execution');
      const { paperDataActive } = require('./state');
      const { getCircuitState } = require('./broker');
      // same account-level halts the scanner applies to every entry (loss locks unless paper-data mode; broker circuit open)
      const entryBlock = () => {
        const lock = (state._dailyLossLockActive || state._weeklyLossLockActive || state._monthlyLossLockActive) && !paperDataActive(state);
        if (lock) return "account loss lock active";
        try { if (getCircuitState().open) return "Alpaca API circuit open"; } catch (_) {}
        return null;
      };
      await EODM.runEntry({ state, executeTrade, getStockQuote, getStockBars, logEvent, entryBlock, etHour: et.getHours() + et.getMinutes() / 60 });
      markDirty();
    } catch (e) { logEvent("error", `[EOD-MOM] entry run failed: ${e.message}`); }
  });
}
for (const [min, pass] of [[58, 1], [59, 2]]) {
  cron.schedule(`${min} 19,20 * * 1-5`, async () => {
    const et = getETTime();
    if (!(et.getHours() === 15 && et.getMinutes() === min)) return;
    if (isShuttingDown) return;
    await HANDOFF.waitReady(45000);   // 11/08
    try { await EODM.runExit({ state, closePosition, logEvent }, pass); markDirty(); }
    catch (e) { logEvent("error", `[EOD-MOM] exit run failed: ${e.message}`); }
    try { await require('./straddleStrategy').runExit({ state, closePosition, logEvent }, pass); markDirty(); }   // 11/08: hold-to-close straddle legs
    catch (e) { logEvent("error", `[STRADDLE] exit run failed: ${e.message}`); }
  });
}

for (const [min, pass] of [[45, 1], [50, 2], [55, 3]]) {
  cron.schedule(`${min} 19,20 * * 1-5`, async () => {
    const et = getETTime();
    if (!(et.getHours() === 15 && et.getMinutes() === min)) return;
    if (isShuttingDown) return;
    await HANDOFF.waitReady(45000);   // 11/08
    await runEodFlatten(pass);
  });
}

cron.schedule("15 20,21 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 16 && et.getMinutes() === 15) {
    logEvent("macro", "[POST-MARKET] 4:15pm ET assessment starting...");
    await getAgentPostMarketAssessment("4:15pm");
  }
});

cron.schedule("0 22,23 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 18 && et.getMinutes() === 0) {
    logEvent("macro", "[EVENING] 6:00pm ET scan starting...");
    await getAgentPostMarketAssessment("6pm-evening");
  }
});

cron.schedule("0 4,5 * * 2-6", async () => {
  const et = getETTime();
  if (et.getHours() === 0 && et.getMinutes() === 0) {
    logEvent("macro", "[OVERNIGHT] 11pm CT midnight digest starting...");
    await getAgentOvernightScan("midnight-digest");
  }
});

// 9:25am ET daily P&L reset
cron.schedule("25 13 * * 1-5", async () => {
  const et = getETTime();
  if (et.getHours() === 9 && et.getMinutes() === 25) {
    const prev = state.todayRealizedPnL || 0;
    state.todayRealizedPnL  = 0;
    state._dailyPnL         = 0;
    state._dailyCircuitOpen = true;
    state.todayTrades       = 0;
    try {
      const acct = await alpacaGet("/account");
      if (acct) {
        state.dayOpenEquity = parseFloat(acct.equity || acct.portfolio_value || acct.cash || 0);
        logEvent("scan", `[ALPACA TRUTH] dayOpenEquity set: $${state.dayOpenEquity.toFixed(2)}`);
      }
    } catch(e) { logEvent("warn", `[ALPACA TRUTH] dayOpenEquity capture failed: ${e.message}`); }
    await saveStateNow();
    logEvent("circuit", `[MORNING RESET] Daily P&L zeroed before open (was $${prev.toFixed(0)}) — circuit armed for new session`);
  }
});

cron.schedule("0 12,13 * * 6", async () => {
  const et = getETTime();
  if (et.getHours() === 8 && et.getMinutes() === 0) {
    logEvent("macro", "[WEEKLY] Saturday 8:00am ET regime assessment starting...");
    await getAgentDayPlan("saturday-weekly");
  }
});

cron.schedule("*/15 12-21 * * 1-5", async () => {
  if (!isMarketHours()) return;
  const lastScan    = state.lastScan ? new Date(state.lastScan) : null;
  const minsSinceLastScan = lastScan ? (Date.now() - lastScan.getTime()) / 60000 : 999;
  if (minsSinceLastScan > 15 && minsSinceLastScan < 999 && RESEND_API_KEY && GMAIL_USER) {
    logEvent("warn", `Health check: no scan in ${minsSinceLastScan.toFixed(0)} minutes - sending alert`);
    sendResendEmail(
      "ARGO-V3.0 ALERT - Scanner may be down",
      `<p>ARGO-V3.0 has not scanned in ${minsSinceLastScan.toFixed(0)} minutes during market hours.</p>
             <p>Last scan: ${state.lastScan || "unknown"}</p>
             <p>Check Railway logs immediately.</p>`
    );
  }
});

// Weekly reset Monday 9am ET
cron.schedule("0 13,14 * * 1", async () => {
  const et = getETTime();
  if (et.getHours() !== 9 || et.getMinutes() !== 0) return;
  state.weekStartCash     = state.cash;
  state.weeklyCircuitOpen = true;
  // C1-G Sunday 6/8: reset weekly P&L accumulator and lock on Monday open
  state._weeklyRealizedPnL    = 0;
  state._weeklyLossLockActive = false;
  state._weekStartTimestamp   = Date.now();
  await saveStateNow();
  logEvent("reset", "Weekly circuit breaker reset");
});

// Monthly report - first Monday of month
cron.schedule("0 13,14 * * 1", async () => {
  const et = getETTime();
  if (et.getHours() !== 9 || et.getMinutes() !== 0) return;
  const day = et.getDate();
  if (day > 7) return;
  const report = buildMonthlyReport();
  logEvent("monthly", report);
  state.monthlyProfit = 0;
  state.monthStart    = new Date().toLocaleDateString();
  // C1-G Sunday 6/8: reset monthly loss lock on month rollover
  state._monthlyLossLockActive = false;
  await saveStateNow();
  if (RESEND_API_KEY && GMAIL_USER) {
    sendResendEmail(
      `ARGO-V3.0 Monthly Report - ${et.toLocaleDateString("en-US",{month:"long",year:"numeric"})}`,
      `<pre style="font-family:monospace;background:#07101f;color:#cce8ff;padding:20px">${report}</pre>`
    );
  }
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// 10/6 (Harrison): MARKET STATE for the dashboard panel — the current dealer regime, VIX, internals, day context,
// gates and sleeve activity in one small payload (read-only; computed from state the scanner already maintains).
const _SLEEVE_OF = (t) => {
  if (t && t.entryStrategy) return t.entryStrategy;
  const r = String((t && (t.reason || t.exitReason)) || "");
  return /^eodm/.test(r) ? "eod-momentum" : /^itrend/.test(r) ? "intraday-trend" : /^mr-fade/.test(r) ? "mr-fade-lit" : /^trend/.test(r) ? "trend-swing"
       : /^break/.test(r) ? "break" : /straddle/.test(r) ? "vol-straddle" : "other";
};
app.get("/api/sip/replay", async (req, res) => {   // 11/03: today's sleeve candidates through every exit variant (1-min SIP bars)
  try { res.json(await require('./stocksInPlay').replayToday(state)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// 12/23: harness test T20 (can the kind of day be told in the morning?), once it has been run: its grade and one row a reading,
// on an open route of its own (/api/day-type-test). A count over ten years of public market data; nothing about the account. From this process's
// finished job, else from where the harness stored it (asked for at most once in 10 minutes). Never throws.
// 12/27: the same for T21 (can the SIZE of the rest of the day be told?), on /api/day-size-test.
const _hsView = {};
async function harnessSummary(test, modPath) {
  try {
    const FD = require(modPath), J = global.__apexJobs && global.__apexJobs[test], V = _hsView[test] || (_hsView[test] = { at: 0, v: null });
    const clearedAt = (global.__apexJobs && global.__apexJobs.__cleared && global.__apexJobs.__cleared[test]) || 0;
    if (clearedAt && clearedAt !== V.clearSeen) { V.at = 0; V.v = null; V.clearSeen = clearedAt; }   // 12/27: a cleared run is forgotten here as well (once for each clear)
    if (J && J.state === "done" && J.result) return FD.summary(J.result);
    if (J && J.state === "running") return { grade: null, note: "running" };
    if (J && J.state === "error") return { grade: null, note: "failed: " + J.error };
    if (Date.now() - V.at < 600000) return V.v || { grade: null, note: "not run" };
    V.at = Date.now();
    const { REDIS_URL: RU, REDIS_TOKEN: RT } = require("./constants");
    if (RU && RT) {
      const r = await require("./broker").withTimeout(require("node-fetch")(`${RU}/get/apex:harness:${test}`, { headers: { Authorization: `Bearer ${RT}` } }), 5000);
      const j = r && r.ok ? await r.json() : null, sv = j && j.result ? JSON.parse(j.result) : null;
      V.v = sv && sv.result ? FD.summary(sv.result) : null;
    }
    return V.v || { grade: null, note: "not run" };
  } catch (_) { return { grade: null, note: "not available" }; }
}
app.get("/api/day-type-test", async (req, res) => { res.json(await harnessSummary("T20", "./flowDayType")); });   // open, like /api/agent: counts over public market data
app.get("/api/day-size-test", async (req, res) => { res.json(await harnessSummary("T21", "./flowDaySize")); });
app.get("/api/agent", (req, res) => {   // 12/11 (Harrison): the agent sleeve's day, record and notebook for the dashboard's AGENT tab. Read-only.
  try { res.json(require('./agentSleeve').dashboard(state)); }
  catch (e) { res.status(500).json({ error: String(e && e.message) }); }
});

app.get("/api/sip", (req, res) => {   // 11/02: today's stocks-in-play sleeve (candidates, orders, fills, summary)
  const SIPm = require('./stocksInPlay');
  let history = null; try { history = SIPm.historyTable(state); } catch (_) {}
  res.json({ cfg: SIPm.CFG, day: state._sip || null, cashAdj: state._sipCashAdj || 0, history });   // 11/05: + running totals
});

app.get("/api/market-state", (req, res) => {
  try {
    const C = require("./constants"), DC = require("./dayContext"), INT = require("./marketInternals"), M = require("./market");
    const et = getETTime(), h = et.getHours() + et.getMinutes() / 60, today = DC.etDateStr();
    const hhmm = x => `${Math.floor(x)}:${String(Math.round((x % 1) * 60)).padStart(2, "0")}`;
    const open = isMarketHours();
    const tickers = {};
    for (const tk of ["SPY", "QQQ"]) {
      const g = (state._gexNow || {})[tk] || null, o = (state._openRange || {})[tk] || null;
      const dc = (state._dayCtx || {})[tk], d = dc && dc.day === today ? dc : null;
      tickers[tk] = {
        gex: g ? { regime: g.regime, raw: g.regimeRaw ?? g.regime, held: !!g.regimeHeld, near: g.regimeNear ?? null,
                   netGexM: g.netGexM ?? null, netGexNearM: g.netGexNearM ?? null, flip: g.flipLevel ?? null,
                   distFlipPct: g.distFlipPct ?? null, callWall: g.callWall ?? null, putWall: g.putWall ?? null, nExp: g.nExpiries ?? null } : null,
        cvd: (state._cumVolDelta || {})[tk] ?? null,
        or:  o && o.locked ? { hi: o.high, lo: o.low, brokeHigh: !!o.brokeHighAt, brokeLow: !!o.brokeLowAt } : null,
        orT: d && d.orT && d.orT.done ? { hi: d.orT.hi, lo: d.orT.lo, brokeHigh: d.orT.upMin != null, brokeLow: d.orT.dnMin != null } : null,
        day: d ? { openType: d.openType ?? null, o15Ret: d.o15Ret ?? null, ibHi: d.ibHi ?? null, ibLo: d.ibLo ?? null,
                   ibExt: d.ibExt ?? null, rngVsIB: d.rngVsIB ?? null, gapPct: d.gapPct ?? null } : null,
      };
    }
    const vf = (M.getVixFields && M.getVixFields()) || {};
    const negBlocked = C.ITREND_NEG_GAMMA_BLOCK ? ["SPY", "QQQ"].filter(tk => (state._gexRegime || {})[tk] === "neg") : [];
    const sleeves = {};
    const add = (k) => (sleeves[k] = sleeves[k] || { closed: 0, wins: 0, pnl: 0, open: 0, openPnl: 0 });
    for (const t of state.closedTrades || []) {
      const ms = t.closeTime || (t.date ? Date.parse(t.date) : null);
      if (!ms || DC.etDateStr(ms) !== today) continue;
      const s = add(_SLEEVE_OF(t)); s.closed++; s.pnl += +t.pnl || 0; if ((+t.pnl || 0) > 0) s.wins++;
    }
    for (const p of state.positions || []) {
      const s = add(_SLEEVE_OF(p)); s.open++;
      const prem = +p.premium || 0, cur = +p.currentPrice || prem; s.openPnl += (cur - prem) * 100 * (p.contracts || 1);
    }
    for (const s of Object.values(sleeves)) { s.pnl = +s.pnl.toFixed(2); s.openPnl = +s.openPnl.toFixed(2); }
    res.json({
      asOf: Date.now(), etTime: hhmm(h), marketOpen: open, event: DC.eventTags(today) || "",
      vix: { value: state.vix ?? null, source: vf.vixSrc ?? null, vixy: vf.vixyRaw ?? null, prevClose: vf.vixPrev ?? null,
             vix9d: vf.vix9dPrev ?? null, vix3m: vf.vix3mPrev ?? null, term9d: vf.term9d ?? null, term3m: vf.term3m ?? null,
             asOf: (state._vixRef && state._vixRef.asOf) || null },
      internals: INT.fields(state),
      tickers,
      gates: {
        itrend: { window: `${hhmm(C.ITREND_START_ET)}-${hhmm(C.ITREND_END_ET)} ET`, open: open && h >= C.ITREND_START_ET && h < C.ITREND_END_ET,
                  adxMinNow: (C.ITREND_LATE_ADX_ENABLED !== false && h >= (C.ITREND_LATE_START_ET ?? 99)) ? Math.max(C.ITREND_ADX_MIN, C.ITREND_LATE_ADX_MIN ?? 0) : C.ITREND_ADX_MIN,
                  negGammaBlocked: negBlocked, sizeUpAtAdx: C.ITREND_ADX_SIZE_ENABLED ? C.ITREND_ADX_SIZE_MIN : null },
        mrFade:     { cutoff: `${hhmm(C.MR_FADE_CUTOFF_ET)} ET`, open: open && h < C.MR_FADE_CUTOFF_ET },
        trendSwing: { cutoff: `${hhmm(C.TREND_CUTOFF_ET)} ET`, open: open && h < C.TREND_CUTOFF_ET,
                      tickers: C.TREND_TICKERS || null, exitMode: C.TREND_EXIT_MODE || "legacy", rollPending: Object.keys(state._trendRollCarry || {}),
                      mode: C.TREND_MODE || "live",   // 10/14: "shadow" = no orders
                      shadowOpen: ((state._trendShadow && state._trendShadow.open) || []).map(t => `${t.ticker} ${t.side} since ${t.openDay}`),
                      // 10/12: tickers still inside the re-entry cooldown -> { SPY: "2026-10-19" } (first eligible day)
                      cooldown: (() => { const o = {}, cd = C.TREND_COOLDOWN_DAYS ?? 5;
                        for (const [tk, x] of Object.entries(state._trendLastExit || {})) {
                          if (!x || !x.day) continue;
                          if (DC.tradingDaysBetween(x.day, today) <= cd) o[tk] = DC.addTradingDays(x.day, cd + 1);
                        } return o; })() },
        observeOnly: open && h >= 15.25,
      },
      sleeves,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 10/6: internal buffers the dashboard never reads — kept OUT of /api/state, which the page polls every 10 s.
// (The full-day log buffer alone can be tens of thousands of entries; serializing it every 10 s also costs
// event-loop time on the same thread that runs scans.)
const _STATE_UI_EXCLUDE = new Set(["_dailyLogBuffer", "_telemetryBuffer", "_gexChain", "_chainSnaps", "_chainSnapLast", "_entryFwd",
  "_nearMiss", "_cvdHist", "_vwapHist", "_outcomeBuffer", "_vixDaily", "_vixHistory", "_spyBars20", "_gldBars"]);

app.get("/api/state", async (req, res) => {
  const enrichedPositions = (state.positions || []).map(pos => {
    const c   = pos.contracts || 1;
    const prem = parseFloat(pos.premium) || 0;
    const cur  = parseFloat(pos.currentPrice) || prem;
    const maxProfitVal = parseFloat(pos.maxProfit) || Math.max(1, prem * 100 * c);
    let displayPnL;
    if (pos.isCreditSpread) {
      displayPnL = parseFloat(((prem - cur) * 100 * c).toFixed(2));
    } else {
      displayPnL = parseFloat(((cur - prem) * 100 * c).toFixed(2));
    }
    const displayPnLPct = maxProfitVal > 0 ? parseFloat((displayPnL / maxProfitVal * 100).toFixed(1)) : 0;
    const costToClose   = parseFloat((cur * 100 * c).toFixed(2));
    // NAKED_ONLY BOUNDARY GUARD (7/28): three source-side layers (creation guards, boot
    // neutralize, reconcile-sync filter) have each failed to stop the phantom, so defend where
    // it is *observable* instead. Every UI read passes through this one map, so stripping the
    // spread shape here is source-independent — whatever creates it, the UI can never render it
    // as a spread and no downstream consumer of this payload can act on it.
    const _clean = { ...pos, displayPnL, displayPnLPct, costToClose };
    if (_clean.isSpread || _clean.isCreditSpread) {
      _clean.isSpread = false; _clean.isCreditSpread = false;
      delete _clean.maxProfit; delete _clean.maxLoss;
      delete _clean.buyStrike; delete _clean.sellStrike;
      delete _clean.buySymbol; delete _clean.sellSymbol;
      delete _clean.spreadWidth; delete _clean.netCredit;
    }
    return _clean;
  });
  res.json({
    ...Object.fromEntries(Object.entries(state).filter(([k]) => !_STATE_UI_EXCLUDE.has(k))),   // 10/6: slimmed
    positions: enrichedPositions,
    dataGatherActive: require('./state').dataGatherActive(require('./constants').DATA_GATHER_MODE),
    heatPct:       parseFloat((heatPct()*100).toFixed(1)),
    sipHeat:       (() => { try { const r = require('./stocksInPlay').openRiskUsd(state), tc = require('./signals').totalCap();
                     return { ...r, pct: tc > 0 ? parseFloat((r.risk / tc * 100).toFixed(2)) : 0 }; } catch (_) { return null; } })(),   // 11/05
    heatCap:       parseFloat((effectiveHeatCap()*100).toFixed(0)),
    fillQuality:   state._fillQuality || { count: 0, totalSlippage: 0, misses: 0, avgSlippage: 0 },
    paperSlippage: state._paperSlippage || { trades: 0, totalEst: 0, avgEst: 0 },
    agentAccuracy: state._agentAccuracy ? {
      calls:      state._agentAccuracy.calls,
      acc30:      state._agentAccuracy.acc30  || null,
      acc120:     state._agentAccuracy.acc120 || null,
      correct30:  state._agentAccuracy.correct30,
      correct120: state._agentAccuracy.correct120,
      pending:    state._agentAccuracy.pending.length,
    } : null,
    alpacaCircuit: getCircuitState(),
    avgScanIntervalMs: state._avgScanIntervalMs || 0,
    portfolioBetaDelta: state._portfolioBetaDelta || 0,
    accountPhase: getAccountPhase(),
    agentHealth: state._agentHealth || { calls: 0, successes: 0, timeouts: 0, parseErrors: 0 },
    realizedPnL:   state._alpacaTruth
      ? parseFloat(state._alpacaTruth.totalPnL.toFixed(2))
      : parseFloat(realizedPnL().toFixed(2)),
    alpacaTruth:   state._alpacaTruth || null,
    todayRealizedPnL: state._alpacaTruth
      ? parseFloat(state._alpacaTruth.totalPnL.toFixed(2))
      : (state.todayRealizedPnL || 0),
    monthlyProfit: state._alpacaTruth
      ? parseFloat(state._alpacaTruth.totalPnL.toFixed(2))
      : (state.monthlyProfit || 0),
    totalCap:      totalCap(),
    stockValue:    parseFloat(stockValue().toFixed(2)),
    isMarketHours:      isMarketHours(),
    isEntryWindow:      isEntryWindow(),
    lastUpdated:        new Date().toISOString(),
    uptime:             process.uptime(),
    betaWeightedDelta:  calcBetaWeightedDelta(),
    dataQuality:        state.dataQuality || { realTrades: 0, estimatedTrades: 0, totalTrades: 0 },
    dataQualityPct:     (function() {
      const dq = state.dataQuality || {};
      const real = dq.realTrades || 0;
      const est  = dq.estimatedTrades || 0;
      return (real + est) > 0 ? Math.round(real / (real + est) * 100) : 100;
    })(),
    alpacaCash:         state.alpacaCash || null,
    alpacaOptBP:        state.alpacaOptBP || null,
    pdtCount:           countRecentDayTrades(),
    pdtRemaining:       Math.max(0, PDT_LIMIT - countRecentDayTrades()),
    alpacaDayTradesLeft: state._alpacaDayTradesLeft ?? null,
    pdtSource:          state._alpacaDayTradeCount !== undefined ? "alpaca" : "internal",
    patternDayTrader:   state._patternDayTrader || false,
    tickerBlacklist:    state.tickerBlacklist || [],
    pdtLimit:           PDT_LIMIT,
    pdtBlocked:         PDT_RULE_ACTIVE && countRecentDayTrades() >= PDT_LIMIT,
    pdtRuleActive:      PDT_RULE_ACTIVE,
    exitStats:          state.exitStats || {},
    agentMacro:         state._agentMacro || null,
    dayPlan:            state._dayPlan || null,
    agentAutoExitEnabled: state.agentAutoExitEnabled || false,
    portfolioSnapshots: state.portfolioSnapshots || [],
    reconcileStatus:    state.reconcileStatus || "unknown",
    orphanCount:        state.orphanCount || 0,
    lastReconcile:      state.lastReconcile || null,
    scanFailures:       state._scanFailures || 0,
    ivrDebitBlocked:    (state._ivRank || 50) < 15,
    ivrCaution:         (state._ivRank || 50) >= 15 && (state._ivRank || 50) < 25,
    macroCalendar:      getScannerState().marketContext.macroCalendar,
    upcomingEvents:     getUpcomingMacroEvents(7),
    regime:             getScannerState().marketContext.regime,
    concentration:      getScannerState().marketContext.concentration,
    stressTest:         getScannerState().marketContext.stressTest,
    drawdownProtocol:   getScannerState().marketContext.drawdownProtocol,
    benchmark:          getScannerState().marketContext.benchmark,
    timeOfDay:          getTimeOfDayAnalysis(),
    monteCarlo:         getScannerState().marketContext.monteCarlo,
    kelly:              getScannerState().marketContext.kelly,
    relativeValue:      getScannerState().marketContext.relativeValue,
    globalMarket:       getScannerState().marketContext.globalMarket,
    streaks:            getScannerState().marketContext.streaks,
    calmar:             calcCalmarRatio(),
    informationRatio:   calcInformationRatio(),
    drawdownDuration:   calcDrawdownDuration(),
    autocorrelation:    calcAutocorrelation(),
    riskOfRuin:         calcRiskOfRuin(),
    pcr:                state._pcr || null,
    termStructure:      state._termStructure || null,
    breadthMomentum:    state._breadthMomentum || 0,
    breadthTrend:       state._breadthTrend || "flat",
    zweigThrust:        state._zweigThrust || null,
    skew:               state._skew || null,
    aaii:               state._aaii || null,
    lastScanScores:     state._lastScanScores || {},
    overnightScan:      state._overnightScan || null,
    headlineCacheSize:  (state._headlineCache || []).length,
    headlineCacheAge:   state._headlineCacheTs ? Math.round((Date.now() - state._headlineCacheTs) / 60000) : null,
    watchlist:          WATCHLIST.map(w => ({ ticker: w.ticker, sector: w.sector, beta: w.beta, isPrimary: w.isPrimary, catalyst: w.catalyst })),
    // C1 Sunday 6/8 additions (will be populated after deployment):
    dailyLossLockActive:      state._dailyLossLockActive || false,
    dailyLossLockTriggeredAt: state._dailyLossLockTriggeredAt || null,
    weeklyLossLockActive:     state._weeklyLossLockActive || false,
    monthlyLossLockActive:    state._monthlyLossLockActive || false,
    weeklyRealizedPnL:        state._weeklyRealizedPnL || 0,
  });
});

app.post("/api/test-thesis", (req, res) => {
  const { ticker, mockRSI=52, mockMACD="neutral", mockMomentum="steady", mockMacro="neutral", mockDays=1 } = req.body || {};
  const pos = (state.positions || []).find(p => p.ticker === ticker);
  if (!pos && !ticker) return res.json({ error: "provide ticker" });
  const testPos = pos || {
    ticker: ticker || "TEST",
    optionType: "put",
    entryRSI: 72,
    entryMACD: "bearish",
    entryMomentum: "recovering",
    entryMacro: "bearish",
    premium: 5.00,
    currentPrice: 5.00,
    openDate: new Date(Date.now() - mockDays * MS_PER_DAY).toISOString(),
    entryThesisScore: 100,
    thesisHistory: [],
  };
  const integrity = calcThesisIntegrity(testPos, mockRSI, mockMACD, mockMomentum, mockMacro);
  const adjStop   = getTimeAdjustedStop({ ...testPos, currentPrice: testPos.premium * 0.8 });
  res.json({
    ticker: testPos.ticker,
    optionType: testPos.optionType,
    daysOpen: mockDays,
    entryConditions: { rsi: testPos.entryRSI, macd: testPos.entryMACD, momentum: testPos.entryMomentum, macro: testPos.entryMacro },
    currentConditions: { rsi: mockRSI, macd: mockMACD, momentum: mockMomentum, macro: mockMacro },
    thesisIntegrity: integrity,
    timeAdjustedStop: `${(adjStop*100).toFixed(0)}%`,
    wouldClose: integrity.score < 20 ? "YES - thesis-collapsed" : adjStop < STOP_LOSS_PCT ? `YES - time-stop at ${(adjStop*100).toFixed(0)}%` : "NO",
  });
});

app.post("/api/test-pre-entry", async (req, res) => {
  const { ticker="TEST", mockRSI=70, mockMACD="bearish", mockMomentum="recovering", mockScore=85, optionType="put" } = req.body || {};
  const mockStock = { ticker, rsi: mockRSI, macd: mockMACD, momentum: mockMomentum };
  const mockReasons = [`RSI ${mockRSI}`, `MACD ${mockMACD}`, `Momentum ${mockMomentum}`];
  try {
    const result = await getAgentPreEntryCheck(mockStock, mockScore, mockReasons, optionType);
    res.json({ ticker, mockScore, optionType, preEntryResult: result });
  } catch(e) {
    res.json({ error: e.message });
  }
});

app.post("/api/test-morning-review", async (req, res) => {
  if (!state.positions || state.positions.length === 0) {
    return res.json({ message: "no open positions to review" });
  }
  const results = [];
  for (const pos of state.positions) {
    try {
      const rescore = await getAgentRescore(pos);
      results.push({
        ticker:         pos.ticker,
        optionType:     pos.optionType,
        daysOpen:       ((Date.now() - new Date(pos.openDate).getTime()) / MS_PER_DAY).toFixed(1),
        pnlPct:         pos.currentPrice && pos.premium ? ((pos.currentPrice - pos.premium) / pos.premium * 100).toFixed(1) + '%' : 'unknown',
        thesisScore:    pos.entryThesisScore || 100,
        agentRescore:   rescore || { error: "no response" },
        wouldFlag:      rescore?.recommendation === "EXIT" && rescore?.confidence === "high",
      });
    } catch(e) {
      results.push({ ticker: pos.ticker, error: e.message });
    }
  }
  res.json({ reviewed: results.length, results });
});

app.get("/api/score-debug", (req, res) => {
  try {
    const _dbRb = getRegimeRulebook(state);
    const agentMacro    = state._agentMacro || {};
    const avoidUntilStr = _dbRb.gates.avoidHoldActive
      ? new Date(state._avoidUntil).toLocaleTimeString("en-US",{timeZone:"America/New_York"}) : null;

    const gates = {
      regimeClass:         _dbRb.regimeClass,
      priceRegime:         _dbRb.regimeName,
      agentRegime:         agentMacro.regime || "unknown",
      agentTradeType:      agentMacro.tradeType || "spread",
      isChoppyRegime:      _dbRb.gates.choppyDebitBlock,
      creditModeActive:    false,
      creditCallModeActive:false,
      below200MACallBlock: _dbRb.gates.below200MACallBlock,
      macroBullish:        _dbRb.gates.macroBullishBlock,
      vixFallingPause:     _dbRb.gates.vixFallingPause,
      postReversalBlock:   _dbRb.gates.postReversalBlock,
      avoidHoldActive:     _dbRb.gates.avoidHoldActive,
      avoidUntilStr,
      ivr:                 _dbRb.ivRank,
      ivElevated:          _dbRb.ivElevated,
      creditAllowedVIX:    _dbRb.creditAllowedVIX,
      vix:                 _dbRb.vix,
      spyPrice:            state._liveSPY || 0,
      spyDayChange:        state._spyDayChange || 0,
      spy50MA:             state._spyMA50 || 0,
      spy200MA:            state._spyMA200 || 0,
      regimeDuration:      state._regimeDuration || 0,
      shortDeltaTarget:    _dbRb.spreadParams.shortDeltaTarget,
      targetDTE:           _dbRb.spreadParams.targetDTE,
      minCreditRatio:      _dbRb.spreadParams.minCreditRatio,
      creditOTMpct:        _dbRb.spreadParams.creditOTMpct,
      entryBias:           agentMacro.entryBias || "neutral",
      creditStress:        state._creditStress || false,
      nvdaWeakness:        state._nvdaWeakness || false,
      jpmStress:           state._jpmStress || false,
      breadthPct:          state._lastBreadthPct || 0,
    };

    const snapshots = state._scoreDebug || {};
    const allWatchlist = [
      ...WATCHLIST,
      ...(INDIVIDUAL_STOCKS_ENABLED ? INDIVIDUAL_STOCK_WATCHLIST : []),
    ];
    const results = allWatchlist.map(stock => {
      const snap = snapshots[stock.ticker];
      if (!snap) return { ticker: stock.ticker, noData: true };
      const ageSec = Math.round((Date.now() - snap.ts) / 1000);
      const bestScore = Math.max(snap.putScore, snap.callScore);
      const bestType  = snap.putScore >= snap.callScore ? "put" : "call";
      const blocks = [...(snap.blocked || [])];
      if (gates.isChoppyRegime && !gates.creditModeActive) blocks.push("choppy regime - debit blocked");
      if (gates.below200MACallBlock)                        blocks.push("SPY below 200MA - calls blocked");
      if (gates.macroBullish)                               blocks.push("macro aggressive - puts blocked");
      if (gates.vixFallingPause)                            blocks.push("VIX falling - puts paused");
      if (gates.avoidHoldActive)                            blocks.push(`avoid hold until ${gates.avoidUntilStr || "?"}`);
      const modeIndicators = [];
      if (gates.creditModeActive)     modeIndicators.push("credit PUT mode");
      if (gates.creditCallModeActive) modeIndicators.push("credit CALL mode");
      const instrConstraint = INSTRUMENT_CONSTRAINTS[stock.ticker] || null;
      const activeCreditScore = snap.creditScore ?? null;
      const displayScore = activeCreditScore !== null ? activeCreditScore : bestScore;
      const displayType  = snap.creditType || bestType;
      const effectiveMin = snap.effectiveMin || (snap.creditType ? 65 : 70);
      const rrEst        = snap.rrEstimate || null;
      const scorePassesMin = displayScore >= effectiveMin;
      const rrPassesMin    = !rrEst || rrEst.viable;
      const constraintPass = !instrConstraint || instrConstraint.allowedTypes.includes(
        snap.creditType || (bestType === "put" ? "debit_put" : "debit_call")
      );
      const rrBlock = (rrEst && !rrEst.viable) ? [`execution gate: ${rrEst.reason}`] : [];
      const allBlocks = [...blocks, ...rrBlock];
      return {
        ticker:       stock.ticker,
        price:        snap.price,
        ageSec,
        putScore:     snap.putScore,
        callScore:    snap.callScore,
        creditScore:  activeCreditScore,
        creditType:   snap.creditType || null,
        bestScore:    displayScore,
        bestType:     displayType,
        effectiveMin,
        rrEstimate:   rrEst,
        wouldEnter:   scorePassesMin && rrPassesMin && allBlocks.length === 0 && constraintPass,
        modeIndicators,
        blocks:       allBlocks,
        constraint:   instrConstraint ? `${instrConstraint.allowedTypes.join("/")} only${instrConstraint.reason ? " - " + instrConstraint.reason : ""}` : null,
        putReasons:   snap.putReasons  || [],
        callReasons:  snap.callReasons || [],
        signals:      snap.signals     || {},
      };
    });

    res.json({
      timestamp:   new Date().toISOString(),
      lastScan:    state.lastScan,
      lastCreditRR: state._lastCreditRR || {},
      gates,
      agentSignal: agentMacro.signal     || "unknown",
      agentConf:   agentMacro.confidence || "unknown",
      agentBias:   agentMacro.entryBias  || "unknown",
      agentReasoning: agentMacro.reasoning || "",
      results,
      gateAudit:   (state._gateAudit || []).slice(-50).reverse(),
    });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/logs", (req, res) => {
  const limit  = Math.min(parseInt(req.query.limit || 200), 30000);
  const filter = req.query.filter || null;
  const since  = req.query.since  || null;
  const search = req.query.search || null;
  const types  = filter ? filter.split(",").map(t => t.trim().toLowerCase()) : null;
  const useFullDay = !!(types || since || search);
  let logs = useFullDay
    ? (state._dailyLogBuffer || state.tradeLog || []).slice().reverse()
    : (state.tradeLog || []);
  if (since) {
    const sinceMs = new Date(since).getTime();
    logs = logs.filter(e => new Date(e.time).getTime() > sinceMs);
  }
  if (types)  logs = logs.filter(e => types.includes(e.type));
  if (search) {
    const q = search.toLowerCase();
    logs = logs.filter(e => (e.message || e.msg || "").toLowerCase().includes(q));
  }
  res.json({
    logs:      logs.slice(0, limit),
    total:     useFullDay ? (state._dailyLogBuffer || []).length : (state.tradeLog || []).length,
    source:    useFullDay ? "daily" : "recent",
    generated: new Date().toISOString(),
    cash:      state.cash,
    positions: (state.positions || []).length,
    vix:       state.vix,
  });
});

app.get("/api/analytics/history", async (req, res) => {
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Redis not configured" });
  try {
    const { date } = req.query;
    if (date) {
      const key  = `argo:analytics:${date}`;
      const resp = await redisFetch(`${REDIS_URL}/get/${key}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data = await resp.json();
      if (!data.result) return res.status(404).json({ error: `No analytics snapshot for ${date}` });
      return res.json(parseRedisBlob(data.result));
    } else {
      const resp  = await redisFetch(`${REDIS_URL}/keys/argo:analytics:*`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data  = await resp.json();
      const dates = (data.result || []).map(k => k.replace('argo:analytics:', '')).sort().reverse();
      return res.json({ available: dates, count: dates.length });
    }
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/logs/history", async (req, res) => {
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Redis not configured" });
  try {
    const date = req.query.date;
    if (date) {
      const logKey = `argo:logs:${date}`;
      const resp   = await redisFetch(`${REDIS_URL}/get/${logKey}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data = await resp.json();
      let entries, summary, source;
      const parsed       = parseRedisBlob(data.result);
      const redisEntries = parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
      const todayStr     = getETDateStr();
      if (redisEntries.length) {
        entries = redisEntries;
        summary = parsed.summary;
        source  = "redis";
      } else if (date === todayStr && state._dailyLogBuffer && state._dailyLogBuffer.length) {
        // Redis key absent OR present-but-empty → serve today's live buffer so an
        // empty/clobbered key doesn't mask in-memory data before a save runs.
        entries = state._dailyLogBuffer;
        summary = {
          totalEntries: entries.length,
          trades:  entries.filter(e => e.type === "trade").length,
          errors:  entries.filter(e => e.type === "error").length,
          warns:   entries.filter(e => e.type === "warn").length,
          cashEOD: state.cash,
          positionsEOD: state.positions.length,
          note: "live buffer — Redis copy empty or not yet saved"
        };
        source = "live_buffer";
      } else {
        return res.status(404).json({ error: `No log found for ${date}` });
      }
      const filter = req.query.filter;
      const limit  = Math.min(parseInt(req.query.limit || 5000), 30000);
      const types  = filter ? filter.split(",").map(t => t.trim().toLowerCase()) : null;
      if (types) entries = entries.filter(e => types.includes(e.type));
      res.json({ date, entries: entries.slice(0, limit), summary, source });
    } else {
      const resp = await redisFetch(`${REDIS_URL}/keys/argo:logs:*`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data  = await resp.json();
      const dates = (data.result || []).map(k => k.replace("argo:logs:", "")).sort().reverse();
      res.json({ available: dates, count: dates.length });
    }
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/logs/save-now", async (req, res) => {
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Redis not configured" });
  try {
    const before = (state._dailyLogBuffer || []).length;
    await saveDailyLogToRedis(false);
    const dateStr = getETDateStr();
    logEvent("scan", `[MANUAL SAVE] Daily log force-saved to Redis: argo:logs:${dateStr} | ${before} entries (buffer retained)`);
    res.json({ ok: true, date: dateStr, entries: before, note: "Buffer saved to Redis. Buffer retained in memory — logs continue accumulating." });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Compact score telemetry — CSV download for a day, or ?date=dates for the list.
// Falls back to the live in-memory buffer for today before the first checkpoint save.
app.get("/api/telemetry", async (req, res) => {
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Redis not configured" });
  try {
    const date = req.query.date;
    if (!date || date === "dates") {
      const resp = await redisFetch(`${REDIS_URL}/keys/argo:telemetry:*`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data  = await resp.json();
      const dates = (data.result || []).map(k => k.replace("argo:telemetry:", "")).sort().reverse();
      return res.json({ available: dates, count: dates.length });
    }
    let header = "time,tkr,px,iRSI,dRSI,call,put,isMR,curl,vwap%,blocker,drivers";
    let rows = [], source = "redis";
    const resp = await redisFetch(`${REDIS_URL}/get/argo:telemetry:${date}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
    const data = await resp.json();
    if (!data.result) {
      const todayStr = getETDateStr();
      if (date === todayStr && state._telemetryBuffer && state._telemetryBuffer.length) {
        rows = state._telemetryBuffer; source = "live_buffer";
      } else {
        return res.status(404).json({ error: `No telemetry for ${date}` });
      }
    } else {
      const parsed = parseRedisBlob(data.result);
      header = (parsed && parsed.header) || header;
      rows   = (parsed && parsed.rows) || [];
    }
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="argo-telemetry-${date}.csv"`);
    res.setHeader("X-Telemetry-Source", source);
    res.send(header + "\n" + rows.join("\n"));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Outcome-joined table (the (X,y) trade table) — mirrors /api/telemetry. `?date=dates` lists
// available days; `?date=YYYY-MM-DD` downloads that day's CSV (falls back to the live buffer for today).
app.get("/api/outcomes", async (req, res) => {
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Redis not configured" });
  try {
    const { OUTCOME_HEADER } = require('./outcomes');
    const date = req.query.date;
    if (!date || date === "dates") {
      const resp = await redisFetch(`${REDIS_URL}/keys/argo:outcomes:*`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
      const data  = await resp.json();
      const dates = (data.result || []).map(k => k.replace("argo:outcomes:", "")).sort().reverse();
      return res.json({ available: dates, count: dates.length });
    }
    let header = OUTCOME_HEADER;
    let rows = [], source = "redis";
    const resp = await redisFetch(`${REDIS_URL}/get/argo:outcomes:${date}`, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
    const data = await resp.json();
    if (!data.result) {
      const todayStr = getETDateStr();
      if (date === todayStr && state._outcomeBuffer && state._outcomeBuffer.length) {
        rows = state._outcomeBuffer.filter(r => r.startsWith(date + ","));  source = "live_buffer";  // item-1: never serve a prior day out of a stale buffer
      } else {
        return res.status(404).json({ error: `No outcomes for ${date}` });
      }
    } else {
      const parsed = parseRedisBlob(data.result);
      header = (parsed && parsed.header) || header;
      rows   = (parsed && parsed.rows) || [];
    }
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="argo-outcomes-${date}.csv"`);
    res.setHeader("X-Outcomes-Source", source);
    res.send(header + "\n" + rows.join("\n"));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// 8/27: TRADE HISTORY — pulls EVERY fill this account has made from Alpaca (ground truth) and
// reconstructs round-trip trades with REAL realized P&L, independent of the (partially corrupt)
// journal. Secret-gated (reads account activity); GET so the dashboard button downloads it directly.
// 8/28: TREND PROBE — live snapshot of the trend-swing evaluator's state, so "is it running?" is
// answerable in one click instead of waiting for EOD. Reports TREND_ENABLED, whether _dailyMA was
// computed today (proves the evaluator ran), a live ensureDailyTrend call (proves the data path),
// and the current trend structure per ticker.
// 8/28: download the full in-memory session log as a .txt (same buffer the EOD email attaches),
// so the day's log is one click away instead of waiting for the EOD email.
app.get("/api/logs/download", requireSecret, (req, res) => {
  try {
    const { state } = require('./state');
    const buf = state._dailyLogBuffer || [];
    // 9/30 (Harrison): full unambiguous ET timestamp YYYY-MM-DD HH:MM:SS (24h) — was time-only 12h, which
    // produced ambiguous/mangled stamps. Guards a bad time value by echoing it raw instead of mangling.
    const fmtTime = iso => {
      try {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        const p = d.toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit' });
        // toLocaleString gives "MM/DD/YYYY, HH:MM:SS" — normalize to "YYYY-MM-DD HH:MM:SS"
        const m = p.match(/(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}):(\d{2}):(\d{2})/);
        return m ? `${m[3]}-${m[1]}-${m[2]} ${m[4]}:${m[5]}:${m[6]}` : p;
      } catch (_) { return String(iso); }
    };
    const stamp = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
    const header = `APEX — Server Log — ${stamp}\n${buf.length} entries\n` + "-".repeat(60) + "\n\n";
    const lines = buf.map(e => `[${fmtTime(e.time)}] ${String(e.type || "").toUpperCase().padEnd(7)} ${e.message || ""}`);
    res.setHeader("Content-Type", "text/plain");
    res.setHeader("Content-Disposition", `attachment; filename="argo-server-log-${new Date().toISOString().slice(0,10)}.txt"`);
    res.setHeader("X-Log-Entries", buf.length);
    res.send(header + lines.join("\n"));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 10/6 (Harrison): JOURNAL P&L REPAIR. Before the cost-sync fix, a position whose contract count was synced up from
// Alpaca kept one contract's cost, so its journal row showed exit x qty - (1 contract's cost) as P&L (10/6 SPY 781C:
// +$710 shown, ~+$95 real). This finds CLOSED rows where contracts at close > contracts at entry AND the journal's
// pnl_alpaca disagrees with APEX's premium-based pnl_apex, and resets them. DRY RUN unless ?apply=1. ?days=N (max 60).
app.post("/api/journal/repair-pnl", requireSecret, async (req, res) => {
  try {
    const days = Math.min(60, Math.max(1, parseInt(req.query.days || "30") || 30));
    const apply = String(req.query.apply || "") === "1";
    const fixes = [];
    for (let k = 0; k < days; k++) {
      const d = new Date(Date.now() - k * 86400000).toISOString().slice(0, 10);
      const entries = await loadJournalDay(d);
      if (!Array.isArray(entries) || !entries.length) continue;
      let changed = false;
      for (const e of entries) {
        if (e.status !== "CLOSED" || e._pnlRepaired) continue;
        const q = +e.contractsAtClose || 0, eq = +e.entryContracts || 1, ex = +e.exitPrice, apex = e.pnl_apex, alp = e.pnl_alpaca;
        if (!(q > eq) || apex == null || alp == null || !(ex > 0)) continue;
        if (Math.abs(alp - apex) <= Math.max(25, 0.2 * Math.abs(apex))) continue;
        const newCost = parseFloat((ex * 100 * q - apex).toFixed(2));
        fixes.push({ date: d, ticker: e.ticker, symbol: e.contractSymbol, entryContracts: eq, contractsAtClose: q,
                     pnlShown: alp, pnlCorrected: apex, entryCostWas: e.entryCost ?? null, entryCostNow: newCost });
        if (apply) {
          e._pnlRepaired = { at: new Date().toISOString(), pnl_alpaca_was: alp, entryContracts_was: eq, entryCost_was: e.entryCost ?? null, pnl_pct_was: e.pnl_pct ?? null };
          e.pnl_alpaca = apex; e.entryContracts = q; e.entryCost = newCost;
          e.entryPrice = parseFloat((newCost / 100 / q).toFixed(4));
          e.pnl_pct = newCost > 0 ? parseFloat((apex / newCost * 100).toFixed(1)) : e.pnl_pct;
          changed = true;
        }
      }
      if (changed) await saveJournalDay(d, entries);
    }
    if (apply && fixes.length) logEvent("warn", `[JOURNAL-REPAIR] corrected ${fixes.length} row(s): ${fixes.map(f => `${f.date} ${f.ticker} ${f.pnlShown}->${f.pnlCorrected}`).join(", ")}`);
    res.json({ apply, days, fixes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 10/6 (Harrison): TREND-SWING ENTRY STUDY — historical test of the entry logic on daily SPY/QQQ bars
// (trendBacktest.js). Read-only: fetches history, runs the study, returns a text report (or ?format=json).
// Optional ?start=YYYY-MM-DD (default 2015-01-01). Uses completed bars only (through yesterday).
app.get("/api/trend-backtest", requireSecret, async (req, res) => {
  try {
    const { alpacaGet, ALPACA_CONN_DROP } = require("./broker");
    const { ALPACA_DATA } = require("./constants");
    const TB = require("./trendBacktest");
    const start = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.start || "")) ? req.query.start : "2015-01-01";
    const end = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const fetchDaily = async (tk, adjustment = "all") => {
      for (const feed of ["sip", "iex"]) {
        const out = []; let token = null, pages = 0;
        do {
          const url = `/stocks/${tk}/bars?timeframe=1Day&start=${start}&end=${end}&adjustment=${adjustment}&feed=${feed}&limit=10000` + (token ? `&page_token=${encodeURIComponent(token)}` : "");
          const d = await alpacaGet(url, ALPACA_DATA);
          if (!d || d === ALPACA_CONN_DROP || !Array.isArray(d.bars)) break;
          out.push(...d.bars); token = d.next_page_token || null; pages++;
        } while (token && pages < 10);
        if (out.length > 250) return out;
      }
      return [];
    };
    const data = {};
    for (const tk of ["SPY", "QQQ"]) {
      data[tk] = await fetchDaily(tk);
      if (data[tk].length < 250) return res.status(502).type("text/plain").send(`Not enough daily history for ${tk} (${data[tk].length} bars) — Alpaca fetch failed or start date too recent.`);
    }
    // 10/12 (Harrison): OPTION PRICING inputs — raw (unadjusted) prices for real strikes, Cboe implied-vol history
    // (VIX, VIX3M, VXN), 3-month T-bill. Any that fail -> the model falls back and the report says which.
    const TO = require("./trendOptions");
    const { ALPACA_OPT_SNAP } = require("./constants");
    const { alpacaHeaders, withTimeout } = require("./broker");
    const nf = require("node-fetch");
    const getText = async (url) => { try { const r = await withTimeout(nf(url), 20000); return (r && r.ok) ? await r.text() : null; } catch (_) { return null; } };
    const raw = {};
    for (const tk of ["SPY", "QQQ"]) { const rb = await fetchDaily(tk, "raw"); if (rb.length >= 250) raw[tk] = rb; }
    const CB = "https://cdn.cboe.com/api/global/us_indices/daily_prices/";
    const [vixT, vix3mT, vxnT, dtbT] = await Promise.all([getText(CB + "VIX_History.csv"), getText(CB + "VIX3M_History.csv"),
      getText(CB + "VXN_History.csv"), getText("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTB3")]);
    const series = { VIX: TO.parseSeriesCsv(vixT), VIX3M: TO.parseSeriesCsv(vix3mT), VXN: TO.parseSeriesCsv(vxnT), DTB3: TO.parseSeriesCsv(dtbT) };
    const opts = { raw: (raw.SPY && raw.QQQ) ? raw : null, series };

    // Real option bars for validation (Alpaca keeps them from early 2024). Uses its OWN fetch, not alpacaGet, so a
    // failed batch here can never count toward the live Alpaca circuit breaker that pauses entries. 2-minute budget.
    let optionBars = null, optionFetch = null;
    if (req.query.validate !== "0") {
      const need = TB.optionPlan(data, {}, opts);
      const syms = Object.keys(need).sort((a, b) => (need[a][0] < need[b][0] ? -1 : need[a][0] > need[b][0] ? 1 : 0));
      const bars = {}, t0 = Date.now(), queue = [];
      for (let k = 0; k < syms.length; k += 50) queue.push(syms.slice(k, k + 50));
      let calls = 0, errors = 0, rejected = 0, lastErr = null, note = null;
      const nextDay = (d) => new Date(Date.parse(d + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
      while (queue.length) {
        if (Date.now() - t0 > 120000) { note = `stopped early (2-minute budget), ${queue.reduce((n, b) => n + b.length, 0)} contracts not fetched`; break; }
        const batch = queue.shift();
        const from = batch.reduce((m, sy) => (need[sy][0] < m ? need[sy][0] : m), "9999-12-31");
        const to = nextDay(batch.reduce((m, sy) => (need[sy][need[sy].length - 1] > m ? need[sy][need[sy].length - 1] : m), "0000-01-01"));
        let token = null, pages = 0, retried = false;
        for (;;) {
          const url = `${ALPACA_OPT_SNAP}/options/bars?symbols=${batch.join(",")}&timeframe=1Day&start=${from}&end=${to}&limit=10000` + (token ? `&page_token=${encodeURIComponent(token)}` : "");
          let d = null, status = null;
          try { const r = await withTimeout(nf(url, { headers: alpacaHeaders() }), 20000); calls++; status = r.status; d = r.ok ? await r.json() : null; }
          catch (e) { errors++; lastErr = e.message; }
          if (status === 429 && !retried) { retried = true; await new Promise(r => setTimeout(r, 1500)); continue; }
          if (status && status !== 200) {
            if (status === 400 || status === 422) {   // a contract Alpaca rejects: split the batch down, skip just that one
              rejected++;
              if (batch.length > 1) queue.unshift(batch.slice(0, batch.length >> 1), batch.slice(batch.length >> 1));
              break;
            }
            errors++; lastErr = `HTTP ${status}`;
            if (status === 401 || status === 403) { note = `option data not authorized (HTTP ${status})`; queue.length = 0; }
            break;
          }
          if (!d || !d.bars) break;
          for (const [sy, arr] of Object.entries(d.bars)) { const m = bars[sy] = bars[sy] || {}; for (const b of (arr || [])) m[String(b.t).slice(0, 10)] = b; }
          token = d.next_page_token || null; pages++;
          if (!token || pages >= 20) break;
        }
        if (errors >= 25) { note = `stopped after ${errors} errors (last: ${lastErr})`; break; }
      }
      optionBars = bars;
      optionFetch = { symbolsRequested: syms.length, symbolsWithBars: Object.keys(bars).length, calls, errors, rejected, lastErr,
        note: note || (errors ? `${errors} request error(s), last: ${lastErr}` : null), seconds: Math.round((Date.now() - t0) / 1000) };
    }
    const study = TB.runStudy(data, {}, { ...opts, optionBars, optionFetch });
    const _n = (o) => Object.keys(o || {}).length;
    logEvent("scan", `[TREND-BACKTEST] ran on SPY ${data.SPY.length} / QQQ ${data.QQQ.length} daily bars since ${start} | option model: raw ${opts.raw ? "yes" : "NO"}, VIX ${_n(series.VIX)} / VIX3M ${_n(series.VIX3M)} / VXN ${_n(series.VXN)} / T-bill ${_n(series.DTB3)} rows` +
      (optionFetch ? ` | validation: ${optionFetch.symbolsWithBars}/${optionFetch.symbolsRequested} contracts with real bars in ${optionFetch.seconds}s${optionFetch.note ? " (" + optionFetch.note + ")" : ""}` : ""));
    if (req.query.format === "json") return res.json({ start, end, ...study });
    res.type("text/plain").send(study.report);
  } catch (e) { res.status(500).type("text/plain").send("trend-backtest error: " + e.message); }
});

// 10/15 (Harrison): FLOW HARNESS — pre-registered tests of the published intraday edges APEX doesn't use (flowBacktest.js).
// SPY/QQQ 5-minute bars from Alpaca (raw), Cboe VIX/VXN for option pricing and the volatility split. Read-only.
// Uses its OWN fetch (not alpacaGet) so a slow or failed page can never trip the live circuit breaker. Refuses to run
// during market hours unless ?force=1, so it never competes with the live scanner for the API.
app.get("/api/flow-backtest", requireSecret, async (req, res) => {
  try {
    const et = getETTime(), h = et.getHours() + et.getMinutes() / 60, wd = et.getDay() >= 1 && et.getDay() <= 5;
    // v1.3 (10/19): ?tests=T8 runs only the premium-selling benchmark test (1 Alpaca call + 4 Cboe files) — allowed any time
    const onlyT8 = String(req.query.tests || "").toUpperCase() === "T8";
    const onlyB2 = String(req.query.tests || "").toUpperCase() === "B2";
    const onlyB3 = String(req.query.tests || "").toUpperCase() === "B3";
    const onlyT17 = String(req.query.tests || "").toUpperCase() === "T17", onlyT18 = String(req.query.tests || "").toUpperCase() === "T18", onlyT19 = String(req.query.tests || "").toUpperCase() === "T19", onlyT22 = String(req.query.tests || "").toUpperCase() === "T22", onlyT20 = String(req.query.tests || "").toUpperCase() === "T20", onlyT21 = String(req.query.tests || "").toUpperCase() === "T21";
    const bigTest = onlyT17 ? "T17" : onlyT18 ? "T18" : onlyT19 ? "T19" : onlyT20 ? "T20" : onlyT21 ? "T21" : onlyT22 ? "T22" : null;
    // v1.7: T17 runs as a background job (eight tickers of 5-minute history, one after another: 10-20 minutes, longer than a
    // web request should stay open). &start=1 starts it (outside market hours only); every other call reports where it is.
    const marketHours = wd && h >= 9.25 && h < 16.25 && req.query.force !== "1";
    if (!onlyT8 && !onlyB2 && !onlyB3 && !bigTest && wd && h >= 9.25 && h < 16.25 && req.query.force !== "1")
      return res.status(409).type("text/plain").send("The flow harness runs outside market hours (it pulls ~10 years of 5-minute bars). Run it after 4:15 PM ET, or add &force=1.");
    const FB = require("./flowBacktest"), TO = require("./trendOptions"), DAYCTX_FB = require("./dayContext");
    const { ALPACA_DATA } = require("./constants");
    const { alpacaHeaders, withTimeout } = require("./broker");
    const nf = require("node-fetch");
    // v1.4 (11/25): ?tests=B2 runs only the three daily-data tests (T9 overnight hold, T10 five-ETF trend, T11 put credit
    // spread) — 7 small Alpaca daily-bar downloads + 2 Cboe files, so it is allowed at any time. Own fetch, as above.
    // dividend- and split-adjusted daily bars, 2016 on -> [{ date, o, c }]; a failed fetch leaves a note in `src`
    const dailyAdjOf = (endIso, src) => async (tk) => {
      const out = []; let tok = null, pg = 0;
      try {
        do {
          const u = `${ALPACA_DATA}/stocks/${tk}/bars?timeframe=1Day&start=2016-01-01T00:00:00Z&end=${endIso}&adjustment=all&feed=sip&limit=10000` + (tok ? `&page_token=${encodeURIComponent(tok)}` : "");
          const r = await withTimeout(nf(u, { headers: alpacaHeaders() }), 30000);
          if (!r || !r.ok) { src[tk + " note"] = `fetch stopped (HTTP ${r ? r.status : "timeout"})`; break; }
          const d = await r.json();
          for (const b of d.bars || []) out.push({ date: FB.etParts(b.t).day, o: +b.o, c: +b.c });
          tok = d.next_page_token || null; pg++;
        } while (tok && pg < 5);
      } catch (e) { src[tk + " note"] = "fetch failed: " + e.message; }
      return out;
    };
    // v1.7 / v1.8: T17 and T18 are too long for one web request, so each runs as a background job: &start=1 starts it
    // (outside market hours only), every other call reports where it is. A finished result is also kept in Redis for 30
    // days, so a restart or a deploy no longer loses it (12/1: T17's first result lived in memory only).
    if (bigTest) {
      const { REDIS_URL: RU, REDIS_TOKEN: RT } = require("./constants");
      const keyJ = `apex:harness:${bigTest}`, hdrJ = { Authorization: `Bearer ${RT}`, "Content-Type": "application/json" };
      const saveJ = async (v) => { if (!RU || !RT) return false; try { const r = await withTimeout(nf(`${RU}/pipeline`, { method: "POST", headers: hdrJ, body: JSON.stringify([["set", keyJ, JSON.stringify(v), "EX", "2592000"]]) }), 10000); return !!(r && r.ok); } catch (_) { return false; } };
      const loadJ = async () => { if (!RU || !RT) return null; try { const r = await withTimeout(nf(`${RU}/get/${keyJ}`, { headers: hdrJ }), 10000); const j = r && r.ok ? await r.json() : null; return j && j.result ? JSON.parse(j.result) : null; } catch (_) { return null; } };
      const jobs = global.__apexJobs || (global.__apexJobs = {});
      // 12/27 (Harrison: "I need a way to clear runs"): &clear=1 forgets this test's run. The stored copy is deleted, a run in
      // progress is told it is no longer current (it stops at its next step and saves nothing), and the next RUN starts from
      // nothing. T20's first run stopped short of its history; the fix went out, and twice the button gave him the old run back.
      if (req.query.clear === "1") {
        const old = jobs[bigTest], wasRunning = !!(old && old.state === "running"), hadResult = !!(old && old.state === "done");
        if (old) old.startedAt = 0;                                                  // alive() is false from here on for a run in progress
        jobs[bigTest] = { state: "idle", looked: true };
        let stored = null;
        if (RU && RT) { try { const r = await withTimeout(nf(`${RU}/pipeline`, { method: "POST", headers: hdrJ, body: JSON.stringify([["del", keyJ]]) }), 10000); stored = !!(r && r.ok); } catch (_) { stored = false; } }
        (jobs.__cleared || (jobs.__cleared = {}))[bigTest] = Date.now();             // the open summary route drops its own copy too
        logEvent("scan", `[FLOW-HARNESS] ${bigTest}: run cleared${wasRunning ? " (a run in progress was stopped)" : hadResult ? "" : " (there was none in this process)"}${stored === false ? " — the stored copy could NOT be deleted" : ""}`);
        return res.json({ test: bigTest, state: "idle", cleared: true, wasRunning, hadResult, storedCopyDeleted: stored, startedAt: null, finishedAt: null, progress: [], error: null, result: null, report: null });
      }
      const J = jobs[bigTest] || (jobs[bigTest] = { state: "idle" });
      // 12/27: an INCOMPLETE run is not kept across a restart. A page loaded before a fix shows whatever the server calls done,
      // so a stored incomplete run kept coming back; left unrestored, the same button starts a new run.
      // 12/27 (later): nor is a T20 or T21 result computed under an older rule for which days count (the two complete runs of
      // 12/27 left out none of the half days). Its stored copy stays where it is, for the agent and the open summary routes,
      // until a new run replaces it; here it is not "done", so one press of RUN starts the new run.
      const _revOf = { T19: "./flowChase", T20: "./flowDayType", T21: "./flowDaySize", T22: "./flowFade" }[bigTest], _rev = _revOf ? require(_revOf).CFG.REV : null;
      const _oldRule = (r) => _rev != null && !!r && r.grade !== "INCOMPLETE" && r.rev !== _rev;
      if (J.state === "idle" && !J.looked) { J.looked = true; const sv = await loadJ(); if (sv && sv.report && J.state === "idle" && !(sv.result && sv.result.grade === "INCOMPLETE") && !_oldRule(sv.result)) Object.assign(J, sv, { state: "done", restored: true }); else if (sv && _oldRule(sv.result)) J.oldRule = true; }
      // 12/27: "stuck" is 45 minutes without a page arriving, not 45 minutes since the start: T19 now reads eighteen whole
      // histories and can run longer than that while working.
      const stuck = J.state === "running" && Date.now() - (J.beatAt || J.startedAt || 0) > 45 * 60000;
      if (req.query.start === "1" && (J.state !== "running" || stuck)) {
        if (marketHours) return res.status(409).type("text/plain").send(`${bigTest} pulls years of price history for many tickers. Start it after 4:15 PM ET, or add &force=1.`);
        const endDayT = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || "")) ? req.query.end : null;
        const endT = endDayT ? endDayT + "T21:00:00Z" : new Date(Date.now() - 20 * 60000).toISOString();
        const asOfT = endDayT || DAYCTX_FB.etDateStr(Date.now()), run = Date.now();
        Object.assign(J, { state: "running", startedAt: run, beatAt: run, finishedAt: null, asOf: asOfT, progress: [], sources: {}, result: null, report: null, error: null, restored: false, saved: false, oldRule: false, keptStored: false });
        const alive = () => J.startedAt === run;                                   // false once a newer run has taken over
        const benchmark = async () => {
          const srcD = {}, [spyD, bilD] = await Promise.all(["SPY", "BIL"].map(dailyAdjOf(endT, srcD)));
          const dly = { SPY: {}, BIL: {} }; for (const b of spyD) if (b.c > 0) dly.SPY[b.date] = b.c; for (const b of bilD) if (b.c > 0) dly.BIL[b.date] = b.c;
          Object.assign(J.sources, srcD, { "Alpaca daily (benchmark)": `SPY ${spyD.length}, BIL ${bilD.length}` });
          return dly;
        };
        // T17: one ticker's regular-hours 5-minute bars, split-adjusted (several of the eight have split), with its own time budget
        const fetch5 = async (tk) => {
          const out = []; let token = null, pages = 0, tries = 0; const tk0 = Date.now();
          for (;;) {
            if (Date.now() - tk0 > 360000) { J.sources[tk + " note"] = "stopped at the 6-minute budget"; break; }
            const url = `${ALPACA_DATA}/stocks/${tk}/bars?timeframe=5Min&start=2016-01-01T00:00:00Z&end=${endT}&adjustment=split&feed=sip&limit=10000` + (token ? `&page_token=${encodeURIComponent(token)}` : "");
            let r = null; try { r = await withTimeout(nf(url, { headers: alpacaHeaders() }), 30000); } catch (_) { r = null; }
            if (r && r.status === 429 && tries < 6) { tries++; await new Promise(z => setTimeout(z, 3000 * tries)); continue; }
            if (!r || !r.ok) { J.sources[tk + " note"] = `fetch stopped (HTTP ${r ? r.status : "timeout"}) after ${pages} pages`; break; }
            const d = await r.json(); tries = 0;
            if (Array.isArray(d.bars)) for (const b of d.bars) { const q = FB.etParts(b.t); if (q.m >= 570 && q.m < 960) out.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); }
            token = d.next_page_token || null; pages++;
            if (!token || pages > 400) break;
          }
          J.sources[tk] = `${out.length} five-minute bars (${pages} pages)`;
          return out;
        };
        const runT17 = async () => {
          const by = {};
          for (const tk of FB.T17_TICKERS) {
            if (!alive()) return null;
            J.progress.push(`${tk}: downloading`);
            const bars5 = await fetch5(tk);
            by[tk] = bars5.length >= 20000 ? FB.t17Rows(bars5) : null;          // the bars are dropped here, before the next ticker
            J.progress[J.progress.length - 1] = by[tk] ? `${tk}: ${bars5.length} bars, ${by[tk].days} days to ${by[tk].to}` : `${tk}: not enough history (${bars5.length} bars)`;
          }
          const dly = await benchmark(); if (!alive()) return null;
          const result = FB.t17(by, dly, { asOf: asOfT });
          return { result, report: FB.t17Report(result, J.sources), line: `${result.grade}${result.score ? ` (alpha t ${result.score.full.t == null ? "n/a" : result.score.full.t.toFixed(2)})` : ""}` };
        };
        // T18: adjusted daily bars for every ticker that was in the S&P 500 since 2016 (about 750), one request each. A ticker
        // that has left the index is asked for as of a day it was a member, so a reused or renamed symbol resolves to the
        // right company; if that returns nothing it is asked for again without the date.
        const runT18 = async () => {
          const FT = require("./flowTrend"), mem = FT.MEMBERS.tickers, syms = Object.keys(mem);
          const dly = await benchmark(); if (!alive()) return null;
          const B = FT.builder(FT.sessionsOf(dly)); let done = 0, got = 0, viaAsOf = 0, retried = 0, failed = 0, nBars = 0;
          J.progress.push(`prices: 0 of ${syms.length} tickers`);
          const one = async (sym, asof) => {
            const out = []; let token = null, pages = 0, tries = 0;
            for (;;) {
              const url = `${ALPACA_DATA}/stocks/${encodeURIComponent(sym)}/bars?timeframe=1Day&start=2016-01-01T00:00:00Z&end=${endT}&adjustment=all&feed=sip&limit=10000` + (asof ? `&asof=${asof}` : "") + (token ? `&page_token=${encodeURIComponent(token)}` : "");
              let r = null; try { r = await withTimeout(nf(url, { headers: alpacaHeaders() }), 30000); } catch (_) { r = null; }
              if (r && r.status === 429 && tries < 8) { tries++; await new Promise(z => setTimeout(z, 2500 * tries)); continue; }
              if (!r || !r.ok) return { out, ok: false };
              const d = await r.json(); tries = 0;
              for (const b of d.bars || []) out.push({ date: FB.etParts(b.t).day, o: +b.o, h: +b.h, l: +b.l, c: +b.c, v: +b.v });
              token = d.next_page_token || null; pages++;
              if (!token || pages > 5) return { out, ok: true };
            }
          };
          const queue = syms.slice(), pause = req.query.pace != null ? Math.max(0, +req.query.pace || 0) : 500;
          const worker = async () => {
            for (;;) {
              const sym = queue.shift(); if (!sym || !alive()) return;
              const iv = mem[sym], last = iv[iv.length - 1], asof = last[1] ? last[0] : null;       // left the index: ask as of a day it was in
              let r = await one(sym, asof);
              if (asof && r.out.length) viaAsOf++;
              if (asof && !r.out.length) { retried++; r = await one(sym, null); }
              if (!r.ok && !r.out.length) failed++;
              if (r.out.length) { got++; nBars += r.out.length; }
              B.add(sym, r.out);                                                 // aligned, reduced to the signal inputs, and the raw bars released
              done++; J.progress[J.progress.length - 1] = `prices: ${done} of ${syms.length} tickers`;
              if (pause) await new Promise(z => setTimeout(z, pause));
            }
          };
          await Promise.all([worker(), worker()]); if (!alive()) return null;
          J.sources["Alpaca daily (adjusted for splits and dividends)"] = `${got} of ${syms.length} tickers, ${nBars} bars; ${viaAsOf} read as of a past date, ${retried} asked again without it, ${failed} failed`;
          J.sources["S&P 500 membership"] = `${FT.MEMBERS.source}; lists to ${FT.MEMBERS.through}`;
          J.progress.push("computing");
          const result = FT.t18(null, dly, { asOf: asOfT, built: B.finish() });
          J.progress[J.progress.length - 1] = "computed";
          return { result, report: FT.t18Report(result, J.sources), line: `${result.grade}${result.score ? ` (alpha t ${result.score.full.t == null ? "n/a" : result.score.full.t.toFixed(2)})` : result.note ? ` — ${result.note}` : ""}` };
        };
        // T19 (12/16): 15-minute bars, split-adjusted, for the agent sleeve's twelve stocks and six funds, one symbol after another;
        // each symbol's bars are reduced to one row a day and dropped before the next download.
        // 12/27: T20's first run stopped in 2023 (SPY: 1,928 days to 2023-08-30; QQQ to 2024-03-01) and said nothing about why. A page
        // holds about 13 sessions of a heavily traded fund (the feed's pre-market, after-hours and overnight bars are paged too and
        // thrown away here), so 150 pages is about 7.7 years, and the cap ended the loop without a note. The freshness check graded
        // the run INCOMPLETE, as it should; the cap now says so itself, and T20 (two symbols) may page through the whole history.
        // 12/27 (later): T19 kept the 150-page cap, and the same arithmetic cut ITS busiest symbols in 2023. Every test now reads
        // to the end of the history (900 pages, 12 minutes a symbol), T19 three symbols at a time. All downloads share one pace
        // of a request every 0.4 s (150 a minute; the data API allows 200, and the live bot needs some), and each page is a
        // heartbeat for the "stuck" check above.
        const CAP15 = FB.DL.CAP, BUDGET15_MIN = FB.DL.BUDGET_MIN; let _sentAt = 0;
        // measured from the last request actually sent, and checked again on waking: reducing a symbol's bars holds the process
        // for a moment, and waiters whose turn passed meanwhile must not all go at once
        const pace = async () => { for (;;) { const now = Date.now(), wait = _sentAt + FB.DL.PACE_MS - now; if (wait <= 0) { _sentAt = now; return; } await new Promise(z => setTimeout(z, wait)); } };
        const fetch15 = async (tk, full) => {   // 12/23: `full` keeps each bar's high, low, volume and VWAP as well (T20)
          const out = []; let token = null, pages = 0, tries = 0; const tk0 = Date.now(), CAP = CAP15, BUDGET_MIN = BUDGET15_MIN;
          for (;;) {
            if (!alive()) break;
            await pace();
            if (Date.now() - tk0 > BUDGET_MIN * 60000) { J.sources[tk + " note"] = `stopped at the ${BUDGET_MIN}-minute budget after ${pages} pages (last bar ${out.length ? String(out[out.length - 1].t).slice(0, 10) : "none"})`; break; }
            const url = `${ALPACA_DATA}/stocks/${tk}/bars?timeframe=15Min&start=2016-01-01T00:00:00Z&end=${endT}&adjustment=split&feed=sip&limit=10000` + (token ? `&page_token=${encodeURIComponent(token)}` : "");
            let r = null; try { r = await withTimeout(nf(url, { headers: alpacaHeaders() }), 30000); } catch (_) { r = null; }
            if (r && r.status === 429 && tries < 6) { tries++; await new Promise(z => setTimeout(z, 3000 * tries)); continue; }
            if (!r || !r.ok) { J.sources[tk + " note"] = `fetch stopped (HTTP ${r ? r.status : "timeout"}) after ${pages} pages`; break; }
            const d = await r.json(); tries = 0;
            if (Array.isArray(d.bars)) for (const b of d.bars) { const q = FB.etParts(b.t); if (q.m >= 570 && q.m < 960) out.push(full ? { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw } : { t: b.t, o: b.o, c: b.c, v: b.v }); }   // 12/27: T19 keeps the volume too (its half-day rule)
            token = d.next_page_token || null; pages++; J.beatAt = Date.now();
            if (!token) break;
            if (pages >= CAP) { J.sources[tk + " note"] = `stopped at the ${CAP}-page cap with history still to come (last bar ${out.length ? String(out[out.length - 1].t).slice(0, 10) : "none"})`; break; }
          }
          return { out, pages };
        };
        // 12/28: T22 (fade a 2x move, on sixteen stocks T19 never saw) is the same job on another list with another row builder
        const runExt = async (list, rowsFn, finish) => {
          const by = {}, todo = list.slice(), line = {}; let nBars = 0;
          for (const tk of todo) { line[tk] = J.progress.length; J.progress.push(`${tk}: waiting`); }   // one line a symbol, in the test's own order
          const worker = async () => {
            try {
              for (;;) {
                const tk = todo.shift(); if (!tk || !alive()) return;
                J.progress[line[tk]] = `${tk}: downloading`;
                const got = await fetch15(tk); nBars += got.out.length;
                by[tk] = got.out.length >= 5000 ? rowsFn(got.out) : null;      // the bars are dropped here; at most three symbols' bars are held at once
                J.progress[line[tk]] = by[tk] ? `${tk}: ${got.out.length} bars, ${by[tk].days} days to ${by[tk].to}` : `${tk}: not enough history (${got.out.length} bars)`;
              }
            } catch (e) { todo.length = 0; throw e; }                           // one worker failing ends the job: the others take nothing more
          };
          await Promise.all([worker(), worker(), worker()]);
          if (!alive()) return null;
          J.sources["Alpaca 15-minute bars (split-adjusted)"] = `${list.length} symbols, ${nBars} bars`;
          const dly = await benchmark(); if (!alive()) return null;
          const { result, report } = finish(by, dly);
          return { result, report, line: `${result.grade}${result.score ? ` (alpha t ${result.score.full.t == null ? "n/a" : result.score.full.t.toFixed(2)}${result.reversal ? "; the reversal reading is met" : ""})` : result.note ? ` — ${result.note}` : ""}` };
        };
        const runT19 = () => { const FC = require("./flowChase"); return runExt(FC.ALL(), (b) => FC.rowsOf(b), (by, dly) => { const result = FC.t19(by, dly, { asOf: asOfT }); return { result, report: FC.t19Report(result, J.sources) }; }); };
        const runT22 = () => { const FF = require("./flowFade"); return runExt(FF.CFG.HOLDOUT, (b) => FF.rowsOf(b), (by, dly) => { const result = FF.t22(by, dly, { asOf: asOfT }); return { result, report: FF.t22Report(result, J.sources) }; }); };
        // T20 (12/23): can the kind of day be told in the morning? T21 (12/27): can its size? Both: 15-minute bars with high, low
        // and volume for SPY and QQQ, one row a day. Classification tests: no benchmark and no return series.
        const runMorning = async (FD, compute, report) => {
          const by = {}; let nBars = 0;
          for (const tk of FD.CFG.SYMS) {
            if (!alive()) return null;
            J.progress.push(`${tk}: downloading`);
            const got = await fetch15(tk, true); nBars += got.out.length;
            by[tk] = got.out.length >= 5000 ? FD.rowsOf(got.out) : null;       // the bars are dropped here, before the next symbol
            J.progress[J.progress.length - 1] = by[tk] ? `${tk}: ${got.out.length} bars, ${by[tk].days} days to ${by[tk].to}` : `${tk}: not enough history (${got.out.length} bars)`;
          }
          J.sources["Alpaca 15-minute bars (split-adjusted, with high, low, volume and VWAP)"] = `${FD.CFG.SYMS.length} symbols, ${nBars} bars`;
          if (!alive()) return null;
          const result = FD[compute](by, { asOf: asOfT });
          return { result, report: FD[report](result, J.sources), line: `${result.grade}${result.note ? ` — ${result.note}` : ` — ${FD.verdict(result)}`}` };
        };
        const runT20 = () => runMorning(require("./flowDayType"), "t20", "t20Report"), runT21 = () => runMorning(require("./flowDaySize"), "t21", "t21Report");
        (async () => {
          try {
            const o = await (bigTest === "T17" ? runT17() : bigTest === "T18" ? runT18() : bigTest === "T20" ? runT20() : bigTest === "T21" ? runT21() : bigTest === "T22" ? runT22() : runT19());
            if (!o || !alive()) return;
            Object.assign(J, { result: o.result, report: o.report, state: "done", finishedAt: Date.now() });
            logEvent("scan", `[FLOW-HARNESS] ${bigTest} ran in ${((J.finishedAt - run) / 1000).toFixed(0)}s — ${o.line}`);
            // 12/27 (later): an INCOMPLETE run does not replace a stored graded result. The agent reads its day-size table from
            // the stored copy, and a re-run cut short by the network would have taken the table away.
            let keepStored = false;
            if (o.result && o.result.grade === "INCOMPLETE") { const prev = await loadJ(); keepStored = !!(prev && prev.result && prev.result.grade && prev.result.grade !== "INCOMPLETE"); }
            if (keepStored) { J.saved = false; J.keptStored = true; logEvent("warn", `[FLOW-HARNESS] ${bigTest}: this run is INCOMPLETE, so the stored graded result is kept (not replaced)`); }
            else J.saved = await saveJ({ startedAt: J.startedAt, finishedAt: J.finishedAt, asOf: J.asOf, progress: J.progress, sources: J.sources, result: J.result, report: J.report });
          } catch (e) { if (alive()) { J.state = "error"; J.error = e.message; J.finishedAt = Date.now(); logEvent("warn", `[FLOW-HARNESS] ${bigTest} failed: ${e.message}`); } }
        })();
      }
      const view = { test: bigTest, state: J.state, startedAt: J.startedAt || null, finishedAt: J.finishedAt || null, asOf: J.asOf || null, progress: J.progress || [], tickers: FB.T17_TICKERS, error: J.error || null,
                     restored: !!J.restored, oldRule: !!J.oldRule, keptStored: !!J.keptStored, sources: J.sources || {}, result: J.state === "done" ? J.result : null, report: J.state === "done" ? J.report : null };
      if (req.query.format === "json") return res.json(view);
      return res.type("text/plain").send(J.state === "done" ? J.report
        : J.state === "running" ? `${bigTest} is running (${Math.round((Date.now() - J.startedAt) / 1000)} s).\n${(J.progress || []).join("\n")}`
        : J.state === "error" ? `${bigTest} failed: ${J.error}` : `${bigTest} has not been run${J.oldRule ? " under the rules now in force (the stored result did not leave out the half days; it is not offered here)" : ""}. Add &start=1 (after 4:15 PM ET) to start it; it takes ${bigTest === "T17" ? "10-20" : bigTest === "T20" || bigTest === "T21" ? "3-8" : bigTest === "T19" || bigTest === "T22" ? "20-75" : "5-10"} minutes.`);
    }
    // v1.6 (12/1): ?tests=B3 runs the three daily-data tests graded on the v1.6 standard (T14 rebalancing pressure, T15
    // VIX ETP rule, T16 macro announcement days) and re-scores T11 — 5 small Alpaca daily-bar downloads + 4 Cboe files, so
    // it is allowed at any time. Own fetch, as above.
    if (onlyB3) {
      const B3 = require("./flowB3"), t0c = Date.now(), srcC = {};
      const endDayC = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || "")) ? req.query.end : null;
      const endC = endDayC ? endDayC + "T21:00:00Z" : new Date(Date.now() - 20 * 60000).toISOString();
      const TKC = ["SPY", "IEF", "BIL", "SVXY", "VIXY"];
      const gotC = await Promise.all(TKC.map(dailyAdjOf(endC, srcC)));
      const closesC = {};
      TKC.forEach((tk, i) => { closesC[tk] = {}; for (const b of gotC[i]) if (b.c > 0) closesC[tk][b.date] = b.c; });
      srcC["Alpaca daily (dividend- and split-adjusted)"] = TKC.map((tk, i) => `${tk} ${gotC[i].length}${gotC[i].length ? " to " + gotC[i][gotC[i].length - 1].date : ""}`).join(", ");
      const getTextC = async (url) => { try { const r = await withTimeout(nf(url), 20000); return (r && r.ok) ? await r.text() : null; } catch (_) { return null; } };
      const CBc = "https://cdn.cboe.com/api/global/us_indices/daily_prices/", IDX = ["VIX", "VIX3M", "PUT", "PPUT"];
      const txtC = await Promise.all(IDX.map(k => getTextC(CBc + k + "_History.csv")));
      const seriesC = {}; IDX.forEach((k, i) => { seriesC[k] = TO.parseSeriesCsv(txtC[i]); });
      const lastC = (o) => { const k = Object.keys(o).sort(); return k.length ? k[k.length - 1] : "none"; };
      srcC.Cboe = IDX.map(k => `${k} ${Object.keys(seriesC[k]).length} days to ${lastC(seriesC[k])}`).join(", ");
      srcC["T16 calendar"] = `Federal Reserve and BLS schedules, frozen 12/1/2026, through ${B3.MACRO.through}`;
      const resC = B3.runB3(closesC, seriesC, { asOf: endDayC || DAYCTX_FB.etDateStr(Date.now()) });
      const repC = B3.b3Report(resC, srcC);
      logEvent("scan", `[FLOW-HARNESS] B3 ran in ${((Date.now() - t0c) / 1000).toFixed(0)}s — T14 ${resC.T14.grade} · T15 ${resC.T15.grade} · T16 ${resC.T16.grade} · T11 re-scored ${resC.T11R.grade}`);
      if (req.query.format === "json") return res.json({ sources: srcC, result: resC, report: repC });
      return res.type("text/plain").send(repC);
    }
    if (onlyB2) {
      const t0b = Date.now(), srcB = {};
      const endDayB = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || "")) ? req.query.end : null;
      const endB = endDayB ? endDayB + "T21:00:00Z" : new Date(Date.now() - 20 * 60000).toISOString();
      const dailyAdj = dailyAdjOf(endB, srcB);
      const TKS = ["SPY", "QQQ", "EFA", "IEF", "VNQ", "DBC", "BIL"];
      const got = await Promise.all(TKS.map(dailyAdj));
      const dailyB = {}, closesB = {};
      TKS.forEach((tk, i) => { dailyB[tk] = got[i]; closesB[tk] = {}; for (const b of got[i]) if (b.c > 0) closesB[tk][b.date] = b.c; });
      srcB["Alpaca daily (dividend-adjusted)"] = TKS.map((tk, i) => `${tk} ${got[i].length}${got[i].length ? " to " + got[i][got[i].length - 1].date : ""}`).join(", ");
      const getTextB = async (url) => { try { const r = await withTimeout(nf(url), 20000); return (r && r.ok) ? await r.text() : null; } catch (_) { return null; } };
      const CBb = "https://cdn.cboe.com/api/global/us_indices/daily_prices/";
      const [putB, pputB] = await Promise.all(["PUT", "PPUT"].map(k => getTextB(CBb + k + "_History.csv")));
      const seriesB = { PUT: TO.parseSeriesCsv(putB), PPUT: TO.parseSeriesCsv(pputB), SPYTR: closesB.SPY };
      const lastB = (o) => { const k = Object.keys(o).sort(); return k.length ? k[k.length - 1] : "none"; };
      srcB.Cboe = ["PUT", "PPUT"].map(k => `${k} ${Object.keys(seriesB[k]).length} days to ${lastB(seriesB[k])}`).join(", ");
      const resB = FB.runB2({ SPY: dailyB.SPY, QQQ: dailyB.QQQ }, closesB, seriesB, { asOf: endDayB || DAYCTX_FB.etDateStr(Date.now()) });
      const repB = FB.b2Report(resB, srcB);
      logEvent("scan", `[FLOW-HARNESS] B2 ran in ${((Date.now() - t0b) / 1000).toFixed(0)}s — T9 SPY ${resB.T9.SPY.grade}, QQQ ${resB.T9.QQQ.grade} · T10 ${resB.T10.grade} · T11 ${resB.T11.grade}`);
      if (req.query.format === "json") return res.json({ sources: srcB, result: resB, report: repB });
      return res.type("text/plain").send(repB);
    }
    const start = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.start || "")) ? req.query.start : "2016-01-01";
    // ?end=YYYY-MM-DD runs (and grades) the harness as of a past date; default is now
    const endDay = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || "")) ? req.query.end : null;
    const end = endDay ? endDay + "T21:00:00Z" : new Date(Date.now() - 20 * 60000).toISOString();
    const t0 = Date.now(), sources = {};
    // v1.1 (10/15): each ticker gets its OWN 4.5-minute budget and the tickers download in parallel — the shared budget
    // cut QQQ off at 2021 on the first run. ?tickers=QQQ runs one ticker on its own.
    const tickers = String(req.query.tickers || "SPY,QQQ").toUpperCase().split(",").map(x => x.trim()).filter(x => x === "SPY" || x === "QQQ");
    if (!tickers.length) return res.status(400).type("text/plain").send("tickers must be SPY, QQQ or SPY,QQQ");
    const fetchBars = async (tk) => {
      const out = []; let token = null, pages = 0, tries = 0; const tk0 = Date.now();
      for (;;) {
        if (Date.now() - tk0 > 270000) { sources[tk + " note"] = "stopped at the 4.5-minute budget — rerun with ?tickers=" + tk; break; }
        const url = `${ALPACA_DATA}/stocks/${tk}/bars?timeframe=5Min&start=${start}T00:00:00Z&end=${end}&adjustment=raw&feed=sip&limit=10000` + (token ? `&page_token=${encodeURIComponent(token)}` : "");
        let r = null; try { r = await withTimeout(nf(url, { headers: alpacaHeaders() }), 30000); } catch (_) { r = null; }
        if (r && r.status === 429 && tries < 5) { tries++; await new Promise(z => setTimeout(z, 3000 * tries)); continue; }
        if (!r || !r.ok) { sources[tk + " note"] = `fetch stopped (HTTP ${r ? r.status : "timeout"}) after ${pages} pages`; break; }
        const d = await r.json(); tries = 0;
        if (Array.isArray(d.bars)) for (const b of d.bars) { const p = FB.etParts(b.t); if (p.m >= 570 && p.m < 960) out.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); }   // regular hours only (memory)
        token = d.next_page_token || null; pages++;
        if (!token || pages > 400) break;
      }
      sources[tk] = `${out.length} five-minute bars (${pages} pages)`;
      return out;
    };
    const bars = {};
    const got = onlyT8 ? [] : await Promise.all(tickers.map(tk => fetchBars(tk)));
    if (!onlyT8) tickers.forEach((tk, i) => { bars[tk] = got[i]; });
    for (const tk of Object.keys(bars)) if (bars[tk].length < 20000) return res.status(502).type("text/plain").send(`Not enough 5-minute history for ${tk} (${bars[tk].length} bars). ${sources[tk + " note"] || ""}`);
    const getText = async (url) => { try { const r = await withTimeout(nf(url), 20000); return (r && r.ok) ? await r.text() : null; } catch (_) { return null; } };
    const CB = "https://cdn.cboe.com/api/global/us_indices/daily_prices/";
    const [vixT, vxnT, putT, cndrT, bxmT, spxT] = await Promise.all(["VIX", "VXN", "PUT", "CNDR", "BXM", "SPX"].map(k => getText(CB + k + "_History.csv")));
    // T8 (v1.3): SPY total return = Alpaca daily bars with dividends adjusted in (adjustment=all), 2016 on
    const SPYTR = {};
    try {
      let tok = null, pg = 0;
      do {
        const u = `${ALPACA_DATA}/stocks/SPY/bars?timeframe=1Day&start=2016-01-01T00:00:00Z&end=${end}&adjustment=all&feed=sip&limit=10000` + (tok ? `&page_token=${encodeURIComponent(tok)}` : "");
        const r = await withTimeout(nf(u, { headers: alpacaHeaders() }), 30000);
        if (!r || !r.ok) break;
        const d = await r.json();
        for (const b of d.bars || []) SPYTR[FB.etParts(b.t).day] = b.c;
        tok = d.next_page_token || null; pg++;
      } while (tok && pg < 5);
    } catch (_) {}
    const t8Series = { SPYTR, PUT: TO.parseSeriesCsv(putT), CNDR: TO.parseSeriesCsv(cndrT), BXM: TO.parseSeriesCsv(bxmT), SPX: TO.parseSeriesCsv(spxT) };
    const _lastOf = (o) => { const k = Object.keys(o).sort(); return k.length ? k[k.length - 1] : "none"; };
    sources.T8 = ["SPYTR", "PUT", "CNDR", "BXM", "SPX"].map(k => `${k} ${Object.keys(t8Series[k]).length} days to ${_lastOf(t8Series[k])}`).join(", ");
    const VIX = TO.parseSeriesCsv(vixT), VXN = TO.parseSeriesCsv(vxnT);
    sources.VIX = Object.keys(VIX).length ? "Cboe VIX history" : "unavailable"; sources.VXN = Object.keys(VXN).length ? "Cboe VXN history" : "unavailable";
    // the PRIOR day's close (known before the trade), as a decimal
    const prevOf = (series) => { const L = TO.lookup(series, 10); return (date) => { const d0 = new Date(Date.parse(date + "T12:00:00Z") - 86400000).toISOString().slice(0, 10); const v = L(d0); return v > 0 ? v : null; }; };
    const vixPrev = Object.keys(VIX).length ? prevOf(VIX) : null, vxnPrev = Object.keys(VXN).length ? prevOf(VXN) : null;
    const iv = { SPY: vixPrev ? (d) => { const v = vixPrev(d); return v ? v / 100 : null; } : null,
                 QQQ: vxnPrev ? (d) => { const v = vxnPrev(d); return v ? v / 100 : null; } : (vixPrev ? (d) => { const v = vixPrev(d); return v ? v * 1.2 / 100 : null; } : null) };
    // v1.5 (12/1): dealer gamma history for T12/T13 — the SqueezeMetrics daily GEX file (public; S&P 500, May 2011 on).
    // Used for these tests only; nothing is stored or republished. Unreachable -> T12/T13 say so and nothing else changes.
    const gexSeries = TO.parseSeriesCsv(await getText("https://squeezemetrics.com/monitor/static/DIX.csv"));
    const gexOk = Object.keys(gexSeries).length > 1000;
    sources["SqueezeMetrics GEX"] = gexOk ? `${Object.keys(gexSeries).length} days to ${_lastOf(gexSeries)}` : "unavailable — T12/T13 not run";
    // v1.6 (12/1): T2 re-scored on the alpha standard needs SPY's daily total return (already fetched for T8) and T-bills (BIL)
    const BILTR = {}; if (!onlyT8) for (const b of await dailyAdjOf(end, sources)("BIL")) if (b.c > 0) BILTR[b.date] = b.c;
    const result = FB.run(bars, iv, vixPrev, { asOf: endDay || DAYCTX_FB.etDateStr(Date.now()), t8Series, gex: gexOk ? gexSeries : {},
      daily: Object.keys(BILTR).length > 300 && Object.keys(SPYTR).length > 300 ? { SPY: SPYTR, BIL: BILTR } : null });
    const report = FB.textReport(result, sources);
    logEvent("scan", `[FLOW-HARNESS] ran in ${((Date.now() - t0) / 1000).toFixed(0)}s — ${Object.entries(result.tickers).map(([tk, r]) => `${tk} (${r.from}→${r.to}): T1 ${r.T1.grade}, T2 ${r.T2.grade}, T2-opt ${r.T2opt.grade}, T2-opt14 ${r.T2opt14.grade}, T7 ${r.T7.a.grade}/${r.T7.b.grade}/${r.T7.c.grade}/${r.T7.cOpt.grade} (${r.T7.trades} trades), T3 ${r.T3.grade}, T5 ${r.T5.grade}, T6 ${r.T6.pd.grade}/${r.T6.round.grade}${r.T2R ? `, T2 re-scored ${r.T2R.grade}` : ""}`).join(" | ")}` + (result.T8 && result.T8.graded ? ` | T8 ${Object.entries(result.T8.graded).filter(([, g]) => g.graded).map(([k, g]) => `${k} ${g.grade}`).join(", ")}` : ""));
    if (req.query.format === "json") return res.json({ start, sources, result, report });
    res.type("text/plain").send(report);
  } catch (e) { res.status(500).type("text/plain").send("flow-backtest error: " + e.message); }
});

app.get("/api/trend-probe", requireSecret, async (req, res) => {
  try {
    const { state } = require('./state');
    const C = require('./constants');
    const scanner = require('./scanner');
    const { getStockQuote } = require('./broker');
    const _today = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" });
    const rows = [];
    let anyCachedToday = false, anyMAs = false;
    for (const tk of ["SPY", "QQQ"]) {
      const cached = (state._dailyMA || {})[tk] || null;
      const cachedToday = !!(cached && cached.date === _today);
      if (cachedToday) anyCachedToday = true;
      let live = null;
      try { live = await scanner.ensureDailyTrend(tk); } catch (e) { live = { error: e && e.message }; }
      // live price via quote (ticker-agnostic; state only stores SPY)
      let price = (tk === "SPY") ? (state._liveSPY || 0) : 0;
      try { const q = await getStockQuote(tk); if (typeof q === "number" && q > 0) price = q; else if (q && q.price > 0) price = q.price; } catch (_) {}
      let up = "", dn = "", overExt = "", structure = "unknown (need live MAs + price)";
      if (live && live.ma50 && live.ma100 && live.atr) {
        anyMAs = true;
        if (price > 0) {
          up = String(price > live.ma50 && live.ma50 > live.ma100);
          dn = String(price < live.ma50 && live.ma50 < live.ma100);
          overExt = String(Math.abs(price - live.ma50) > C.TREND_OVEREXT_ATR * live.atr);
          structure = (up === "true") ? (overExt === "true" ? "uptrend but OVEREXTENDED (no call)" : "UPTREND -> call candidate")
                    : (dn === "true") ? (overExt === "true" ? "downtrend but OVEREXTENDED (no put)" : "DOWNTREND -> put candidate")
                    : "no daily trend (price between 50d/100d)";
        }
      }
      rows.push({ tk, cachedToday, ma50: (live && live.ma50) || "", ma100: (live && live.ma100) || "", atr: (live && live.atr) || "", price, up, dn, overExt, structure, err: (live && live.error) || "" });
    }
    const verdict = (!C.TREND_ENABLED) ? "TREND_ENABLED FALSE - sleeve disabled (deploy constants.js)"
      : anyCachedToday ? "LIVE - evaluator computed _dailyMA today"
      : anyMAs ? "functions OK - computed just now (no earlier today-cache)"
      : "PROBLEM - ensureDailyTrend returned no MAs (check daily bars)";
    const esc = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const header = "ticker,trendEnabled,cutoffET,cachedToday,ma50,ma100,atr,price,upTrend,downTrend,overExtended,structure,verdict,error";
    const lines = [header];
    for (const r of rows) lines.push([r.tk, C.TREND_ENABLED, C.TREND_CUTOFF_ET, r.cachedToday, r.ma50, r.ma100, r.atr, r.price, r.up, r.dn, r.overExt, r.structure, verdict, r.err].map(esc).join(","));
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="argo-trend-probe.csv"`);
    res.setHeader("X-TP-Verdict", verdict);
    res.send(lines.join("\n"));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/trade-history", requireSecret, async (req, res) => {
  try {
    const { buildTradeHistoryCSV } = require('./tradeHistory');
    const out = await buildTradeHistoryCSV({ after: req.query.after || null, until: req.query.until || null });
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="argo-trade-history.csv"`);
    res.setHeader("X-TH-Fills", out.fills);
    res.setHeader("X-TH-Closed", out.closed);
    res.setHeader("X-TH-Net", out.net);
    res.setHeader("X-TH-Wins", out.wins);
    res.send(out.csv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Efficacy report — the "which inputs predicted" readout over the trailing N sessions.
// ?days=20 (default), ?format=json for the structured object, else plain-text.
app.get("/api/efficacy", async (req, res) => {
  try {
    const { buildEfficacyReport, parseRows } = require('./efficacy');
    const days = Math.max(1, Math.min(120, parseInt(req.query.days, 10) || 20));
    const { header, rows } = await fetchRecentOutcomeRows(days);
    const report = buildEfficacyReport(parseRows(header, rows), { days });
    if (req.query.format === "json") return res.json(report.json);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send(report.text);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/scan", async (req,res) => { res.json({ok:true}); runScan(); });

// 8/24: FADE BACKFILL — pull deep Alpaca history, reconstruct the tape via APEX's own signal
// functions, run the corrected fade-reversion test. Long-running -> fire in background, poll result.
let _backfillJob = { running: false, result: null, startedAt: null, finishedAt: null };
app.post("/api/backfill", requireSecret, async (req, res) => {
  if (_backfillJob.running) return res.json({ ok: false, error: "backfill already running" });
  const tickers = String(req.body?.tickers || "SPY,QQQ").split(",").map(s => s.trim()).filter(Boolean);
  const start = req.body?.start || "2024-06-01";
  const end   = req.body?.end   || "2024-12-31";
  _backfillJob = { running: true, result: null, startedAt: Date.now(), finishedAt: null };
  res.json({ ok: true, started: true, tickers, start, end });
  (async () => {
    try {
      const BF = require("./backfill");
      const text = await BF.runBackfill({ tickers, start, end });
      _backfillJob = { running: false, result: text, startedAt: _backfillJob.startedAt, finishedAt: Date.now() };
      logEvent("scan", "[BACKFILL] complete");
    } catch (e) {
      _backfillJob = { running: false, result: "backfill failed: " + e.message, startedAt: _backfillJob.startedAt, finishedAt: Date.now() };
      logEvent("warn", "[BACKFILL] failed: " + e.message);
    }
  })();
});
app.get("/api/backfill/result", (req, res) => {
  res.json(_backfillJob);
});

app.post("/api/test-scan", async (req, res) => {
  if (getScannerState().scanRunning) return res.json({ error: "Scan already running" });
  const wasDryRun = false;
  setDryRunMode(true);
  res.json({ ok: true, message: "Test scan started - dry run forced for this cycle. Check /api/logs for results." });
  try { await runScan(); } finally { if (!wasDryRun) setDryRunMode(false); }
});

app.post("/api/close/:tkr", requireSecret, async (req,res) => {
  const t          = req.params.tkr.toUpperCase();
  const contractId = req.query.sym || null;
  const pos = contractId
    ? state.positions.find(p => p.contractSymbol === contractId || p.buySymbol === contractId)
    : state.positions.find(p => p.ticker === t);
  if (pos) {
    if (pos._permissionBlocked) {
      logEvent("warn", `[MANUAL CLOSE] Clearing stale _permissionBlocked on ${pos.ticker} — user-initiated close overrides`);
      delete pos._permissionBlocked;
      delete pos._permissionBlockedAt;
      delete pos._permBlockReason;
    }
    await closePosition(pos.ticker, "manual", null, pos.contractSymbol || pos.buySymbol);
    return res.json({ ok: true });
  }
  try {
    const alpacaPositions = await alpacaGet("/positions");
    if (alpacaPositions && Array.isArray(alpacaPositions)) {
      const matching = alpacaPositions.filter(p => p.symbol.startsWith(t) || p.symbol === t);
      if (matching.length === 0) return res.status(404).json({ error: "No position in ARGO or Alpaca" });
      for (const alpPos of matching) {
        const qty = Math.abs(parseInt(alpPos.qty));
        const side = parseInt(alpPos.qty) > 0 ? "sell" : "buy";
        const intent = parseInt(alpPos.qty) > 0 ? "sell_to_close" : "buy_to_close";
        await alpacaPost("/orders", { symbol: alpPos.symbol, qty, side, type: "market", time_in_force: "day", position_intent: intent }).catch(e => logEvent("error", `Direct close ${alpPos.symbol}: ${e.message}`));
        logEvent("trade", `[MANUAL] Direct Alpaca close: ${alpPos.symbol} | ${qty}x ${side}`);
      }
      await runReconciliation();
      return res.json({ ok: true, note: "Closed directly in Alpaca - state updated via reconciliation" });
    }
  } catch(e) { logEvent("error", `Manual close fallback failed: ${e.message}`); }
  res.status(404).json({ error: "No position found" });
});

app.post("/api/set-aaii", async (req, res) => {
  const { bullish, bearish, neutral } = req.body || {};
  if (!bullish || !bearish) return res.status(400).json({ error: "Need bullish and bearish percentages" });
  const spread  = bullish - bearish;
  const signal  = bullish < 20 ? "extreme_bearish" : bullish < 30 ? "bearish" : bullish > 55 ? "extreme_bullish" : bullish > 45 ? "bullish" : "neutral";
  state._aaiiManual = { bullish: parseFloat(bullish), bearish: parseFloat(bearish), neutral: parseFloat(neutral || (100 - bullish - bearish)), spread: parseFloat(spread.toFixed(1)), signal, date: new Date().toLocaleDateString(), manual: true };
  state._aaii = state._aaiiManual;
  markDirty();
  logEvent("scan", `[AAII] Manual update: Bulls:${bullish}% Bears:${bearish}% (${signal})`);
  res.json({ ok: true, signal, spread: spread.toFixed(1) });
});

app.post("/api/test-email", async (req, res) => {
  if (!RESEND_API_KEY || !GMAIL_USER) return res.json({ error: "Email not configured" });
  const type = (req.body && req.body.type) || "ping";
  try {
    if (type === "morning") {
      await sendMorningBriefing();
      return res.json({ ok: true, message: "Morning briefing sent" });
    }
    await sendResendEmail(`ARGO-V3.0 Email Test - ${new Date().toLocaleTimeString()}`,
      `<div style="font-family:monospace;background:#07101f;color:#00ff88;padding:20px;border-radius:8px"><h2>- ARGO-V3.0 Email Working</h2><p style="color:#cce8ff">Resend configured correctly.</p></div>`);
    res.json({ ok: true, message: "Test email sent" });
  } catch(e) {
    res.json({ ok: false, error: e.message });
  }
});

app.post("/api/dry-run-scan", async (req, res) => {
  let waited = 0;
  while (getScannerState().scanRunning && waited < 35000) {
    await new Promise(r => setTimeout(r, 500));
    waited += 500;
  }
  if (getScannerState().scanRunning) return res.json({ error: "Scan still running after 35s - try again" });
  setDryRunMode(true);
  logEvent("scan", "- DRY RUN SCAN STARTED -");
  try { await runScan(); } finally { setDryRunMode(false); logEvent("scan", "- DRY RUN SCAN COMPLETE -"); }
  const dryLogs = state.tradeLog.filter(e => e.type === "dryrun" || (e.type === "filter" && new Date(e.time) > new Date(Date.now() - 120000))).slice(0, 50);
  res.json({ ok: true, message: "Dry run complete - check server log for details", entries: dryLogs });
});

app.post("/api/reset-pdt", requireSecret, async (req, res) => {
  const before = (state.dayTrades || []).length;
  state.dayTrades = [];
  await redisSave(state);
  logEvent("warn", `[PDT] Day trade counter manually reset (had ${before} records)`);
  res.json({ ok: true, message: `PDT counter reset. ${before} records cleared.` });
});

app.post("/api/reset-circuit", requireSecret, async (req, res) => {
  state.circuitOpen       = true;
  state.weeklyCircuitOpen = true;
  state.consecutiveLosses = 0;
  state.dayStartCash      = state.cash;
  const eodET = getETTime();
  if (eodET.getDay() === 5) { state.prevWeekClose = state.cash + openCostBasis(); }
  if (eodET.getDay() === 1 && state.prevWeekClose) { state.weekStartCash = state.prevWeekClose; }
  await saveStateNow();
  state._vixSpikeAt = null;
  logEvent("circuit", "Circuit breaker manually reset - resuming normal operations");
  res.json({ ok: true, cash: state.cash, positions: state.positions.length });
});

// 6/30 (Harrison): runtime toggle for the data-gather A/B switch (twin-entry + loss-halt bypass).
// POST { "on": true|false } to flip; persists in state (Redis-backed) so it survives restarts.
// Omit body or send { "on": null } to CLEAR the override and fall back to the DATA_GATHER_MODE constant.
app.post("/api/data-gather", requireSecret, async (req, res) => {
  const { DATA_GATHER_MODE } = require('./constants');
  const { dataGatherActive } = require('./state');
  const body = req.body || {};
  if (body.on === null || typeof body.on === "undefined") {
    delete state._dataGatherMode;   // clear override → resolver falls back to the constant default
  } else {
    state._dataGatherMode = body.on === true || body.on === "true";
  }
  await saveStateNow();
  const active = dataGatherActive(DATA_GATHER_MODE);
  logEvent("scan", `[DATA-GATHER] mode ${active ? "ON" : "OFF"} (override:${typeof state._dataGatherMode === "boolean" ? state._dataGatherMode : "none, using default"})`);
  res.json({ ok: true, active, override: (typeof state._dataGatherMode === "boolean" ? state._dataGatherMode : null), default: !!DATA_GATHER_MODE });
});

app.post("/api/mr-fade", requireSecret, async (req, res) => {
  const { MR_FADE_ENABLED } = require('./constants');
  const { mrFadeActive } = require('./state');
  const body = req.body || {};
  if (body.on === null || typeof body.on === "undefined") { delete state._mrFadeOverride; }
  else { state._mrFadeOverride = body.on === true || body.on === "true"; }
  await saveStateNow();
  const active = mrFadeActive(MR_FADE_ENABLED);
  logEvent("scan", `[MR-FADE] live entry ${active ? "ON" : "OFF"} (override:${typeof state._mrFadeOverride === "boolean" ? state._mrFadeOverride : "none, using default"})`);
  res.json({ ok: true, active, override: (typeof state._mrFadeOverride === "boolean" ? state._mrFadeOverride : null), default: !!MR_FADE_ENABLED });
});
app.get("/api/mr-fade", (req, res) => {
  const { MR_FADE_ENABLED } = require('./constants');
  const { mrFadeActive } = require('./state');
  res.json({ active: mrFadeActive(MR_FADE_ENABLED), override: (typeof state._mrFadeOverride === "boolean" ? state._mrFadeOverride : null), default: !!MR_FADE_ENABLED });
});
app.get("/api/data-gather", (req, res) => {
  const { DATA_GATHER_MODE } = require('./constants');
  const { dataGatherActive } = require('./state');
  res.json({
    active:   dataGatherActive(DATA_GATHER_MODE),
    override: (typeof state._dataGatherMode === "boolean" ? state._dataGatherMode : null),
    default:  !!DATA_GATHER_MODE,
  });
});

function normalizeJournalTimestamps(entries) {
  return entries.map(e => {
    if (!e.openDate) return e;
    try {
      const d = new Date(e.openDate);
      const etStr = d.toLocaleString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
      return { ...e, openDateET: etStr };
    } catch(_) { return e; }
  });
}

app.get("/api/journal/today", async (req, res) => {
  try {
    const etDate  = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'}).split('/');
    const today   = `${etDate[2]}-${etDate[0]}-${etDate[1]}`;
    const entries = normalizeJournalTimestamps(await loadJournalDay(today));
    res.json({ date: today, count: entries.length, entries });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/journal", async (req, res) => {
  try {
    const { date, from, to } = req.query;
    if (date) { const entries = await loadJournalDay(date); return res.json({ date, count: entries.length, entries }); }
    if (from && to) { const entries = await getJournalRange(from, to); return res.json({ from, to, count: entries.length, entries }); }
    const today = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'}).split('/');
    const todayStr = `${today[2]}-${today[0]}-${today[1]}`;
    const entries  = normalizeJournalTimestamps(await loadJournalDay(todayStr));
    res.json({ date: todayStr, count: entries.length, entries });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/journal/summary", async (req, res) => {
  try {
    const { days = 30 } = req.query;
    const to   = new Date();
    const from = new Date(Date.now() - parseInt(days) * 86400000);
    const entries = await getJournalRange(from.toISOString().split('T')[0], to.toISOString().split('T')[0]);
    const closed  = entries.filter(e => e.status === 'CLOSED');
    const wins    = closed.filter(e => e.isWin);
    const grossW  = wins.reduce((s,e) => s + (e.pnl_alpaca || e.pnl_apex || 0), 0);
    const grossL  = closed.filter(e => !e.isWin).reduce((s,e) => s + Math.abs(e.pnl_alpaca || e.pnl_apex || 0), 0);
    const byReason = {}; closed.forEach(e => { const r = e.exitReason || 'unknown'; if (!byReason[r]) byReason[r] = { count: 0, pnl: 0, wins: 0 }; byReason[r].count++; byReason[r].pnl += (e.pnl_alpaca || e.pnl_apex || 0); if (e.isWin) byReason[r].wins++; });
    const byTicker = {}; closed.forEach(e => { const t = e.ticker; if (!byTicker[t]) byTicker[t] = { count: 0, pnl: 0, wins: 0 }; byTicker[t].count++; byTicker[t].pnl += (e.pnl_alpaca || e.pnl_apex || 0); if (e.isWin) byTicker[t].wins++; });
    res.json({ period: { from: from.toISOString().split('T')[0], to: to.toISOString().split('T')[0], days: parseInt(days) }, totals: { trades: closed.length, open: entries.filter(e => e.status === 'OPEN').length, wins: wins.length, losses: closed.length - wins.length, winRate: closed.length > 0 ? parseFloat((wins.length / closed.length * 100).toFixed(1)) : 0, grossWins: parseFloat(grossW.toFixed(2)), grossLoss: parseFloat(grossL.toFixed(2)), netPnL: parseFloat((grossW - grossL).toFixed(2)), avgWin: wins.length > 0 ? parseFloat((grossW / wins.length).toFixed(2)) : 0, avgLoss: (closed.length - wins.length) > 0 ? parseFloat((grossL / (closed.length - wins.length)).toFixed(2)) : 0 }, byExitReason: byReason, byTicker });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Daily / weekly / monthly journal breakdown — period-bucketed P&L + win rate +
// exit-reason mix, each entry carrying its trade logic (entryReasons) and exit reason.
// e.g. /api/journal/breakdown?period=weekly&days=90
app.get("/api/journal/breakdown", async (req, res) => {
  try {
    const period = ["daily", "weekly", "monthly"].includes(req.query.period) ? req.query.period : "daily";
    const defWindow = period === "monthly" ? 365 : period === "weekly" ? 120 : 30;
    const days = Math.min(400, Math.max(1, parseInt(req.query.days) || defWindow));
    const to   = new Date();
    const from = new Date(Date.now() - days * 86400000);
    const entries = await getJournalRange(from.toISOString().split('T')[0], to.toISOString().split('T')[0]);
    res.json(buildJournalBreakdown(entries, period));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/journal/backfill", async (req, res) => {
  try {
    const { date, entries } = req.body;
    if (!date || !Array.isArray(entries)) return res.status(400).json({ error: "Requires date (YYYY-MM-DD) and entries array" });
    const existing = await loadJournalDay(date);
    const existingIds = new Set(existing.map(e => e.id));
    const newEntries = entries.filter(e => !existingIds.has(e.id));
    const merged = [...newEntries, ...existing].sort((a,b) => new Date(b.openDate) - new Date(a.openDate));
    await saveJournalDay(date, merged);
    res.json({ ok: true, date, added: newEntries.length, total: merged.length });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/reset-daily-pnl", requireSecret, async (req, res) => {
  const before = { todayRealizedPnL: state.todayRealizedPnL || 0, _dailyPnL: state._dailyPnL || 0, _dailyCircuitOpen: state._dailyCircuitOpen };
  state.todayRealizedPnL  = 0; state._dailyPnL = 0; state._dailyCircuitOpen = true;
  await saveStateNow();
  logEvent("circuit", `[DAILY RESET] Daily P&L reset to $0 (was $${before.todayRealizedPnL.toFixed(0)}) — circuit cleared for paper trading`);
  res.json({ ok: true, before, after: { todayRealizedPnL: 0, _dailyPnL: 0, _dailyCircuitOpen: true } });
});

// PAPER DATA MODE — single UI toggle. Lifts account-level P&L loss-locks + loosens entries
// (calls+puts) for data gathering. HARD INTERLOCK: refuses on a live account. Per-position stops,
// give-back, the 3:15 flatten, and structural halts (crisis/Regime-C, VIX>=50, capital floor) are
// untouched and stay ON. (Panel D1/D2/D3, 6/23.)
app.post("/api/paper-data-mode", requireSecret, async (req, res) => {
  if (!IS_PAPER_ACCOUNT) return res.status(403).json({ error: "PAPER DATA MODE is refused on a live account" });
  const enabled = req.body?.enabled === true;
  state.paperDataMode = enabled;
  markDirty(); await saveStateNow();
  logEvent("circuit", `[PAPER-DATA-MODE] ${enabled ? "ENABLED" : "disabled"} — P&L loss-locks ${enabled ? "LIFTED" : "restored"}, entries ${enabled ? "loosened (calls+puts)" : "disciplined"} · per-position stops + 3:15 flatten + structural halts unchanged (paper only)`);
  res.json({ ok: true, paperDataMode: state.paperDataMode });
});

app.post("/api/clear-vix-cooldown", requireSecret, async (req, res) => {
  state._vixSpikeAt = null; markDirty(); await saveStateNow();
  logEvent("circuit", "VIX spike cooldown manually cleared");
  res.json({ ok: true, message: "VIX spike cooldown cleared — debit puts re-enabled" });
});

app.post("/api/clear-avoid", requireSecret, async (req, res) => {
  state._avoidUntil = null; markDirty(); await saveStateNow();
  logEvent("circuit", "Agent avoid hold manually cleared — entries re-enabled");
  res.json({ ok: true, message: "Avoid hold cleared" });
});

app.post("/api/clear-blocker", requireSecret, async (req, res) => {
  const cleared = [];
  if (state._avoidUntil) { state._avoidUntil = null; cleared.push("avoid hold"); }
  if (state._vixSpikeAt)  { state._vixSpikeAt  = null; cleared.push("VIX cooldown"); }
  if (state._entryAttemptCooldown && Object.keys(state._entryAttemptCooldown).length) { const tickers = Object.keys(state._entryAttemptCooldown).join(", "); state._entryAttemptCooldown = {}; cleared.push(`entry cooldowns (${tickers})`); }
  if (state._pendingOrder) { const sym = state._pendingOrder.ticker || "unknown"; state._pendingOrder = null; cleared.push(`pending order (${sym})`); }
  if (state._spiralActive) { cleared.push(`spiral block (${state._spiralActive})`); state._spiralActive = null; }
  if (state._spiralTracker && (state._spiralTracker.put >= 5 || state._spiralTracker.call >= 5)) { state._spiralTracker = { put: 0, call: 0 }; cleared.push('spiral counters reset'); }
  // C1 Sunday 6/8: also clear new daily/weekly locks
  if (state._dailyLossLockActive) { state._dailyLossLockActive = false; state._dailyLossLockTriggeredAt = null; cleared.push("daily loss lock"); }
  if (state._weeklyLossLockActive) { state._weeklyLossLockActive = false; cleared.push("weekly loss lock"); }
  if (state._monthlyLossLockActive) { state._monthlyLossLockActive = false; cleared.push("monthly loss lock"); }
  markDirty(); await saveStateNow();
  const msg = cleared.length ? `Cleared: ${cleared.join(" | ")}` : "Nothing to clear — no active blockers";
  logEvent("circuit", `[CLEAR-BLOCKER] ${msg}`);
  res.json({ ok: true, message: msg, cleared });
});

// C1-G Sunday 6/8: manual endpoint to clear weekly/monthly lock
app.post("/api/clear-weekly-monthly-lock", requireSecret, async (req, res) => {
  const cleared = [];
  if (state._weeklyLossLockActive)  { state._weeklyLossLockActive  = false; cleared.push("weekly loss lock"); }
  if (state._monthlyLossLockActive) { state._monthlyLossLockActive = false; cleared.push("monthly loss lock"); }
  if (state._weeklyRealizedPnL < 0) { state._weeklyRealizedPnL = 0; cleared.push("weekly P&L accumulator reset"); }
  markDirty(); await saveStateNow();
  const msg = cleared.length ? `Cleared: ${cleared.join(" | ")}` : "No weekly/monthly locks active";
  logEvent("circuit", `[WEEKLY-MONTHLY UNLOCK] ${msg}`);
  res.json({ ok: true, message: msg, cleared });
});

app.post("/api/clear-entry-cooldown", requireSecret, async (req, res) => {
  const ticker = req.query.ticker || req.body?.ticker;
  if (ticker) {
    if (state._entryAttemptCooldown) delete state._entryAttemptCooldown[ticker.toUpperCase()];
    markDirty(); await saveStateNow();
    res.json({ ok: true, message: `Entry cooldown cleared for ${ticker.toUpperCase()}` });
  } else {
    state._entryAttemptCooldown = {}; markDirty(); await saveStateNow();
    logEvent("circuit", "All entry cooldowns cleared — re-entry enabled for all tickers");
    res.json({ ok: true, message: "All entry cooldowns cleared" });
  }
});

app.post("/api/full-reset", requireSecret, async (req, res) => {
  for (const pos of [...state.positions]) {
    try {
      const qty = Math.max(1, pos.contracts);
      if (pos.isSpread) {
        if (pos.buySymbol) await alpacaPost("/orders", { symbol: pos.buySymbol, qty, side:"sell", type:"market", time_in_force:"day", position_intent:"sell_to_close" }).catch(()=>{});
        if (pos.sellSymbol) await alpacaPost("/orders", { symbol: pos.sellSymbol, qty, side:"buy", type:"market", time_in_force:"day", position_intent:"buy_to_close" }).catch(()=>{});
      } else if (pos.contractSymbol) {
        const bidPrice = parseFloat((pos.bid > 0 ? pos.bid : pos.premium * 0.98).toFixed(2));
        await alpacaPost("/orders", { symbol: pos.contractSymbol, qty, side:"sell", type:"limit", time_in_force:"day", limit_price: bidPrice, position_intent:"sell_to_close" }).catch(()=>{});
      }
    } catch(e) {}
  }
  Object.assign(state, defaultState());
  await saveStateNow();
  logEvent("reset", `FULL RESET - state wiped, starting fresh with $${MONTHLY_BUDGET.toLocaleString()}`);
  res.json({ ok: true, message: "Full reset complete" });
});

app.post("/api/emergency-close", requireSecret, async (req, res) => {
  const snapshot = [...state.positions];
  const count    = snapshot.length;
  let closed = 0, failed = 0;
  logEvent("circuit", `EMERGENCY CLOSE ALL initiated - ${count} positions`);
  for (const pos of snapshot) {
    try {
      const result = await closePosition(pos.ticker, "emergency-manual");
      if (result !== false) closed++; else failed++;
    } catch(e) {
      failed++;
      logEvent("error", `Emergency close failed for ${pos.ticker}: ${e.message}`);
      const idx = state.positions.findIndex(p => p.ticker === pos.ticker);
      if (idx !== -1) state.positions.splice(idx, 1);
    }
  }
  let _sipClosed = 0;
  try { _sipClosed = await require('./stocksInPlay').flattenAll(state, logEvent, "emergency-close"); } catch (e) { logEvent("error", `[SIP] emergency flatten failed: ${e.message}`); }
  try { await require('./qqqMomentum').flattenAll(state, logEvent, "emergency-close"); } catch (e) { logEvent("error", `[QMOM] emergency flatten failed: ${e.message}`); }   // 11/25
  try { await require('./agentSleeve').flattenAll(state, logEvent, "emergency-close"); } catch (e) { logEvent("error", `[AGENT-SLEEVE] emergency flatten failed: ${e.message}`); }   // 12/10
  logEvent("circuit", `EMERGENCY CLOSE ALL complete - ${closed} closed, ${failed} failed${_sipClosed ? `; ${_sipClosed} share position(s) sent to market` : ""}`);
  try { await saveStateNow(); } catch(e) {}
  res.json({ ok: true, closed, failed, total: count, sharesClosed: _sipClosed });
});

app.post("/api/cancel-pending-orders", requireSecret, async (req, res) => {
  try {
    const _open = await alpacaGet("/orders?status=open&limit=500");
    if (!_open || !Array.isArray(_open)) return res.json({ ok: true, cancelled: 0, message: "No open orders found" });
    const openOrders = _open.filter(o => !require('./stocksInPlay').isSipOrder(o));   // 11/02: share-sleeve stops are not "pending" options orders
    let cancelled = 0, failed = 0;
    for (const ord of openOrders) {
      try { await alpacaPost(`/orders/${ord.id}/cancel`, {}); cancelled++; }
      catch(e) { failed++; }
    }
    if (state._pendingOrder) { state._pendingOrder = null; await saveStateNow(); }
    res.json({ ok: true, cancelled, failed, message: `Cancelled ${cancelled} open orders` });
  } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post("/api/agent-auto-exit", requireSecret, (req, res) => {
  const { enabled } = req.body;
  state.agentAutoExitEnabled = !!enabled;
  markDirty();
  logEvent("scan", `[AGENT] Auto-exit ${enabled ? "ENABLED" : "DISABLED"}`);
  res.json({ ok: true, enabled: state.agentAutoExitEnabled });
});

app.get("/api/rescore/:ticker", async (req, res) => {
  const pos = (state.positions || []).find(p => p.ticker === req.params.ticker);
  if (!pos) return res.json({ error: "Position not found" });
  if (!ANTHROPIC_API_KEY) return res.json({ error: "Agent not configured" });
  req.setTimeout(60000); res.setTimeout(60000);
  try {
    const result = await getAgentRescore(pos);
    if (!result) return res.json({ error: "Agent returned no result" });
    pos._liveRescore = { ...result, updatedAt: new Date().toISOString() };
    res.json(pos._liveRescore);
  } catch(e) { res.json({ error: e.message }); }
});

app.get("/api/spy", async (req, res) => {
  try {
    const [quote, bars, intradayBars] = await Promise.all([getStockQuote("SPY"), getStockBars("SPY", 2), getIntradayBars("SPY")]);
    const prevClose  = bars.length >= 2 ? bars[bars.length-2].c : null;
    const dayChange  = quote && prevClose ? parseFloat(((quote - prevClose) / prevClose * 100).toFixed(2)) : 0;
    const dayChangeDollar = quote && prevClose ? parseFloat((quote - prevClose).toFixed(2)) : 0;
    const chartBars  = (intradayBars || []).slice(-60).map(b => ({ t: b.t, c: b.c, o: b.o }));
    res.json({ price: quote ? parseFloat(quote.toFixed(2)) : null, prevClose: prevClose ? parseFloat(prevClose.toFixed(2)) : null, dayChange, dayChangeDollar, vix: state.vix || null, chartBars, updatedAt: new Date().toISOString() });
  } catch(e) { res.json({ error: e.message }); }
});

app.get("/api/qqq", async (req, res) => {
  try {
    const [quote, bars, intradayBars] = await Promise.all([getStockQuote("QQQ"), getStockBars("QQQ", 2), getIntradayBars("QQQ")]);
    const prevClose  = bars.length >= 2 ? bars[bars.length-2].c : null;
    const dayChange  = quote && prevClose ? parseFloat(((quote - prevClose) / prevClose * 100).toFixed(2)) : 0;
    const dayChangeDollar = quote && prevClose ? parseFloat((quote - prevClose).toFixed(2)) : 0;
    const chartBars  = (intradayBars || []).slice(-60).map(b => ({ t: b.t, c: b.c, o: b.o }));
    res.json({ price: quote ? parseFloat(quote.toFixed(2)) : null, prevClose: prevClose ? parseFloat(prevClose.toFixed(2)) : null, dayChange, dayChangeDollar, chartBars, updatedAt: new Date().toISOString() });
  } catch(e) { res.json({ error: e.message }); }
});

app.get("/api/health", (req, res) => {
  const lastScan = state.lastScan ? new Date(state.lastScan) : null;
  const msSinceLastScan = lastScan ? Date.now() - lastScan.getTime() : 999999;
  res.json({ status: "ok", uptime: process.uptime(), marketaux: (() => { try { return require("./market").mxUsage(); } catch (_) { return null; } })(), research: (() => { try { return require("./agentSleeve").researchHealth(state); } catch (_) { return null; } })(), wideScreen: (() => { try { return require("./wideScreen").status(state); } catch (_) { return null; } })(), lastScan: state.lastScan, msSinceLastScan, positions: state.positions.length, cash: state.cash, vix: state.vix, marketContext: getScannerState().marketContext, sharpe: calcSharpeRatio(), var95: calcVaR(), mae: calcMAE() });
});

app.post("/api/reset-month", requireSecret, async (req, res) => {
  const fmt = n => '$' + (n||0).toFixed(2);
  state.cash=MONTHLY_BUDGET+state.extraBudget; state.todayTrades=0;
  state.monthStart=new Date().toLocaleDateString(); state.dayStartCash=state.cash;
  state.circuitOpen=true; state.weeklyCircuitOpen=true; state.monthlyProfit=0;
  logEvent("reset",`Month reset - cash: ${fmt(state.cash)}`); res.json({ok:true});
});

app.post("/api/set-budget", requireSecret, async (req, res) => {
  try {
    const { budget } = req.body;
    const newBudget = parseFloat(budget);
    if (!newBudget || isNaN(newBudget) || newBudget < 1000 || newBudget > 1000000) return res.status(400).json({ ok: false, error: "Budget must be between $1,000 and $1,000,000" });
    state.customBudget = newBudget; state.cash = newBudget; state.dayStartCash = newBudget;
    state.weekStartCash = newBudget; state.peakCash = newBudget; state.accountBaseline = newBudget;
    state.alpacaEquity = newBudget; state.monthlyProfit = 0; state.monthStart = new Date().toLocaleDateString();
    await saveStateNow();
    logEvent("reset", `Budget set to $${newBudget.toFixed(2)} - all baselines reset.`);
    res.json({ ok: true, budget: newBudget, message: `Budget set to $${newBudget.toFixed(2)}.` });
  } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post("/api/reset-baseline", requireSecret, async (req, res) => {
  try {
    const acct = await alpacaGet("/account");
    const alpacaEquity  = acct ? parseFloat(acct.equity || acct.portfolio_value || acct.cash || MONTHLY_BUDGET) : MONTHLY_BUDGET;
    const newBaseline   = alpacaEquity > 0 ? alpacaEquity : MONTHLY_BUDGET;
    state.dayStartCash = newBaseline; state.weekStartCash = newBaseline; state.peakCash = newBaseline;
    state.accountBaseline = newBaseline; state.alpacaEquity = newBaseline; state.monthlyProfit = 0;
    state.monthStart = new Date().toLocaleDateString();
    await saveStateNow();
    logEvent("reset", `Baseline reset to $${newBaseline.toFixed(2)} (from Alpaca) - profit-lock cleared.`);
    res.json({ ok: true, newBaseline, message: `Baseline reset to $${newBaseline.toFixed(2)}.` });
  } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post("/api/sync-cash", requireSecret, async (req, res) => {
  // 7/1 (Harrison): on-demand cash resync. The automatic syncCashFromAlpaca() only fires on the
  // market-hours 5-min interval; this forces it now and works after hours too (it's a manual pull).
  // syncCashFromAlpaca sets state.cash from Alpaca /account cash when drift > $1 (and rebaselines on
  // drift > $500); if drift ≤ $1 it's already in sync and applied will be 0.
  try {
    const before = state.cash;
    await syncCashFromAlpaca();
    await saveStateNow();
    const cash    = state.cash;
    const applied = parseFloat((cash - before).toFixed(2));
    logEvent("reset", `[CASH SYNC] Manual resync — APEX $${before.toFixed(2)} → $${cash.toFixed(2)} (Alpaca cash $${(state.alpacaCash||0).toFixed(2)})`);
    res.json({ ok: true, before, cash, applied,
      alpacaCash: state.alpacaCash ?? null, buyingPower: state.alpacaBuyPower ?? null, equity: state.alpacaEquity ?? null });
  } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post("/api/reset-account", requireSecret, async (req, res) => {
  const prevCash = state.cash;
  state.positions = []; state.closedTrades = []; state.tradeJournal = [];
  state.todayTrades = 0; state.monthlyProfit = 0; state.totalRevenue = 0;
  state.cash = MONTHLY_BUDGET; state.dayStartCash = MONTHLY_BUDGET; state.weekStartCash = MONTHLY_BUDGET;
  state.peakCash = MONTHLY_BUDGET; state.accountBaseline = null;
  state._macroReversalAt = null; state._macroReversalCount = 0; state._macroReversalSPY = null;
  state._scanFailures = 0; state._pendingOrder = null;
  state._alpacaDayTradeCount = 0; state._alpacaDayTradesLeft = 3; state.dayTrades = [];
  state._fillQuality = { count: 0, totalSlippage: 0, misses: 0, avgSlippage: 0 };
  state.circuitOpen = true; state.weeklyCircuitOpen = true;
  state.monthStart = new Date().toLocaleDateString();
  state._breadthHistory = []; state._agentRescoreMinute = {};
  state._spiralTracker = { put: 0, call: 0 }; state._spiralActive = null;
  state.scoreBrackets = {}; state.portfolioSnapshots = []; state._avoidUntil = null;
  state._macroDefensiveCooldown = {}; state._agentMacro = null;
  state._agentHealth = { calls: 0, successes: 0, timeouts: 0, parseErrors: 0, lastSuccess: null };
  state.streaks = { currentStreak: 0, currentType: null, maxWinStreak: 0, maxLossStreak: 0 };
  state._portfolioBetaDelta = 0; state._scanIntervals = []; state._avgScanIntervalMs = 0;
  // C1 Sunday 6/8: reset new fields
  state._dailyLossLockActive = false; state._dailyLossLockTriggeredAt = null;
  state._instrumentLossCount = {}; state._weeklyLossLockActive = false;
  state._monthlyLossLockActive = false; state._weeklyRealizedPnL = 0;
  markDirty(); await saveStateNow();
  logEvent("reset", `[V2.5] Clean account reset - previous cash: $${prevCash?.toFixed(2)||'?'} | ARGO state cleared`);
  res.json({ ok: true, message: "Account reset complete." });
});

app.get("/api/report", (req,res) => res.json({report:buildMonthlyReport()}));

app.get("/api/journal/debug", async (req, res) => {
  try {
    const today = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'}).split('/');
    const todayStr = `${today[2]}-${today[0]}-${today[1]}`;
    const entries = await loadJournalDay(todayStr);
    res.json({ today: todayStr, todayEntries: entries.length, redisUrl: process.env.REDIS_URL ? 'configured' : 'MISSING', redisToken: process.env.REDIS_TOKEN ? 'configured' : 'MISSING', stateTradeJournalLegacy: (state.tradeJournal||[]).length });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

function calcCalmarRatio() {
  const trades = state.closedTrades || [];
  if (!trades.length) return null;
  const totalPnL = trades.reduce((s,t) => s + (t.pnl||0), 0);
  const annualized = totalPnL * (252 / Math.max(trades.length, 1));
  const maxDD = Math.min(...trades.map((_,i) => trades.slice(0,i+1).reduce((s,t)=>s+(t.pnl||0),0)));
  return maxDD < 0 ? parseFloat((annualized / Math.abs(maxDD)).toFixed(2)) : null;
}
function calcInformationRatio() {
  const trades = state.closedTrades || [];
  if (trades.length < 5) return null;
  const returns = trades.map(t => (t.pnl||0) / Math.max(t.cost||100, 1));
  const avg = returns.reduce((s,r)=>s+r,0) / returns.length;
  const std = Math.sqrt(returns.reduce((s,r)=>s+(r-avg)**2,0) / returns.length);
  return std > 0 ? parseFloat((avg / std * Math.sqrt(252)).toFixed(2)) : null;
}
function calcAutocorrelation() {
  const trades = state.closedTrades || [];
  if (trades.length < 10) return null;
  const returns = trades.slice(0,20).map(t => (t.pnl||0));
  const n = returns.length - 1;
  const mean = returns.reduce((s,r)=>s+r,0) / returns.length;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) num += (returns[i]-mean)*(returns[i+1]-mean);
  for (let i = 0; i < returns.length; i++) den += (returns[i]-mean)**2;
  return den > 0 ? parseFloat((num/den).toFixed(3)) : null;
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT",  () => gracefulShutdown("SIGINT"));
process.on("SIGHUP",  () => gracefulShutdown("SIGHUP"));
let _lastRejLogAt = 0;
process.on("unhandledRejection", (reason, promise) => {
  console.error("[ERROR] Unhandled rejection:", reason?.message || reason);
  // 10/15: also into the session log, at most once a minute
  if (Date.now() - _lastRejLogAt > 60000) { _lastRejLogAt = Date.now(); try { logEvent("warn", `[ERROR] Unhandled promise rejection: ${String(reason && reason.message || reason).slice(0, 200)}`); } catch (_) {} }
});
// 10/15: an uncaught exception used to kill the process with nothing in the session log. Record it, try to save
// (capped at 6 s), then exit non-zero so Railway restarts it — the same outcome as before, but now visible.
let _crashing = false;
process.on("uncaughtException", async (err) => {
  console.error("[CRASH] Uncaught exception:", err && err.stack || err);
  if (_crashing) return; _crashing = true;
  try {
    state._lastCrash = { bootId: HANDOFF.BOOT_ID, deploy: process.env.RAILWAY_DEPLOYMENT_ID || null, at: Date.now(), msg: String(err && err.message || err).slice(0, 300) };
    logEvent("error", `[CRASH] Uncaught exception — ${String(err && err.stack || err).split("\n").slice(0, 3).join(" | ").slice(0, 400)} — saving and exiting`);
    await Promise.race([Promise.all([redisSave(state).catch(() => {}), saveDailyLogToRedis(false).catch(() => {})]), new Promise(r => setTimeout(r, 6000))]);
  } catch (_) {}
  process.exit(1);
});

initState().then(async () => {
  await restoreBuffersFromRedis();   // repopulate today's log + telemetry buffers after a restart
  // 10/15: BOOT line in the session log. The deploy id tells a deploy (new id) from a restart of the same build (same id).
  // The previous process's own [SHUTDOWN] / [CRASH] line (if it got one) sits just before this in the time-sorted log;
  // neither one there means it was killed without warning (out of memory, or a platform restart).
  try {
    const _dep = (process.env.RAILWAY_DEPLOYMENT_ID || "local").slice(0, 8), _sha = (process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7);
    const _prevDep = state._bootInfo && state._bootInfo.deploy;
    const _fmt = (ms) => ms ? new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }) + " ET" : "never";
    const _ls = state._lastShutdown, _lc = state._lastCrash, _alive = state.lastScan ? Date.parse(state.lastScan) : 0;
    const _prev = HANDOFF.bootNote({ prevBoot: state._bootInfo, lastShutdown: _ls, lastCrash: _lc, lastScanMs: _alive, fmt: _fmt });
    logEvent("scan", `[BOOT] APEX started — deploy ${_dep}${_sha ? " commit " + _sha : ""}${_prevDep ? (_prevDep === _dep ? " (SAME deploy as before: a restart, not a deploy)" : " (NEW deploy)") : ""} | pid ${process.pid} | ${_prev}`);
    state._bootInfo = { deploy: _dep, sha: _sha, at: Date.now(), pid: process.pid, bootId: HANDOFF.BOOT_ID };
    // 11/08: the previous process looks alive -> HOLD (no trading, no Redis saves) until it writes the hand-off mark after its
    // final save, then reload state from Redis and start. 90 s cap: a process killed without warning never writes it.
    if (HANDOFF.overlapSuspected({ lastScan: _alive, lastShutdown: _ls, lastCrash: _lc, sameDeploy: !!_prevDep && _prevDep === _dep }) && REDIS_URL && REDIS_TOKEN) {
      HANDOFF.hold("previous process still alive");
      logEvent("scan", `[HANDOFF] previous process scanned ${((Date.now() - _alive) / 1000).toFixed(0)}s ago and has not shut down — HOLDING (no trades, no saves) until it hands off`);
      const _bootAt = Date.now();
      (async () => {
        const r = await HANDOFF.waitForMark({ read: () => HANDOFF.readMark(redisFetch, REDIS_URL, REDIS_TOKEN), bootAt: _bootAt });
        try {
          const fresh = await redisLoad();
          if (fresh && typeof fresh.cash === "number" && Array.isArray(fresh.positions)) {
            const keep = { _bootInfo: state._bootInfo, _dailyLogBuffer: state._dailyLogBuffer, _telemetryBuffer: state._telemetryBuffer, _outcomeBuffer: state._outcomeBuffer };
            Object.assign(state, fresh, keep);
          }
        } catch (e) { logEvent("warn", `[HANDOFF] state reload failed (${e.message}) — continuing on the boot copy`); }
        HANDOFF.release();
        logEvent("scan", `[HANDOFF] ${r.ok ? `previous process handed off after ${(r.waitedMs / 1000).toFixed(0)}s` : `no hand-off mark after ${(r.waitedMs / 1000).toFixed(0)}s`} — state reloaded (cash $${state.cash}, ${state.positions.length} positions) — trading`);
        markDirty();
      })().catch(e => { HANDOFF.release(); logEvent("error", `[HANDOFF] ${e.message} — released`); });
    }
  } catch (_be) { console.error("[BOOT] line failed:", _be && _be.message); }
  initAgent({
    logFn:               logEvent,
    markDirty:           markDirty,
    saveStateNow:        saveStateNow,
    closePosition:       closePosition,
    isDayTrade:          isDayTrade,
    countRecentDayTrades: countRecentDayTrades,
    getMacroNews:        getMacroNews,
    calcRSI:             calcRSI,
  });

  // 12/28 (L66): THE REPORTS WERE NEVER CONNECTED. initReporting() was defined and imported and never called, so the morning
  // e-mail, the pre-market assessment and the after-hours context ran on stand-ins (macro {}, Fear & Greed 50, no VIX). Two
  // of the three then failed on the empty macro: the pre-market e-mail was never sent and the after-hours context never
  // completed. Connected here: the macro reading, in the form the reports may show (market.js getMacroForReports).
  // NOT connected, on purpose:
  //   getVIX              the reports would then WRITE state.vix every 15 minutes outside market hours, from after-hours VIXY
  //                       quotes, and the scan's VIX logic (anchor, velocity baseline) has never run with that;
  //   getFearAndGreed     nothing in a report shows it, and it would poll CNN all night from the same address the scan uses;
  //   the Claude briefing it is a model call each morning by the old agent, which is switched off (and the monthly cap is Harrison's);
  //   setReportingContext the reports only write to that object (their own copy of macro and Fear & Greed); pointing it at the
  //                       scan's context would let a report overwrite what the scan reads.
  initReporting({ getMacroNews: (opt) => getMacroForReports(state, opt) });

  initReconciler({
    state:             state,
    logFn:             logEvent,
    redisSaveFn:       saveStateNow,
    calcCreditSpreadTP: calcCreditSpreadTP,
    markDirtyFn:       markDirty,
  });

  // 11/02 (Harrison): STOCKS-IN-PLAY share sleeve (stocksInPlay.js). Runs its own clock every 5s: 9:00 universe, 9:35 scan +
  // stop entries, protective stops on fills, exit 2 min before the close, ideal replay after the close. Started only after
  // state has loaded so a restart resumes the day's orders instead of re-placing them.
  try {
    const SIP = require('./stocksInPlay');
    if (SIP.CFG.ENABLED) {
      setInterval(() => { if (isShuttingDown || HANDOFF.isHeld()) return; SIP.tick({ state, logEvent, markDirty, saveNow: saveStateNow }).catch(e => logEvent("error", `[SIP] ${e.message}`)); }, 5000);   // 11/08: hand-off gate
      logEvent("scan", `[SIP] stocks-in-play sleeve ON — mode ${SIP.CFG.MODE.toUpperCase()}, sleeve $${SIP.CFG.SLEEVE_USD.toLocaleString()}`);
    }
  } catch (e) { logEvent("error", `[SIP] could not start: ${e.message}`); }

  // 11/25 (Harrison): QQQ intraday momentum on shares (qqqMomentum.js). Own 5 s clock, half-hour checks 10:00-15:30 ET.
  try {
    const QMOM = require('./qqqMomentum');
    if (QMOM.CFG.ENABLED) {
      setInterval(() => { if (isShuttingDown || HANDOFF.isHeld()) return; QMOM.tick({ state, logEvent, markDirty, saveNow: saveStateNow }).catch(e => logEvent("error", `[QMOM] ${e.message}`)); }, 5000);
      logEvent("scan", `[QMOM] QQQ intraday momentum sleeve ON — mode ${QMOM.CFG.MODE.toUpperCase()}, ${Math.round(QMOM.CFG.NOTIONAL_PCT * 100)}% of equity per position`);
    }
  } catch (e) { logEvent("error", `[QMOM] could not start: ${e.message}`); }

  // 12/29 (Harrison): the wide screen (wideScreen.js), a prototype. Own 5 s clock; it acts once a minute and reads bars only.
  try {
    const WS = require('./wideScreen');
    if (WS.CFG.ENABLED) {
      setInterval(() => { if (isShuttingDown || HANDOFF.isHeld()) return; WS.tick({ state, logEvent, markDirty }).catch(e => logEvent("warn", `[WIDE-SCREEN] ${e.message}`)); }, 5000);
      logEvent("scan", `[WIDE-SCREEN] ON - ${WS.SYMS.length} large caps in ${Object.keys(WS.GROUPS).length} sectors, once a minute: names those trading at ${WS.CFG.RVOL_MIN}x the list's volume; no order, no model call; its names are ${require('./constants').AGENT_SLEEVE_WIDE !== false ? "offered to the agent sleeve" : "NOT offered to the agent sleeve (shadow)"}`);
    }
  } catch (e) { logEvent("error", `[WIDE-SCREEN] could not start: ${e.message}`); }

  // 12/10 (Harrison): the agent sleeve (agentSleeve.js). Own 5 s clock; a model decision on every 5-minute bar 9:40-15:50 ET.
  // 12/11: it is handed closePosition so it can close its own option; its option ENTRIES are made by the scan (scanner.js).
  try {
    const AGS = require('./agentSleeve');
    if (AGS.CFG.ENABLED) {
      setInterval(() => { if (isShuttingDown || HANDOFF.isHeld()) return; AGS.tick({ state, logEvent, markDirty, saveNow: saveStateNow, closePosition }).catch(e => logEvent("error", `[AGENT-SLEEVE] ${e.message}`)); }, 5000);
      logEvent("scan", `[AGENT-SLEEVE] ON — mode ${AGS.CFG.MODE.toUpperCase()}, shares in ${AGS.CFG.UNIVERSE.join("/")}${AGS.CFG.STOCKS_ENABLED ? " and " + AGS.CFG.STOCKS.length + " stocks" : ""}${AGS.CFG.OPT_ENABLED ? ", up to " + AGS.CFG.OPT_MAX_POS + " option positions on " + AGS.CFG.OPT_ON.join("/") + (typeof AGS.optOn === "function" && AGS.optOn().length > AGS.CFG.OPT_ON.length ? " and " + (AGS.optOn().length - AGS.CFG.OPT_ON.length) + " stocks" : "") : ""}, a shared budget of ${Math.round(AGS.CFG.NOTIONAL_PCT * 100)}% of equity, decisions ${AGS.CFG.MODEL} (${AGS.CFG.EFFORT}), plan and review ${AGS.CFG.PLAN_MODEL}`);
    }
  } catch (e) { logEvent("error", `[AGENT-SLEEVE] could not start: ${e.message}`); }

  app.listen(PORT, () => {
    console.log(`APEX running on port ${PORT}`);
    console.log(`Alpaca key:  ${ALPACA_KEY?"SET":"NOT SET"}`);
    console.log(`Gmail:       ${GMAIL_USER||"NOT SET"}`);
    console.log(`Resend:      ${RESEND_API_KEY?"SET":"NOT SET - email disabled"}`);
    console.log(`Claude Agent:${ANTHROPIC_API_KEY?"SET":"NOT SET - using keyword fallback"}`);
    console.log(`Redis:       ${REDIS_URL?"SET":"NOT SET - using file fallback"}`);
    console.log(`Budget:      $${state.cash} | Floor: $${CAPITAL_FLOOR}`);
    console.log(`Positions:   ${state.positions.length} open`);
    console.log(`Trades:      ${(state.closedTrades||[]).length} closed trades in history`);
    // C1 Sunday 6/8 — feature flag boot log (added by deployment)
    // BUILD BANNER (6/16): self-report the live resolved model string + build tag so deploys are
    // verifiable from the first log line instead of waiting for a 404. Fresh require reads the
    // constants.js value that is ACTUALLY in this build.
    const _liveModel = require('./constants').ANTHROPIC_MODEL;
    console.log(`[BUILD] model=${_liveModel} | near-miss=on | deployed=${new Date().toISOString()}`);
  });
}).catch(e => {
  console.error("[BOOT] initState failed — Redis unreachable or corrupt:", e.message);
  app.listen(PORT, () => console.log(`ARGO running (degraded — Redis failed at boot)`));
  setInterval(() => runScan(), 10000);
});

// Backtest endpoints
app.post("/api/backtest", async (req, res) => {
  try {
    const { ticker="SPY", optionType="put", startDate, endDate, minScore=70, holdDays=5, takeProfitPct=0.50, stopLossPct=0.35, capital=10000 } = req.body || {};
    if (!startDate || !endDate) return res.status(400).json({ error: "startDate and endDate required (YYYY-MM-DD)" });
    const start = new Date(startDate); const end = new Date(endDate);
    const daysDiff = (end - start) / (1000 * 60 * 60 * 24);
    if (daysDiff < 30)  return res.status(400).json({ error: "Date range must be at least 30 days" });
    if (daysDiff > 730) return res.status(400).json({ error: "Date range cannot exceed 2 years" });
    const { maxPositions=3, putOnly=false, callSizeMult=1.0 } = req.body || {};
    const result = await runBacktest({ ticker, optionType, startDate, endDate, minScore: parseInt(minScore), holdDays: parseInt(holdDays), takeProfitPct: parseFloat(takeProfitPct), stopLossPct: parseFloat(stopLossPct), capital: parseFloat(capital), maxPositions: parseInt(maxPositions), putOnly: Boolean(putOnly), callSizeMult: parseFloat(callSizeMult), useSpread: req.body.useSpread !== false, useRegimeB: req.body.useRegimeB !== false, spreadWidth: req.body.spreadWidth ? parseFloat(req.body.spreadWidth) : null });
    res.json(result);
  } catch(e) { logEvent("error", `[BACKTEST] Error: ${e.message}`); res.status(500).json({ error: e.message }); }
});

app.post("/api/backtest/stress", async (req, res) => {
  try {
    const { ticker="SPY", optionType="put", capital=10000 } = req.body || {};
    const scenarios = [
      { name: "COVID Crash (Feb-Apr 2020)", startDate: "2020-01-15", endDate: "2020-04-30" },
      { name: "Rate Hike Selloff (2022)",   startDate: "2022-01-03", endDate: "2022-10-15" },
      { name: "SVB Crisis (Mar 2023)",       startDate: "2023-02-01", endDate: "2023-04-30" },
      { name: "Aug 2024 Vol Spike",          startDate: "2024-07-01", endDate: "2024-09-30" },
      { name: "Tariff Sell-off (Mar 2025)",  startDate: "2025-02-01", endDate: "2025-04-01" },
    ];
    const results = [];
    for (const s of scenarios) {
      const r = await runBacktest({ ticker, optionType, capital, minScore: 70, holdDays: 5, takeProfitPct: 0.50, stopLossPct: STOP_LOSS_PCT, ...s });
      results.push({ scenario: s.name, ...r.summary });
    }
    res.json({ ticker, optionType, stressTests: results });
  } catch(e) { logEvent("error", `[BACKTEST/STRESS] Error: ${e.message}`); res.status(500).json({ error: e.message }); }
});

app.post('/api/force-entry', async (req, res) => {
  if (!IS_PAPER_ACCOUNT) return res.status(403).json({ error: 'force-entry disabled in live trading' });
  const { ticker, optionType, confirm } = req.body || {};
  if (!confirm) return res.status(400).json({ error: 'must include confirm:true in body' });
  if (!ticker || !optionType) return res.status(400).json({ error: 'ticker and optionType required' });
  if (!['put','call'].includes(optionType)) return res.status(400).json({ error: 'optionType must be put or call' });
  const stock = WATCHLIST.find(s => s.ticker === ticker);
  if (!stock) return res.status(400).json({ error: `${ticker} not in WATCHLIST` });
  if (!stock.isIndex) return res.status(400).json({ error: `${ticker} is not an index instrument` });
  const _lastForce = state._lastForceEntry || 0;
  if (Date.now() - _lastForce < 30000) return res.status(429).json({ error: `Rate limited — wait ${Math.ceil((30000-(Date.now()-_lastForce))/1000)}s` });
  state._lastForceEntry = Date.now();
  try {
    logEvent("scan", `[FORCE ENTRY] ${ticker} ${optionType} — bypassing score/R/R gates — PIPELINE TEST`);
    const price = await getStockQuote(ticker);
    if (!price) return res.status(500).json({ error: 'could not fetch live price from Alpaca' });
    const rb = getRegimeRulebook(state);
    const pos = await executeCreditSpread(stock, price, 99, ['[FORCE ENTRY] pipeline test'], state.vix || 25, optionType, 0.5, rb.spreadParams);
    if (pos) {
      const orderId = state._pendingOrder?.orderId || '?';
      const credit  = state._pendingOrder?.netCredit || state._pendingOrder?.premium || '?';
      logEvent("scan", `[FORCE ENTRY] ✅ ${ticker} order submitted — orderId:${orderId}`);
      if (!state._forceEntries) state._forceEntries = [];
      state._forceEntries.push({ ticker, optionType, ts: Date.now(), orderId });
      markDirty();
      res.json({ success: true, message: 'Order submitted — awaiting fill.', orderId, credit });
    } else {
      res.json({ success: false, reason: 'executeCreditSpread returned null — check server log.' });
    }
  } catch(e) {
    logEvent("error", `[FORCE ENTRY] Error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});
