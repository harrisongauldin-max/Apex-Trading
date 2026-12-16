// ruleRegistry.js — 12/10 (Harrison, rule alignment): ONE place that states, for every sleeve, whether it places orders, what
// its evidence is, what it assumes about dealer gamma, and how it is sized. check() returns every way those statements
// contradict each other. tests/rulealign.test.js fails, and the first scan of each day warns, if that list is not empty.
//
// Why: the 12/8 audit found six places where one APEX rule contradicted another (four sleeves holding three beliefs about
// negative gamma; a sleeve live after failing the test that sent another to shadow; loss rules that were logged and not
// obeyed; sizes drawn from three different account figures). Each was a reasonable change on its day. Nothing compared them.
//
// This file DECIDES NOTHING. No order path reads it. It reads the live settings and reports.
'use strict';
const C = (() => { try { return require('./constants'); } catch (_) { return {}; } })();
const MR = (() => { try { return require('./mrStrategy').MR || {}; } catch (_) { return {}; } })();

// ── The two rules everything else is checked against ─────────────────────────────────────────────────────────────────
// 1. GAMMA. One belief, used by every sleeve that conditions on dealer gamma:
//      negative gamma: moves carry and grow;  positive gamma: moves fade.
//    Sources: Baltussen, Da, Lammers & Martens (2021); Barbon & Buraschi; Ni, Pearson, Poteshman & White (2021); and APEX's
//    own T13 (QQQ momentum earned +6.0 bp a day on below-median-gamma days against +0.8 on the rest, 2016-2026).
//    Known weakness, not fixed here: APEX's own gamma reading puts its zero line far too low (12/1 cross-check: "negative" on
//    29 of 35 days against 2 for SqueezeMetrics), so "negative" means "not the calmest third", not "dealers are short gamma".
const GAMMA_BELIEF = { neg: 'carry', pos: 'revert' };
// 2. EVIDENCE. A sleeve places orders only if
//      (a) the 10-year harness passed it, or
//      (b) the harness cannot test it and it carries a written exception (with its own stop line where one has been set), or
//      (c) it is a named near-pass kept on paper to measure the one check it failed.
//    A sleeve the harness FAILED records its signals and places no orders.
const HARNESS = { PASS: 'pass', NEAR: 'near-pass', FAIL: 'fail', UNTESTED: 'untested' };

const _mode = (enabled, mode) => (enabled === false ? 'off' : (mode === 'shadow' ? 'shadow' : 'live'));

// Live settings -> one plain object. `over` lets a test ask "what if this were switched back?".
function readConfig(over = {}) {
  return Object.assign({
    itrendMode:        _mode(C.ITREND_ENABLED, C.ITREND_MODE),
    itrendNegBlock:    C.ITREND_NEG_GAMMA_BLOCK !== false,
    fadeMode:          _mode(C.MR_FADE_ENABLED, 'live'),
    fadeNegGamma:      MR.NEG_GAMMA_FADE === true,
    eodmMode:          _mode(C.EODM_ENABLED, C.EODM_MODE),
    eodmNegOnly:       C.EODM_REQUIRE_NEG_GAMMA !== false,
    straddleMode:      _mode(C.STRADDLE_ENABLED, C.STRADDLE_MODE),
    qmomMode:          _mode(C.QMOM_ENABLED, C.QMOM_MODE),
    sipMode:           _mode(C.SIP_ENABLED, String(process.env.SIP_MODE || C.SIP_MODE || 'live').toLowerCase()),
    trendSwingMode:    _mode(C.TREND_ENABLED, C.TREND_MODE),
    agentSleeveMode:   C.AGENT_SLEEVE_ENABLED === true ? _mode(true, String(process.env.AGENT_SLEEVE_MODE || C.AGENT_SLEEVE_MODE || 'live').toLowerCase()) : 'off',
    legacyScored:      C.LEGACY_SCORED_ENTRIES === true,
    agentOn:           C.AGENT_ENABLED === true,
  }, over);
}

// gamma: what the sleeve bets on in each regime it trades (null = does not trade there; absent = no gamma rule at all).
function sleeves(over = {}) {
  const c = readConfig(over);
  return [
    { key: 'intradayTrend', name: 'Intraday trend (options)', mode: c.itrendMode,
      harness: HARNESS.FAIL, ref: 'T7a, 10/16: -0.7% of premium a trade, t -9.1 (SPY) / -8.2 (QQQ), negative every year',
      gamma: { neg: c.itrendNegBlock ? null : 'carry', pos: 'carry' },
      size: 'options' },
    { key: 'fades', name: 'Fades at the gamma walls (options)', mode: c.fadeMode,
      harness: HARNESS.UNTESTED, ref: 'wall + order-flow rule needs option open-interest history APEX does not have; the plain band-fade baseline lost (Sharpe -0.92 / -1.31)',
      exception: 'Kept live in positive gamma by decision 12/10 (negative-gamma fades switched off the same day).', stopLine: null,
      gamma: { neg: c.fadeNegGamma ? 'revert' : null, pos: 'revert' },
      size: 'options' },
    { key: 'eodMomentum', name: 'End-of-day momentum (options)', mode: c.eodmMode,
      harness: HARNESS.FAIL, ref: 'T1, 10/15-16: about zero before costs; T12, 12/1: all four arms fail',
      gamma: { neg: 'carry', pos: c.eodmNegOnly ? null : 'carry' },
      size: 'options' },
    { key: 'straddle', name: 'Long straddle (options)', mode: c.straddleMode,
      harness: HARNESS.UNTESTED, ref: 'needs option price history APEX does not have',
      exception: 'Live on paper by decision 11/08.', stopLine: 'after about 30 pairs: mean P&L after the spread above 0 with t >= 2, or shadow (set 11/08)',
      gamma: { neg: 'carry', pos: null },
      size: 'options' },
    { key: 'qqqMomentum', name: 'QQQ intraday momentum (shares)', mode: c.qmomMode,
      harness: HARNESS.NEAR, ref: 'T2 QQQ: passes its 10/16 line (Sharpe 0.91, t 2.98). On the v1.6 standard it clears alpha t 3.06, both halves and one-bar-late, and fails the twice-the-cost check (t 1.29 at 4 bp). The same rule lost on six ETFs outside technology (T17).',
      exception: 'Named near-pass, live on paper to measure the check it failed: cost.', stopLine: 'stop and fix above 3 bp a trade after 40 trades; shadow past a 10% drawdown of the position size',
      // No gamma rule: it trades in every regime because that is the rule that was tested. T13F scores a low-gamma-only version on new days.
      size: 'qqq' },
    { key: 'stocksInPlay', name: 'Stocks in play (shares)', mode: c.sipMode,
      harness: HARNESS.UNTESTED, ref: 'Zarattini, Barbon & Aziz (2024); APEX has no small-cap intraday history to replay it on',
      exception: 'Live on paper at $12.50 risk a trade to collect the record. No-chase and the noise-band stop rest on APEX data alone.', stopLine: null,
      size: 'sip' },
    { key: 'trendSwing', name: 'Trend-swing (options, multi-week)', mode: c.trendSwingMode,
      harness: HARNESS.UNTESTED, ref: 'shadow since 10/14',
      size: 'trendSwing' },
    { key: 'agentSleeve', name: 'Agent sleeve (fund and large-stock shares and SPY/QQQ options, decided by a model)', mode: c.agentSleeveMode,
      harness: HARNESS.UNTESTED, ref: 'a model\'s judgment cannot be replayed on history; it is scored forward against 1,000 coin-flip twins trading at the same times',
      exception: 'Trial-and-error experiment on paper by decision 12/10.', stopLine: 'at 200 closed trades: ahead of 95% of the coin-flip twins and above 2 bp a round trip at decision prices, or shadow (set 12/10, before the first trade)',
      // No gamma rule: the model is shown the gamma reading and decides for itself.
      size: 'agent' },
  ];
}

// Every contradiction between the settings and the two rules above. Empty = aligned.
function check(over = {}) {
  const out = [];
  for (const s of sleeves(over)) {
    if (s.mode !== 'live') continue;   // a sleeve that places no orders cannot contradict a trading rule
    if (s.harness === HARNESS.FAIL) out.push({ sleeve: s.key, rule: 'evidence', text: `${s.name} places orders after failing the 10-year harness (${s.ref})` });
    if ((s.harness === HARNESS.UNTESTED || s.harness === HARNESS.NEAR) && !s.exception) out.push({ sleeve: s.key, rule: 'evidence', text: `${s.name} places orders with no harness pass and no written exception` });
    for (const r of ['neg', 'pos']) {
      const bet = s.gamma ? s.gamma[r] : null;
      if (bet && bet !== GAMMA_BELIEF[r]) out.push({ sleeve: s.key, rule: 'gamma', text: `${s.name} bets that moves ${bet} in ${r === 'neg' ? 'negative' : 'positive'} gamma; the rule every other sleeve uses says they ${GAMMA_BELIEF[r]}` });
    }
  }
  return out;
}

// Live sleeves that have no stop line written down. Not a contradiction; a decision still owed.
function openItems(over = {}) { return sleeves(over).filter(s => s.mode === 'live' && s.harness !== HARNESS.PASS && !s.stopLine).map(s => s.key); }

// ── Sizing: every sleeve's size in one table, against the real account (not $10,000, not $25,000) ───────────────────────
// Nothing here sets a size. Each line restates the setting that does, with today's dollars beside it.
function sizing(equity) {
  const eq = equity > 0 ? equity : null, usd = (x) => (x == null ? '—' : '$' + Math.round(x).toLocaleString('en-US'));
  const pc = (x) => (eq && x != null ? ` (${(x / eq * 100).toFixed(x / eq < 0.001 ? 3 : 1)}% of the account)` : '');
  const sip = (() => { try { return require('./stocksInPlay').CFG || {}; } catch (_) { return {}; } })();
  const sipUsd = sip.SLEEVE_USD || C.SIP_SLEEVE_USD || 25000, sipN = sip.TOP_N || 20, sipRisk = sip.RISK_PCT || 0.01, sipLev = sip.LEVERAGE || 4;
  const per = sipUsd / sipN, qPct = C.QMOM_NOTIONAL_PCT > 0 ? C.QMOM_NOTIONAL_PCT : 0.5, tsPct = C.TREND_MAX_RISK_PCT || 0.03;
  return [
    { sleeve: 'Options sleeves (fades, straddle; shadows are not sized)',
      rule: 'one contract a position (straddle: one a leg)',
      cap: `new entries stop when open option risk reaches about half the account${eq ? ' (' + usd(eq * 0.5) + ')' : ''}, less when VIX is 25 or higher; an order that would take it past ${Math.round((C.MAX_HEAT || 0.6) * 100)}% is refused; cash is never taken below ${usd(C.CAPITAL_FLOOR)}` },
    { sleeve: 'Stocks in play',
      rule: `a fixed ${usd(sipUsd)} sleeve (the published study's starting capital) across ${sipN} names: ${usd(per)} each, risk $${(per * sipRisk).toFixed(2)} a trade${pc(per * sipRisk)}`,
      cap: `at most ${usd(per * sipLev)} of stock a name; resting share orders may not take options buying power below ${usd(C.SIP_OPT_BP_RESERVE)}` },
    { sleeve: 'QQQ intraday momentum',
      rule: `${Math.round(qPct * 100)}% of account equity in one position${eq ? ' (' + usd(eq * qPct) + ')' : ''}, flat every night`,
      cap: 'outside the option heat cap (reported beside it, not counted in it)' },
    { sleeve: 'Agent sleeve',
      rule: `${Math.round((C.AGENT_SLEEVE_NOTIONAL_PCT > 0 ? C.AGENT_SLEEVE_NOTIONAL_PCT : 0.1) * 100)}% of account equity, shared by share positions in 6 funds (SPY, QQQM, IWM, DIA, TLT, GLD), 12 large stocks (a stock the stocks-in-play sleeve picks is closed to it that day) and up to 6 stocks a day from just below that sleeve's twenty${eq ? ' (' + usd(eq * (C.AGENT_SLEEVE_NOTIONAL_PCT > 0 ? C.AGENT_SLEEVE_NOTIONAL_PCT : 0.1)) + ')' : ''}, long, short or flat, flat every night; each position is sized to risk 0.1% of the account between its entry and its stop${eq ? ' (' + usd(eq * 0.001) + ')' : ''}, at most half the budget in one position${C.AGENT_SLEEVE_DAY_LOSS_R > 0 ? '; nothing new is opened once the day is down ' + C.AGENT_SLEEVE_DAY_LOSS_R + ' of those units' : '; no daily loss limit'}; plus up to 4 option positions on SPY or QQQ, one contract or one spread each (long options, debit and credit spreads, iron condor, straddle, strangle; every short option covered), each able to lose at most four units${eq ? ' (' + usd(eq * 0.004) + ')' : ''}, all closed by 3:45`,
      cap: 'no daily cap on share orders or option entries (Harrison 12/11); its shares and its option positions are outside the option heat cap (its option book is its own); model spend stops at about $90 a month' },
    { sleeve: 'Trend-swing (shadow)',
      rule: 'one contract',
      cap: `skipped if the loss at its stop would pass ${Math.round(tsPct * 100)}% of the account${eq ? ' (' + usd(eq * tsPct) + ')' : ''}` },
    { sleeve: 'Not sizing rules',
      rule: `MONTHLY_BUDGET (${usd(C.MONTHLY_BUDGET)}) is only the cash a brand-new state starts with before Alpaca is read`,
      cap: 'no sleeve is sized from it' },
  ];
}

const _status = (s) => (s.mode === 'live' ? 'LIVE' : s.mode === 'shadow' ? 'shadow (no orders)' : 'off');
const _gammaText = (s) => {
  if (!s.gamma) return 'no gamma rule';
  const part = (r, label) => (s.gamma[r] ? `${label}: moves ${s.gamma[r]}` : `${label}: does not trade`);
  return part('neg', 'negative') + '; ' + part('pos', 'positive');
};

// One line for the first scan of the day, so every session log says whether the rules agree.
function bootLine(over = {}) {
  const v = check(over), n = sleeves(over).length;
  return v.length
    ? { level: 'warn', text: `[RULES] ${v.length} contradiction(s) between sleeve settings and the rule registry: ${v.map(x => x.text).join(' | ')}` }
    : { level: 'scan', text: `[RULES] ${n} sleeves checked against the rule registry: consistent (${sleeves(over).filter(s => s.mode === 'live').map(s => s.key).join(', ')} place orders${openItems(over).length ? '; no stop line set for ' + openItems(over).join(', ') : ''})` };
}

function eodSection(equity) {
  const f = 'font-family:system-ui,sans-serif', td = 'padding:2px 10px 2px 0;vertical-align:top';
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const v = check();
  const rows = sleeves().map(s => `<tr><td style="${td}">${esc(s.name)}</td><td style="${td}">${_status(s)}</td><td style="${td}">${esc(s.harness)}${s.mode === 'live' && s.exception ? ' — ' + esc(s.exception) + ' Stop line: ' + esc(s.stopLine || 'none set') + '.' : ''}</td><td style="${td}">${esc(_gammaText(s))}</td></tr>`).join('');
  const size = sizing(equity).map(r => `<tr><td style="${td}">${esc(r.sleeve)}</td><td style="${td}">${esc(r.rule)}</td><td style="${td}">${esc(r.cap)}</td></tr>`).join('');
  return `<h3 style="${f};margin:18px 0 6px">Rules: status, evidence and size of every sleeve</h3>`
    + `<div style="${f};font-size:12px;margin-bottom:4px">${v.length ? '<b>' + v.length + ' contradiction(s):</b> ' + v.map(x => esc(x.text)).join('; ') : 'No contradictions between the sleeve settings and the two rules they are checked against (one gamma belief; no orders from a sleeve the 10-year test failed).'}</div>`
    + `<table style="${f};font-size:12px;border-collapse:collapse"><tr style="color:#888"><td style="${td}">sleeve</td><td style="${td}">status</td><td style="${td}">10-year test</td><td style="${td}">what it assumes about dealer gamma</td></tr>${rows}</table>`
    + `<table style="${f};font-size:12px;border-collapse:collapse;margin-top:8px"><tr style="color:#888"><td style="${td}">size</td><td style="${td}">rule</td><td style="${td}">limit</td></tr>${size}</table>`
    + `<div style="${f};font-size:11px;color:#888;margin-top:4px">This table sets nothing; it restates the live settings. Negative gamma: moves carry. Positive gamma: moves fade. APEX's own gamma reading calls most days negative (its zero line is too low), which is a known fault of the reading, not of the rule.</div>`;
}

module.exports = { GAMMA_BELIEF, HARNESS, readConfig, sleeves, check, openItems, sizing, bootLine, eodSection };
