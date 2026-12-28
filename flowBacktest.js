// flowBacktest.js — 10/15 (Harrison): THE FLOW HARNESS. Pure functions over SPY/QQQ 5-minute bars (2016 on), read-only.
//
// Purpose: test, on ~10 years of history, the published intraday edges APEX is not using — BEFORE any of them trades.
// §0 needs theory AND APEX's own data; this is the APEX-data half for ideas whose theory is already published.
// The PASS lines below were written BEFORE the harness was ever run (pre-registration). Every trial is reported,
// including the ones that fail (López de Prado: report every trial behind a backtest). Do not edit a PASS line after
// seeing a result — add a new, separately-labelled trial instead.
//
// Tests
//   T1  End-of-day momentum — sign of the return from the prior close to 15:30 predicts 15:30 -> close
//       (Baltussen, Da, Lammers & Martens, JFE 2021); first-half-hour predictor variant (Gao, Han, Li & Zhou, JFE 2018).
//       Measured on the underlying, and as option P&L (0DTE and 2DTE ATM, Black-Scholes on that day's VIX/VXN).
//   T2  Noise-area intraday momentum held to a VWAP/boundary trailing stop or the close (Zarattini & Aziz 2024,
//       "Beat the Market", SPY) — approximation of their rules (bands from the 14-day average move-from-open at each
//       half-hour; entries checked on the half hour from 10:00). Compared, on the SAME entries, with APEX's current
//       intraday-trend style exit (out after 60 minutes).
//   T3  Turn of the month — last trading day + first three (McConnell & Xu, FAJ 2008; Etula et al., RFS 2020).
//   T5  Volatility picks the sleeve — T2 by VIX tercile (trend should be best when VIX is high), and a plain VWAP-band
//       fade baseline by VIX tercile (fading should be best when VIX is low). Gao et al.; Zarattini & Aziz.
//   T6  Continuation after a level breaks (Osler 2000/2003) — prior-day high/low and $5 round numbers.
//   T2-opt (v1.1, pre-registered 10/15 BEFORE its first run) — T2's entries and exits priced as ~0.50-delta options
//       with >= 2 days to expiry. Holding an option to the close pays theta the share version doesn't.
//   Concentration (v1.1, diagnostic, added AFTER seeing QQQ 2018 carry T2) — each year's share of total P&L.
// v1.1 grading: a test reports INCOMPLETE (never PASS) when either half has < 250 days, a VIX tercile cell has < 60 days,
// or the ticker's data ends more than 10 days before the run date (10/15: QQQ stopped at 2021 on a shared fetch budget).
//   v1.2 (pre-registered 10/16 BEFORE their first run):
//   T2-opt14 (trial #21, one shot) — T2's trades on APEX's real intraday-trend instrument: 0.50 delta, 14 calendar
//       (≈ 10 trading) days to expiry, $0.03 round-trip spread.
//   T7  APEX's own intraday-trend sleeve replayed on 5-minute bars, rules read from constants.js: break of the
//       9:30-9:45 range, >= ITREND_VWAP_MIN past VWAP with VWAP slope agreeing, ADX >= ITREND_ADX_MIN, 10:00-12:00,
//       30-min cooldown, one open per side; live exits on a 0.50-delta 14-DTE option (−30% stop, profit-lock ladder,
//       20-min no-arm cut, 60-min cap, 3:15 flatten). Compared with the SAME entries held to a VWAP trail or the close.
//       Not replayable: the negative-gamma block (no gamma history), breadth, the CVD tag. ADX is computed on trailing
//       5-minute bars including the prior session (live uses the session's 1-minute bars) — close, not identical.
//   v1.3 (pre-registered 10/19 BEFORE its first run):
//   T8  Selling premium, on REAL option prices: Cboe's benchmark indexes built from actual SPX option trades — PUT
//       (S&P 500 put-write, cash-secured) and CNDR (S&P 500 iron condor, defined risk) — against SPY buy-and-hold
//       (Alpaca daily bars, dividend-adjusted = total return). BXM (covered call) reported, not graded.
//   v1.4 (pre-registered 11/25 BEFORE their first run) — the "try them all" batch, on DAILY data (runB2, ?tests=B2):
//   T9  Overnight hold — buy the close, sell the next open (Cliff, Cooper & Gulen 2008; Kelly & Clark 2011;
//       Lou, Polk & Skouras, JFE 2019). SPY and QQQ, dividend-adjusted daily bars, against buy-and-hold.
//   T10 Trend on five ETFs — Faber (2007, J. Wealth Management): hold each of SPY/EFA/IEF/VNQ/DBC while its month-end
//       close is above its 10-month average, else T-bills via BIL (time-series momentum: Moskowitz, Ooi & Pedersen, JFE 2012).
//   T11 Put credit spread on REAL option prices — no Cboe index is a put spread, so it is built from two that are:
//       PUT (cash + short monthly at-the-money SPX put) + the long monthly 5%-out-of-the-money put held inside PPUT.
//   v1.5 (pre-registered 12/1 BEFORE their first run) — dealer gamma, on the SqueezeMetrics daily GEX series (May 2011 on):
//   T12 Last half hour by gamma — follow the day when gamma is in its lowest fifth, fade it in the highest fifth
//       (Baltussen, van Bekkum & Da, JFE 2021: end-of-day momentum is a hedging-flow effect, stronger when gamma is negative).
//   T13 Does the QQQ noise-area momentum rule (T2, what the live QQQ sleeve trades) earn more on low-gamma days?
//   v1.6 (pre-registered 12/1 BEFORE their first run) — a stricter standard (flowStd.js) and three tests on DAILY data
//   (flowB3.js, ?tests=B3). From here a test is graded on ALPHA against SPY buy-and-hold with a t-statistic, not on a raw
//   Sharpe ratio. The old lines stay as written; the two past passes (T2 on QQQ, T11) are RE-SCORED on the new standard.
//   T14 Rebalancing pressure, SPY against IEF (Harvey, Mazzoleni & Melone 2025).
//   T15 Dual-signal VIX ETP rule (Zarattini, Mele & Aziz 2025, "The Volatility Edge").
//   T16 Macro announcement days: FOMC, Employment Situation, ISM Manufacturing (Savor & Wilson 2013 and others).
//   v1.7 (pre-registered 12/1 evening, BEFORE any of its data was downloaded) — is the one rule that passed real?
//   T17  The T2 rule, unchanged, on eight ETFs never looked at (IWM, DIA, XLK, SMH, XLF, XLE, XLV, EEM), graded as ONE
//        equal-weight portfolio on the v1.6 standard. T2 was run on two tickers and passed on one; after 42 trials that
//        one pass has a deflated Sharpe of 0.80.
//   T13F T13's gamma split on sessions after 12/1/2026 only (forward; recorded, and graded when it has the days).
//   v1.8 (pre-registered 12/1 night, BEFORE any of its data was downloaded) — flowTrend.js, ?tests=T18
//   T18  Trend following on individual stocks (Zarattini, Pagani & Wilcox 2025): buy at an all-time high, trail a stop
//        10 ATRs under it; point-in-time S&P 500 members; graded on the v1.6 standard.
// Not testable here (no history in Alpaca): expiration pinning (needs historical open interest).
'use strict';

const TO = require('./trendOptions');
const STD = require('./flowStd');

// ── PRE-REGISTERED PASS LINES (written 10/15 before any run) ──────────────────────────────────────────────────────
const PASS = {
  T1:  'Signed last-30-min return > 0 with t >= 2.0 over the full sample, AND positive in at least 2 of the last 3 calendar years — per ticker, on the underlying net of 1 bp per side. Option versions are reported; an option version passes only if its mean P&L per trade > 0 with t >= 2.0.',
  T2:  'Annualised Sharpe >= 0.5 net of 1 bp per side, AND positive in both halves (2016-2020, 2021-on) — per ticker. Hold-vs-cap: holding to the trail/close beats the 60-minute cap on the SAME entries in both halves.',
  T3:  'Turn-of-month minus other days, mean close-to-close return > 0 with t >= 2.0, AND positive in both halves — per ticker.',
  T5:  'T2 Sharpe in the high-VIX tercile > low-VIX tercile, AND fade-baseline Sharpe in the low-VIX tercile > high-VIX tercile — both halves, per ticker.',
  T6:  'Mean 30-minute continuation after a break > 0 with t >= 2.0 AND positive in both halves — per ticker, separately for prior-day high/low and for $5 round numbers.',
  // v1.1 — written 10/15 after the first run, BEFORE T2-opt was ever computed
  T2opt: 'T2 entries/exits priced as options (strike at the entry price ≈ 0.50 delta, 2 trading days + the rest of the session to expiry, Black-Scholes on the prior-day VIX/VXN, $0.02 round-trip spread): mean return on premium per trade > 0 with t >= 2.0, AND positive in both halves — per ticker.',
  CONC:  'Diagnostic, added AFTER seeing the first run: each calendar year\'s share of total T2 / T2-opt P&L. No sleeve is built if one year is more than half of the total.',
  GRADE: 'INCOMPLETE instead of PASS/fail when either half has < 250 days, a VIX tercile cell has < 60 days, or the data ends > 10 days before the run.',
  // v1.2 — written 10/16, BEFORE T2-opt14 or T7 were ever computed
  T2opt14: 'Trial #21, one shot: T2-opt with APEX\'s intraday-trend instrument — 14 calendar (≈10 trading) days to expiry, $0.03 round-trip spread, strike at the entry price. Same pass line as T2opt.',
  T7a:  'APEX intraday-trend as live (entries + live exits, as 0.50-delta 14-DTE options, $0.03 spread): mean return on premium per trade > 0 with t >= 2.0, AND positive in both halves — per ticker.',
  T7b:  'The SAME T7 entries held to a VWAP trail (exit on a 5-minute close back across VWAP) or the close, as the same options: mean return per trade beats the live exits in both halves — per ticker.',
  T7c:  'The held version on shares (net 1 bp per side): annualised daily Sharpe >= 0.5 AND positive in both halves — per ticker (the T2 line).',
  T7cOpt: 'The held version as the same options: mean return on premium per trade > 0 with t >= 2.0, AND positive in both halves — per ticker.',
  // v1.3 — written 10/19, BEFORE T8 was ever computed
  // v1.4 — written 11/25, BEFORE T9, T10 or T11 were ever computed. One shot each.
  T9:   'Overnight hold (buy the close, sell the next open) on dividend-adjusted daily bars, 2016 on, net of 1 bp per side (2 bp a night) — per ticker (SPY, QQQ): annualised Sharpe >= buy-and-hold\'s on the same days, AND worst drawdown no deeper than buy-and-hold\'s, AND mean net overnight return > 0 in both halves. Reported, not graded: the result before costs, and the open-to-close leg.',
  T10:  'Faber (2007) on SPY, EFA, IEF, VNQ, DBC at 20% each: an ETF is held while its month-end close (dividend-adjusted) is above the average of its last 10 month-end closes, otherwise that 20% is in T-bills (BIL, the 1-3 month Treasury bill ETF, dividend-adjusted); decided at the month-end close, traded at the NEXT session\'s close, 2 bp per side on everything traded, back to 20% each at every monthly trade. One trial: Sharpe over T-bills >= 0.5, AND >= the same five held 20% each (rebalanced monthly, same costs), AND worst drawdown no deeper than that benchmark\'s, AND mean excess return > 0 in both halves. SPY buy-and-hold is reported, not graded.',
  T11:  'Put credit spread on real SPX option prices, built from two Cboe indexes: daily return = PUT + PPUT − SPY total return (PUT = cash + short monthly at-the-money put; PPUT − SPY = the long monthly 5%-out-of-the-money put). The T8 line: annualised Sharpe >= SPY buy-and-hold\'s AND worst drawdown no deeper, 2016-01-04 on; both indexes current (<= 10 days old). One trial. The two legs are reported separately, not graded.',
  // v1.5 — written 12/1, BEFORE T12 or T13 were ever computed. One shot each.
  T12:  'Last half hour by dealer gamma: 15:30 to the close on shares, net of 1 bp per side. A day\'s gamma = SqueezeMetrics GEX at the PRIOR close, ranked against its previous 252 days. Two arms per ticker (SPY, QQQ), each graded alone: FOLLOW the day\'s direction (prior close to 15:30) on days in the lowest fifth; FADE it on days in the highest fifth. An arm passes if its mean net return per traded day > 0 with t >= 2.0 AND is > 0 in both halves, with at least 100 traded days in each half. Reported, not graded: the middle three fifths, negative-GEX days, and all days.',
  T13:  'QQQ noise-area momentum (the T2 rule, unchanged) split by the same gamma ranking: days below the 252-day median vs days at or above it. Passes if the mean net daily return on low-gamma days exceeds that on high-gamma days with t >= 2.0 (unequal variances) AND the difference is > 0 in both halves AND the low-gamma days alone have Sharpe >= 0.5, with at least 100 days in every cell. One trial (QQQ). SPY and the thirds are reported, not graded.',
  // v1.6 — written 12/1, BEFORE T14, T15 or T16 were ever computed, and before either re-score was computed. One shot each.
  STD:  'The v1.6 standard, for every test written from 12/1 on. The grade is alpha: the intercept of a regression of the rule\'s daily return over T-bills (BIL) on SPY buy-and-hold\'s return over T-bills, with its t-statistic (heteroskedasticity-robust). Tier A — peer-reviewed and replicated out of sample by another study, run at the paper\'s parameters, one specification: alpha t >= 2.5. Tier B — working paper, single study, or any APEX-specific choice of parameters or instruments: alpha t >= 3.0. Tier C — in-house idea: deflated Sharpe ratio >= 0.95 at the number of trials run to date. Every tier also needs alpha > 0 in both halves (2016-2020, 2021-on); alpha t >= 2.0 at TWICE the assumed trading cost; alpha > 0 with every trade made one period late; data no more than 10 days old. The cost and delay checks apply where the rule has a cost to double or a trade to delay. Reported, never graded: Sharpe over T-bills, the deflated Sharpe ratio, worst drawdown, each year.',
  T2R:  'Re-score of T2 on the v1.6 standard. The rule and its result are unchanged and this is not a new trial; the line was written knowing T2\'s old t-statistic on QQQ was about 3, so it is not a blind test. Tier B (a working-paper rule, run with APEX approximations, on QQQ as well as SPY): alpha against SPY buy-and-hold t >= 3.0; alpha > 0 in both halves; alpha t >= 2.0 with the trading cost doubled (4 bp a round trip); alpha > 0 when every entry and exit is made one 5-minute bar late. Per ticker. The rule is flat overnight, so its return is already a return over T-bills.',
  T11R: 'Re-score of T11 on the v1.6 standard. Unchanged, not a new trial, and written after T11 passed on a raw Sharpe ratio. Tier B (an APEX construction from two indexes): alpha against SPY buy-and-hold t >= 3.0 and alpha > 0 in both halves, every return taken over T-bills (BIL). The cost and delay checks do not apply: an index has no trade to double or delay.',
  T14:  'Rebalancing pressure (Harvey, Mazzoleni & Melone 2025, working paper; their sample ends March 2023). Tier B. Daily, SPY against IEF, dividend-adjusted closes. A simulated 60/40 SPY/IEF portfolio drifts with each day\'s returns. Threshold signal = the average, over 26 copies with no-trade bands of 0.0% to 2.5% in 0.1% steps, of (equity weight − 60%) at the close; a copy goes back to 60/40 after a close outside its band. Calendar signal = (equity weight − 60%) of a copy that goes back to 60/40 only after the last session of each month. Weight at the close of day t = half of (−Threshold / 1.5%) plus half of: sign(−Calendar) when t is one of the last five sessions of the month; sign(Calendar four sessions earlier) when t is the first session of a month; 0 on other days. Next day\'s return = weight × (SPY return − IEF return), less 1 bp per side on each leg for the change in weight. Graded from the first session of February 2016: alpha t >= 3.0; alpha > 0 in both halves; alpha t >= 2.0 at twice the cost; alpha > 0 with every weight applied one session late. One trial. Reported, not graded: SPY alone against T-bills at the same weights, each signal alone, and 2023-03-18 on (after the paper\'s sample).',
  T15:  'Dual-signal VIX ETP rule (Zarattini, Mele & Aziz 2025, "The Volatility Edge", working paper, rule set 3, fixed weights). Tier B. At each close: eVRP = VIX − (standard deviation of the last 10 daily SPY returns × √252 × 100). Short volatility 20% of equity if eVRP > 0 and VIX < VIX3M; short 10% if eVRP <= 0 and VIX < VIX3M; long volatility 20% if eVRP <= 0 and VIX > VIX3M; otherwise cash. Short volatility is SVXY held long — at the stated weight while SVXY was a −1x fund (decisions before 2018-02-27), at twice the weight since it became −0.5x. Long volatility is VIXY. The rest earns T-bills (BIL). Traded at the same close, and only when a holding is more than 2 points of equity from its target; 5 bp of the amount traded. 2016 on. Graded: alpha t >= 3.0; alpha > 0 in both halves; alpha t >= 2.0 at 10 bp; alpha > 0 with every signal applied one session late. One trial. INCOMPLETE if SVXY or VIXY shows a daily move above 40% other than SVXY on 2018-02-06 (a sign the split adjustment is wrong: an unadjusted 2-for-1 split reads as about −50%). Reported, not graded: Sharpe over T-bills, worst drawdown, February 2018, and 2025-06-01 on (after the paper).',
  T16:  'Macro announcement days (Savor & Wilson 2013; Lucca & Moench 2015; Hu, Pan, Wang & Zhu 2022). Tier B, not A: the choice of these three releases comes from a 1996-2023 table (Knox, Londono, Samadi & Vissing-Jorgensen 2024) that overlaps the test window. Long SPY from the prior close to the close on: scheduled FOMC statement days (Federal Reserve calendar; unscheduled meetings and notation votes excluded); Employment Situation release days (BLS schedule, as actually released); ISM Manufacturing days (the first NYSE session of the month — in January the first session in 2016-2017 and the second from 2018, ISM\'s holiday). A release on a day the NYSE is closed counts on the next session. T-bills on every other day. 2 bp per event day. The date list is in flowB3.js, compiled 12/1 from those calendars before any return was looked at, and runs to 2026-12-31. Graded: alpha t >= 3.0; alpha > 0 in both halves; alpha t >= 2.0 at 4 bp per event day. The delay check does not apply (the day is the event). One trial. Reported, not graded: each release alone, and the session after each event day.',
  // v1.7 — written 12/1 (evening), BEFORE any 5-minute bar of these eight tickers was downloaded. One shot.
  T17:  'Out-of-sample check of the one rule that has passed. The T2 noise-area momentum rule, unchanged in every parameter, on IWM, DIA, XLK, SMH, XLF, XLE, XLV and EEM — the list fixed 12/1 before any of the eight was looked at: liquid, unleveraged US-listed equity ETFs with history from 2016, not SPY or QQQ. 5-minute bars 2016 on, split-adjusted (some of these have split), 1 bp per side. ONE trial: an equal-weight portfolio — each day, the sum of the eight tickers\' net rule returns divided by eight; a ticker with no full session that day, or whose open is more than 25% from its prior close, earns 0 that day. Tier B on the v1.6 standard: alpha against SPY buy-and-hold t >= 3.0; alpha > 0 in both halves; alpha t >= 2.0 at twice the cost (4 bp a round trip); alpha > 0 with every entry and exit one 5-minute bar late. INCOMPLETE if any of the eight has fewer than 2,000 days or ends more than 10 days before the run. Reported, not graded: each ticker alone, and the six without XLK and SMH (the two that move most closely with QQQ).',
  T13F: 'Forward check of T13. Written 12/1 after T13 passed on 2016-2026, so not blind to that result; blind to every session after 2026-12-01. The same split — the T2 rule on QQQ, days below the 252-day gamma median against days at or above it — on sessions AFTER 2026-12-01 only. INCOMPLETE until each side has 100 days. Then it passes if low-gamma days beat high-gamma days with t >= 2.0 AND the low-gamma days alone have Sharpe >= 0.5. Its power is low: if the 11-year gap (about 5 bp a day) holds, the expected t is about 0.7 after one year and reaches 2 only after seven to eight years. It is here so the split is watched on days nobody has seen, not because it will decide soon. No trading change rests on it.',
  // v1.8 — written 12/1 (night), BEFORE any stock's daily bars were downloaded for it. One shot.
  T18:  'Trend following on individual stocks (Zarattini, Pagani & Wilcox 2025, "Does Trend Following Still Work on Stocks?", working paper). Tier B. Universe: companies in the S&P 500 on the day of the signal — the membership history in sp500Members.json (from github.com/fja05680/sp500, frozen 12/1, lists to 2026-08-18; the last list is used after that). Alpaca daily bars adjusted for splits and dividends, 2016 on. Signal at a close: the stock is a member, has at least 252 sessions of its own history, its close is at or above its highest close in that history, its close is at least $10 and its 42-day average dollar volume at least $1 million. Buy at the next open. Stop = the highest close to date × (1 − 10 × 42-day ATR ÷ close), recomputed at each close and never lowered; sell at the open after a close below it. A stock whose price history ends is sold at its last price. Size, set once at entry and never re-weighted: (30% ÷ its 42-day annualised volatility) ÷ max(200, stocks held) of equity; no entry that would take the total above 100% of equity (the most liquid first when several compete); the rest earns T-bills (BIL). 5 bp per side. Signals from 2017-01-03 (a one-year warm-up). Graded: alpha against SPY buy-and-hold t >= 3.0; alpha > 0 in both halves (2017-2020, 2021-on); alpha t >= 2.0 at 10 bp per side; alpha > 0 with every order one session late. One trial. INCOMPLETE, with no result computed, if price history covers the membership of fewer than 90% of the tickers (a survivors-only test proves nothing). This is not the paper\'s own test: the paper uses about 3,000 stocks, each stock\'s full price history, daily re-weighting and up to 2x leverage. Stated before the run: the paper\'s own yearly returns for 2017-2023 add up to about 64% against about 103% for SPY, so a fail is the likelier outcome.',
  T19:  'After a stock has already run from the open, does following it pay? Written 12/16, before any 15-minute bar was downloaded. Tier B. Symbols: the agent sleeve\'s twelve stocks (AAPL, MSFT, NVDA, AMZN, GOOGL, META, TSLA, AVGO, AMD, JPM, XOM, LLY), fixed before the run. Alpaca 15-minute bars, regular hours, split-adjusted, 2016 on; full sessions only; a day whose open is more than 25% from the prior close is dropped as a data break. Measure: at each half-hour check from 10:00 to 14:30 ET, the move from the 9:30 open to the close of the bar ending at the check, against the average absolute move by that same time of day over the previous 14 sessions (the noise measure of Zarattini, Aziz & Barbon 2024). Extended = the move is at least 1.0 times that average. Rule: at the FIRST check of the day at which a stock is extended, follow the move (long after a rise, short after a fall) at that bar\'s close and leave 60 minutes later at a bar close; one trade per stock per day; 1 bp per side. ONE trial: an equal-weight portfolio, each day the sum of the twelve stocks\' net trade results divided by twelve (a stock with no trade earns 0). PASS (following an extended stock pays) on the v1.6 standard: alpha against SPY buy-and-hold t >= 3.0; alpha > 0 in both halves (2016-20, 2021-on); alpha t >= 2.0 at twice the cost (4 bp a round trip); alpha > 0 with every entry and exit one 15-minute bar late. INCOMPLETE if any of the twelve has fewer than 2,000 days or data more than 10 days old. A second reading is fixed here so it cannot be chosen afterwards: REVERSAL (an extended stock tends to come back) = the same portfolio BEFORE costs has a mean daily result below 0 with t <= -3.0 and below 0 in both halves. It is reported beside the grade; it does not make a fade a tradable rule (that would be another trial). Anything between the two readings is no evidence either way. Reported, not graded: the six funds (SPY, QQQ standing in for QQQM, IWM, DIA, TLT, GLD); each symbol alone; up moves and down moves; by time of day; and a table of the next 60 minutes at every check by how extended the symbol was, which is what the agent sleeve is shown. Known tilt: the twelve are today\'s largest companies, so they are survivors and past winners, which favours following an up move. Why: over 12/14-12/16 the agent\'s 21 entries made after a symbol had already moved 30 bp or more its way averaged -30 bp against +12 bp for the other 15 (t -2.7; three days, a split found after the fact). My expectation, stated before the run: a fail with no reversal is the likeliest result (intraday momentum failed on seven of seven tickers outside technology in T2 and T17, and the twelve are mostly technology, where it was positive).',
  // v2.0 — written 12/23, BEFORE any bar was downloaded for it or any of flowDayType.js was run on real data. A classification
  // test: it grades no return, so it is not counted in TRIALS_TO_DATE (the count behind the deflated Sharpe ratio).
  T20:  'Can the kind of day be told in the morning? Written 12/23, before any bar was downloaded for it. A classification, not a trading rule: no return is graded. Symbols: SPY (graded; the agent sleeve\'s day type is SPY\'s) and QQQ (the replication). Alpaca 15-minute bars, regular hours, split-adjusted, 2016 on; full sessions only; a day whose open is more than 25% from the prior close is dropped as a data break. At each of three checks (10:00, 10:30, 11:00 ET) the REST of the day, from the close of the bar ending at the check to the session close, is labelled by the agent sleeve\'s own line: trend_up or trend_down when it kept 60% or more of its range (|close - price at the check| / (high - low from the check on), by the sign of the move), otherwise range. Five readings, each made only from bars that ended at or before the check, each saying trend_up, trend_down or range: (1) noise_band: the move from the 9:30 open against the average absolute move by that time of day over the previous 14 sessions; at or beyond that average = a trend in its direction (Zarattini, Aziz & Barbon 2024). (2) open_and_vwap: the price above both the open and the session VWAP, below both, or between. (3) first_half_hour: the return from the prior close to 10:00 against its average absolute size over the previous 14 sessions; at or beyond = a trend in its sign; the same reading is scored at all three checks (Gao, Han, Li & Zhou 2018). (4) opening_range: the price above the first half hour\'s high, below its low, or inside it; 10:30 and 11:00 only. (5) agreement: readings 1, 2 and 4 all naming the same trend, otherwise range; 10:30 and 11:00 only. That is 13 cells. A cell PASSES when, on SPY: the reading names what the rest of the day became on a share of days at least 5 percentage points above the best constant guess (always naming the most common label on those same days); the day-by-day difference between the reading and that guess has t >= 3.0 (13 cells are looked at; at 3.0 the chance that any one passes by luck is under about 2%); the reading is ahead of the constant guess in both halves (2016-20, 2021-on), each with at least 250 days; and the same cell is ahead of its own constant guess on QQQ. T20 passes if any cell passes. INCOMPLETE if either symbol has fewer than 2,000 days or bars more than 10 days old. Reported, not graded: each cell on the whole-day label the agent is scored on every night (a morning reading already contains part of that day, so it flatters every reading); how often each reading names a trend and the move from the check to the close in that direction; and the table of what the rest of the day became after each reading, which is what the agent would be shown for a cell that passes. Not tested here, because bars cannot rebuild them: dealer gamma, breadth and VIX. Why: the agent\'s 9:20 call was right on 1 day of 5; three readings recorded since 12/22 are no better than a coin after 8 days; on 12/23 all three said range at 11:05 on a day that kept 76% of its range, and the agent sold a condor on them. My expectation, stated before the run: no cell passes on SPY. Following the noise band failed on SPY over these years (T2), and a reading that names a trend on a minority of days has to be right on most of them to beat always saying the most common kind. A fail means the agent is told the kind of day is not known in the morning; it does not show that nothing could tell it.',
  // v2.1 — written 12/27, BEFORE any bar was downloaded for it or any of flowDaySize.js was run on real data, and before any
  // size figure had been computed anywhere (T20's report carries directions and labels, no sizes). A classification test: it
  // grades no return, so it is not counted in TRIALS_TO_DATE.
  T21:  'Can the SIZE of the rest of the day be told in the morning? Written 12/27, before any bar was downloaded for it and before any size figure was computed (T20\'s report, seen that morning, carries directions and labels, no sizes). A classification, not a trading rule: no return is graded. Symbols, bars, sessions and data rules as T20: SPY graded, QQQ the replication; Alpaca 15-minute bars, regular hours, split-adjusted, 2016 on; full sessions only (a session with under 5% of its volume from 1:00 pm on is a half day and left out); a day whose open is more than 25% from the prior close is dropped. At each of three checks (10:00, 10:30, 11:00 ET) the SIZE of the rest of the day is its range: (highest high - lowest low from the check to the close, the price at the check included) / the price at the check. The label is BIG when that range is above the median of the same figure, at the same check, over the previous 20 sessions; otherwise SMALL. Five readings, each made only from what was known at the check, each BIG when above its own median over the previous 20 sessions and otherwise SMALL: (1) morning_range: (high - low from the open to the check) / the open. (2) morning_move: |price at the check / open - 1|. (3) morning_volume: shares traded from the open to the check. (4) gap: |open / prior close - 1|. (5) yesterday: the prior session\'s whole-day range (high - low) / open, against the median of the 20 sessions before it. Readings 4 and 5 do not change with the check; each is scored at all three. That is 15 cells. A cell PASSES when, on SPY: the reading names the label on a share of days at least 5 percentage points above the best constant guess (always BIG or always SMALL, whichever is right more often on those same days); the day-by-day difference between the reading and that guess has t >= 3.0 (15 cells are looked at; at 3.0 the chance that any one passes by luck is about 2%); the reading is ahead of the constant guess in both halves (2016-20, 2021-on), each with at least 250 days; and the same cell is ahead of its own constant guess on QQQ. T21 passes if any cell passes. INCOMPLETE if either symbol has fewer than 2,000 days or bars more than 10 days old. Reported, not graded: the rank correlation between each reading and the size that followed; and THE TABLE, which is what the agent would be shown for a cell that passes: after BIG and after SMALL, the median and 80th-percentile range of the rest of the day, how far the close was from the price at the check (median, 80th and 90th percentile, and the share of days it ended within 0.25%, 0.50%, 0.75% and 1.00%), and the furthest the price went from it (median, 80th percentile, and the share of days it never went beyond 0.50% and 1.00%). Not tested here, because bars cannot rebuild them: implied volatility, VIX and dealer gamma. So a pass says the morning tells the size; it does not say the morning tells more than option prices already do. Why: T20 found no morning reading that names the kind of day (every cell 12 to 43 points behind always saying range in 2016-20); the 12/23 condor lost because SPY ended 0.5% past a strike, which is a question of size. My expectation, stated before the run: morning_range passes at all three checks with about 60% right (volatility clusters within the day: Andersen & Bollerslev 1997); morning_volume and yesterday are ahead and may pass; morning_move is ahead by less; gap is the weakest and fails.',
  T22:  'Does fading a move that is already 2x pay? Written 12/28, before any bar of the sixteen was downloaded. Tier B. Origin: the table of T19 (12/27), which was not a trial: on the agent\'s twelve stocks and six funds, at half-hour checks where a symbol had moved 2x or more its average move for that time of day, the next 60 minutes went against the move (stocks -8.1 bp, t -12.1; funds -6.3 bp, t -15.0). THOSE EIGHTEEN SYMBOLS ARE EXCLUDED HERE: a rule fitted to a table and graded on the same bars would pass by construction. Symbols (the holdout, fixed before the run; none was ever downloaded by this harness): BAC, WFC, GS, JNJ, UNH, PFE, PG, KO, WMT, HD, CVX, CAT, BA, CSCO, INTC, DIS. Alpaca 15-minute bars, regular hours, split-adjusted, 2016 on; full sessions only (a day with under 20% of its volume from 1:15 pm is an early close and is left out); a day whose open is more than 25% from the prior close is dropped as a data break. Measure: T19\'s, unchanged: at each half-hour check from 10:00 to 14:30 ET, the move from the 9:30 open to the close of the bar ending at the check, against the average absolute move by that same time of day over the previous 14 sessions. Rule: at the FIRST check of the day at which a stock\'s move is at least 2.0 times that average, take the OTHER side (short after a rise, long after a fall) at that bar\'s close and leave 60 minutes later at a bar close; one trade per stock per day; 1 bp per side. ONE trial: an equal-weight portfolio, each day the sum of the sixteen stocks\' net trade results divided by sixteen (a stock with no trade earns 0). PASS on the v1.6 standard: alpha against SPY buy-and-hold t >= 3.0; alpha > 0 in both halves (2016-20, 2021-on); alpha t >= 2.0 at twice the cost (4 bp a round trip); alpha > 0 with every entry and exit one 15-minute bar late. INCOMPLETE if any of the sixteen has fewer than 2,000 days or data more than 10 days old. Reported, not graded: per trade before costs; shorts after rises and longs after falls apart; by time of day; by how far the move had gone (2x to 3x, 3x or more); each symbol alone. What a pass would mean: the fade becomes a CANDIDATE for the agent sleeve, to be shadowed on its own tape before anything is switched on; a borrow, the uptick rule and fills inside a bar are not modelled. What a fail means: the question is closed for these parameters; no second multiple, holding time or symbol list will be run to rescue it. Why now: on 12/27 I argued against the fade on cost, quoting 12-15 bp for the agent\'s stock trades; its cost measured on 12/28 from its own fills is 2.6 bp a round trip, so that argument was wrong and the fade is owed a test. My expectation, stated before the run: the move comes back on the new stocks too, by a few bp a trade before costs, and the likeliest result is a fail on the twice-cost line or the one-bar-late line (the published work finds this reversal real, short-lived and small next to the spread); a clean pass is possible and would not surprise me as it would have on 12/27.',
  T8:   'Per index (PUT, CNDR), 2016-01-04 to now vs SPY buy-and-hold total return on the same dates: annualised Sharpe >= SPY\'s AND worst drawdown no deeper than SPY\'s; the index series must be current (<= 10 days old). 2007-2015 is reported against SPX without dividends (no total-return SPY history before 2016) and is NOT graded — it flatters the option indexes by roughly the dividend yield.',
};
const MIN_HALF_DAYS = 250, MIN_CELL_DAYS = 60, MAX_STALE_DAYS = 10;
const COST_BP = 1;           // per side, shares
const OPT_SPREAD = 0.02;     // $ per contract-share, round trip (0DTE/2DTE ATM SPY/QQQ are typically 1-2 cents wide)
const SPLIT = '2021-01-01';  // halves
// Trials behind the harness, for the deflated Sharpe ratio: 34 run through v1.4, 5 in v1.5 (T12 x4, T13), 3 in v1.6 (T14-T16).
// 2 in v1.7 (T17, T13F), 1 in v1.8 (T18), 1 in v1.9 (T19), 1 in v2.2 (T22). Re-scores are not trials. T20 and T21 are
// classification tests graded on their own lines, not return series, and are not counted here. Raise this with every new
// pre-registered trial.
const TRIALS_TO_DATE = 47;
const RTH_OPEN = 570, RTH_CLOSE = 960;   // minutes of day, ET

// ── ET helpers ──────────────────────────────────────────────────────────────────────────────────────────────────
const _fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function etParts(iso) {
  const p = {}; for (const x of _fmt.formatToParts(new Date(iso))) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, m: (+p.hour % 24) * 60 + (+p.minute) };
}

// bars: Alpaca bars [{t,o,h,l,c,v}] -> [{ date, bars:[{m,o,h,l,c,v}] }] regular hours only, sorted
function groupDays(bars) {
  const map = new Map();
  for (const b of bars || []) {
    const { day, m } = etParts(b.t);
    if (m < RTH_OPEN || m >= RTH_CLOSE) continue;
    if (!map.has(day)) map.set(day, []);
    map.get(day).push({ m, o: +b.o, h: +b.h, l: +b.l, c: +b.c, v: +b.v || 0 });
  }
  const out = [];
  for (const [date, bs] of [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    bs.sort((a, b) => a.m - b.m);
    if (bs.length < 60 || bs[0].m > RTH_OPEN + 5) continue;   // skip half days / gappy days (need ~a full session)
    let pv = 0, vv = 0;
    for (const b of bs) { const tp = (b.h + b.l + b.c) / 3; pv += tp * b.v; vv += b.v; b.vwap = vv > 0 ? pv / vv : b.c; }
    out.push({ date, bars: bs, open: bs[0].o, close: bs[bs.length - 1].c, lastM: bs[bs.length - 1].m });
  }
  for (let i = 1; i < out.length; i++) out[i].prevClose = out[i - 1].close;
  return out;
}
// close of the bar that ENDS at minute m (5-min bars start at m-5); falls back to the last bar before m
function pxAt(d, m) { let last = null; for (const b of d.bars) { if (b.m + 5 <= m) last = b; else break; } return last; }

// ── stats ────────────────────────────────────────────────────────────────────────────────────────────────────────
function summ(xs) {
  const v = xs.filter(x => x != null && isFinite(x)); const n = v.length;
  if (!n) return { n: 0, mean: null, t: null, hit: null, sd: null };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, sd, t: sd > 0 ? mean / (sd / Math.sqrt(n)) : null, hit: v.filter(x => x > 0).length / n };
}
const sharpe = (daily) => { const s = summ(daily); return s.sd > 0 ? s.mean / s.sd * Math.sqrt(252) : null; };
const byYear = (rows, f) => { const g = {}; for (const r of rows) (g[r.date.slice(0, 4)] = g[r.date.slice(0, 4)] || []).push(f(r)); return Object.fromEntries(Object.entries(g).map(([y, xs]) => [y, summ(xs)])); };
const halves = (rows, f) => ({ h1: summ(rows.filter(r => r.date < SPLIT).map(f)), h2: summ(rows.filter(r => r.date >= SPLIT).map(f)) });
// v1.1 grading: { pass, grade } — pass is only ever true on complete data
const grade = (ok, complete) => ({ pass: !!(complete && ok), grade: complete ? (ok ? 'PASS' : 'fail') : 'INCOMPLETE' });
const halvesOk = (h) => h.h1.n >= MIN_HALF_DAYS && h.h2.n >= MIN_HALF_DAYS;
const daysOk = (rows) => rows.filter(r => r.date < SPLIT).length >= MIN_HALF_DAYS && rows.filter(r => r.date >= SPLIT).length >= MIN_HALF_DAYS;
// v1.1 diagnostic: the largest calendar year's share of total P&L (null when the total isn't positive)
function concentration(rows, f) {
  const g = {}; let tot = 0;
  for (const r of rows) { const v = f(r); if (v == null || !isFinite(v)) continue; g[r.date.slice(0, 4)] = (g[r.date.slice(0, 4)] || 0) + v; tot += v; }
  if (!(tot > 0)) return { total: tot, topYear: null, topShare: null, tooConcentrated: null };
  const [y, v] = Object.entries(g).sort((a, b) => b[1] - a[1])[0];
  return { total: tot, topYear: y, topShare: v / tot, tooConcentrated: v / tot > 0.5 };
}

// ── T1: end-of-day momentum ─────────────────────────────────────────────────────────────────────────────────────
// iv(date) -> annualised implied vol (VIX/100 for SPY, VXN/100 for QQQ) or null
function t1(days, iv) {
  const rows = [];
  for (const d of days) {
    if (!(d.prevClose > 0) || d.lastM < 955) continue;
    const a = pxAt(d, 930), z = d.bars[d.bars.length - 1], f = pxAt(d, 600);
    if (!a || a.m + 5 !== 930) continue;
    const S0 = a.c, S1 = z.c, rROD = (S0 - d.prevClose) / d.prevClose, rLH = (S1 - S0) / S0;
    const dir = rROD > 0 ? 1 : rROD < 0 ? -1 : 0;
    const row = { date: d.date, rROD, rLH, rFH: f ? (f.c - d.prevClose) / d.prevClose : null, dir,
                  sharesBp: dir * rLH * 1e4 - 2 * COST_BP };
    const sig = iv ? iv(d.date) : null;
    if (sig > 0 && dir) {
      const type = dir > 0 ? 'call' : 'put', K = Math.round(S0);
      const T0 = (30 / 390) / 252, p0 = TO.bs(S0, K, T0, 0, 0, sig, type);           // 0DTE, 30 trading minutes left
      const p1 = Math.max(0, type === 'call' ? S1 - K : K - S1);
      row.opt0 = (p1 - p0 - OPT_SPREAD) / p0;                                            // return on premium
      const T2a = (2 + 30 / 390) / 252, T2b = 2 / 252;                                    // 2DTE, marked at the close
      const q0 = TO.bs(S0, K, T2a, 0, 0, sig, type), q1 = TO.bs(S1, K, T2b, 0, 0, sig, type);
      row.opt2 = (q1 - q0 - OPT_SPREAD) / q0;
    }
    rows.push(row);
  }
  const yrs = byYear(rows, r => r.sharesBp);
  const recent = Object.keys(yrs).sort().slice(-3);
  const full = summ(rows.map(r => r.sharesBp));
  const complete = daysOk(rows);
  const g1 = grade(full.mean > 0 && full.t >= 2 && recent.filter(y => yrs[y].mean > 0).length >= 2, complete);
  const gao = summ(rows.filter(r => r.rFH != null).map(r => Math.sign(r.rFH) * r.rLH * 1e4 - 2 * COST_BP));
  const o0 = summ(rows.map(r => r.opt0)), o2 = summ(rows.map(r => r.opt2));
  return { n: rows.length, full, byYear: yrs, recentYears: recent, halves: halves(rows, r => r.sharesBp), gao,
           opt0DTE: o0, opt2DTE: o2, ...g1, optPass: { dte0: complete && o0.mean > 0 && o0.t >= 2, dte2: complete && o2.mean > 0 && o2.t >= 2 },
           optGrade: { dte0: grade(o0.mean > 0 && o0.t >= 2, complete).grade, dte2: grade(o2.mean > 0 && o2.t >= 2, complete).grade } };
}

// ── T2: noise-area momentum (Zarattini & Aziz approximation) ────────────────────────────────────────────────────
const CHECKS = []; for (let m = 600; m <= 930; m += 30) CHECKS.push(m);   // 10:00 ... 15:30
function t2Day(days, i) {
  const d = days[i];
  if (i < 14 || !(d.prevClose > 0) || d.lastM < 955) return null;
  const sig = {};
  for (const m of CHECKS) {
    let s = 0, k = 0;
    for (let j = i - 14; j < i; j++) { const b = pxAt(days[j], m); if (b) { s += Math.abs(b.c / days[j].open - 1); k++; } }
    sig[m] = k >= 10 ? s / k : null;
  }
  const up = Math.max(d.open, d.prevClose), dn = Math.min(d.open, d.prevClose);
  let pos = 0, entry = null, entryM = null, trades = [], capTrades = [];
  for (const m of CHECKS) {
    const b = pxAt(d, m); if (!b || sig[m] == null) continue;
    const UB = up * (1 + sig[m]), LB = dn * (1 - sig[m]);
    if (pos > 0 && b.c < Math.max(UB, b.vwap)) { trades.push({ dir: 1, r: b.c / entry - 1, from: entryM, to: m, e0: entry, e1: b.c }); pos = 0; }
    else if (pos < 0 && b.c > Math.min(LB, b.vwap)) { trades.push({ dir: -1, r: 1 - b.c / entry, from: entryM, to: m, e0: entry, e1: b.c }); pos = 0; }
    if (pos === 0 && m < 930) {
      if (b.c > UB) { pos = 1; entry = b.c; entryM = m; }
      else if (b.c < LB) { pos = -1; entry = b.c; entryM = m; }
    }
  }
  const z = d.bars[d.bars.length - 1];
  if (pos) trades.push({ dir: pos, r: pos > 0 ? z.c / entry - 1 : 1 - z.c / entry, from: entryM, to: z.m + 5, e0: entry, e1: z.c });
  // same entries, APEX-style cap: out 60 minutes after entry (or at the trail/close if sooner)
  for (const tr of trades) {
    const capM = Math.min(tr.to, tr.from + 60), b = pxAt(d, capM) || z, e = pxAt(d, tr.from);
    capTrades.push(tr.dir * (b.c / e.c - 1));
    tr.capM = Math.min(capM, 960); tr.capPx = b.c;
  }
  const cost = 2 * COST_BP / 1e4;
  // v1.6: the same trades with every entry and exit one 5-minute bar late (an exit at the close stays at the close)
  let late = 0;
  for (const tr of trades) {
    const e = pxAt(d, tr.from + 5) || z, x = tr.to >= RTH_CLOSE ? z : (pxAt(d, tr.to + 5) || z);
    late += tr.dir * (x.c / e.c - 1) - cost;
  }
  return { date: d.date, ret: trades.reduce((s, t) => s + t.r - cost, 0), capRet: capTrades.reduce((s, r) => s + r - cost, 0), n: trades.length, late,
           holds: trades.map(t => t.to - t.from), trades };
}
function t2(days) {
  const rows = []; for (let i = 0; i < days.length; i++) { const r = t2Day(days, i); if (r) rows.push(r); }
  const sh = sharpe(rows.map(r => r.ret)), sh1 = sharpe(rows.filter(r => r.date < SPLIT).map(r => r.ret)), sh2 = sharpe(rows.filter(r => r.date >= SPLIT).map(r => r.ret));
  const h = halves(rows, r => r.ret), hc = halves(rows, r => r.capRet);
  const holdBeatsCap = (h.h1.mean - hc.h1.mean) > 0 && (h.h2.mean - hc.h2.mean) > 0;
  const trades = rows.reduce((s, r) => s + r.n, 0), holds = rows.flatMap(r => r.holds);
  return { days: rows.length, trades, sharpe: sh, sharpeH1: sh1, sharpeH2: sh2, daily: summ(rows.map(r => r.ret * 1e4)),
           capDaily: summ(rows.map(r => r.capRet * 1e4)), capSharpe: sharpe(rows.map(r => r.capRet)), byYear: byYear(rows, r => r.ret * 1e4),
           medianHoldMin: holds.length ? holds.sort((a, b) => a - b)[holds.length >> 1] : null,
           ...grade(sh >= 0.5 && h.h1.mean > 0 && h.h2.mean > 0, halvesOk(h)), holdBeatsCap: halvesOk(h) && holdBeatsCap,
           holdGrade: halvesOk(h) ? (holdBeatsCap ? 'PASS' : 'fail') : 'INCOMPLETE',
           conc: concentration(rows, r => r.ret), rows };
}

// ── T3: turn of the month ───────────────────────────────────────────────────────────────────────────────────────
function t3(days) {
  const byMonth = {}; for (const d of days) (byMonth[d.date.slice(0, 7)] = byMonth[d.date.slice(0, 7)] || []).push(d.date);
  const tom = new Set(); for (const ds of Object.values(byMonth)) { ds.sort(); tom.add(ds[ds.length - 1]); ds.slice(0, 3).forEach(x => tom.add(x)); }
  const rows = days.filter(d => d.prevClose > 0).map(d => ({ date: d.date, cc: (d.close / d.prevClose - 1) * 1e4, oc: (d.close / d.open - 1) * 1e4, tom: tom.has(d.date) }));
  const diff = (rs, k) => { const a = summ(rs.filter(r => r.tom).map(r => r[k])), b = summ(rs.filter(r => !r.tom).map(r => r[k]));
    const se = Math.sqrt((a.sd ** 2) / (a.n || 1) + (b.sd ** 2) / (b.n || 1)); return { tom: a, other: b, diff: a.mean - b.mean, t: se > 0 ? (a.mean - b.mean) / se : null }; };
  const full = diff(rows, 'cc'), h1 = diff(rows.filter(r => r.date < SPLIT), 'cc'), h2 = diff(rows.filter(r => r.date >= SPLIT), 'cc');
  return { closeToClose: full, h1, h2, openToClose: diff(rows, 'oc'), ...grade(full.diff > 0 && full.t >= 2 && h1.diff > 0 && h2.diff > 0, daysOk(rows)) };
}

// ── T5: volatility picks the sleeve ─────────────────────────────────────────────────────────────────────────────
function fadeDay(d) {   // VWAP-band fade baseline: >= 0.40% from VWAP at a half-hour check -> fade toward VWAP; out at VWAP, +60 min, or close
  let pos = 0, entry = null, entryM = null, r = 0;
  const cost = 2 * COST_BP / 1e4;
  for (const m of CHECKS) {
    if (m > 900) break;
    const b = pxAt(d, m); if (!b) continue;
    const x = b.c / b.vwap - 1;
    if (pos && (m - entryM >= 60 || (pos > 0 ? b.c >= b.vwap : b.c <= b.vwap))) { r += pos * (b.c / entry - 1) - cost; pos = 0; }
    if (!pos && Math.abs(x) >= 0.004) { pos = x > 0 ? -1 : 1; entry = b.c; entryM = m; }
  }
  if (pos) { const b = pxAt(d, Math.min(entryM + 60, 955)) || d.bars[d.bars.length - 1]; r += pos * (b.c / entry - 1) - cost; }
  return r;
}
function t5(days, t2res, vix) {
  if (!vix) return { note: 'no VIX history', pass: false };
  const v = {}; for (const d of days) { const prev = vix(d.date); if (prev > 0) v[d.date] = prev; }
  const vals = Object.values(v).sort((a, b) => a - b); if (vals.length < 100) return { note: 'VIX history too short', pass: false };
  const q1 = vals[Math.floor(vals.length / 3)], q2 = vals[Math.floor(2 * vals.length / 3)];
  const terc = (dt) => v[dt] == null ? null : v[dt] <= q1 ? 'low' : v[dt] <= q2 ? 'mid' : 'high';
  const fades = days.map(d => ({ date: d.date, ret: fadeDay(d) }));
  const cellN = {};
  const cell = (rows, half, tag) => {
    const rs = rows.filter(r => half === 'h1' ? r.date < SPLIT : half === 'h2' ? r.date >= SPLIT : true);
    const o = {}; for (const t of ['low', 'mid', 'high']) { const xs = rs.filter(r => terc(r.date) === t); o[t] = sharpe(xs.map(r => r.ret)); cellN[`${tag}.${half}.${t}`] = xs.length; } return o;
  };
  const trend = { all: cell(t2res.rows, 'all', 'trend'), h1: cell(t2res.rows, 'h1', 'trend'), h2: cell(t2res.rows, 'h2', 'trend') };
  const fade = { all: cell(fades, 'all', 'fade'), h1: cell(fades, 'h1', 'fade'), h2: cell(fades, 'h2', 'fade') };
  // v1.1: every graded cell must exist with >= MIN_CELL_DAYS days — an empty cell is no longer compared as zero
  const used = ['h1', 'h2'].flatMap(h => ['low', 'high'].flatMap(t => [[trend, 'trend', h, t], [fade, 'fade', h, t]]));
  const complete = used.every(([o, tag, h, t]) => o[h][t] != null && cellN[`${tag}.${h}.${t}`] >= MIN_CELL_DAYS);
  const ok = trend.h1.high > trend.h1.low && trend.h2.high > trend.h2.low && fade.h1.low > fade.h1.high && fade.h2.low > fade.h2.high;
  return { vixTerciles: [q1, q2], trend, fade, cellN, fadeSharpeAll: sharpe(fades.map(r => r.ret)), ...grade(ok, complete) };
}

// ── T6: continuation after a level breaks ───────────────────────────────────────────────────────────────────────
function t6(days) {
  const ev = { pd: [], round: [] };
  for (let i = 1; i < days.length; i++) {
    const d = days[i], p = days[i - 1];
    const pdH = Math.max(...p.bars.map(b => b.h)), pdL = Math.min(...p.bars.map(b => b.l));
    const seen = new Set();
    for (let k = 1; k < d.bars.length; k++) {
      const b = d.bars[k], a = d.bars[k - 1];
      if (b.m < 600 || b.m > 900) continue;
      const levels = [['pd', pdH], ['pd', pdL]];
      const r5 = Math.floor(Math.min(a.c, b.c) / 5) * 5 + 5; if (r5 > Math.min(a.c, b.c) && r5 < Math.max(a.c, b.c)) levels.push(['round', r5]);
      for (const [kind, L] of levels) {
        const key = kind + L; if (seen.has(key)) continue;
        const upBreak = a.c <= L && b.c >= L * 1.0003, dnBreak = a.c >= L && b.c <= L * 0.9997;
        if (!upBreak && !dnBreak) continue;
        seen.add(key);
        const f = pxAt(d, b.m + 5 + 30); if (!f || f.m + 5 !== b.m + 5 + 30) continue;
        ev[kind].push({ date: d.date, r: (upBreak ? 1 : -1) * (f.c / b.c - 1) * 1e4 });
      }
    }
  }
  const res = {};
  for (const k of ['pd', 'round']) { const full = summ(ev[k].map(e => e.r)), h = halves(ev[k], e => e.r);
    res[k] = { full, h1: h.h1, h2: h.h2, ...grade(full.mean > 0 && full.t >= 2 && h.h1.mean > 0 && h.h2.mean > 0, daysOk(days)) }; }
  return res;
}

// ── T2-opt: the same T2 trades priced as options (v1.1, pre-registered before its first run) ─────────────────────
// Strike at the entry price (≈ 0.50 delta); 2 trading days + the rest of the session to expiry; Black-Scholes on the
// prior-day VIX/VXN; $0.02 round-trip spread. Return on premium per trade. The 60-min-cap version is reported, not graded.
function t2opt(t2res, iv, o = {}) {
  if (!iv) return { note: 'no implied-vol history', pass: false, grade: 'INCOMPLETE' };
  const tdays = o.tradingDays != null ? o.tradingDays : 2, spread = o.spread != null ? o.spread : OPT_SPREAD;
  const yr = 252, tleft = (m) => Math.max(0, 960 - m) / 390;
  const px = (S, K, m, sig, type) => TO.bs(S, K, (tdays + tleft(m)) / yr, 0, 0, sig, type);
  const tr = [], cap = [];
  for (const row of t2res.rows || []) {
    const sig = iv(row.date); if (!(sig > 0)) continue;
    for (const t of row.trades || []) {
      if (!(t.e0 > 0) || !(t.e1 > 0)) continue;
      const type = t.dir > 0 ? 'call' : 'put', K = t.e0, p0 = px(t.e0, K, t.from, sig, type);
      if (!(p0 > 0.05)) continue;
      tr.push({ date: row.date, r: (px(t.e1, K, t.to, sig, type) - p0 - spread) / p0 });
      if (t.capPx > 0) cap.push({ date: row.date, r: (px(t.capPx, K, t.capM, sig, type) - p0 - spread) / p0 });
    }
  }
  const full = summ(tr.map(x => x.r)), h = halves(tr, x => x.r), capFull = summ(cap.map(x => x.r));
  const complete = daysOk(t2res.rows || []);
  return { full, h1: h.h1, h2: h.h2, cap: capFull, byYear: byYear(tr, x => x.r), conc: concentration(tr, x => x.r),
           ...grade(full.mean > 0 && full.t >= 2 && h.h1.mean > 0 && h.h2.mean > 0, complete) };
}

// ── T7: APEX intraday-trend replay (v1.2) ──────────────────────────────────────────────────────────────────────
function adxOf(bars, period = 14) {   // same Wilder ADX as signals.js calcADX
  if (!bars || bars.length < period * 2) return 20;
  const pDM = [], mDM = [], tr = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], a = bars[i - 1], up = b.h - a.h, dn = a.l - b.l;
    pDM.push(up > dn && up > 0 ? up : 0); mDM.push(dn > up && dn > 0 ? dn : 0);
    tr.push(Math.max(b.h - b.l, Math.abs(b.h - a.c), Math.abs(b.l - a.c)));
  }
  const wil = (arr) => { if (arr.length < period) return []; let sum = 0; for (let i = 0; i < period; i++) sum += arr[i]; const out = [sum]; for (let i = period; i < arr.length; i++) { sum = sum - sum / period + arr[i]; out.push(sum); } return out; };
  const sT = wil(tr), sP = wil(pDM), sM = wil(mDM); if (!sT.length) return 20;
  const dx = sT.map((t, i) => { if (!t) return 0; const p = 100 * sP[i] / t, m = 100 * sM[i] / t; return p + m ? 100 * Math.abs(p - m) / (p + m) : 0; });
  if (dx.length < period) return dx.reduce((x, y) => x + y, 0) / (dx.length || 1);
  let adx = 0; for (let i = 0; i < period; i++) adx += dx[i]; adx /= period;
  for (let i = period; i < dx.length; i++) adx = (adx * (period - 1) + dx[i]) / period;
  return adx;
}
function t7(days, iv, R = null) {
  const C = R || require('./constants');
  const START = Math.round((C.ITREND_START_ET ?? 10) * 60), END = Math.round((C.ITREND_END_ET ?? 12) * 60);
  const VW = C.ITREND_VWAP_MIN ?? 0.05, ADXMIN = C.ITREND_ADX_MIN ?? 25, COOL = C.ITREND_COOLDOWN_MIN ?? 30;
  const STOP = C.ITREND_STOP_PCT ?? 0.30, NOARM = C.ITREND_NOARM_MIN ?? 20, MAXH = C.ITREND_MAX_HOLD_MIN ?? 60;
  const ladder = C.ladderFloor, FLAT = 915, SPREAD = 0.03, TD = 10, yr = 252;
  const T = (m) => (TD + Math.max(0, 960 - m) / 390) / yr;
  const trades = [], dayRows = [];
  for (let i = 1; i < days.length; i++) {
    const d = days[i], prev = days[i - 1];
    if (d.lastM < 955) continue;
    const orB = d.bars.filter(b => b.m < 585); if (orB.length < 3) continue;
    const orH = Math.max(...orB.map(b => b.h)), orL = Math.min(...orB.map(b => b.l));
    const sig = iv ? iv(d.date) : null;
    const open = { call: null, put: null }, last = { call: -1e9, put: -1e9 }, dayTr = [];
    for (let k = 1; k < d.bars.length; k++) {
      const b = d.bars[k], e = b.m + 5;
      for (const side of ['call', 'put']) { const p = open[side]; if (p && e >= p.liveExitM) open[side] = null; }   // live book: free the side once its live exit has passed
      if (e < START || e >= END) continue;
      const vw = (b.c - b.vwap) / b.vwap * 100, slope = b.vwap - d.bars[k - 1].vwap;
      let side = null;
      if (vw >= VW && slope > 0 && b.c > orH) side = 'call'; else if (vw <= -VW && slope < 0 && b.c < orL) side = 'put';
      if (!side || open[side] || e - last[side] < COOL) continue;
      const win = prev.bars.slice(-30).concat(d.bars.slice(0, k + 1)).slice(-40);
      if (adxOf(win) < ADXMIN) continue;
      // ---- entry at this bar's close ----
      const dir = side === 'call' ? 1 : -1, S0 = b.c, K = S0;
      const p0 = sig > 0 ? TO.bs(S0, K, T(e), 0, 0, sig, side) : null;
      // live exits (option %, checked at each 5-min close)
      let peak = -Infinity, liveJ = null, reason = 'flatten-15:15';
      for (let j = k + 1; j < d.bars.length; j++) {
        const x = d.bars[j], xe = x.m + 5, held = xe - e;
        if (xe > FLAT) break;
        liveJ = j;
        if (!(p0 > 0)) { if (held >= MAXH) { reason = 'maxhold'; break; } continue; }
        const chg = TO.bs(x.c, K, T(xe), 0, 0, sig, side) / p0 - 1; peak = Math.max(peak, chg);
        const floor = ladder ? ladder(peak) : null;
        if (chg <= -STOP) { reason = 'stop'; break; }
        if (floor !== null && chg <= floor) { reason = 'lock'; break; }
        if (held >= NOARM && floor === null) { reason = 'noarm'; break; }
        if (held >= MAXH) { reason = 'maxhold'; break; }
      }
      if (liveJ == null) continue;   // entry too late to manage
      const lx = d.bars[liveJ], lxe = lx.m + 5;
      // held: VWAP trail (5-min close back across VWAP) or the close
      let hJ = d.bars.length - 1;
      for (let j = k + 1; j < d.bars.length; j++) { const x = d.bars[j]; if (dir > 0 ? x.c < x.vwap : x.c > x.vwap) { hJ = j; break; } }
      const hx = d.bars[hJ], hxe = hx.m + 5;
      const t = { date: d.date, side, e, reason, liveHold: lxe - e, heldHold: hxe - e,
        shLive: dir * (lx.c / S0 - 1) - 2 * COST_BP / 1e4, shHeld: dir * (hx.c / S0 - 1) - 2 * COST_BP / 1e4 };
      if (p0 > 0.05) {
        t.optLive = (TO.bs(lx.c, K, T(lxe), 0, 0, sig, side) - p0 - SPREAD) / p0;
        t.optHeld = (TO.bs(hx.c, K, T(hxe), 0, 0, sig, side) - p0 - SPREAD) / p0;
      }
      trades.push(t); dayTr.push(t);
      open[side] = { liveExitM: lxe }; last[side] = e;
    }
    dayRows.push({ date: d.date, held: dayTr.reduce((s, t) => s + t.shHeld, 0), live: dayTr.reduce((s, t) => s + t.shLive, 0), n: dayTr.length });
  }
  const complete = daysOk(dayRows);
  const opt = trades.filter(t => t.optLive != null);
  const oL = summ(opt.map(t => t.optLive)), oH = summ(opt.map(t => t.optHeld));
  const hL = halves(opt, t => t.optLive), hH = halves(opt, t => t.optHeld);
  const dH = halves(dayRows, r => r.held);
  const shSharpe = sharpe(dayRows.map(r => r.held));
  const reasons = {}; for (const t of trades) reasons[t.reason] = (reasons[t.reason] || 0) + 1;
  const med = (xs) => { const v = xs.slice().sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  const ivOk = !!iv && opt.length > 0;
  return {
    days: dayRows.length, trades: trades.length, perDay: dayRows.length ? trades.length / dayRows.length : 0, reasons,
    medLiveHold: med(trades.map(t => t.liveHold)), medHeldHold: med(trades.map(t => t.heldHold)),
    optLive: oL, optHeld: oH, optLiveHalves: hL, optHeldHalves: hH,
    shLive: summ(trades.map(t => t.shLive * 1e4)), shHeld: summ(trades.map(t => t.shHeld * 1e4)),
    shHeldSharpe: shSharpe, shHeldSharpeH1: sharpe(dayRows.filter(r => r.date < SPLIT).map(r => r.held)), shHeldSharpeH2: sharpe(dayRows.filter(r => r.date >= SPLIT).map(r => r.held)),
    byYearLive: byYear(opt, t => t.optLive), byYearHeld: byYear(opt, t => t.optHeld),
    bySide: { call: summ(opt.filter(t => t.side === 'call').map(t => t.optLive)), put: summ(opt.filter(t => t.side === 'put').map(t => t.optLive)) },
    concHeld: concentration(dayRows, r => r.held),
    rows: trades,
    a: grade(ivOk && oL.mean > 0 && oL.t >= 2 && hL.h1.mean > 0 && hL.h2.mean > 0, complete && ivOk),
    b: grade(ivOk && hH.h1.mean > hL.h1.mean && hH.h2.mean > hL.h2.mean, complete && ivOk),
    c: grade(shSharpe >= 0.5 && dH.h1.mean > 0 && dH.h2.mean > 0, complete),
    cOpt: grade(ivOk && oH.mean > 0 && oH.t >= 2 && hH.h1.mean > 0 && hH.h2.mean > 0, complete && ivOk),
  };
}

// ── T8: selling premium, on real option prices (v1.3) ─────────────────────────────────────────────────────────────
// series: { SPYTR, SPX, PUT, CNDR, BXM } each { 'YYYY-MM-DD': level }. Pure.
function seriesStats(dates, ser) {
  const px = dates.map(d => ser[d]); const r = [];
  for (let i = 1; i < px.length; i++) r.push({ date: dates[i], r: px[i] / px[i - 1] - 1 });
  const s = summ(r.map(x => x.r)), yrs = (dates.length - 1) / 252;
  let peak = px[0], dd = 0, ddAt = dates[0];
  for (let i = 0; i < px.length; i++) { peak = Math.max(peak, px[i]); const x = px[i] / peak - 1; if (x < dd) { dd = x; ddAt = dates[i]; } }
  const byYr = {}; for (const d of dates) { const y = d.slice(0, 4); if (!byYr[y]) byYr[y] = { a: ser[d] }; byYr[y].z = ser[d]; }
  // calendar-year return uses the prior year's last level as the base
  const yKeys = Object.keys(byYr).sort(), years = {};
  for (let i = 0; i < yKeys.length; i++) { const base = i ? byYr[yKeys[i - 1]].z : byYr[yKeys[i]].a; years[yKeys[i]] = byYr[yKeys[i]].z / base - 1; }
  const win = (a, b) => { const ds = dates.filter(d => d >= a && d <= b); return ds.length > 1 ? ser[ds[ds.length - 1]] / ser[ds[0]] - 1 : null; };
  return { n: r.length, cagr: px.length > 1 ? Math.pow(px[px.length - 1] / px[0], 1 / Math.max(yrs, 1e-9)) - 1 : null,
           vol: s.sd != null ? s.sd * Math.sqrt(252) : null, sharpe: sharpe(r.map(x => x.r)), maxDD: dd, maxDDAt: ddAt,
           sharpeH1: sharpe(r.filter(x => x.date < SPLIT).map(x => x.r)), sharpeH2: sharpe(r.filter(x => x.date >= SPLIT).map(x => x.r)),
           years, stress: { feb2018: win('2018-01-26', '2018-02-09'), covid2020: win('2020-02-19', '2020-03-23'), bear2022: win('2022-01-03', '2022-10-12') } };
}
function t8(series, opts = {}) {
  const asOf = opts.asOf || null, out = { graded: {}, info: {}, from: '2016-01-04', missing: [] };
  const last = (ser) => { const k = Object.keys(ser || {}).sort(); return k.length ? k[k.length - 1] : null; };
  const has = (k) => series[k] && Object.keys(series[k]).length > 50;
  if (!has('SPYTR')) { out.note = 'no SPY total-return history'; return out; }
  for (const k of ['PUT', 'CNDR', 'BXM']) {
    if (!has(k)) { out.missing.push(k); continue; }
    const ds = Object.keys(series[k]).filter(d => d >= out.from && series.SPYTR[d] != null).sort();
    if (ds.length < 500) { out.missing.push(k); continue; }
    const idx = seriesStats(ds, series[k]), spy = seriesStats(ds, series.SPYTR);
    const lastK = last(series[k]), stale = asOf && lastK ? Math.round((Date.parse(asOf) - Date.parse(lastK)) / 864e5) : null;
    const current = stale != null && stale <= MAX_STALE_DAYS;
    const ok = idx.sharpe >= spy.sharpe && idx.maxDD >= spy.maxDD;
    out.graded[k] = { idx, spy, from: ds[0], to: ds[ds.length - 1], lastDate: lastK, staleDays: stale, graded: k !== 'BXM',
                      ...grade(ok, current) };
    if (has('SPX')) {
      const di = Object.keys(series[k]).filter(d => d >= '2007-01-03' && d < '2016-01-01' && series.SPX[d] != null).sort();
      if (di.length > 500) out.info[k] = { idx: seriesStats(di, series[k]), spx: seriesStats(di, series.SPX), from: di[0], to: di[di.length - 1] };
    }
  }
  return out;
}

// ── v1.4: T9 / T10 / T11 on daily data ────────────────────────────────────────────────────────────────────────────
const B2_COST_BP = 2;        // per side, T10 (EFA / VNQ / DBC trade wider than SPY)
const B2_ETFS = ['SPY', 'EFA', 'IEF', 'VNQ', 'DBC'];
const B2_FROM = '2016-01-04';
// { date: level } from rows [{ date, r }], starting at 1 on the day before the first row
function levelsOf(rows, f, startDate) {
  const ser = {}, dates = []; let L = 1;
  if (startDate) { ser[startDate] = 1; dates.push(startDate); }
  for (const r of rows) { L *= 1 + f(r); ser[r.date] = L; dates.push(r.date); }
  return { ser, dates };
}
const staleOf = (last, asOf) => (asOf && last ? Math.round((Date.parse(asOf) - Date.parse(last)) / 864e5) : null);

// T9. bars: [{ date, o, c }] dividend-adjusted daily bars, sorted. Overnight return of day i = open(i) / close(i-1) - 1.
function t9(bars, opts = {}) {
  const b = (bars || []).filter(x => x && x.date >= B2_FROM && x.o > 0 && x.c > 0).sort((a, z) => (a.date < z.date ? -1 : 1));
  if (b.length < 2 * MIN_HALF_DAYS) return { note: `not enough daily bars (${b.length})`, pass: false, grade: 'INCOMPLETE' };
  const cost = 2 * COST_BP / 1e4, rows = [];
  for (let i = 1; i < b.length; i++) {
    const on = b[i].o / b[i - 1].c - 1;
    rows.push({ date: b[i].date, on, net: on - cost, id: b[i].c / b[i].o - 1, cc: b[i].c / b[i - 1].c - 1 });
  }
  const mk = (f) => { const L = levelsOf(rows, f, b[0].date); return seriesStats(L.dates, L.ser); };
  const night = mk(r => r.net), gross = mk(r => r.on), hold = mk(r => r.cc), day = mk(r => r.id);
  const h = halves(rows, r => r.net * 1e4);
  const stale = staleOf(b[b.length - 1].date, opts.asOf), current = stale != null && stale <= MAX_STALE_DAYS;
  const ok = night.sharpe >= hold.sharpe && night.maxDD >= hold.maxDD && h.h1.mean > 0 && h.h2.mean > 0;
  return { n: rows.length, from: rows[0].date, to: rows[rows.length - 1].date, staleDays: stale,
           night, gross, hold, day, halves: h, perNight: summ(rows.map(r => r.net * 1e4)), perNightGross: summ(rows.map(r => r.on * 1e4)),
           perDay: summ(rows.map(r => r.id * 1e4)), byYear: byYear(rows, r => r.net * 1e4), conc: concentration(rows, r => r.net),
           ...grade(ok, current && halvesOk(h)) };
}

// T10. closes: { SPY: { date: adjClose }, EFA, IEF, VNQ, DBC, BIL } — BIL is the cash leg and the risk-free rate.
function t10(closes, opts = {}) {
  // opts.etfs / opts.costBp exist for the unit tests only; the route passes neither (the graded run is the pre-registered one)
  const etfs = opts.etfs || B2_ETFS, N = etfs.length, SMA = 10, W = 1 / N, cost = (opts.costBp != null ? opts.costBp : B2_COST_BP) / 1e4;
  const missing = [...etfs, 'BIL'].filter(k => !closes || !closes[k] || Object.keys(closes[k]).length < 300);
  if (missing.length) return { note: `no daily history for ${missing.join(', ')}`, pass: false, grade: 'INCOMPLETE' };
  const dates = Object.keys(closes[etfs[0]]).filter(d => d >= B2_FROM && closes.BIL[d] > 0 && etfs.every(k => closes[k][d] > 0)).sort();
  if (dates.length < 2 * MIN_HALF_DAYS + 220) return { note: `not enough common days (${dates.length})`, pass: false, grade: 'INCOMPLETE' };
  const rfAt = (i) => closes.BIL[dates[i]] / closes.BIL[dates[i - 1]] - 1;   // the day ending at dates[i]
  // month-ends: the last common day of each month that is followed by a day in another month (the last day of the data never is)
  const monthEnd = []; for (let i = 0; i < dates.length - 1; i++) if (dates[i].slice(0, 7) !== dates[i + 1].slice(0, 7)) monthEnd.push(i);
  const signalAt = {};   // index of the day the signal is TRADED (close of the session after the month-end) -> flags
  for (let k = SMA - 1; k < monthEnd.length; k++) {
    const flags = etfs.map(e => { let s = 0; for (let j = k - SMA + 1; j <= k; j++) s += closes[e][dates[monthEnd[j]]]; return closes[e][dates[monthEnd[k]]] > s / SMA ? 1 : 0; });
    signalAt[monthEnd[k] + 1] = flags;
  }
  const first = monthEnd[SMA - 1] + 1;
  if (!(first < dates.length - 2 * MIN_HALF_DAYS)) return { note: 'not enough history after the first 10 month-ends', pass: false, grade: 'INCOMPLETE' };
  // one book: N sleeves reset to equal value at every monthly trade; `always` = the buy-and-hold benchmark
  const book = (always) => {
    let v = new Array(N).fill(W), flags = new Array(N).fill(0), V = 1, switches = 0, turnover = 0; const rows = [], inDays = new Array(N).fill(0);
    for (let i = first; i < dates.length; i++) {
      if (i > first) {
        const rf = rfAt(i);
        for (let e = 0; e < N; e++) { v[e] *= 1 + (flags[e] ? closes[etfs[e]][dates[i]] / closes[etfs[e]][dates[i - 1]] - 1 : rf); if (flags[e]) inDays[e]++; }
      }
      let tot = v.reduce((a, x) => a + x, 0);
      if (signalAt[i]) {
        const nf = always ? new Array(N).fill(1) : signalAt[i];
        let traded = 0;
        for (let e = 0; e < N; e++) { traded += Math.abs((nf[e] ? tot * W : 0) - (flags[e] ? v[e] : 0)); if (i > first && nf[e] !== flags[e]) switches++; }
        tot -= traded * cost; if (i > first) turnover += traded / Math.max(tot, 1e-12);   // the first purchase is not turnover
        v = new Array(N).fill(tot * W); flags = nf.slice();
      }
      if (i > first) rows.push({ date: dates[i], r: tot / V - 1, x: tot / V - 1 - rfAt(i) });
      V = tot;
    }
    const L = levelsOf(rows, r => r.r, dates[first]), st = seriesStats(L.dates, L.ser);
    const days = rows.length || 1;
    return { rows, stats: st, sharpeX: sharpe(rows.map(r => r.x)), sharpeXH1: sharpe(rows.filter(r => r.date < SPLIT).map(r => r.x)), sharpeXH2: sharpe(rows.filter(r => r.date >= SPLIT).map(r => r.x)),
             halves: halves(rows, r => r.x * 1e4), switches, turnoverPerYear: turnover / (days / 252), inShare: Object.fromEntries(etfs.map((e, k) => [e, inDays[k] / days])), flagsNow: flags };
  };
  const trend = book(false), hold = book(true);
  // SPY buy-and-hold on the same days (reported, not graded)
  const spyRows = trend.rows.map((r, k) => { const i = first + 1 + k, rr = closes.SPY ? closes.SPY[dates[i]] / closes.SPY[dates[i - 1]] - 1 : 0; return { date: r.date, r: rr, x: rr - rfAt(i) }; });
  const spyL = levelsOf(spyRows, r => r.r, dates[first]);
  const spy = closes.SPY ? { stats: seriesStats(spyL.dates, spyL.ser), sharpeX: sharpe(spyRows.map(r => r.x)) } : null;
  const stale = staleOf(dates[dates.length - 1], opts.asOf), current = stale != null && stale <= MAX_STALE_DAYS;
  const ok = trend.sharpeX >= 0.5 && trend.sharpeX >= hold.sharpeX && trend.stats.maxDD >= hold.stats.maxDD && trend.halves.h1.mean > 0 && trend.halves.h2.mean > 0;
  const strip = (o) => ({ ...o, rows: undefined });
  return { etfs, from: dates[first], to: dates[dates.length - 1], days: trend.rows.length, staleDays: stale, monthsTraded: Object.keys(signalAt).length,
           trend: strip(trend), hold: strip(hold), spy, ...grade(ok, current && halvesOk(trend.halves)) };
}

// T11. series: { PUT, PPUT, SPYTR } each { date: level }.
function t11(series, opts = {}) {
  const has = (k) => series && series[k] && Object.keys(series[k]).length > 50;
  const missing = ['PUT', 'PPUT', 'SPYTR'].filter(k => !has(k));
  if (missing.length) return { note: `no history for ${missing.join(', ')}`, pass: false, grade: 'INCOMPLETE' };
  const ds = Object.keys(series.PUT).filter(d => d >= B2_FROM && series.PPUT[d] > 0 && series.SPYTR[d] > 0 && series.PUT[d] > 0).sort();
  if (ds.length < 500) return { note: `not enough common days (${ds.length})`, pass: false, grade: 'INCOMPLETE' };
  const rows = [];
  for (let i = 1; i < ds.length; i++) {
    const g = (k) => series[k][ds[i]] / series[k][ds[i - 1]] - 1, put = g('PUT'), longPut = g('PPUT') - g('SPYTR');
    rows.push({ date: ds[i], r: put + longPut, put, longPut });
  }
  const L = levelsOf(rows, r => r.r, ds[0]), LP = levelsOf(rows, r => r.put, ds[0]);
  const spread = seriesStats(L.dates, L.ser), spy = seriesStats(ds, series.SPYTR), putOnly = seriesStats(LP.dates, LP.ser);
  const lastOf = (k) => { const x = Object.keys(series[k]).sort(); return x[x.length - 1]; };
  const lastIdx = lastOf('PUT') < lastOf('PPUT') ? lastOf('PUT') : lastOf('PPUT');
  const stale = staleOf(lastIdx, opts.asOf), current = stale != null && stale <= MAX_STALE_DAYS;
  const ok = spread.sharpe >= spy.sharpe && spread.maxDD >= spy.maxDD;
  return { from: ds[0], to: ds[ds.length - 1], n: rows.length, lastIndexDate: lastIdx, staleDays: stale, spread, spy, putOnly,
           longPutPerYear: summ(rows.map(r => r.longPut)).mean * 252, ...grade(ok, current) };
}

// daily: { SPY: [{date,o,c}], QQQ: [...] } · closes: { SPY: {date: c}, EFA, IEF, VNQ, DBC, BIL } · series: { PUT, PPUT, SPYTR }
function runB2(daily = {}, closes = {}, series = {}, opts = {}) {
  const out = { pass: { T9: PASS.T9, T10: PASS.T10, T11: PASS.T11 }, asOf: opts.asOf || null, T9: {} };
  for (const tk of ['SPY', 'QQQ']) out.T9[tk] = t9(daily[tk], opts);
  out.T10 = t10(closes, opts);
  out.T11 = t11(series, opts);
  out.trials = 4;   // T9 x2, T10, T11
  return out;
}

// ── v1.5: dealer gamma (SqueezeMetrics GEX) ───────────────────────────────────────────────────────────────────────
const GEX_WINDOW = 252, GEX_MIN_WINDOW = 200, GEX_MAX_GAP_DAYS = 6, GEX_MIN_CELL = 100;
// gex: { 'YYYY-MM-DD': number }. at(date) -> { gex, pct, asOf } from the last file day BEFORE `date` (so it was known before
// that day's open); pct = share of the 252 file days before it that were lower. null when there is no recent prior value.
function gammaState(gex) {
  const ds = Object.keys(gex || {}).filter(d => /^\d{4}-\d\d-\d\d$/.test(d) && isFinite(gex[d])).sort(), vals = ds.map(d => +gex[d]);
  const at = (date) => {
    let lo = 0, hi = ds.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ds[mid] < date) lo = mid + 1; else hi = mid; }
    const i = lo - 1; if (i < GEX_MIN_WINDOW) return null;
    if ((Date.parse(date) - Date.parse(ds[i])) / 864e5 > GEX_MAX_GAP_DAYS) return null;      // a hole in the file: no stale value
    const from = Math.max(0, i - GEX_WINDOW); let below = 0;
    for (let j = from; j < i; j++) if (vals[j] < vals[i]) below++;
    return { gex: vals[i], pct: below / (i - from), asOf: ds[i] };
  };
  return { at, last: ds[ds.length - 1] || null, n: ds.length };
}
// ── v1.6: T2 re-scored on the alpha standard ──────────────────────────────────────────────────────────────────────
// t2rows: t2().rows · daily: { SPY: { date: adjClose }, BIL: { date: adjClose } }. The rule is flat overnight, so its
// daily return is already a return over T-bills; the benchmark is SPY's close-to-close return less that day's BIL return.
function t2Rescore(t2rows, daily, opts = {}) {
  const has = (k) => daily && daily[k] && Object.keys(daily[k]).length > 300;
  if (!has('SPY') || !has('BIL')) return { note: `no daily history for ${['SPY', 'BIL'].filter(k => !has(k)).join(', ')}`, pass: false, grade: 'INCOMPLETE' };
  const ds = Object.keys(daily.SPY).filter(d => daily.SPY[d] > 0 && daily.BIL[d] > 0).sort(), prev = {};
  for (let i = 1; i < ds.length; i++) prev[ds[i]] = ds[i - 1];
  const rows = [];
  for (const r of t2rows || []) {
    const p = prev[r.date]; if (!p) continue;
    const m = daily.SPY[r.date] / daily.SPY[p] - 1 - (daily.BIL[r.date] / daily.BIL[p] - 1);
    rows.push({ date: r.date, x: r.ret, m, x2: r.ret - r.n * 2 * COST_BP / 1e4, xd: r.late });
  }
  const stale = staleOf(ds[ds.length - 1], opts.asOf), current = stale != null && stale <= MAX_STALE_DAYS;
  return { ...STD.stdScore(rows, { tier: 'B', trials: opts.trials || TRIALS_TO_DATE, complete: opts.complete !== false && current }), rescore: true };
}

const _noGamma = () => ({ note: 'no gamma history (SqueezeMetrics file not available)', pass: false, grade: 'INCOMPLETE' });

function t12(days, gs) {
  if (!gs || !gs.n) return { note: _noGamma().note, follow: _noGamma(), fade: _noGamma() };
  const rows = [];
  for (const d of days) {
    if (!(d.prevClose > 0) || d.lastM < 955) continue;
    const a = pxAt(d, 930), z = d.bars[d.bars.length - 1];
    if (!a || a.m + 5 !== 930) continue;
    const g = gs.at(d.date); if (!g) continue;
    const rROD = (a.c - d.prevClose) / d.prevClose, rLH = (z.c - a.c) / a.c, dir = Math.sign(rROD);
    if (!dir) continue;
    rows.push({ date: d.date, pct: g.pct, gex: g.gex, follow: dir * rLH * 1e4 - 2 * COST_BP, fade: -dir * rLH * 1e4 - 2 * COST_BP });
  }
  const arm = (sel, k) => {
    const rs = rows.filter(sel), full = summ(rs.map(r => r[k])), h = halves(rs, r => r[k]);
    return { n: rs.length, full, halves: h, byYear: byYear(rs, r => r[k]),
             ...grade(full.mean > 0 && full.t >= 2 && h.h1.mean > 0 && h.h2.mean > 0, h.h1.n >= GEX_MIN_CELL && h.h2.n >= GEX_MIN_CELL) };
  };
  return { n: rows.length, from: rows[0] && rows[0].date, to: rows.length ? rows[rows.length - 1].date : null,
           follow: arm(r => r.pct < 0.2, 'follow'), fade: arm(r => r.pct >= 0.8, 'fade'),
           midFollow: summ(rows.filter(r => r.pct >= 0.2 && r.pct < 0.8).map(r => r.follow)),
           negFollow: summ(rows.filter(r => r.gex < 0).map(r => r.follow)), allFollow: summ(rows.map(r => r.follow)) };
}

// t2rows: the daily rows of t2() ({ date, ret }); graded only where the pass line says so (QQQ)
// opts.forward (v1.7, T13F): no halves — the rows are the sessions after T13F_FROM; each side needs GEX_MIN_CELL days.
function t13(t2rows, gs, graded = true, opts = {}) {
  if (!gs || !gs.n) return { ..._noGamma(), graded };
  const rows = [];
  for (const r of t2rows || []) { const g = gs.at(r.date); if (g) rows.push({ date: r.date, ret: r.ret, pct: g.pct, low: g.pct < 0.5 }); }
  const diff = (rs) => {
    const a = summ(rs.filter(r => r.low).map(r => r.ret * 1e4)), b = summ(rs.filter(r => !r.low).map(r => r.ret * 1e4));
    const se = Math.sqrt((a.sd ** 2) / (a.n || 1) + (b.sd ** 2) / (b.n || 1));
    return { low: a, high: b, diff: a.n && b.n ? a.mean - b.mean : null, t: se > 0 ? (a.mean - b.mean) / se : null };
  };
  const full = diff(rows), h1 = diff(rows.filter(r => r.date < SPLIT)), h2 = diff(rows.filter(r => r.date >= SPLIT));
  const sharpeLow = sharpe(rows.filter(r => r.low).map(r => r.ret)), sharpeHigh = sharpe(rows.filter(r => !r.low).map(r => r.ret));
  const complete = [h1.low.n, h1.high.n, h2.low.n, h2.high.n].every(n => n >= GEX_MIN_CELL);
  const thirds = [[0, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 1.01]].map(([a, b]) => summ(rows.filter(r => r.pct >= a && r.pct < b).map(r => r.ret * 1e4)));
  if (opts.forward) {
    const done = full.low.n >= GEX_MIN_CELL && full.high.n >= GEX_MIN_CELL;
    return { n: rows.length, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, full, sharpeLow, sharpeHigh, need: GEX_MIN_CELL, forward: true, graded: true,
             ...grade(full.diff > 0 && full.t >= 2 && sharpeLow >= 0.5, done) };
  }
  const g = grade(full.diff > 0 && full.t >= 2 && h1.diff > 0 && h2.diff > 0 && sharpeLow >= 0.5, complete);
  return { n: rows.length, full, h1, h2, sharpeLow, sharpeHigh, thirds, graded, ...(graded ? g : { pass: false, grade: 'not graded' }) };
}

// ── v1.7: T17 — the T2 rule on eight tickers never looked at, as one equal-weight portfolio ───────────────────────────
const T17_TICKERS = ['IWM', 'DIA', 'XLK', 'SMH', 'XLF', 'XLE', 'XLV', 'EEM'], T17_NEAR_QQQ = ['XLK', 'SMH'], T17_MIN_DAYS = 2000, T17_MAX_GAP = 0.25;
const T13F_FROM = '2026-12-01';
// one ticker's 5-minute bars -> the compact daily rows the portfolio needs (so the bars can be dropped before the next download)
function t17Rows(bars) {
  const days = groupDays(bars), r2 = t2(days), gap = {};
  for (const d of days) if (d.prevClose > 0 && Math.abs(d.open / d.prevClose - 1) > T17_MAX_GAP) gap[d.date] = true;   // an unadjusted split: not a tradable gap
  return { days: days.length, from: days.length ? days[0].date : null, to: days.length ? days[days.length - 1].date : null, gaps: Object.keys(gap),
           rows: r2.rows.map(r => (gap[r.date] ? { date: r.date, ret: 0, n: 0, late: 0 } : { date: r.date, ret: r.ret, n: r.n, late: r.late })) };
}
// byTicker: { IWM: t17Rows(...), ... } · daily: { SPY: { date: adjClose }, BIL: { date: adjClose } }
function t17(byTicker, daily, opts = {}) {
  const miss = T17_TICKERS.filter(k => !(byTicker && byTicker[k] && byTicker[k].rows && byTicker[k].rows.length));
  const has = (k) => daily && daily[k] && Object.keys(daily[k]).length > 300;
  if (miss.length || !has('SPY') || !has('BIL'))
    return { note: `no data for ${miss.concat(['SPY', 'BIL'].filter(k => !has(k)).map(k => k + ' (daily)')).join(', ')}`, pass: false, grade: 'INCOMPLETE', tickers: T17_TICKERS };
  const ds = Object.keys(daily.SPY).filter(d => daily.SPY[d] > 0 && daily.BIL[d] > 0).sort(), mOf = {};
  for (let i = 1; i < ds.length; i++) mOf[ds[i]] = daily.SPY[ds[i]] / daily.SPY[ds[i - 1]] - 1 - (daily.BIL[ds[i]] / daily.BIL[ds[i - 1]] - 1);
  const c2 = 2 * COST_BP / 1e4;
  const port = (list) => {
    const acc = {};
    for (const k of list) for (const r of byTicker[k].rows) {
      if (mOf[r.date] == null) continue;
      const a = acc[r.date] || (acc[r.date] = { date: r.date, x: 0, x2: 0, xd: 0, n: 0, m: mOf[r.date] });
      a.x += r.ret / list.length; a.x2 += (r.ret - r.n * c2) / list.length; a.xd += r.late / list.length; a.n += r.n;
    }
    return Object.values(acc).sort((a, b) => (a.date < b.date ? -1 : 1));
  };
  const each = {}; let dataOk = true;
  for (const k of T17_TICKERS) {
    const t = byTicker[k], rs = t.rows.filter(r => mOf[r.date] != null), stale = staleOf(t.to, opts.asOf);
    const ok = t.days >= T17_MIN_DAYS && stale != null && stale <= MAX_STALE_DAYS; if (!ok) dataOk = false;
    each[k] = { days: t.days, from: t.from, to: t.to, staleDays: stale, ok, gaps: t.gaps || [], trades: rs.reduce((a, r) => a + r.n, 0), sharpe: sharpe(rs.map(r => r.ret)),
                daily: summ(rs.map(r => r.ret * 1e4)), alpha: STD.alphaStats(rs.map(r => r.ret), rs.map(r => mOf[r.date])) };
  }
  const rows = port(T17_TICKERS), six = port(T17_TICKERS.filter(k => !T17_NEAR_QQQ.includes(k)));
  const spyStale = staleOf(ds[ds.length - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || TRIALS_TO_DATE, complete: dataOk && spyStale != null && spyStale <= MAX_STALE_DAYS });
  // how much the eight overlap: the average correlation between pairs of tickers' daily rule returns
  const byDate = {}; T17_TICKERS.forEach((k, i) => { for (const r of byTicker[k].rows) (byDate[r.date] || (byDate[r.date] = new Array(T17_TICKERS.length).fill(null)))[i] = r.ret; });
  const full = Object.values(byDate).filter(v => v.every(x => x != null)); let cs = 0, cn = 0;
  for (let i = 0; i < T17_TICKERS.length; i++) for (let j = i + 1; j < T17_TICKERS.length; j++) {
    const a = full.map(v => v[i]), b = full.map(v => v[j]), sa = summ(a), sb = summ(b);
    if (sa.sd > 0 && sb.sd > 0) { let c = 0; for (let q = 0; q < a.length; q++) c += (a[q] - sa.mean) * (b[q] - sb.mean); cs += c / (a.length - 1) / (sa.sd * sb.sd); cn++; }
  }
  const L = levelsOf(rows, r => r.x, rows.length ? ds[Math.max(0, ds.indexOf(rows[0].date) - 1)] : null);
  return { tickers: T17_TICKERS, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, n: rows.length, score, each,
           stats: seriesStats(L.dates, L.ser), perDay: summ(rows.map(r => r.x * 1e4)), halves: halves(rows, r => r.x * 1e4), byYear: byYear(rows, r => r.x * 1e4), conc: concentration(rows, r => r.x),
           tradesPerDay: rows.length ? rows.reduce((a, r) => a + r.n, 0) / rows.length : 0, avgPairCorr: cn ? cs / cn : null,
           six: { alpha: STD.alphaStats(six.map(r => r.x), six.map(r => r.m)), sharpe: sharpe(six.map(r => r.x)), perDay: summ(six.map(r => r.x * 1e4)) },
           passAlone: T17_TICKERS.filter(k => each[k].alpha.t >= STD.TIER_T.B), trials: 1, trialsToDate: opts.trials || TRIALS_TO_DATE, asOf: opts.asOf || null,
           pass: score.pass, grade: score.grade };
}
function t17Report(res, sources = {}) {
  const L = [], p = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%');
  L.push('APEX FLOW HARNESS v1.7 — T17: the QQQ momentum rule, unchanged, on eight tickers never looked at (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 5-minute bars (split-adjusted), Alpaca daily SPY and BIL'}`);
  L.push(`New trials reported: 1 (pass or fail); ${res.trialsToDate || TRIALS_TO_DATE} trials behind the harness to date. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push(`════════ T17 Noise-area momentum (the T2 rule) on ${res.tickers.join(', ')} — one equal-weight portfolio ════════`);
  if (res.note) L.push(`   not run — ${res.note}`);
  else {
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days)`);
    L.push(...STD.stdLines(res.score, { period: '5-minute bar' }));
    L.push(`   portfolio, net  CAGR ${p(res.stats.cagr)} · vol ${p(res.stats.vol)} · worst drawdown ${p(res.stats.maxDD)} (${res.stats.maxDDAt})`);
    L.push(`   per day, net: ${fs(res.perDay)} · halves: 2016-20 ${fs(res.halves.h1)} | 2021-on ${fs(res.halves.h2)}`);
    L.push(`   ${res.tradesPerDay.toFixed(1)} trades a day across the eight · average correlation between two tickers' daily results ${f2(res.avgPairCorr)}`);
    L.push(`   by year (bp a day, net): ${Object.entries(res.byYear).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ')}`);
    L.push(`   concentration (diagnostic): ${fc(res.conc)}`);
    L.push(`   not graded — without XLK and SMH (six tickers): ${fs(res.six.perDay)}, Sharpe ${f2(res.six.sharpe)}, alpha ${p(res.six.alpha.alphaAnn)} a year (t ${f2(res.six.alpha.t)})`);
    L.push('   not graded — each ticker alone (for comparison: QQQ Sharpe +0.91, alpha t +3.06; SPY +0.27, t +1.05):');
    for (const k of res.tickers) {
      const e = res.each[k];
      L.push(`      ${k.padEnd(4)} Sharpe ${f2(e.sharpe)} · ${fs(e.daily)} · alpha ${p(e.alpha.alphaAnn)} a year (t ${f2(e.alpha.t)}) · ${e.trades} trades on ${e.days} days to ${e.to}${e.ok ? '' : `  ⚠ ${e.days < T17_MIN_DAYS ? 'fewer than ' + T17_MIN_DAYS + ' days' : 'data ends ' + e.staleDays + ' days before the run'}`}${e.gaps.length ? `  · dropped ${e.gaps.length} day(s) with a gap above 25%: ${e.gaps.slice(0, 4).join(', ')}` : ''}`);
    }
    L.push(`   tickers that would clear alpha t >= 3.0 on their own: ${res.passAlone.length ? res.passAlone.join(', ') : 'none'} of ${res.tickers.length} (not a grade: eight separate looks would be eight trials)`);
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/1, before any of these eight tickers was downloaded)');
  L.push(`  STD: ${PASS.STD}`);
  L.push(`  T17: ${PASS.T17}`);
  L.push('');
  L.push('Limits: the same approximations as T2 (5-minute bars; an exit can only trigger on the half-hour check). Bars are');
  L.push('split-adjusted but not dividend-adjusted, so an ex-dividend morning reads as a small gap down, as it does for QQQ in');
  L.push('T2. 1 bp a side is a larger share of the quoted spread on the low-priced funds (XLF, EEM) than on QQQ.');
  return L.join('\n');
}

// ── run + report ────────────────────────────────────────────────────────────────────────────────────────────────
function run(barsByTicker, ivByTicker = {}, vixFn = null, opts = {}) {
  const out = { pass: PASS, tickers: {} };
  const grouped = {}; for (const tk of Object.keys(barsByTicker)) grouped[tk] = groupDays(barsByTicker[tk]);
  // v1.1: data must reach (close to) the run date, or every test on that ticker is INCOMPLETE
  const lasts = Object.values(grouped).map(d => d.length ? d[d.length - 1].date : '').filter(Boolean).sort();
  const asOf = opts.asOf || lasts[lasts.length - 1] || null;
  // v1.5: dealer gamma history (opts.gex = { date: SqueezeMetrics GEX }); the series must be current too
  const gs = opts.gex ? gammaState(opts.gex) : null;
  const gexStale = gs && gs.last ? staleOf(gs.last, asOf) : null, gexCurrent = gexStale != null && gexStale <= MAX_STALE_DAYS;
  if (gs) out.gex = { days: gs.n, last: gs.last, staleDays: gexStale, current: gexCurrent };
  for (const tk of Object.keys(grouped)) {
    const days = grouped[tk], to = days[days.length - 1] && days[days.length - 1].date;
    const staleDays = asOf && to ? Math.round((Date.parse(asOf) - Date.parse(to)) / 864e5) : null;
    const current = staleDays != null && staleDays <= MAX_STALE_DAYS;
    const r2 = t2(days);
    const r = { days: days.length, from: days[0] && days[0].date, to, staleDays, current,
      T1: t1(days, ivByTicker[tk] || null), T2: { ...r2, rows: undefined }, T2opt: t2opt(r2, ivByTicker[tk] || null), T2opt14: t2opt(r2, ivByTicker[tk] || null, { tradingDays: 10, spread: 0.03 }),
      T7: { ...t7(days, ivByTicker[tk] || null, opts.constants || null), rows: undefined }, T3: t3(days), T5: t5(days, r2, vixFn), T6: t6(days) };
    const inc = (o) => { if (o && typeof o === 'object' && 'grade' in o && o.grade !== 'not graded') { o.pass = false; o.grade = 'INCOMPLETE'; } };
    // v1.6: T2 re-scored on the alpha standard. opts.daily = { SPY: { date: adjClose }, BIL: { date: adjClose } }
    if (opts.daily) r.T2R = t2Rescore(r2.rows, opts.daily, { asOf, complete: current, trials: opts.trials });
    if (opts.gex) {
      r.T12 = t12(days, gs); r.T13 = t13(r2.rows, gs, tk === 'QQQ');
      if (tk === 'QQQ') r.T13F = t13(r2.rows.filter(x => x.date > T13F_FROM), gs, true, { forward: true });   // v1.7: sessions after 12/1/2026 only
      if (!current || !gexCurrent) [r.T12.follow, r.T12.fade, r.T13, r.T13F].forEach(inc);
    }
    if (!current) {   // stale data: nothing on this ticker can PASS
      [r.T1, r.T2, r.T2opt, r.T2opt14, r.T7.a, r.T7.b, r.T7.c, r.T7.cOpt, r.T3, r.T5, r.T6.pd, r.T6.round].forEach(inc);
      r.T1.optPass = { dte0: false, dte2: false }; r.T1.optGrade = { dte0: 'INCOMPLETE', dte2: 'INCOMPLETE' };
      r.T2.holdBeatsCap = false; r.T2.holdGrade = 'INCOMPLETE';
    }
    out.tickers[tk] = r;
  }
  out.asOf = asOf;
  out.trials = Object.keys(out.tickers).length * 15;   // T1 x3, T2 + hold-vs-cap, T2-opt, T2-opt14, T7 a/b/c/cOpt, T3, T5, T6 x2
  if (gs && gs.n) out.trials += Object.keys(out.tickers).length * 2 + (out.tickers.QQQ ? 2 : 0);   // T12 follow + fade per ticker; T13 and T13F on QQQ
  if (opts.t8Series) { out.T8 = t8(opts.t8Series, { asOf }); out.trials += Object.values(out.T8.graded || {}).filter(g => g.graded).length; }
  return out;
}

const f2 = (x, d = 2) => x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d);
const fs = (s, unit = 'bp') => s && s.n ? `${f2(s.mean)} ${unit} (t ${f2(s.t)}, hit ${(s.hit * 100).toFixed(0)}%, n ${s.n})` : 'n/a';
const pf = (b) => b ? 'PASS' : 'fail';
const gr = (o) => (o && o.grade) || pf(o && o.pass);
const fc = (c) => !c || c.topYear == null ? 'n/a (total not positive)' : `largest year ${c.topYear} = ${(c.topShare * 100).toFixed(0)}% of total${c.tooConcentrated ? ' → TOO CONCENTRATED (> 50%)' : ''}`;

function t8Report(T8) {
  const L = [], p = (x, d = 1) => x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
  L.push('════════ T8 Selling premium on REAL option prices (Cboe benchmark indexes) vs SPY buy-and-hold ════════');
  if (!T8 || T8.note) { L.push(`   not run — ${(T8 && T8.note) || 'no data'}`); return L; }
  if (T8.missing.length) L.push(`   unavailable: ${T8.missing.join(', ')}`);
  for (const [k, g] of Object.entries(T8.graded)) {
    const nm = { PUT: 'PUT  put-write (cash-secured, monthly ATM)', CNDR: 'CNDR iron condor (defined risk)', BXM: 'BXM  covered call' }[k] || k;
    L.push(`${nm}: ${g.graded ? g.grade : 'reported, not graded'}   (${g.from} → ${g.to}${(g.staleDays != null && g.staleDays > MAX_STALE_DAYS) ? ` — ⚠ series ends ${g.lastDate}, ${g.staleDays} days old` : ''})`);
    L.push(`   ${k.padEnd(4)} CAGR ${p(g.idx.cagr)} · vol ${p(g.idx.vol)} · Sharpe ${f2(g.idx.sharpe)} (2016-20 ${f2(g.idx.sharpeH1)}, 2021-on ${f2(g.idx.sharpeH2)}) · worst drawdown ${p(g.idx.maxDD)} (${g.idx.maxDDAt})`);
    L.push(`   SPY  CAGR ${p(g.spy.cagr)} · vol ${p(g.spy.vol)} · Sharpe ${f2(g.spy.sharpe)} (2016-20 ${f2(g.spy.sharpeH1)}, 2021-on ${f2(g.spy.sharpeH2)}) · worst drawdown ${p(g.spy.maxDD)} (${g.spy.maxDDAt})`);
    L.push(`   stress  Feb-2018: ${p(g.idx.stress.feb2018)} vs ${p(g.spy.stress.feb2018)} · Covid 2020: ${p(g.idx.stress.covid2020)} vs ${p(g.spy.stress.covid2020)} · 2022 bear: ${p(g.idx.stress.bear2022)} vs ${p(g.spy.stress.bear2022)}`);
    L.push(`   by year (${k} / SPY): ${Object.keys(g.idx.years).map(y => `${y} ${p(g.idx.years[y], 0)}/${p(g.spy.years[y], 0)}`).join('  ')}`);
    const inf = T8.info[k];
    if (inf) L.push(`   2007-2015, not graded (vs SPX WITHOUT dividends): ${k} CAGR ${p(inf.idx.cagr)}, Sharpe ${f2(inf.idx.sharpe)}, worst DD ${p(inf.idx.maxDD)} | SPX CAGR ${p(inf.spx.cagr)}, Sharpe ${f2(inf.spx.sharpe)}, worst DD ${p(inf.spx.maxDD)}`);
  }
  return L;
}

function b2Report(res, sources = {}) {
  const L = [], p = (x, d = 1) => x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
  const line = (nm, s) => `   ${nm.padEnd(13)} CAGR ${p(s.cagr)} · vol ${p(s.vol)} · Sharpe ${f2(s.sharpe)} (2016-20 ${f2(s.sharpeH1)}, 2021-on ${f2(s.sharpeH2)}) · worst drawdown ${p(s.maxDD)} (${s.maxDDAt})`;
  const yrs = (a, b) => Object.keys(a.years).map(y => `${y} ${p(a.years[y], 0)}/${p(b.years[y], 0)}`).join('  ');
  L.push('APEX FLOW HARNESS v1.4 — pre-registered tests on DAILY data (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca daily bars (dividend-adjusted), Cboe PUT / PPUT'}`);
  L.push(`Trials reported: ${res.trials} (every one, pass or fail). Run as of ${res.asOf || '—'}.`);
  L.push('');
  for (const [tk, r] of Object.entries(res.T9 || {})) {
    L.push(`════════ T9 Overnight hold — ${tk} (buy the close, sell the next open; 2 bp a night) ════════`);
    if (r.note) { L.push(`   not run — ${r.note}`); L.push(''); continue; }
    L.push(`${tk}: ${r.grade}   (${r.from} → ${r.to}, ${r.n} nights${r.staleDays > MAX_STALE_DAYS ? ` — ⚠ data ends ${r.staleDays} days before the run date` : ''})`);
    L.push(line('overnight net', r.night));
    L.push(line('buy-and-hold', r.hold));
    L.push(`   per night, net: ${fs(r.perNight)} · halves: 2016-20 ${fs(r.halves.h1)} | 2021-on ${fs(r.halves.h2)}`);
    L.push(`   not graded — before costs: ${fs(r.perNightGross)}, Sharpe ${f2(r.gross.sharpe)} · open-to-close leg: ${fs(r.perDay)}, Sharpe ${f2(r.day.sharpe)}`);
    L.push(`   stress (overnight / hold)  Feb-2018: ${p(r.night.stress.feb2018)} / ${p(r.hold.stress.feb2018)} · Covid 2020: ${p(r.night.stress.covid2020)} / ${p(r.hold.stress.covid2020)} · 2022 bear: ${p(r.night.stress.bear2022)} / ${p(r.hold.stress.bear2022)}`);
    L.push(`   by year (overnight net / hold): ${yrs(r.night, r.hold)}`);
    L.push(`   concentration (diagnostic): ${fc(r.conc)}`);
    L.push('');
  }
  const t = res.T10;
  L.push('════════ T10 Trend on five ETFs — Faber 10-month rule (SPY, EFA, IEF, VNQ, DBC; 20% each; BIL when out) ════════');
  if (!t || t.note) L.push(`   not run — ${(t && t.note) || 'no data'}`);
  else {
    L.push(`${t.grade}   (${t.from} → ${t.to}, ${t.days} days, ${t.monthsTraded} monthly trades${t.staleDays > MAX_STALE_DAYS ? ` — ⚠ data ends ${t.staleDays} days before the run date` : ''})`);
    const xl = (nm, o) => `   ${nm.padEnd(13)} CAGR ${p(o.stats.cagr)} · vol ${p(o.stats.vol)} · Sharpe over T-bills ${f2(o.sharpeX)} (2016-20 ${f2(o.sharpeXH1)}, 2021-on ${f2(o.sharpeXH2)}) · worst drawdown ${p(o.stats.maxDD)} (${o.stats.maxDDAt})`;
    L.push(xl('trend', t.trend));
    L.push(xl('hold all five', t.hold));
    if (t.spy) L.push(`   SPY alone (not graded): CAGR ${p(t.spy.stats.cagr)} · Sharpe over T-bills ${f2(t.spy.sharpeX)} · worst drawdown ${p(t.spy.stats.maxDD)}`);
    L.push(`   mean excess return per day: 2016-20 ${fs(t.trend.halves.h1)} | 2021-on ${fs(t.trend.halves.h2)}`);
    L.push(`   share of days held: ${t.etfs.map(e => `${e} ${(t.trend.inShare[e] * 100).toFixed(0)}%`).join(' · ')} · ${t.trend.switches} in/out switches · turnover ${(t.trend.turnoverPerYear * 100).toFixed(0)}% a year (hold: ${(t.hold.turnoverPerYear * 100).toFixed(0)}%)`);
    L.push(`   held now: ${t.etfs.filter((e, k) => t.trend.flagsNow[k]).join(', ') || 'none (all T-bills)'}`);
    L.push(`   stress (trend / hold)  Feb-2018: ${p(t.trend.stats.stress.feb2018)} / ${p(t.hold.stats.stress.feb2018)} · Covid 2020: ${p(t.trend.stats.stress.covid2020)} / ${p(t.hold.stats.stress.covid2020)} · 2022 bear: ${p(t.trend.stats.stress.bear2022)} / ${p(t.hold.stats.stress.bear2022)}`);
    L.push(`   by year (trend / hold): ${yrs(t.trend.stats, t.hold.stats)}`);
  }
  L.push('');
  const c = res.T11;
  L.push('════════ T11 Put credit spread on REAL option prices (Cboe PUT + the long 5%-OTM put inside PPUT) vs SPY ════════');
  if (!c || c.note) L.push(`   not run — ${(c && c.note) || 'no data'}`);
  else {
    L.push(`${c.grade}   (${c.from} → ${c.to}${c.staleDays > MAX_STALE_DAYS ? ` — ⚠ index data ends ${c.lastIndexDate}, ${c.staleDays} days old` : ''})`);
    L.push(line('put spread', c.spread));
    L.push(line('SPY', c.spy));
    L.push(`   legs, not graded — PUT alone (short at-the-money put): CAGR ${p(c.putOnly.cagr)}, Sharpe ${f2(c.putOnly.sharpe)}, worst drawdown ${p(c.putOnly.maxDD)} · the long 5%-OTM put costs ${p(c.longPutPerYear)} a year`);
    L.push(`   stress (spread / SPY)  Feb-2018: ${p(c.spread.stress.feb2018)} / ${p(c.spy.stress.feb2018)} · Covid 2020: ${p(c.spread.stress.covid2020)} / ${p(c.spy.stress.covid2020)} · 2022 bear: ${p(c.spread.stress.bear2022)} / ${p(c.spy.stress.bear2022)}`);
    L.push(`   by year (spread / SPY): ${yrs(c.spread, c.spy)}`);
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINES (written 11/25, before the first run of any of them)');
  for (const [k, v] of Object.entries(res.pass || {})) L.push(`  ${k}: ${v}`);
  L.push('');
  L.push('Limits: T9 uses the consolidated daily open and close (a real order would go to the opening / closing auction; the');
  L.push('difference on SPY/QQQ is a fraction of a basis point) and no financing cost. T10 starts after the first 10 month-ends');
  L.push('(late 2016), so its first half is about four years. T11 is two indexes added together — the same monthly SPX expiry,');
  L.push('fully cash-secured at the short strike — not one traded spread; it says nothing about weekly or 0DTE spreads.');
  return L.join('\n');
}

function textReport(res, sources = {}) {
  const L = [];
  L.push('APEX FLOW HARNESS — pre-registered tests on SPY/QQQ 5-minute bars (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 5-min bars (raw), Cboe VIX/VXN'}`);
  L.push(`Trials reported: ${res.trials} (every one, pass or fail). Costs: ${COST_BP} bp per side on shares; $${OPT_SPREAD} round-trip spread on options.`);
  L.push('');
  for (const [tk, r] of Object.entries(res.tickers)) {
    L.push(`════════ ${tk}  (${r.days} days, ${r.from} → ${r.to}) ════════`);
    if (res.gex && !res.gex.current && tk === Object.keys(res.tickers)[0]) L.push(`   ⚠ gamma series ends ${res.gex.last} (${res.gex.staleDays} days before the run date) — T12 and T13 are INCOMPLETE`);
    if (r.current === false) L.push(`   ⚠ data ends ${r.staleDays} days before the run date (${res.asOf}) — every test on ${tk} is INCOMPLETE; rerun ${tk} on its own`);
    L.push(`T1 End-of-day momentum (Baltussen et al.): ${gr(r.T1)}`);
    L.push(`   follow the day's sign, 15:30→close, shares net: ${fs(r.T1.full)}`);
    L.push(`   halves: 2016-20 ${fs(r.T1.halves.h1)} | 2021-on ${fs(r.T1.halves.h2)}`);
    L.push(`   by year: ${Object.entries(r.T1.byYear).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ')}`);
    L.push(`   first-half-hour predictor (Gao et al.): ${fs(r.T1.gao)}`);
    L.push(`   as options (return on premium): 0DTE ${fs(r.T1.opt0DTE, '')} ${(r.T1.optGrade || {}).dte0 || pf(r.T1.optPass.dte0)} | 2DTE ${fs(r.T1.opt2DTE, '')} ${(r.T1.optGrade || {}).dte2 || pf(r.T1.optPass.dte2)}`);
    L.push(`T2 Noise-area momentum held to trail/close (Zarattini & Aziz approx.): ${gr(r.T2)}`);
    L.push(`   Sharpe ${f2(r.T2.sharpe)} (2016-20 ${f2(r.T2.sharpeH1)}, 2021-on ${f2(r.T2.sharpeH2)}) · ${r.T2.trades} trades on ${r.T2.days} days · median hold ${r.T2.medianHoldMin} min`);
    L.push(`   daily ${fs(r.T2.daily)}`);
    L.push(`   SAME entries with a 60-min cap (APEX-style): Sharpe ${f2(r.T2.capSharpe)} · daily ${fs(r.T2.capDaily)} → holding beats the cap in both halves: ${r.T2.holdGrade === 'INCOMPLETE' ? 'INCOMPLETE' : r.T2.holdBeatsCap ? 'YES' : 'no'}`);
    L.push(`   by year (bp/day): ${Object.entries(r.T2.byYear).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ')}`);
    L.push(`   concentration (diagnostic): ${fc(r.T2.conc)}`);
    if (r.T2R) {
      if (r.T2R.note) L.push(`T2 re-scored on the v1.6 standard: not run — ${r.T2R.note}`);
      else { L.push(`T2 re-scored on the v1.6 standard (same rule, same trades; not a new trial), ${r.T2R.from} → ${r.T2R.to}`); L.push(...STD.stdLines(r.T2R, { period: '5-minute bar' })); }
    }
    if (r.T2opt) {
      if (r.T2opt.note) L.push(`T2-opt Same trades as ~0.50-delta options (≥ 2 DTE): not run — ${r.T2opt.note}`);
      else {
        L.push(`T2-opt Same trades as ~0.50-delta options (≥ 2 DTE): ${gr(r.T2opt)}`);
        L.push(`   return on premium per trade: ${fs(r.T2opt.full, '')}`);
        L.push(`   halves: 2016-20 ${fs(r.T2opt.h1, '')} | 2021-on ${fs(r.T2opt.h2, '')}`);
        L.push(`   same entries, 60-min cap, as options (reported, not graded): ${fs(r.T2opt.cap, '')}`);
        L.push(`   by year: ${Object.entries(r.T2opt.byYear).map(([y, s]) => `${y} ${f2(s.mean, 3)}`).join('  ')}`);
        L.push(`   concentration (diagnostic): ${fc(r.T2opt.conc)}`);
      }
    }
    if (r.T2opt14 && !r.T2opt14.note) {
      L.push(`T2-opt14 (trial #21) Same trades on APEX's instrument (0.50Δ, 14 DTE, $0.03): ${gr(r.T2opt14)}`);
      L.push(`   return on premium per trade: ${fs(r.T2opt14.full, '')}`);
      L.push(`   halves: 2016-20 ${fs(r.T2opt14.h1, '')} | 2021-on ${fs(r.T2opt14.h2, '')} · 60-min cap (not graded): ${fs(r.T2opt14.cap, '')}`);
      L.push(`   by year: ${Object.entries(r.T2opt14.byYear).map(([y, s]) => `${y} ${f2(s.mean, 3)}`).join('  ')}`);
    }
    if (r.T7) {
      const t = r.T7, pct = (s) => s && s.n ? `${f2(s.mean * 100, 1)}% (t ${f2(s.t)}, hit ${(s.hit * 100).toFixed(0)}%, n ${s.n})` : 'n/a';
      L.push(`T7 APEX intraday-trend replay (live rules, no gamma/breadth/CVD): ${t.trades} trades on ${t.days} days (${t.perDay.toFixed(2)}/day)`);
      L.push(`   exits: ${Object.entries(t.reasons).map(([k, v]) => `${k} ${v}`).join(' · ')} · median hold live ${t.medLiveHold} min, held ${t.medHeldHold} min`);
      L.push(`T7a as live, 0.50Δ 14-DTE options: ${gr(t.a)}   ${pct(t.optLive)}`);
      L.push(`   halves: 2016-20 ${pct(t.optLiveHalves.h1)} | 2021-on ${pct(t.optLiveHalves.h2)} · calls ${pct(t.bySide.call)} | puts ${pct(t.bySide.put)}`);
      L.push(`   by year: ${Object.entries(t.byYearLive).map(([y, s]) => `${y} ${f2(s.mean * 100, 1)}%`).join('  ')}`);
      L.push(`T7b same entries held to VWAP trail/close beat the live exits (options): ${gr(t.b)}   held ${pct(t.optHeld)}`);
      L.push(`   halves held: 2016-20 ${pct(t.optHeldHalves.h1)} | 2021-on ${pct(t.optHeldHalves.h2)}`);
      L.push(`T7c held version on shares: ${gr(t.c)}   Sharpe ${f2(t.shHeldSharpe)} (2016-20 ${f2(t.shHeldSharpeH1)}, 2021-on ${f2(t.shHeldSharpeH2)}) · per trade ${fs(t.shHeld)} vs live exits ${fs(t.shLive)}`);
      L.push(`   concentration (diagnostic): ${fc(t.concHeld)}`);
      L.push(`T7c-opt held version as options: ${gr(t.cOpt)}`);
    }
    L.push(`T3 Turn of the month (McConnell & Xu): ${gr(r.T3)}`);
    L.push(`   close-to-close: TOM ${f2(r.T3.closeToClose.tom.mean, 1)} bp vs other ${f2(r.T3.closeToClose.other.mean, 1)} bp, diff ${f2(r.T3.closeToClose.diff, 1)} (t ${f2(r.T3.closeToClose.t)}) · halves ${f2(r.T3.h1.diff, 1)} / ${f2(r.T3.h2.diff, 1)}`);
    L.push(`   open-to-close (intraday only): diff ${f2(r.T3.openToClose.diff, 1)} bp (t ${f2(r.T3.openToClose.t)})`);
    if (r.T5.note) L.push(`T5 Volatility picks the sleeve: not run — ${r.T5.note}`);
    else {
      L.push(`T5 Volatility picks the sleeve: ${gr(r.T5)}   (VIX terciles ≤${f2(r.T5.vixTerciles[0], 1)} / ≤${f2(r.T5.vixTerciles[1], 1)} / above)`);
      L.push(`   trend Sharpe low/mid/high VIX: ${['low', 'mid', 'high'].map(t => f2(r.T5.trend.all[t])).join(' / ')}  (halves: ${['low', 'high'].map(t => f2(r.T5.trend.h1[t])).join('→')} | ${['low', 'high'].map(t => f2(r.T5.trend.h2[t])).join('→')})`);
      L.push(`   fade  Sharpe low/mid/high VIX: ${['low', 'mid', 'high'].map(t => f2(r.T5.fade.all[t])).join(' / ')}  (halves: ${['low', 'high'].map(t => f2(r.T5.fade.h1[t])).join('→')} | ${['low', 'high'].map(t => f2(r.T5.fade.h2[t])).join('→')}) · fade overall Sharpe ${f2(r.T5.fadeSharpeAll)}`);
    }
    if (r.T12) {
      if (r.T12.note) L.push(`T12 Last half hour by dealer gamma: not run — ${r.T12.note}`);
      else {
        L.push(`T12 Last half hour by dealer gamma (Baltussen et al.; GEX at the prior close vs its last 252 days), ${r.T12.from} → ${r.T12.to}`);
        L.push(`   FOLLOW the day, lowest-fifth gamma: ${gr(r.T12.follow)}   ${fs(r.T12.follow.full)} · halves: 2016-20 ${fs(r.T12.follow.halves.h1)} | 2021-on ${fs(r.T12.follow.halves.h2)}`);
        L.push(`   FADE the day, highest-fifth gamma:  ${gr(r.T12.fade)}   ${fs(r.T12.fade.full)} · halves: 2016-20 ${fs(r.T12.fade.halves.h1)} | 2021-on ${fs(r.T12.fade.halves.h2)}`);
        L.push(`   not graded — follow on the middle three fifths: ${fs(r.T12.midFollow)} · on negative-GEX days: ${fs(r.T12.negFollow)} · on all days: ${fs(r.T12.allFollow)}`);
        L.push(`   by year (bp, follow low / fade high): ${Object.keys(r.T12.follow.byYear).map(y => `${y} ${f2(r.T12.follow.byYear[y].mean, 1)}/${r.T12.fade.byYear[y] ? f2(r.T12.fade.byYear[y].mean, 1) : '—'}`).join('  ')}`);
      }
    }
    if (r.T13) {
      if (r.T13.note) L.push(`T13 Noise-area momentum on low- vs high-gamma days: not run — ${r.T13.note}`);
      else {
        L.push(`T13 Noise-area momentum (T2) on low- vs high-gamma days: ${r.T13.graded ? gr(r.T13) : 'not graded (the trial is QQQ)'}`);
        L.push(`   below-median gamma ${fs(r.T13.full.low)}, Sharpe ${f2(r.T13.sharpeLow)} · at/above median ${fs(r.T13.full.high)}, Sharpe ${f2(r.T13.sharpeHigh)} · difference ${f2(r.T13.full.diff, 1)} bp (t ${f2(r.T13.full.t)})`);
        L.push(`   difference by half: 2016-20 ${f2(r.T13.h1.diff, 1)} bp (t ${f2(r.T13.h1.t)}) | 2021-on ${f2(r.T13.h2.diff, 1)} bp (t ${f2(r.T13.h2.t)}) · by gamma third, low → high: ${r.T13.thirds.map(t => f2(t.mean, 1)).join(' / ')} bp a day`);
      }
    }
    if (r.T13F && !r.T13F.note) {
      const F = r.T13F;
      L.push(`T13F Forward check of the gamma split (sessions after ${T13F_FROM} only): ${gr(F)}${F.grade === 'INCOMPLETE' ? ` — ${F.full.low.n} low-gamma and ${F.full.high.n} high-gamma days so far; graded at ${F.need} each` : ''}`);
      if (F.n) L.push(`   below-median gamma ${fs(F.full.low)}, Sharpe ${f2(F.sharpeLow)} · at/above median ${fs(F.full.high)}, Sharpe ${f2(F.sharpeHigh)} · difference ${f2(F.full.diff, 1)} bp (t ${f2(F.full.t)})`);
    }
    L.push(`T6 Continuation after a level breaks (Osler): prior-day high/low ${gr(r.T6.pd)} ${fs(r.T6.pd.full)} | $5 round numbers ${gr(r.T6.round)} ${fs(r.T6.round.full)}`);
    L.push(`   halves: pd ${f2(r.T6.pd.h1.mean, 1)} / ${f2(r.T6.pd.h2.mean, 1)} bp · round ${f2(r.T6.round.h1.mean, 1)} / ${f2(r.T6.round.h2.mean, 1)} bp`);
    L.push('');
  }
  if (res.T8) { L.push(...t8Report(res.T8)); L.push(''); }
  L.push('PRE-REGISTERED PASS LINES (T1-T6 written before the first run; T2opt/CONC/GRADE added in v1.1, T2opt14/T7 in v1.2, T8 in v1.3, T9-T11 in v1.4, T12/T13 in v1.5, the v1.6 standard and T14-T16 on 12/1, T17/T13F in v1.7, T18 in v1.8, each before its first run)');
  for (const [k, v] of Object.entries(PASS)) L.push(`  ${k}: ${v}`);
  L.push('');
  L.push('Limits: T2 approximates the published rules; options are Black-Scholes on the daily VIX/VXN (no intraday skew or term');
  L.push('structure); bars are 5-minute (a stop can only trigger on the half-hour check, as in the paper). Not testable here:');
  L.push('expiration pinning. T12/T13 use the SqueezeMetrics daily GEX estimate (S&P 500 options, one value a day);');
  L.push('it is not APEX\'s own intraday gamma reading, and it applies the S&P figure to QQQ as well.');
  return L.join('\n');
}

module.exports = { PASS, groupDays, pxAt, summ, sharpe, t1, t2, t2Day, t2opt, t3, t5, t6, t7, adxOf, t8, seriesStats, t8Report, fadeDay, concentration, run, textReport, etParts,
  t9, t10, t11, runB2, b2Report, B2_ETFS, gammaState, t12, t13, t2Rescore, levelsOf, staleOf, byYear, halves, grade,
  t17Rows, t17, t17Report, T17_TICKERS, T13F_FROM,
  MIN_HALF_DAYS, MIN_CELL_DAYS, MAX_STALE_DAYS, COST_BP, SPLIT, B2_FROM, TRIALS_TO_DATE,
  DL: { PACE_MS: 400, CAP: 900, BUDGET_MIN: 12 } };   // 12/27: the 15-minute download's limits (server.js fetch15): one request every 0.4 s across the whole job
