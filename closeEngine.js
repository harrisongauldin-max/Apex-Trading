// closeEngine.js — ARGO V3.2
// Position closing, partial closes, and order confirmation.
'use strict';

let dryRunMode = false; // set by scanner via setDryRunMode()
function setDryRunMode(v) { dryRunMode = v; }

// Local copies from risk.js — avoids circular risk→execution→closeEngine→risk
function isDayTrade(pos) {
  if (!pos || !pos.openDate) return false;
  if (pos.dteLabel && pos.dteLabel.includes('RECONCIL')) return false;
  const etOptions = { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" };
  const openDay   = new Date(pos.openDate).toLocaleDateString("en-US", etOptions);
  const today     = new Date().toLocaleDateString("en-US", etOptions);
  return openDay === today;
}

function recordDayTrade(pos, reason) {
  if (!state.dayTrades) state.dayTrades = [];
  state.dayTrades.push({
    ticker:    pos.ticker,
    openTime:  pos.openDate,
    closeTime: new Date().toISOString(),
    reason,
    pnl:       0,
  });
  if (state.dayTrades.length > 20) state.dayTrades = state.dayTrades.slice(-20);
  const count = countRecentDayTrades();
  logEvent("warn", `PDT: Day trade recorded for ${pos.ticker} — ${count}/${PDT_LIMIT} in rolling 5-day window`);
  if (count >= PDT_LIMIT) {
    logEvent("warn", `PDT LIMIT REACHED (${count}/${PDT_LIMIT}) — no new same-day CLOSES until window resets. New entries still allowed.`);
  }
}
const WEEKLY_DD_LIMIT = 0.25;
const FAST_PROFIT_PCT = 0.65;

const { alpacaGet, alpacaPost, alpacaDelete } = require('./broker');
const { state, logEvent, markDirty, saveStateNow,
        writeJournalEntry, updateJournalExit,
        loadJournalDay, saveJournalDay } = require('./state');
const { calcCreditSpreadTP, realizedPnL ,
  openRisk, totalCap
}     = require('./signals');
const { STOP_LOSS_PCT, TAKE_PROFIT_PCT, PDT_PROFIT_EXIT,
        PDT_STOP_LOSS, FAST_STOP_PCT, MONTHLY_BUDGET,
  ALPACA_KEY, BONUS_AMOUNT, MS_PER_DAY, PDT_LIMIT, PDT_RULE_ACTIVE, REVENUE_THRESHOLD, WATCHLIST,
  TRAIL_ACTIVATE_PCT,
  // C1 Sunday 6/8
  DAILY_LOSS_LOCK_THRESHOLD, DAILY_LOSS_LOCK_MIN_SCORE,
  INSTRUMENT_LOSS_LIMIT, INSTRUMENT_LOSS_MIN_SCORE, LOSS_THRESHOLD_FOR_COUNTER,
  NON_COUNTING_EXIT_REASONS,
  WEEKLY_LOSS_LIMIT, MONTHLY_LOSS_LIMIT,
  OUTCOME_TABLE_ENABLED = false,
}  = require('./constants');
const { recordOutcome } = require('./outcomes');

// 7/31: how long to wait for a close order to actually FILL before cancelling it and
// preserving the position. Declared here, at the top, deliberately — it is consumed inside
// _doClosePosition several hundred lines below, and a module-level const that sits after its
// consumer only works because function bodies run after module load. Keep it above.
const CLOSE_FILL_TIMEOUT_MS = 20000;
const { countRecentDayTrades } = require('./risk');

// 8/05: shared close-fill confirmation. The full-close path (_doClosePosition, ~L236) has always
// polled for a real fill before booking, but closeNContracts and the naked partialClose booked
// cash + reduced contracts on the order-ID alone — the exact "CLOSED on paper while Alpaca still
// holds the contracts" bug the full-close fix was written to prevent (a limit sell at the bid can
// sit unfilled all day). This helper mirrors that logic for the partial paths: returns the fill
// price on success; cancels the working order and returns null on timeout/reject so the caller
// preserves state and retries next scan.
async function _confirmCloseFill(resp, label) {
  if (resp && resp.status === "filled" && parseFloat(resp.filled_avg_price || 0) > 0) {
    return parseFloat(parseFloat(resp.filled_avg_price).toFixed(2));
  }
  const _start = Date.now();
  while ((Date.now() - _start) < CLOSE_FILL_TIMEOUT_MS) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      const _poll = await alpacaGet(`/orders/${resp.id}`);
      if (_poll && _poll.status === "filled" && parseFloat(_poll.filled_avg_price || 0) > 0) {
        logEvent("partial", `${label} fill confirmed @ $${parseFloat(_poll.filled_avg_price).toFixed(2)} (${((Date.now()-_start)/1000).toFixed(1)}s)`);
        return parseFloat(parseFloat(_poll.filled_avg_price).toFixed(2));
      }
      if (_poll && ["canceled","expired","rejected"].includes(_poll.status)) {
        logEvent("warn", `${label} order ${resp.id} ${_poll.status} — position preserved`);
        return null;
      }
    } catch(_pe) { logEvent("warn", `${label} fill poll error: ${_pe.message}`); break; }
  }
  try {
    await alpacaDelete(`/orders/${resp.id}`);
    logEvent("warn", `[CLOSE-UNFILLED] ${label} order ${resp.id} did not fill in ${CLOSE_FILL_TIMEOUT_MS/1000}s — CANCELLED, position preserved and will retry`);
  } catch(_ce) {
    logEvent("error", `[CLOSE-UNFILLED] ${label} could not cancel order ${resp.id}: ${_ce.message} — ORDER MAY STILL BE WORKING, check Alpaca`);
  }
  return null;
}

// 10/27 (Harrison): EXECUTION AT THE MID — passive sell rungs for NON-URGENT exits (midExec.exitSteps).
// Runs BEFORE the existing sell-at-bid order. Each rung: limit sell, poll, cancel, re-read (same cancel race as
// every other order here). Returns {filled, price, idx} | {partial, qty} | null (nothing filled -> caller runs the
// old bid order unchanged). A partial fill stops everything for this scan: the reconciler syncs the remaining
// quantity and the next scan re-sells it — never a second full-size sell on top of a partial.
async function _passiveSell(sym, qty, steps, label) {
  const MX = require("./midExec");
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    let resp;
    try {
      resp = await alpacaPost("/orders", { symbol: sym, qty, side: "sell", type: "limit", time_in_force: "day",
        limit_price: st.price, position_intent: "sell_to_close",
        client_order_id: `apex-x-${sym}-${Date.now()}-p${i + 1}`.slice(0, 48) });
    } catch (e) { logEvent("warn", `[EXEC] ${label} passive rung ${i + 1} error: ${e.message} — falling back to bid`); return null; }
    if (!resp || !resp.id) { logEvent("warn", `[EXEC] ${label} passive rung ${i + 1} rejected: ${JSON.stringify(resp)?.slice(0, 120)} — falling back to bid`); return null; }
    if (resp.status === "filled" && parseFloat(resp.filled_avg_price || 0) > 0)
      return { filled: true, price: parseFloat(parseFloat(resp.filled_avg_price).toFixed(2)), idx: i };
    const t0 = Date.now();
    let done = false;
    while (!done && Date.now() - t0 < st.timeoutMs) {
      await new Promise(r => setTimeout(r, MX.cfg.pollMs));
      try {
        const p = await alpacaGet(`/orders/${resp.id}`);
        if (p && p.status === "filled" && parseFloat(p.filled_avg_price || 0) > 0)
          return { filled: true, price: parseFloat(parseFloat(p.filled_avg_price).toFixed(2)), idx: i };
        if (p && ["canceled", "expired", "rejected"].includes(p.status)) done = true;
      } catch (_) { done = true; }
    }
    let cancelErr = null;
    try { await alpacaDelete(`/orders/${resp.id}`); } catch (e) { cancelErr = e; }
    try {
      await new Promise(r => setTimeout(r, MX.cfg.cancelSettleMs));
      const fin = await alpacaGet(`/orders/${resp.id}`);
      const fq = fin ? parseInt(fin.filled_qty || 0) : 0;
      if (fin && fq >= qty && parseFloat(fin.filled_avg_price || 0) > 0) {
        logEvent("trade", `[EXEC] ${label} rung ${i + 1} FILLED during cancel @ $${parseFloat(fin.filled_avg_price).toFixed(2)} — recording, no second sell`);
        return { filled: true, price: parseFloat(parseFloat(fin.filled_avg_price).toFixed(2)), idx: i };
      }
      if (fq > 0) { logEvent("warn", `[EXEC-PARTIAL] ${label} rung ${i + 1} filled ${fq}/${qty} — stopping; reconciler syncs, next scan sells the rest`); return { partial: true, qty: fq }; }
    } catch (e) {
      // can't confirm the final state: do NOT send another sell on top of a possibly-working order
      logEvent("warn", `[EXEC] ${label} rung ${i + 1} post-cancel check failed: ${e.message} — position preserved, retry next scan`);
      return { partial: true, qty: 0 };
    }
    if (cancelErr) { logEvent("error", `[EXEC] ${label} could not cancel rung ${i + 1} order ${resp.id}: ${cancelErr.message} — position preserved, check Alpaca`); return { partial: true, qty: 0 }; }
  }
  return null;
}

// 10/28 (Harrison, "cost leaks"): FRESH QUOTE FOR EVERY SELL. pos.bid comes from the last exit scan and was up to
// 29s old on 10/27. A limit at a stale bid in a falling market never fills: 10/27 10:39 SPY 767P sold at the old
// $6.92, sat 20s unfilled, was cancelled and sold next scan at $6.78 (-$14). Fetch the live quote right before
// pricing the order (and again after the passive mid rungs miss). On any failure this returns null and the old
// cached bid is used exactly as before.
async function _freshQuote(sym) {
  try {
    const { OPTION_FEED, ALPACA_OPT_SNAP } = require("./constants");
    const data = await alpacaGet(`/options/snapshots?symbols=${sym}&feed=${OPTION_FEED}`, ALPACA_OPT_SNAP);
    const snap = data && data.snapshots && data.snapshots[sym];
    const q = snap && (snap.latestQuote || snap.latest_quote || {});
    const bid = parseFloat((q && (q.bp || q.bid_price)) || 0), ask = parseFloat((q && (q.ap || q.ask_price)) || 0);
    return bid > 0 && ask >= bid ? { bid, ask } : null;
  } catch (_) { return null; }
}
function _applyQuote(pos, fq) {
  if (!fq) return false;
  pos.bid = fq.bid; pos.ask = fq.ask; pos._bidAt = Date.now();
  return true;
}

// ─── Injected dependencies ───────────────────────────────────────
let _dryRunMode    = false;
let _getOptionsPrice = async () => 0;
let _sendAlert     = async () => {};
let _fmt           = (n) => '$' + (n||0).toFixed(2);

function initCloseEngine({ dryRunMode, getOptionsPrice, sendAlert, fmt } = {}) {
  if (dryRunMode !== undefined) _dryRunMode = dryRunMode;
  if (getOptionsPrice) _getOptionsPrice = getOptionsPrice;
  if (sendAlert) _sendAlert = sendAlert;
  if (fmt) _fmt = fmt;
}

async function syncCashFromAlpaca() {
  if (!ALPACA_KEY) return;
  try {
    // 11/25: the QQQ momentum sleeve holds ~50% of equity in shares. A cash reading taken while one of its orders is between
    // the broker and its book is off by the whole position (it would read as a -$40k day, or lift peakCash by $40k), so that
    // reading is skipped; the next sync (5 min, or the next option close) takes a clean one.
    let _qm = null, _qmSeq = 0;
    try { _qm = require('./qqqMomentum'); _qmSeq = _qm.flightSeq(); } catch (_) { _qm = null; }
    // 12/1: what the share sleeves have done to cash is read from the BROKER's own share positions, once before and once
    // after the account reading. Found 12/1 at 10:00:11 ET: a resting WTRG sell-stop had filled 22 shares at Alpaca, the
    // stocks book did not record it for another 45 s, so the book-based adjustment missed $1,001 of short proceeds; cash
    // read $1,001 high, the >$500 branch re-based on it, and the next sync took it back out. A sleeve's book only learns
    // of a fill at its next tick; the broker's position list has it at once. Signed cost of the shares held = what a long
    // spent (+) or a short received (−). null = the list could not be read.
    const _shareAdjAtBroker = async () => {
      const ps = await alpacaGet("/positions");
      if (!Array.isArray(ps)) return null;
      let a = 0;
      // 12/11: the agent sleeve's own option positions (agentSleeve.ownsOption) are not in this book either, so their cost is
      // backed out like the share sleeves': a long option spent cash, a short one received it. One contract is 100 shares.
      const _agOwns = (sym) => { try { return require('./agentSleeve').ownsOption(state, sym); } catch (_) { return false; } };
      for (const p of ps) {
        if (!p) continue;
        const _opt = /\d{6}[CP]\d{8}$/.test(String(p.symbol || ""));
        if (_opt && !_agOwns(p.symbol)) continue;                                  // an option: the options book's own
        const q = parseFloat(p.qty), px = parseFloat(p.avg_entry_price);
        if (!isFinite(q) || !isFinite(px) || !q) continue;
        a += (q < 0 || p.side === "short" ? -1 : 1) * Math.abs(q) * px * (_opt ? 100 : 1);
      }
      return +a.toFixed(2);
    };
    const _adjBefore = await _shareAdjAtBroker();
    const acct = await alpacaGet("/account");
    if (!acct || !acct.cash) return;
    if (_qm && (_qm.inFlight(state) || _qm.flightSeq() !== _qmSeq)) return;
    const _adjAfter = _adjBefore == null ? null : await _shareAdjAtBroker();
    // the share positions changed while the account was being read: a fill landed in between, so this cash figure and
    // either position list may not belong together. Skip it; the next sync (5 min, or the next option close) is clean.
    if (_adjBefore != null && _adjAfter != null && Math.abs(_adjBefore - _adjAfter) > 0.01) return;
    // 11/02: the stocks-in-play share sleeve moves Alpaca cash by its notional (a long spends it, a short receives it).
    // Back that out so options sizing, heat, the capital floor and peakCash see the same cash they would without it.
    let _sipAdj = 0;
    if (_adjBefore != null && _adjAfter != null) _sipAdj = _adjAfter;
    else {                                              // position list unreadable: the sleeves' own books, as before 12/1
      try { _sipAdj = require('./stocksInPlay').cashAdjustment(state) || 0; } catch (_) { _sipAdj = 0; }
      try { _sipAdj += require('./qqqMomentum').cashAdjustment(state) || 0; } catch (_) {}   // 11/25: the QQQ momentum sleeve's shares, same treatment
      try { _sipAdj += require('./agentSleeve').cashAdjustment(state) || 0; } catch (_) {}   // 12/10: the agent sleeve's SPY shares, same treatment
    }
    const alpacaCash      = parseFloat((parseFloat(acct.cash) + _sipAdj).toFixed(2));
    state._sipCashAdj     = _sipAdj;
    const alpacaBuyPower  = parseFloat(acct.buying_power || acct.cash);
    const alpacaOptBP     = parseFloat(acct.options_buying_power || acct.buying_power || acct.cash);
    state.alpacaCash      = alpacaCash;
    state.alpacaBuyPower  = alpacaBuyPower;
    state.alpacaOptBP     = alpacaOptBP;
    const alpacaEquity    = parseFloat(acct.equity || acct.portfolio_value || alpacaCash);
    if (alpacaEquity > 0) state.alpacaEquity = alpacaEquity;
    if (acct.pattern_day_trader !== undefined) {
      state._patternDayTrader = acct.pattern_day_trader;
    }
    if (!state.accountBaseline) state.accountBaseline = alpacaCash;
    const hasCustomBudget = state.customBudget && state.customBudget > 0 && state.customBudget !== MONTHLY_BUDGET;
    const drift = Math.abs(alpacaCash - state.cash);
    if (drift > 1.00) {
      if (drift > 500) {
        logEvent("scan", `[CASH SYNC] Drift $${drift.toFixed(2)} — syncing all baselines to Alpaca: $${alpacaCash.toFixed(2)}`);
        state.dayStartCash  = state.dayStartCash  || alpacaCash;
        state.weekStartCash = state.weekStartCash || alpacaCash;
        state.peakCash      = Math.max(state.peakCash || 0, alpacaCash);
        state.cash          = alpacaCash;
        markDirty();
      } else {
        logEvent("scan", `[CASH SYNC] Alpaca: $${alpacaCash.toFixed(2)} | APEX: $${state.cash.toFixed(2)} | drift: $${drift.toFixed(2)} — syncing`);
        state.cash = alpacaCash;
        markDirty();
      }
    }
  } catch(e) {}
}

const _closingInProgress = new Set();

async function closePosition(ticker, reason, exitPremium = null, contractSym = null, opts = {}) {
  const mutexKey = contractSym || ticker;
  if (_closingInProgress.has(mutexKey)) {
    logEvent("warn", `${ticker} close already in-flight (mutex) — skipping concurrent close (${reason})`);
    return;
  }
  _closingInProgress.add(mutexKey);
  try {
    return await _doClosePosition(ticker, reason, exitPremium, contractSym, opts);
  } finally {
    _closingInProgress.delete(mutexKey);
  }
}

async function _doClosePosition(ticker, reason, exitPremium = null, contractSym = null, opts = {}) {
  try {
    const idx = contractSym
      ? state.positions.findIndex(p => p.contractSymbol === contractSym || p.buySymbol === contractSym)
      : state.positions.findIndex(p => p.ticker === ticker);
    if (idx === -1) return;
    const pos  = state.positions[idx];
    if (pos._closingSubmitted) {
      logEvent("warn", `${ticker} close already submitted this scan — skipping duplicate`);
      return;
    }
    pos._closingSubmitted = true;

    var alpacaCloseOk = _dryRunMode;
  const mult = pos.partialClosed ? 0.5 : 1.0;

  let ep;
  // 8/17: TAG THE PROVENANCE OF ep. It resolves through four tiers — caller-supplied, live quote,
  // cached price, and finally a SYNTHETIC estimate (pos.premium * (1 + stopPct)). The outcome row
  // derives brokerPnl from ep, so without this tag a tier-4 estimate would produce a "broker truth"
  // figure computed from the same fabricated price the journal uses — pnlDelta would read 0 and the
  // reconciliation would look clean on a trade where BOTH numbers are invented. Overwritten to
  // "fill" below if the sell order actually fills.
  let _epSrc = "unknown";
  if (exitPremium !== null) {
    ep = exitPremium; _epSrc = "caller";
  } else {
    if (pos.contractSymbol) {
      const realP = await _getOptionsPrice(pos.contractSymbol);
      if (realP) { ep = realP; _epSrc = "quote"; }
    }
    if (!ep && pos.currentPrice && pos.currentPrice > 0) {
      ep = pos.currentPrice; _epSrc = "cached";
    }
    if (!ep) {
      const g = reason === "stop"        ? -STOP_LOSS_PCT
              : reason === "fast-stop"   ? -FAST_STOP_PCT
              : reason === "target"      ? TAKE_PROFIT_PCT
              : reason === "trail"       ? TRAIL_ACTIVATE_PCT
              : reason === "expiry-roll" ? 0.15
              : reason === "fast-profit" ? FAST_PROFIT_PCT
              : 0;
      ep = parseFloat((pos.premium * (1 + g)).toFixed(2)); _epSrc = "ESTIMATED";
      logEvent("warn", `${pos.ticker} using estimated exit price (no real data available) | reason:${reason} | ep:$${ep}`);
    }
  }
  ep = parseFloat(ep.toFixed(2));
  const contractsToSell = pos.contracts === 1 ? 1 : Math.max(1, Math.floor(pos.contracts * mult));
  // 8/18: these are PROVISIONAL — computed on the pre-fill exit estimate so the dry-run branch and
  // the order-sizing below have numbers to work with. They are recomputed from the ACTUAL FILL
  // once the sell confirms (see the recompute block after the close-order handling). Declared
  // `let` for that reason.
  let ev   = parseFloat((ep * 100 * contractsToSell).toFixed(2));
  let costBasis = parseFloat((pos.premium * 100 * contractsToSell).toFixed(2));
  const NAKED_ONLY = true;
  if (NAKED_ONLY) { pos.isCreditSpread = false; pos.isSpread = false; }   // APEX is naked-only — neutralize any phantom spread flag so P&L/cash/tradeType all use the naked path (the credit formula inverts the sign)
  let pnl;
  if (pos.isCreditSpread) {
    pnl = parseFloat(((pos.premium - ep) * 100 * contractsToSell).toFixed(2));
  } else {
    pnl = parseFloat((ev - costBasis).toFixed(2));
  }
  let pct    = pos.isCreditSpread
    ? ((pnl / (pos.maxProfit || (pos.premium * 100 * pos.contracts))) * 100).toFixed(1)
    : ((pnl / (pos.cost * mult)) * 100).toFixed(1);
  let nr     = state.totalRevenue + (pnl > 0 ? pnl : 0);
  let bonus  = state.totalRevenue < REVENUE_THRESHOLD && nr >= REVENUE_THRESHOLD;

  if (_dryRunMode) {
    logEvent("dryrun", `WOULD CLOSE ${ticker} | reason:${reason} | exit:$${ep} | P&L:${pnl>=0?"+":""}$${pnl.toFixed(2)} (${pct}%)`);
    pos._dryRunWouldClose = true;
    return;
  }

  const closeQty = contractsToSell;
  const heldSeconds = (Date.now() - new Date(pos.openDate).getTime()) / 1000;
  // 9/16 (Harrison): a straddle-orphan is a FORCED risk close of a mistakenly-naked leg — it must NOT be
  // blocked by the 60s wash-trade guard, or the naked directional leg stays open for a full minute (the exact
  // -$929 exposure the orphan mechanism exists to prevent). A same-minute close of a half-filled hedge is
  // risk management, not a wash sale. Exempt it (and any explicit force-close via opts.forceClose).
  const _forceClose = reason === "straddle-orphan" || (opts && opts.forceClose === true);
  const alpacaCloseAllowed = heldSeconds >= 60 || _forceClose;
  if (!alpacaCloseAllowed) logEvent("warn", `${ticker} held only ${heldSeconds.toFixed(0)}s - skipping Alpaca close order to avoid wash trade`);
  else if (_forceClose && heldSeconds < 60) logEvent("scan", `${ticker} force-close (${reason}) — bypassing 60s wash guard (naked-leg risk > wash concern)`);
  if (!pos.isSpread && closeQty > 0 && !_dryRunMode && alpacaCloseAllowed) {
    const isShortLeg = !!(pos.sellSymbol && !pos.buySymbol);
    const closeSym   = pos.contractSymbol || pos.buySymbol || pos.sellSymbol;

    if (!closeSym) {
      logEvent("warn", `${ticker} cannot close - no contract symbol on position`);
    } else {
      try {
        let closeBody;
        if (isShortLeg) {
          closeBody = {
            symbol:          closeSym,
            qty:             closeQty,
            side:            "buy",
            type:            "market",
            time_in_force:   "day",
            position_intent: "buy_to_close",
          };
        } else {
          { const _qOld = pos.bid; if (_applyQuote(pos, await _freshQuote(closeSym)) && Math.abs(pos.bid - _qOld) >= 0.01) logEvent("scan", `[EXEC] ${ticker} ${closeSym} fresh quote bid $${pos.bid.toFixed(2)} (cached $${(+_qOld || 0).toFixed(2)})`); }
          let bidPrice = parseFloat((pos.bid > 0 ? pos.bid : ep * 0.98).toFixed(2));
          // 10/28: FINAL flatten pass — price a few cents UNDER the live bid so the sell is marketable and fills at
          // the best bid even if it ticks down while the order travels (a sell limit below the bid fills AT the bid).
          if (opts && opts.aggressive) bidPrice = Math.max(0.01, parseFloat((bidPrice - Math.max(0.05, bidPrice * 0.03)).toFixed(2)));
          closeBody = {
            symbol:          closeSym,
            qty:             closeQty,
            side:            "sell",
            type:            "limit",
            time_in_force:   "day",
            limit_price:     bidPrice,
            position_intent: "sell_to_close",
          };
        }
        // 10/27: EXECUTION AT THE MID — non-urgent sleeve exits try mid -> halfway first (midExec.js).
        // Stops / flatten / forced closes get [] here and go straight to the bid exactly as before.
        let _pv = null;
        const _MX = require("./midExec");
        const _pvSteps = (isShortLeg || (opts && opts.aggressive)) ? [] : _MX.exitSteps(reason, pos.bid, pos.ask, pos._bidAt);
        if (_pvSteps.length) {
          const _qb = pos.bid, _qa = pos.ask;
          _pv = await _passiveSell(closeSym, closeQty, _pvSteps, `${ticker} ${reason}`);
          if (_pv && _pv.filled) {
            ep = _pv.price; _epSrc = "fill"; alpacaCloseOk = true;
            logEvent("trade", _MX.execLine("SELL", ticker, closeSym, _qb, _qa, ep, _pv.idx, _pvSteps.length + 1, _pvSteps[_pv.idx].label) + ` | reason:${reason}`);
          } else if (!_pv) {
            // 10/28: re-price the fallback at the bid AS IT IS NOW, not as it was before the ~10s of passive rungs
            if (_applyQuote(pos, await _freshQuote(closeSym))) closeBody.limit_price = parseFloat(pos.bid.toFixed(2));
            logEvent("scan", `[EXEC] ${ticker} SELL ${closeSym} no passive fill (${_pvSteps.map(x => x.price.toFixed(2)).join(" / ")}) — selling at bid $${(+closeBody.limit_price).toFixed(2)} (fresh; was $${(+_qb).toFixed(2)}) | reason:${reason}`);
          }
        }
        const closeResp = _pv ? null : await alpacaPost("/orders", closeBody);
        if (_pv) {
          // handled by the passive rungs: filled -> booked below; partial/unknown -> alpacaCloseOk stays false, position preserved
        } else if (closeResp && closeResp.id) {
          logEvent("trade", `Alpaca close order: ${closeResp.id} | ${closeSym} | ${closeQty}x ${isShortLeg ? "buy_to_close" : "sell_to_close"} | reason:${reason}`);

          // ── 7/31: CONFIRM THE FILL. DO NOT BOOK A CLOSE ON AN ORDER ID ALONE. ────────
          // This previously set alpacaCloseOk = true on receiving an order id. The sell is a
          // LIMIT at the bid, so an order submitted into a thin or pre-open book can sit all
          // day. On 7/31 that produced a journal entry reading CLOSED +$40 while Alpaca still
          // held 4 contracts at -$464, invisible to every stop, the trail floor and the 3:15
          // flatten. Worse, the working order kept the contracts committed, so a MANUAL close
          // was rejected as a naked short ("insufficient options buying power ... 294000").
          // Mirrors the entry path in execution.js, which has always polled for its fill.
          let _closeFilled = false;
          if (closeResp.status === "filled" && parseFloat(closeResp.filled_avg_price || 0) > 0) {
            _closeFilled = true;
            ep = parseFloat(parseFloat(closeResp.filled_avg_price).toFixed(2)); _epSrc = "fill";
            logEvent("trade", `Close order ${closeResp.id} filled immediately @ $${ep}`);
          } else {
            const _cStart = Date.now();
            while (!_closeFilled && (Date.now() - _cStart) < CLOSE_FILL_TIMEOUT_MS) {
              await new Promise(r => setTimeout(r, 1000));
              try {
                const _poll = await alpacaGet(`/orders/${closeResp.id}`);
                if (_poll && _poll.status === "filled" && parseFloat(_poll.filled_avg_price || 0) > 0) {
                  _closeFilled = true;
                  ep = parseFloat(parseFloat(_poll.filled_avg_price).toFixed(2)); _epSrc = "fill";
                  logEvent("trade", `Close order ${closeResp.id} fill confirmed @ $${ep} (${((Date.now()-_cStart)/1000).toFixed(1)}s)`);
                } else if (_poll && ["canceled","expired","rejected"].includes(_poll.status)) {
                  logEvent("warn", `Close order ${closeResp.id} ${_poll.status} — position preserved`);
                  break;
                }
              } catch(_pe) { logEvent("warn", `Close fill poll error: ${_pe.message}`); break; }
            }
          }

          if (_closeFilled) {
            alpacaCloseOk = true;
            if (!isShortLeg) logEvent("trade", _MX.execLine("SELL", ticker, closeSym, pos.bid, pos.ask, ep, _pvSteps.length, _pvSteps.length + 1, "bid") + ` | reason:${reason}`);
          } else {
            // CANCEL. Leaving it working is what blocked the manual close on 7/31 — the
            // contracts stay committed to the open order. alpacaCloseOk stays false, so the
            // existing "state NOT updated — Position preserved" branch below fires and the
            // next scan re-submits at the then-current bid. Self-healing, and no market
            // order on what may be a wide-spread contract.
            let _cancelErr = null;
            try { await alpacaDelete(`/orders/${closeResp.id}`); } catch(_ce2) { _cancelErr = _ce2; }
            // 10/6 (Harrison): THE CANCEL CAN LOSE THE RACE WITH A FILL (same race as entries). If the close filled
            // between the last poll and the cancel, treating it as unfilled leaves a phantom position that the next
            // scan tries to sell AGAIN. Re-read the order's final state before deciding.
            let _finQty = 0;
            try {
              await new Promise(r => setTimeout(r, 500));
              const _fin = await alpacaGet(`/orders/${closeResp.id}`);
              _finQty = _fin ? parseInt(_fin.filled_qty || 0) : 0;
              if (_fin && _finQty >= closeQty && parseFloat(_fin.filled_avg_price || 0) > 0) {
                _closeFilled = true; alpacaCloseOk = true;
                ep = parseFloat(parseFloat(_fin.filled_avg_price).toFixed(2)); _epSrc = "fill";
                logEvent("trade", `[CLOSE] ${closeSym} close order ${closeResp.id} FILLED during cancel @ $${ep} — recording the close (no second sell)`);
                if (!isShortLeg) logEvent("trade", _MX.execLine("SELL", ticker, closeSym, pos.bid, pos.ask, ep, _pvSteps.length, _pvSteps.length + 1, "bid") + ` | reason:${reason}`);
              } else if (_finQty > 0) {
                logEvent("warn", `[CLOSE-PARTIAL] ${closeSym} close order ${closeResp.id} filled ${_finQty}/${closeQty} before cancel — the reconciler will sync the remaining quantity`);
              }
            } catch (_finErr) { logEvent("warn", `[CLOSE] post-cancel check failed for ${closeResp.id}: ${_finErr.message}`); }
            if (!_closeFilled) {
              if (_cancelErr) logEvent("error", `[CLOSE-UNFILLED] ${closeSym} could not cancel order ${closeResp.id}: ${_cancelErr.message} — ORDER MAY STILL BE WORKING, check Alpaca`);
              else logEvent("warn", `[CLOSE-UNFILLED] ${closeSym} close order ${closeResp.id} did not fill in ${CLOSE_FILL_TIMEOUT_MS/1000}s — CANCELLED, position preserved and will retry`);
            }
          }
        } else {
          logEvent("warn", `Alpaca close order failed for ${closeSym}: ${JSON.stringify(closeResp)?.slice(0,150)}`);
          if (closeResp && closeResp.code === 40310000) {
            pos._permissionBlocked = true;
            pos._permissionBlockedAt = new Date().toISOString();
            pos._permBlockReason = "40310000 transient reject — 15min cooldown then auto-retry";
            logEvent("warn", `[PERM BLOCK] ${ticker} ${closeSym} blocked (40310000) — 15min cooldown, will auto-retry. If persists after retry, check Alpaca options tier.`);
            // 11/25: this return left _closingSubmitted set (and it is saved with state), so after the cooldown EVERY close of this
            // position — the exit engine, the end-of-day flatten, a manual close — stopped at the "already submitted" guard above.
            delete pos._closingSubmitted;
            return;
          }
        }
      } catch(e) {
        logEvent("error", `Alpaca close order error: ${e.message}`);
      }
    }
  }

  if (!alpacaCloseOk && !_dryRunMode) {
    logEvent("warn", `${ticker} state NOT updated — Alpaca close unconfirmed. Position preserved.`);
    delete pos._closingSubmitted;
    return;
  }
  // ── 8/18: RECOMPUTE P&L FROM THE ACTUAL FILL ──────────────────────────────────
  // pnl/pct/ev were computed at ~line 216 from the PRE-FILL exit estimate, and `ep` is only
  // overwritten with filled_avg_price at ~283/293 — afterwards. So the journal figure was always
  // the estimate and the fill never reached it, while the outcome row recorded the real fill.
  // Caught by the brokerPnl reconciliation on its first live day: 12 of 68 rows disagreed, worst
  // case SPY 1DTE x7 where the journal said -$140 (implying a $1.15 exit) against an actual fill
  // of $1.18 = -$119. $21 of pure accounting error on one trade, and every historical P&L figure
  // carries the same defect — including the -$1,827 the strategy has been judged on.
  // Everything downstream (cash, monthlyProfit, _recentLosses, the outcome row) reads these, so
  // the recompute has to land before the first consumer.
  if (_epSrc === "fill") {
    const _pnlPre = pnl;
    ev        = parseFloat((ep * 100 * contractsToSell).toFixed(2));
    costBasis = parseFloat((pos.premium * 100 * contractsToSell).toFixed(2));
    pnl       = pos.isCreditSpread
      ? parseFloat(((pos.premium - ep) * 100 * contractsToSell).toFixed(2))
      : parseFloat((ev - costBasis).toFixed(2));
    // pct denominator now uses contractsToSell too. It previously divided by (pos.cost * mult),
    // where mult is unrounded while contractsToSell is FLOORED — so any partial close whose
    // qty x mult was not an integer understated the percentage. pnlPct feeds _recentLosses and
    // the re-entry cooldown, so an understated loss made trades look less bad than they were.
    pct       = pos.isCreditSpread
      ? ((pnl / (pos.maxProfit || (pos.premium * 100 * pos.contracts))) * 100).toFixed(1)
      : ((pnl / (pos.premium * 100 * contractsToSell)) * 100).toFixed(1);
    nr        = state.totalRevenue + (pnl > 0 ? pnl : 0);
    bonus     = state.totalRevenue < REVENUE_THRESHOLD && nr >= REVENUE_THRESHOLD;
    if (Math.abs(pnl - _pnlPre) > 0.5) {
      logEvent("trade", `[P&L-FILL] ${ticker} recomputed on fill $${ep} — was $${_pnlPre.toFixed(2)} (estimate), now $${pnl.toFixed(2)} | delta ${(pnl-_pnlPre>=0?"+":"")}$${(pnl-_pnlPre).toFixed(2)}`);
    }
  }

  const _cashDelta = pos.isCreditSpread ? pnl : ev;
  state.cash       = parseFloat((state.cash + _cashDelta + (bonus?BONUS_AMOUNT:0)).toFixed(2));
  state.extraBudget  += bonus ? BONUS_AMOUNT : 0;
  state.totalRevenue  = nr;
  state.monthlyProfit = parseFloat((state.monthlyProfit + pnl).toFixed(2));
  const _spliceIdx = state.positions.indexOf(pos);
  if (_spliceIdx !== -1) state.positions.splice(_spliceIdx, 1);
  const bypassPDT = opts.bypassPDT === true;
  if (PDT_RULE_ACTIVE && isDayTrade(pos) && !bypassPDT) {
    recordDayTrade(pos, reason);
  } else if (PDT_RULE_ACTIVE && isDayTrade(pos) && bypassPDT) {
    logEvent("scan", `[PDT] Emergency exit (${reason}) - day trade NOT counted (bypassPDT)`);
  }
  const hasSpreadStructure = !!(pos.buySymbol && pos.sellSymbol && pos.buyStrike && pos.sellStrike);
  const tradeOutcome = {
    ticker, tradeType: pos.isCreditSpread ? "credit_spread" : (pos.isSpread || hasSpreadStructure) ? "debit_spread" : "naked",
    optionType: pos.optionType,
    // 8/17: carry the QUANTITY ACTUALLY SOLD. mult is 0.5 when pos.partialClosed, so this close
    // may cover only part of the position — pnl above is computed on contractsToSell, and any
    // consumer that reaches for pos.contracts instead would be reconciling against the wrong size.
    pnl, pct, reason, exitPremium: ep, epSource: _epSrc, closedQty: contractsToSell,
    date: new Date().toLocaleDateString(), closeTime: Date.now(),
    cvdTag: pos._iCvdTag || null,   // 9/28: CVD agree/conflict tag → into outcomes CSV for the agree-vs-conflict measurement
    won: pnl > 0,
    entryScore:    pos.score || 0,
    entryRSI:      pos.entryRSI || 0,
    entryMACD:     pos.entryMACD || "neutral",
    entryMacro:    pos.entryMacro || "neutral",
    entryVIX:      pos.entryVIX || 0,
    entryMomentum: pos.entryMomentum || "steady",
    exitVIX:       state.vix || 0,
    exitRSI:       pos._lastExitRSI || 0,
    exitMACD:      pos._lastExitMACD || "unknown",
    exitBreadth:   (state._breadthHistory?.slice(-1)[0]?.v) || 0,
    exitPCR:       state._pcr?.pcr || 0,
    exitSKEW:      state._skew?.skew || 0,
    exitAgentSignal: (state._agentMacro || {}).signal || "unknown",
    exitRegime:    (state._agentMacro || {}).regime || "unknown",
    daysHeld:    Math.round((Date.now() - new Date(pos.openDate).getTime()) / MS_PER_DAY),
    maxAdverseExcursion: pos.maxAdverseExcursion || 0,
    dteAtEntry:  pos.expDays || 0,
    dteAtExit:   Math.max(0, Math.round((new Date(pos.expDate) - new Date()) / MS_PER_DAY)),
    spreadWidth:  pos.spreadWidth || 0,
    buyStrike:    pos.buyStrike || pos.strike || 0,
    sellStrike:   pos.sellStrike || 0,
    maxProfit:    pos.maxProfit || 0,
    maxLoss:      pos.maxLoss || pos.premium || 0,
    pctOfMaxProfit: pos.maxProfit > 0 ? parseFloat(((pnl / (pos.maxProfit * 100 * (pos.contracts||1))) * 100).toFixed(1)) : 0,
    regime:        (state._agentMacro || {}).regime || (state._dayPlan || {}).regime || "unknown",
    regimeConf:    (state._agentMacro || {}).confidence || 0,
    agentSignal:   (state._agentMacro || {}).signal || "neutral",
  };
  state.closedTrades.push(tradeOutcome);
  // 11/08: a hold-to-close straddle leg is scored against its pair for the EOD report / pass line
  try { if (pos._straddleHold) require('./straddleStrategy').recordLeg(state, pos, { pnl, exitPremium: ep, qty: contractsToSell, reason }); } catch (_) {}
  // 12/11: an option held for the agent sleeve is reported in that sleeve's own record, whoever closed it
  try { if (pos._agentHold) require('./agentSleeve').recordOption(state, pos, { pnl, exitPremium: ep, qty: contractsToSell, reason }); } catch (_) {}
  // 8/05: outcome-joined table — one flat (X,y) row per FULL close for the feedback loop. The
  // position still carries every entry field + hold extreme here (spliced from state.positions
  // above, but this local `pos` ref is intact). Observation only; recordOutcome swallows any error.
  if (OUTCOME_TABLE_ENABLED) recordOutcome(state, pos, tradeOutcome);
  // FIX 10: Track daily realized P&L for circuit breaker
  if (typeof tradeOutcome.pnl === 'number') {
    state.todayRealizedPnL = (state.todayRealizedPnL || 0) + tradeOutcome.pnl;

    // C1-A: Daily loss lock — soft gate at -$300
    if (!state._dailyLossLockActive && state.todayRealizedPnL <= DAILY_LOSS_LOCK_THRESHOLD) {
      state._dailyLossLockActive    = true;
      state._dailyLossLockTriggeredAt = new Date().toISOString();
      logEvent("circuit", `[C1-A] Daily loss lock TRIGGERED — todayRealizedPnL $${state.todayRealizedPnL.toFixed(0)} <= $${DAILY_LOSS_LOCK_THRESHOLD} — ` + (require('./state').paperDataActive(state) ? "NOT enforced: paper data mode lifts loss locks (entries continue)" : "entries blocked for the rest of the session"));   // 12/10: the old text ("minScore raised") was stale since 8/03 and said nothing about paper mode
    }

    // C1-B: Per-instrument loss count — increment when loss exceeds threshold
    // 8/03: a timed exit is housekeeping, not a thesis failure. See NON_COUNTING_EXIT_REASONS.
    const _countsAsLoss = !NON_COUNTING_EXIT_REASONS.includes(reason);
    if (!_countsAsLoss && tradeOutcome.pnl < LOSS_THRESHOLD_FOR_COUNTER) {
      logEvent("scan", `[C1-B] ${ticker} ${reason} exit $${tradeOutcome.pnl.toFixed(0)} — NOT counted toward the loss breaker (timed exit, not a stop)`);
    }
    if (_countsAsLoss && tradeOutcome.pnl < LOSS_THRESHOLD_FOR_COUNTER) {
      if (!state._instrumentLossCount) state._instrumentLossCount = {};
      state._instrumentLossCount[ticker] = (state._instrumentLossCount[ticker] || 0) + 1;
      const _instrCount = state._instrumentLossCount[ticker];
      if (_instrCount >= INSTRUMENT_LOSS_LIMIT) {
        logEvent("circuit", `[C1-B] ${ticker} instrument loss count ${_instrCount} >= ${INSTRUMENT_LOSS_LIMIT} — minScore raised to ${INSTRUMENT_LOSS_MIN_SCORE} for this ticker`);
      }
    }

    // C1-G: Weekly accumulator
    state._weeklyRealizedPnL = (state._weeklyRealizedPnL || 0) + tradeOutcome.pnl;
    if (!state._weeklyLossLockActive && state._weeklyRealizedPnL <= WEEKLY_LOSS_LIMIT) {
      state._weeklyLossLockActive = true;
      logEvent("circuit", `[C1-G] Weekly loss lock TRIGGERED — weeklyRealizedPnL $${state._weeklyRealizedPnL.toFixed(0)} <= $${WEEKLY_LOSS_LIMIT} — ` + (require('./state').paperDataActive(state) ? "NOT enforced: paper data mode lifts loss locks (entries continue)" : "all entries halted"));   // 10/12: the old text said 'halted' even in paper data mode
    }
    // C1-G: Monthly accumulator (use monthlyProfit which is already tracked)
    if (!state._monthlyLossLockActive && (state.monthlyProfit || 0) <= MONTHLY_LOSS_LIMIT) {
      state._monthlyLossLockActive = true;
      logEvent("circuit", `[C1-G] Monthly loss lock TRIGGERED — monthlyProfit $${(state.monthlyProfit||0).toFixed(0)} <= $${MONTHLY_LOSS_LIMIT} — ` + (require('./state').paperDataActive(state) ? "NOT enforced: paper data mode lifts loss locks (entries continue)" : "all entries halted"));   // 10/12: the old text said 'halted' even in paper data mode
    }
  }

  if (!state.scoreBrackets) state.scoreBrackets = {};
  const entryScore = pos.score || 0;
  const bracket = entryScore >= 90 ? "90-100" : entryScore >= 80 ? "80-89" : entryScore >= 70 ? "70-79" : "below-70";
  if (!state.scoreBrackets[bracket]) state.scoreBrackets[bracket] = { trades:0, wins:0, totalPnl:0 };
  state.scoreBrackets[bracket].trades++;
  if (pnl > 0) state.scoreBrackets[bracket].wins++;
  state.scoreBrackets[bracket].totalPnl = parseFloat((state.scoreBrackets[bracket].totalPnl + pnl).toFixed(2));
  state.scoreBrackets[bracket].winRate  = parseFloat(((state.scoreBrackets[bracket].wins / state.scoreBrackets[bracket].trades) * 100).toFixed(1));

  if (!state._spiralTracker) state._spiralTracker = { put: 0, call: 0 };
  const posType = pos.optionType || "unknown";
  // 8/03: same exemption as C1-B — the spiral tracker is also COUNT-based, so a run of timed
  // exits would trip it without any real thesis failure behind them.
  const _spiralCounts = !NON_COUNTING_EXIT_REASONS.includes(reason);
  if (_spiralCounts && pnl <= 0) {
    state._spiralTracker[posType] = (state._spiralTracker[posType] || 0) + 1;
    const consecLosses = state._spiralTracker[posType];
    const totalTrades = (state.closedTrades || []).length;
    if (consecLosses >= 5) {
      logEvent("warn", `[SPIRAL] ${consecLosses} consecutive ${posType} losses (total trades: ${totalTrades})`);
      if (totalTrades >= 20) {
        state._spiralActive = posType;
        // 11/30: the start time was never set, so the scanner read the block's age as Infinity and cleared it on its next
        // pass ("auto-cleared after Infinitymin" within a second, every time since 10/20). The block has never held.
        state._spiralActiveSince = Date.now();
        // 12/10 (rule alignment): only the scored entry path reads this block, and that path is retired (LEGACY_SCORED_ENTRIES false).
        // The line used to announce "entries blocked" while the sleeves went on trading.
        if (require('./constants').LEGACY_SCORED_ENTRIES === false) logEvent("scan", `[SPIRAL] ${posType}: loss streak noted — nothing is blocked (only the retired scored entry path reads this; no live sleeve does)`);
        else logEvent("warn", `[SPIRAL] ${posType} entries blocked — 20+ trade history confirms pattern`);
      } else {
        logEvent("warn", `[SPIRAL] Block NOT activated — only ${totalTrades} total trades (need 20+ to confirm spiral)`);
      }
    }
  } else {
    state._spiralTracker[posType] = 0;
    if (state._spiralActive === posType) {
      state._spiralActive = null; state._spiralActiveSince = null;
      logEvent("scan", `[SPIRAL] ${posType} spiral broken - consecutive wins reset`);
    }
  }

  if (state.closedTrades.length > 200) state.closedTrades = state.closedTrades.slice(-200);   // 9/27 FIX (Harrison): was slice(0,200) = kept the OLDEST 200, discarding new trades → "Recent Trades" frozen at 7/28 forever. slice(-200) keeps the NEWEST 200. Same inversion as the Kelly slice(0,30) bug already fixed at execution.js:306.

  if (!state.exitStats) state.exitStats = {};
  if (!state.exitStats[reason]) state.exitStats[reason] = { count:0, wins:0, totalPnl:0, avgPnl:0, winRate:0 };
  const es = state.exitStats[reason];
  es.count++;
  if (pnl > 0) es.wins++;
  es.totalPnl  = parseFloat((es.totalPnl + pnl).toFixed(2));
  es.avgPnl    = parseFloat((es.totalPnl / es.count).toFixed(2));
  es.winRate   = parseFloat(((es.wins / es.count) * 100).toFixed(1));
  logEvent("scan", `Exit stats [${reason}]: ${es.count} trades | win ${es.winRate}% | avg P&L $${es.avgPnl}`);
  await saveStateNow();

  // 8/03: consecutiveLosses decays Kelly sizing at signals.js:511-515, so letting timed exits
  // increment it would quietly shrink position size off housekeeping rather than off real losses.
  if (!NON_COUNTING_EXIT_REASONS.includes(reason)) {
    if (pnl < 0) state.consecutiveLosses++;
    else state.consecutiveLosses = 0;
  }

  if (pnl < 0) {
    state._recentLosses = state._recentLosses || {};
    const _lossPos = pos || {};  // fix: use the position being closed, not a ticker re-find (twin-leg ambiguity; pos already spliced above)
    const _exitRSI = _lossPos._prevRSI || _lossPos.rsi || _lossPos.entryRSI || 50;
    state._recentLosses[ticker] = {
      closedAt:    Date.now(),
      reason,
      agentSignal: (state._agentMacro || {}).signal || "neutral",
      price:       ep,
      pnlPct:      parseFloat(pct),
      entryRSI:    _lossPos.entryRSI || _lossPos.rsi || 50,
      exitRSI:     _exitRSI,
      optionType:  _lossPos.optionType || null,
    };
    // 12/10 (rule alignment): this said "re-entry requires agent confirmation for 24h". The agent is off, and the record is read only by
    // the retired scored path (a 2-hour penalty after a hard stop) and by the minutes-since-last-loss label on the next entry.
    if (require('./constants').LEGACY_SCORED_ENTRIES === false) logEvent("scan", `[THESIS] ${ticker} loss recorded (label only: sleeves re-enter on their own cooldowns)`);
    else logEvent("warn", `[THESIS] ${ticker} loss recorded - scored-path re-entry is penalised for 2h after a hard stop`);
  }

  state._recentCloses = state._recentCloses || {};
  const _closingPos = pos || {};  // fix: same — the closed position is already in scope
  state._recentCloses[ticker] = {
    closedAt:   Date.now(),
    optionType: _closingPos.optionType || null,
    pnl,
    reason,
  };

  const fullPortfolioValue = state.cash + openRisk() ;
  if (fullPortfolioValue > state.peakCash) state.peakCash = fullPortfolioValue;

  const portfolioValue = state.cash + openRisk() ;
  const dailyPnL  = portfolioValue - state.dayStartCash;
  const weeklyPnL = portfolioValue - state.weekStartCash;

  if (dailyPnL / totalCap() <= -0.25 && state.circuitOpen) {
    state.circuitOpen = false;
    logEvent("circuit", `DAILY MAX LOSS circuit - lost ${_fmt(Math.abs(dailyPnL))} (${(dailyPnL/totalCap()*100).toFixed(1)}% of total capital)`);
  }
  if (weeklyPnL / totalCap() <= -WEEKLY_DD_LIMIT && state.weeklyCircuitOpen) {
    state.weeklyCircuitOpen = false;
    logEvent("circuit", `WEEKLY circuit breaker - loss ${_fmt(Math.abs(weeklyPnL))} (${(WEEKLY_DD_LIMIT*100)}% limit)`);
  }

  if (bonus) logEvent("bonus", `REVENUE HIT $${REVENUE_THRESHOLD} - +$${BONUS_AMOUNT} bonus added!`);

  state.tradeJournal.unshift({
    time:      new Date().toISOString(),
    ticker,
    action:    "CLOSE",
    reason,
    optionType: pos.optionType,
    isSpread:   pos.isSpread || !!(pos.buySymbol && pos.sellSymbol),
    isCreditSpread: pos.isCreditSpread || false,
    tradeType:  pos.isCreditSpread ? "credit_spread" : (pos.isSpread || (pos.buySymbol && pos.sellSymbol)) ? "debit_spread" : "naked",
    strike:    pos.strike || pos.buyStrike || null,
    expDate:   pos.expDate || null,
    buyStrike: pos.buyStrike || null,
    sellStrike: pos.sellStrike || null,
    exitPremium: ep,
    pnl,
    pct,
    reasoning: `Closed ${reason}. Exit premium $${ep} vs entry $${pos.premium}. P&L: ${pnl>=0?"+":""}${_fmt(pnl)} (${pct}%).`,
  });

  const _now       = new Date();
  const _etStr2    = (dt) => new Date(dt).toLocaleString('en-US', {timeZone:'America/New_York',
    month:'2-digit', day:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'});
  const _hoursHeld = pos.openDate
    ? parseFloat(((Date.now() - new Date(pos.openDate).getTime()) / 3600000).toFixed(2))
    : null;
  const _peakPct   = pos.premium > 0
    ? parseFloat(((pos.peakPremium - pos.premium) / pos.premium * 100).toFixed(1))
    : 0;
  // MFE = peak (above). MAE = max adverse excursion from troughPremium (reconciler-tracked).
  const _maePct    = (pos.premium > 0 && pos.troughPremium != null)
    ? parseFloat(((pos.troughPremium - pos.premium) / pos.premium * 100).toFixed(1))
    : null;
  // ── 8/04: NEVER-GREEN SHADOW REPORT. One line per armed threshold, at close. ──
  // This is the payoff line: it states plainly what the rule would have done versus what
  // actually happened, so the decision to build it for real rests on measured forward data.
  // Positive delta = the shadow cut would have been BETTER than the real exit.
  try {
    if (pos._ngShadow && Object.keys(pos._ngShadow).length) {
      // 8/05: pct is a STRING here — closeEngine builds it with .toFixed(1). The original
      // typeof check was therefore always false and every shadow line printed "ACTUAL ? | delta ?",
      // which is precisely the number the experiment exists to produce. Parse it instead.
      const _realPctNum = parseFloat(pct);
      const _realPct = Number.isFinite(_realPctNum) ? _realPctNum : null;
      for (const _k of Object.keys(pos._ngShadow).sort((a, b) => a - b)) {
        const _s = pos._ngShadow[_k];
        const _delta = (_realPct != null) ? (_s.pct - _realPct) : null;
        logEvent("scan",
          `[NEVER-GREEN-RESULT] ${ticker} ${pos.dteBand || "?"} thr-${_k}% | shadow exit ${_s.pct}% at ${_s.mins}min ` +
          `| ACTUAL ${_realPct != null ? _realPct.toFixed(1) + "%" : "?"} via ${reason} ` +
          `| delta ${_delta != null ? (_delta > 0 ? "+" : "") + _delta.toFixed(1) + " pts (" + (_delta > 0 ? "shadow BETTER" : "shadow WORSE") + ")" : "?"}`);
      }
    }
  } catch (_ngErr) { /* reporting only */ }

  const _minsToPeak = pos.openDate && pos._peakTime
    ? parseFloat(((pos._peakTime - new Date(pos.openDate).getTime()) / 60000).toFixed(0))
    : null;
  const _pnlApex   = parseFloat(((ep - pos.premium) * 100 * (pos.contracts || contractsToSell)).toFixed(2));
  // ADD (6/14): human-readable exit "why" from the context exitEngine stashed on pos
  const _lastThesis = (pos.thesisHistory && pos.thesisHistory.length)
    ? pos.thesisHistory[pos.thesisHistory.length - 1] : null;
  const _exitPnlPct = pos.cost > 0 ? (_pnlApex / pos.cost * 100) : 0;
  const _giveback   = (typeof _peakPct === 'number' && _peakPct > 0)
    ? Math.round(_peakPct - _exitPnlPct) : null;
  let _exitDetail;
  switch (reason) {
    case 'thesis-collapsed':  _exitDetail = _lastThesis ? `thesis ${_lastThesis.score}/100 — ${_lastThesis.notes}` : 'thesis integrity collapsed (<20)'; break;
    case 'tiered-stop':       _exitDetail = pos._tierStopContext ? `tiered intraday stop @-${(pos._tierStopContext.tierStop*100).toFixed(0)}% after ${pos._tierStopContext.minsSinceEntry}min (peak was ${(pos._tierStopContext.peakChg*100).toFixed(0)}%)` : 'tiered intraday stop'; break;
    case 'trail':             _exitDetail = `trail floor — peaked +${(_peakPct||0).toFixed(0)}%${_giveback!=null?`, gave back ~${_giveback}pts`:''}`; break;
    case 'fast-stop':         _exitDetail = 'fast-stop (early loss control)'; break;
    case 'time-stop':         _exitDetail = 'time-adjusted stop'; break;
    case 'dte-urgency':       _exitDetail = 'DTE expiry urgency'; break;
    case 'iv-collapse':       _exitDetail = 'IV collapse'; break;
    case 'premium-floor':     _exitDetail = 'premium floor (-50%)'; break;
    case 'delta-compression': _exitDetail = 'delta compression'; break;
    case 'stop':              _exitDetail = 'hard stop (-35%)'; break;
    case 'target':            _exitDetail = 'profit target hit'; break;
    default:                  _exitDetail = reason;
  }

  const _exitFields = {
    closeDate:          _now.toISOString(),
    closeDateET:        _etStr2(_now),
    exitPrice:          ep,
    exitReason:         reason,
    exitDetail:         _exitDetail,
    exitThesis:         _lastThesis ? { score: _lastThesis.score, notes: _lastThesis.notes } : null,
    exitTierContext:    pos._tierStopContext || null,
    exitBreadth:        state._breadth ?? null,
    exitBreadthLab:     state._breadthLab
                          ? { spSpread: state._breadthLab.spSpread, spLabel: state._breadthLab.spLabel,
                              nqSpread: state._breadthLab.nqSpread, nqLabel: state._breadthLab.nqLabel,
                              accel: state._breadthLab.accel, trend: state._breadthLab.trend }
                          : null,
    exitRSI:            pos._prevRSI || null,
    exitVIX:            state.vix || null,
    exitScore:          pos._lastAgentScore || null,
    actualFillProceeds: null,
    peakPrice:          pos.peakPremium || ep,
    peakPct:            _peakPct,
    mfe_pct:            _peakPct,
    // 7/29: spread telemetry. mfe_pct is a MID series; on a wide-spread contract it can show a
    // gain the bid never supported (QQQ 680C: +9.8% mid peak, sold at -13.8%). Recording the
    // spread at entry and its worst level makes that cost measurable per trade instead of
    // something we reconstruct from server logs.
    entry_spread_pct:   pos._entrySpreadPct != null ? parseFloat((pos._entrySpreadPct * 100).toFixed(1)) : null,
    max_spread_pct:     pos._maxSpreadPct   != null ? parseFloat((pos._maxSpreadPct   * 100).toFixed(1)) : null,
    mae_pct:            _maePct,
    peakTime:           pos._peakTime ? new Date(pos._peakTime).toISOString() : null,
    minsToPeak:         _minsToPeak,
    _thesisFulfilled:   pos._thesisFulfilled || false,
    _thesisFailure:     pos._thesisFailure || false,
    contractsAtClose:   pos.contracts || contractsToSell,
    pnl_apex:           _pnlApex,
    pnl_alpaca:         (() => {
      // 10/6 (Harrison): cost must match contracts x premium. When the contract count was synced from Alpaca
      // (or merged) and cost lagged, this charged one contract's cost against two contracts' proceeds.
      const _q = pos.contracts || contractsToSell, _basisPrem = (pos.premium > 0) ? pos.premium * 100 * _q : 0;
      const _costOk = pos.cost > 0 && (!_basisPrem || Math.abs(pos.cost - _basisPrem) <= Math.max(1, 0.005 * _basisPrem));
      const _basis = _costOk ? pos.cost : _basisPrem;
      return _basis > 0 ? parseFloat((ep * 100 * _q - _basis).toFixed(2)) : _pnlApex;
    })(),
    // 10/6: if the position's size changed after the journal's BUY row was written, make the row match what was closed
    ...(((pos._qtySynced && pos._qtySynced.to > pos._qtySynced.from) || pos._addonMerged) ? {   // only when size went UP after the BUY row entryContracts: pos.contracts || contractsToSell, entryPrice: pos.premium,
         entryCost: parseFloat(((pos.premium || 0) * 100 * (pos.contracts || contractsToSell)).toFixed(2)),
         _sizeAdjusted: pos._qtySynced ? { from: pos._qtySynced.from, to: pos._qtySynced.to } : { merged: true } } : {}),
    pnl_pct:            pos.cost > 0 ? parseFloat((_pnlApex / pos.cost * 100).toFixed(1)) : 0,
    hoursHeld:          _hoursHeld,
    isWin:              _pnlApex > 0,
    status:             'CLOSED',
  };
  const _sym = pos.contractSymbol || pos.buySymbol;
  // ADD (6/14): one grep-able structured line per exit — pairs with [ENTRY-FIRED]
  {
    const _labE = state._breadthLab;
    const _labEStr = _labE
      ? `RSP-SPY:${_labE.spSpread ?? '?'}(${_labE.spLabel || '?'}) QQQE-QQQ:${_labE.nqSpread ?? '?'}(${_labE.nqLabel || '?'})`
      : 'lab:n/a';
    logEvent('filter', `[EXIT-FIRED] ${pos.ticker} ${(pos.optionType||'?').toUpperCase()} reason:${reason} | ${_exitDetail} | P&L:${_exitFields.pnl_pct >= 0 ? '+' : ''}${_exitFields.pnl_pct}% (${_exitFields.isWin ? 'WIN' : 'LOSS'}) | held:${_exitFields.hoursHeld}h peak:+${(_peakPct||0).toFixed(0)}% | exitRSI:${pos._prevRSI ?? '?'} breadth:${state._breadth ?? '?'}% | ${_labEStr}`);
  }

  updateJournalExit(_sym, _exitFields, {
    ticker: pos.ticker || ticker, optionType: pos.optionType, strike: pos.strike, expDate: pos.expDate
  }).then(found => {
    if (!found) {
      writeJournalEntry({
        id:             `${_sym}_exit_${Date.now()}`,
        contractSymbol: _sym,
        ticker,
        optionType:     pos.optionType,
        strike:         pos.strike,
        expDate:        pos.expDate,
        tradeType:      'naked',
        status:         'CLOSED',
        openDate:       pos.openDate || _now.toISOString(),
        openDateET:     pos.openDate ? _etStr2(new Date(pos.openDate)) : _etStr2(_now),
        entryPrice:     pos.premium,
        entryContracts: pos.contracts || contractsToSell,
        entryCost:      pos.cost,
        entryScore:     pos.score || 0,
        entryRSI:       pos.entryRSI || null,
        entryDelta:     pos.greeks?.delta || pos.entryDelta || null,
        entryIV:        pos.iv || pos.entryIV || null,
        entryVIX:       pos.entryVIX || null,
        entryIVR:       pos.ivr || pos.entryIVR || null,
        entryMACD:      pos.entryMACD || null,
        entryMomentum:  pos.entryMomentum || null,
        macroSignal:    pos.macroSignal || null,
        regimeAtEntry:  pos.regimeAtEntry || null,
        ..._exitFields,
      }).catch(e => logEvent('warn', `[JOURNAL] Standalone exit write failed: ${e.message}`));
    }
  }).catch(e => logEvent('warn', `[JOURNAL] Exit update failed for ${ticker}: ${e.message}`));

  logEvent("close",
    `${reason.toUpperCase()} ${ticker} | exit $${ep} | P&L ${pnl>=0?"+":""}${_fmt(pnl)} (${pct}%) | ` +
    `cash ${_fmt(state.cash)}`
  );
  await syncCashFromAlpaca();
  markDirty();
  return true;
  } catch(e) {
    logEvent("error", `closePosition crashed for ${ticker} (${reason}): ${e.message}`);
    const stuckIdx = state.positions.findIndex(p => p.ticker === ticker);
    if (stuckIdx !== -1) {
      state.positions.splice(stuckIdx, 1);
      logEvent("warn", `${ticker} force-removed from positions after error`);
      try { await saveStateNow(); } catch(se) {}
    }
    return false;
  }
}

async function partialClose(ticker) {
  const pos = state.positions.find(p => p.ticker === ticker);
  if (!pos || pos.partialClosed) return;

  if (pos._closingInFlight) {
    logEvent("partial", `${ticker} partial close skipped — full close in-flight (_closingInFlight=true)`);
    return;
  }

  if ((pos.contracts || 1) === 1) {
    logEvent("partial", `${ticker} 1-contract - escalating to full close`);
    await closePosition(ticker, "target");
    return;
  }

  if (pos.isSpread && pos.contracts >= 2) {
    const half = Math.floor(pos.contracts / 2);
    logEvent("partial", `${ticker} spread partial close - closing ${half}/${pos.contracts} contracts`);
    if (!_dryRunMode && pos.buySymbol && pos.sellSymbol) {
      try {
        const closeMleg = {
          order_class: "mleg", type: "market", time_in_force: "day",
          qty: String(half),
          legs: [
            { symbol: pos.buySymbol,  side: "sell", ratio_qty: "1", position_intent: "sell_to_close" },
            { symbol: pos.sellSymbol, side: "buy",  ratio_qty: "1", position_intent: "buy_to_close"  },
          ],
        };
        const resp = await alpacaPost("/orders", closeMleg);
        if (resp && resp.id) {
          logEvent("partial", `[SPREAD PARTIAL] mleg close submitted: ${resp.id} | ${half}x`);
        }
      } catch(e) {
        logEvent("error", `[SPREAD PARTIAL] mleg error: ${e.message}`);
      }
    }
    const curP  = pos.currentPrice || pos.premium;
    const pnl   = parseFloat(((curP - pos.premium) * 100 * half).toFixed(2));
    pos.contracts     -= half;
    pos.partialClosed  = true;
    pos.cost           = parseFloat((pos.premium * 100 * pos.contracts).toFixed(2));
    state.closedTrades.push({
      ticker, pnl, pct: ((pnl/(pos.premium*100*half))*100).toFixed(1),
      date: new Date().toLocaleDateString(), reason: "partial",
      tradeType: "debit_spread", optionType: pos.optionType,
      closeTime: Date.now(),
    });
    await syncCashFromAlpaca();
    await saveStateNow();
    logEvent("partial", `PARTIAL SPREAD ${ticker} - ${half}x closed | P&L: ${pnl>=0?"+":""}$${pnl.toFixed(2)} | ${pos.contracts}x remaining`);
    return;
  }

  pos.partialClosed = true;
  let ep = pos.currentPrice || pos.premium * 1.5;
  if (pos.contractSymbol) {
    const realP = await _getOptionsPrice(pos.contractSymbol);
    if (realP) ep = realP;
  }
  ep = parseFloat(ep.toFixed(2));
  const half = Math.max(1, Math.floor(pos.contracts / 2));

  if (pos.contractSymbol && half > 0 && !_dryRunMode) {
    try {
      const bidPrice = parseFloat((pos.bid > 0 ? pos.bid : ep * 0.98).toFixed(2));
      const partialBody = {
        symbol:           pos.contractSymbol,
        qty:              half,
        side:             "sell",
        type:             "limit",
        time_in_force:    "day",
        limit_price:      bidPrice,
        position_intent:  "sell_to_close",
      };
      const partialResp = await alpacaPost("/orders", partialBody);
      if (partialResp && partialResp.id) {
        logEvent("partial", `Alpaca partial close: ${partialResp.id} | ${pos.contractSymbol} | ${half}x`);
        // 8/05: confirm the FILL before booking. An unfilled limit-at-bid must book nothing, so
        // set _partialOrderSubmitted=false on no-fill — the state guard below then skips cash/P&L.
        const _fill = await _confirmCloseFill(partialResp, `partial ${pos.contractSymbol}`);
        if (_fill == null) {
          pos._partialOrderSubmitted = false;
        } else {
          ep = _fill;
          pos._partialOrderSubmitted = true;
        }
      } else {
        logEvent("warn", `Alpaca partial close FAILED for ${pos.contractSymbol}: ${JSON.stringify(partialResp)?.slice(0,100)} — state NOT mutated`);
        pos._partialOrderSubmitted = false;
      }
    } catch(e) {
      logEvent("error", `Alpaca partial close error: ${e.message}`);
    }
  }

  const ev   = parseFloat((ep * 100 * half).toFixed(2));
  const pnl  = parseFloat(((ep - pos.premium) * 100 * half).toFixed(2));

  if (_dryRunMode) {
    logEvent("dryrun", `WOULD PARTIAL CLOSE ${ticker} | ${half}x @ $${ep} | P&L:+$${pnl.toFixed(2)}`);
    return;
  }

  // 8/05 fix: cash/P&L/closedTrades were booked UNCONDITIONALLY here — even when the Alpaca
  // partial order was rejected (_partialOrderSubmitted === false), which the log above claims
  // does NOT mutate state. That inflated cash by proceeds of a sale that never happened, booked a
  // phantom win, and left pos.contracts full-size. All state mutation now lives inside the guard.
  if (pos._partialOrderSubmitted !== false) {
    state.cash = parseFloat((state.cash + ev).toFixed(2));
    state.monthlyProfit = parseFloat((state.monthlyProfit + pnl).toFixed(2));
    state.closedTrades.push({
      ticker, pnl, pct: ((pnl/pos.cost)*100).toFixed(1),
      date: new Date().toLocaleDateString(), reason: "partial",
      tradeType:  pos.isCreditSpread ? "credit_spread" : (pos.isSpread || (pos.buySymbol && pos.sellSymbol)) ? "debit_spread" : "naked",
      optionType: pos.optionType,
      closeTime:  Date.now(),
    });
    pos.contracts     = Math.max(0, pos.contracts - half);
    pos.cost          = parseFloat((pos.premium * 100 * pos.contracts).toFixed(2));
    pos.partialClosed = false;
    logEvent("partial", `PARTIAL ${ticker} - ${half}x @ $${ep} | P&L:${pnl>=0?"+":""}${_fmt(pnl)} | ${pos.contracts}x remaining @ cost $${pos.cost} | cash ${_fmt(state.cash)}`);
  } else {
    logEvent("warn", `[SPRINT-03] ${ticker} partial order rejected by Alpaca — no cash/P&L booked, pos.contracts unchanged at ${pos.contracts}`);
  }
  delete pos._partialOrderSubmitted;
  await saveStateNow();
}

async function closeNContracts(ticker, n, reason, exitPremium = null) {
  const pos = state.positions.find(p => p.ticker === ticker);
  if (!pos) { logEvent("warn", `closeNContracts: no position found for ${ticker}`); return; }

  if (pos._closingInFlight) {
    logEvent("partial", `${ticker} closeNContracts skipped — full close in-flight`);
    return;
  }

  if (pos._closingSubmitted) {
    logEvent("partial", `${ticker} closeNContracts skipped — _closingSubmitted`);
    return;
  }

  const remaining = pos.contracts || 1;
  if (remaining <= 1) {
    logEvent("partial", `${ticker} closeNContracts: 1 contract remaining — escalating to full close`);
    await closePosition(ticker, reason, exitPremium, pos.contractSymbol || null);
    return;
  }

  const closeQty = Math.min(n, remaining - 1);
  if (closeQty <= 0) {
    logEvent("warn", `${ticker} closeNContracts: closeQty ${closeQty} invalid — skipping`);
    return;
  }

  let ep = exitPremium || pos.currentPrice || pos.premium;
  if (!exitPremium && pos.contractSymbol) {
    const realP = await _getOptionsPrice(pos.contractSymbol);
    if (realP && realP > 0) ep = realP;
  }
  ep = parseFloat(ep.toFixed(2));

  const pnl     = parseFloat(((ep - pos.premium) * 100 * closeQty).toFixed(2));
  const ev      = parseFloat((ep * 100 * closeQty).toFixed(2));
  const bidPrice = parseFloat((pos.bid > 0 ? pos.bid : ep * 0.98).toFixed(2));

  let orderConfirmed = false;
  if (pos.contractSymbol && !_dryRunMode) {
    try {
      const body = {
        symbol:          pos.contractSymbol,
        qty:             closeQty,
        side:            "sell",
        type:            "limit",
        time_in_force:   "day",
        limit_price:     bidPrice,
        position_intent: "sell_to_close",
      };
      const resp = await alpacaPost("/orders", body);
      if (resp && resp.id) {
        logEvent("partial", `[TIERED] Alpaca close ${closeQty}x ${pos.contractSymbol} | orderId:${resp.id} | reason:${reason}`);
        // 8/05: confirm the FILL before booking — was booking cash + reducing contracts on the
        // order id alone, so an unfilled limit-at-bid drifted state from Alpaca (see helper note).
        const _fill = await _confirmCloseFill(resp, `[TIERED] ${ticker} ${pos.contractSymbol}`);
        if (_fill == null) return;   // unfilled/cancelled — preserve state, retry next scan
        orderConfirmed = true;
        ep = _fill;
      } else {
        logEvent("warn", `[TIERED] Alpaca order rejected for ${ticker} closeNContracts — state NOT mutated`);
        return;
      }
    } catch(e) {
      logEvent("error", `[TIERED] closeNContracts Alpaca error: ${e.message}`);
      return;
    }
  } else if (_dryRunMode) {
    orderConfirmed = true;
    logEvent("dryrun", `WOULD CLOSE ${closeQty}x ${ticker} @ $${ep} | reason:${reason} | P&L:${pnl>=0?"+":""}$${pnl.toFixed(2)}`);
  }

  if (!orderConfirmed) return;

  state.cash          = parseFloat((state.cash + ev).toFixed(2));
  state.monthlyProfit = parseFloat((state.monthlyProfit + pnl).toFixed(2));
  pos.contracts       = Math.max(0, pos.contracts - closeQty);
  pos.cost            = parseFloat((pos.premium * 100 * pos.contracts).toFixed(2));
  pos.contractsClosed = (pos.contractsClosed || 0) + closeQty;

  state.closedTrades.push({
    ticker, pnl,
    pct:        ((pnl / (pos.premium * 100 * closeQty)) * 100).toFixed(1),
    date:       new Date().toLocaleDateString(),
    reason,
    tradeType:  "naked",
    optionType: pos.optionType,
    closeTime:  Date.now(),
  });

  const nowET   = new Date().toLocaleString("en-US", { timeZone: "America/New_York" });
  const _todayStr = new Date().toLocaleDateString('en-US', {timeZone:'America/New_York'}).replace(/\//g,'-');
  const journal = await loadJournalDay(_todayStr);
  const entry   = journal.find(e => e.contractSymbol === pos.contractSymbol || e.ticker === ticker);
  if (entry) {
    if (!entry.partialCloses) entry.partialCloses = [];
    entry.partialCloses.push({
      reason,
      contracts:  closeQty,
      remaining:  pos.contracts,
      exitPrice:  ep,
      pnl,
      pct:        ((pnl / (pos.premium * 100 * closeQty)) * 100).toFixed(1),
      timeET:     nowET,
    });
    await saveJournalDay(_todayStr, journal);
  }

  logEvent("partial", `[TIERED] ${ticker} ${reason} — closed ${closeQty}x @ $${ep} | P&L:${pnl>=0?"+":""}$${_fmt(pnl)} | ${pos.contracts}x remaining | cash $${_fmt(state.cash)}`);
  await saveStateNow();
}

const PRESUBMIT_MAX_AGE_S = 120;   // 7/30: a pre-submit order older than this never reached Alpaca

async function confirmPendingOrder() {
  const pending = state._pendingOrder;
  if (!pending) return;
  if (pending._preSubmit) {
    // 7/30: _preSubmit means "built, not yet sent to Alpaca". It is normally cleared within seconds
    // by executeTrade's submit block. If it is still here minutes later the submit never happened
    // (see the Black-Scholes deadlock note in execution.js) and nothing else will ever clear it —
    // scanner:248 would block entries for the rest of the session. Expire it.
    const _preAge = (Date.now() - (pending.submittedAt || 0)) / 1000;
    if (_preAge > PRESUBMIT_MAX_AGE_S) {
      logEvent("warn", `[PENDING] clearing stale pre-submit order ${pending.orderId} after ${_preAge.toFixed(0)}s — it never reached the broker`);
      state._pendingOrder = null;
      markDirty();
    }
    return;
  }

  const age = (Date.now() - pending.submittedAt) / 1000;
  if (!pending.orderId) { state._pendingOrder = null; markDirty(); return; }

  try {
    const fillResp = await alpacaGet(`/orders/${pending.orderId}`);
    if (!fillResp) return;

    if (fillResp.status === 'filled') {
      const fillPrice = parseFloat(fillResp.filled_avg_price || pending.premium || 0);
      const contracts = pending.contracts || 1;
      const cost      = parseFloat((fillPrice * 100 * contracts).toFixed(2));

      state.cash = parseFloat((state.cash - cost).toFixed(2));
      const position = {
        ticker:        pending.ticker,
        optionType:    pending.optionType,
        sector:        (WATCHLIST.find(w => w.ticker === pending.ticker) || {}).sector || 'Unknown',
        contractSymbol: pending.contractSymbol,
        strike:        pending.strike,
        expDate:       pending.expDate,
        expDays:       pending.expDays,
        premium:       fillPrice,
        currentPrice:  fillPrice,
        peakPremium:   fillPrice,
        contracts,
        cost,
        score:         pending.score,
        reasons:       pending.scoreReasons,
        openDate:      new Date().toISOString(),
        isSpread:      false,
        isCreditSpread: false,
        realData:      true,
        vix:           state.vix,
        entryVIX:      state.vix,
        entryIV:       pending.iv || null,
        partialClosed: false,
        target:        parseFloat((fillPrice * (1 + TAKE_PROFIT_PCT)).toFixed(2)),
        stop:          parseFloat((fillPrice * (1 - STOP_LOSS_PCT)).toFixed(2)),
        breakeven:     pending.optionType === 'put'
          ? parseFloat((pending.strike - fillPrice).toFixed(2))
          : parseFloat((pending.strike + fillPrice).toFixed(2)),
      };

      const _tenMinAgo = Date.now() - 10 * 60 * 1000;
      const _recentSameSymbol = (state.closedTrades || []).find(t =>
        t.contractSymbol === pending.contractSymbol &&
        t.closeTime && t.closeTime > _tenMinAgo
      );
      if (_recentSameSymbol) {
        logEvent("warn",
          `[CHURN DETECTED] ${pending.ticker} ${pending.contractSymbol} re-entered ` +
          `${((Date.now() - _recentSameSymbol.closeTime)/60000).toFixed(1)}min after close. ` +
          `Prior close reason: ${_recentSameSymbol.reason || 'unknown'}. ` +
          `This may be a rapid exit/re-entry cycle — review exit logic.`
        );
        position._churnReEntry = true;
        position._priorCloseReason = _recentSameSymbol.reason;
      }

      state.positions.push(position);
      state.todayTrades = (state.todayTrades || 0) + 1;
      state._pendingOrder = null;
      logEvent('trade', `[NAKED] ENTERED ${pending.ticker} ${pending.optionType} $${pending.strike} exp ${pending.expDate} | premium $${fillPrice} | ${contracts}x | cost $${cost}`);

      state.tradeJournal.unshift({
        time:       new Date().toISOString(),
        ticker:     pending.ticker,
        action:     'OPEN',
        optionType: pending.optionType,
        strike:     pending.strike,
        expDate:    pending.expDate,
        premium:    fillPrice,
        cost,
        score:      pending.score,
        reasoning:  `[${pending.optionType.toUpperCase()} OPTION] Score ${pending.score}/100. Strike $${pending.strike} exp ${pending.expDate}. Premium $${fillPrice}. Cost $${cost}.`,
      });
      if (state.tradeJournal.length > 100) state.tradeJournal = state.tradeJournal.slice(0, 100);

      const _etStr = (dt) => new Date(dt).toLocaleString('en-US', {timeZone:'America/New_York',
        month:'2-digit', day:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'});
      const _journalEntry = {
        id:               `${pending.contractSymbol}_${Date.now()}`,
        contractSymbol:   pending.contractSymbol || `${pending.ticker}${pending.expDate}${pending.optionType[0].toUpperCase()}${pending.strike}`,
        ticker:           pending.ticker,
        optionType:       pending.optionType,
        strike:           pending.strike,
        expDate:          pending.expDate,
        tradeType:        'naked',
        isMeanReversion:  pending.isMeanReversion || false,
        openDate:         new Date().toISOString(),
        openDateET:       _etStr(new Date()),
        entryPrice:       fillPrice,
        entryContracts:   contracts,
        entryCost:        cost,
        actualFillCost:   fillResp.filled_avg_price
          ? parseFloat((parseFloat(fillResp.filled_avg_price) * 100 * contracts).toFixed(2))
          : cost,
        entryScore:       pending.score || 0,
        entryReasons:     pending.reasons || [],
        entryRSI:         pending.rsi || pending.liveRSI || null,
        entryDailyRSI:    pending.dailyRsi || null,
        entryDelta:       pending.delta || null,
        entryIV:          pending.iv || null,
        entryVIX:         state.vix || null,
        entryIVR:         state._ivRank || null,
        entryDTE:         pending.dte || null,
        entryMACD:        pending.macd || null,
        entryMomentum:    pending.momentum || null,
        macroSignal:      (state._agentMacro || {}).signal || 'neutral',
        regimeAtEntry:    (state._marketRegime || {}).regime || 'unknown',
        peakPrice:        fillPrice,
        peakPct:          0,
        peakTime:         new Date().toISOString(),
        minsToPeak:       0,
        maxAdverseMove:   0,
        _thesisFulfilled: false,
        _thesisFailure:   false,
        _churnReEntry:    position._churnReEntry || false,
        contractsAtClose: contracts,
        closeDate:        null,
        closeDateET:      null,
        exitPrice:        null,
        exitReason:       null,
        exitRSI:          null,
        exitVIX:          null,
        exitScore:        null,
        actualFillProceeds: null,
        pnl_apex:         null,
        pnl_alpaca:       null,
        pnl_pct:          null,
        hoursHeld:        null,
        isWin:            null,
        status:           'OPEN',
      };
      writeJournalEntry(_journalEntry).catch(e =>
        logEvent('warn', `[JOURNAL] Entry write failed for ${pending.ticker}: ${e.message}`)
      );

      await syncCashFromAlpaca();
      await saveStateNow();
    } else if (['canceled','expired','rejected'].includes(fillResp.status)) {
      logEvent('warn', `[NAKED] Order ${pending.orderId} ${fillResp.status} — no position opened`);
      state._pendingOrder = null;
      markDirty();
    } else if (age > 30) {
      logEvent('warn', `[NAKED] Order ${pending.orderId} unfilled after ${age.toFixed(0)}s — cancelling`);
      await alpacaDelete(`/orders/${pending.orderId}`).catch(() => {});
      state._pendingOrder = null;
      markDirty();
    }
  } catch(e) {
    logEvent('error', `[NAKED] confirmPendingOrder error: ${e.message}`);
  }
}


module.exports = {
  closePosition, partialClose, closeNContracts, confirmPendingOrder,
  syncCashFromAlpaca, initCloseEngine,
};
