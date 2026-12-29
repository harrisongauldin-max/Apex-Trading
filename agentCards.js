// agentCards.js — a hypothesis card that code can test (12/28, batch L68; Harrison: "get to work on all of this").
//
// THE RESEARCH DESK AND THE SHADOW BOOK, as one mechanism. The agent's review may file a hypothesis card (agentKnow.js). Until
// now a card was four sentences that nothing checked: its own H1 "still needs a harness test written by hand". A card may now
// carry a TEST in the same vocabulary as its base-rate questions: which symbols, at what time, what must be true, which side
// to take, and for how long. Code then answers two questions about it every evening:
//
//   HISTORY       what the rule would have made on about a year of 15-minute sessions BEFORE the card was filed.
//                 This is a description of bars the agent had already lived through when it wrote the card. Many cards are
//                 looked at, so some will look good by chance: the count of cards tested rides with every result.
//   SINCE FILED   what it has made on the sessions AFTER the card was filed. This is the shadow book: every session adds
//                 the day's trades for every symbol the card names, with no model call and no order. It is the count that
//                 can change a card's standing, because the agent could not have seen those bars when it wrote the rule.
//
// One trade a symbol a day: the first check at which the condition holds. Entry and exit at 15-minute bar closes. The t-value
// is taken over DAYS (the day's trades averaged first), because sixteen stocks moving together on one day are not sixteen
// independent cases. Costs: the assumed round trip is taken off the mean.
//
// A card is still NOT a rule (§0): `candidate` means "worth writing a harness test for", and nothing the agent may or may not
// do changes until that test, pre-registered and run by Harrison, passes.
//
// Pure functions: no I/O, no clock. The sessions come from agentSleeve.intraTable ({ d, o, pc, bs: [{ m, h, l, c }] }).
"use strict";

const WHEN = ["any_day", "gap_up", "gap_down", "up_from_open", "down_from_open", "up_from_prior_close", "down_from_prior_close", "above_opening_range", "below_opening_range", "near_day_high", "near_day_low",
  // 12/29 (L72): the words the agent's own setups need. Until now a card could not say "a leader", "a pullback" or "with the tape",
  // so none of the setups it actually trades (relative strength, relative weakness, trend pullback) could be put to the test.
  //   up/down_last_30min        the symbol's own move over the 30 minutes before the check
  //   stronger/weaker_than_spy  its move from the open minus SPY's, in percent (never true for SPY itself)
  //   spy_up/down_last_30min    the tape: SPY's move over the 30 minutes before the check
  //   below_day_high            at least value% under the day's high so far (a pullback); above_day_low the mirror (a bounce)
  "up_last_30min", "down_last_30min", "stronger_than_spy", "weaker_than_spy", "spy_up_last_30min", "spy_down_last_30min", "below_day_high", "above_day_low"];
const MARKET = "SPY", needsMarket = (t) => !!t && /spy/.test(String(t.when) + String(t.and));
const THEN = ["next_30min", "next_60min", "to_close"];
const SETS = ["all_stocks", "all_funds", "everything"];
const SIDES = ["long", "short"];
const EVERY = "every_half_hour";
const TF = 15, OPEN = 570, CLOSE = 960;
const CHECKS = [600, 630, 660, 690, 720, 750, 780, 810, 840, 870, 900];          // 10:00 ... 15:00
const MIN_DAYS = 20;            // fewer days with a trade than this: an anecdote
const FWD_DAYS = 20, FWD_T = 2; // the forward count that makes a card a candidate

const hhmm = (m) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`;
const r2 = (x) => +(+x).toFixed(2);

// a test as the model sent it -> a clean test, or null (no test, or one that cannot be run). universe: { stocks: [...], funds: [...] }
function cleanTest(t, universe) {
  if (!t || typeof t !== "object") return null;
  const u = universe || {}, stocks = u.stocks || [], funds = u.funds || [];
  const raw = String(t.symbols || "").trim(), set = raw.toLowerCase(), sym = raw.toUpperCase();
  const symbols = SETS.includes(set) ? set : stocks.includes(sym) || funds.includes(sym) ? sym : null;
  if (!symbols || !WHEN.includes(t.when) || !THEN.includes(t.then) || !SIDES.includes(t.side)) return null;
  const val = (w, v) => { let x = Math.abs(+v); if (!Number.isFinite(x)) x = 0; return /^near_day/.test(w) ? (x > 0 ? Math.min(2, r2(x)) : 0.1) : /range$|^any_day$|^none$/.test(w) ? 0 : Math.min(10, r2(x)); };
  const and = WHEN.includes(t.and_when) && t.and_when !== "any_day" && t.and_when !== t.when ? t.and_when : "none";
  const tm = /^(\d{1,2}):(\d{2})$/.exec(String(t.at_time || "").trim());
  let at = EVERY;
  if (tm) { const m = Math.floor((+tm[1] * 60 + +tm[2]) / TF) * TF; at = Math.max(OPEN + TF, Math.min(CLOSE - TF, m)); }
  const horizon = t.then === "next_30min" ? 30 : t.then === "next_60min" ? 60 : 0;
  if (at !== EVERY && horizon && at + horizon > CLOSE) return null;                         // the move would end after the close
  if (/opening_range/.test(t.when + and) && at !== EVERY && at <= OPEN + TF) return null;   // the opening range is the first bar
  return { symbols, at, when: t.when, value: val(t.when, t.value), and, andValue: val(and, t.and_value), side: t.side, then: t.then };
}
const _cond = (w, v) => (w === "any_day" ? "any day" : /^near_day/.test(w) ? `within ${v}% of the day's ${w.slice(9)}` : /range$/.test(w) ? w.replace(/_/g, " ") : `${w.replace(/_/g, " ")}${v > 0 ? ` ${v}%+` : ""}`);
const label = (t) => (t ? `${t.symbols.replace(/_/g, " ")} at ${t.at === EVERY ? "the first half-hour check from 10:00 to 15:00" : hhmm(t.at)}: ${_cond(t.when, t.value)}${t.and !== "none" ? ` and ${_cond(t.and, t.andValue)}` : ""} -> go ${t.side}, ${t.then.replace(/_/g, " ")}` : "");
const symbolsOf = (t, universe) => (!t ? [] : t.symbols === "all_stocks" ? (universe.stocks || []).slice() : t.symbols === "all_funds" ? (universe.funds || []).slice() : t.symbols === "everything" ? (universe.funds || []).concat(universe.stocks || []) : [t.symbols]);

// one session at one check -> what was true then and what followed (percent), or null when the session has no bar there
// the price 30 minutes before the check T (the open when that is before the first bar closes), or null
const _ago30 = (S, T) => { if (T - 30 <= OPEN) return S.o > 0 ? S.o : null; const b = S.bs.find(z => z.m === T - 30); return b ? b.c : null; };
// M: the market's (SPY's) session of the same day, when the test asks about it
function rowAt(S, T, then, M) {
  const i = S.bs.findIndex(z => z.m === T);
  if (i < 0) return null;
  const so = S.bs.slice(0, i + 1), p = S.bs[i].c, at = (m) => { const b = S.bs.find(z => z.m === m); return b ? b.c : null; }, mv = (x) => (x > 0 ? (x / p - 1) * 100 : null);
  let hiSo = -Infinity, loSo = Infinity; for (const z of so) { if (z.h > hiSo) hiSo = z.h; if (z.l < loSo) loSo = z.l; }
  const last = S.bs[S.bs.length - 1], a30 = _ago30(S, T);
  let vsSpy = null, spy30 = null;
  if (M && M !== S && M.o > 0) { const mb = M.bs.find(z => z.m === T), ma = _ago30(M, T); if (mb) { vsSpy = (p / S.o - 1) * 100 - (mb.c / M.o - 1) * 100; if (ma > 0) spy30 = (mb.c / ma - 1) * 100; } }
  else if (M && M === S) spy30 = a30 > 0 ? (p / a30 - 1) * 100 : null;      // SPY itself: the tape is its own last 30 minutes; it is never stronger or weaker than itself
  return { p, hiSo, loSo, orH: S.bs[0].h, orL: S.bs[0].l, gap: S.pc > 0 ? (S.o / S.pc - 1) * 100 : null, fromOpen: (p / S.o - 1) * 100, fromPc: S.pc > 0 ? (p / S.pc - 1) * 100 : null,
           last30: a30 > 0 ? (p / a30 - 1) * 100 : null, vsSpy, spy30, offHigh: hiSo > 0 ? (hiSo / p - 1) * 100 : null, offLow: loSo > 0 && loSo < Infinity ? (p / loSo - 1) * 100 : null,
           out: then === "to_close" ? (i < S.bs.length - 1 && last.m === CLOSE ? mv(last.c) : null) : then === "next_30min" ? mv(at(T + 30)) : mv(at(T + 60)) };
}
const _up = (x, v) => x != null && (v > 0 ? x >= v : x > 0), _dn = (x, v) => x != null && (v > 0 ? x <= -v : x < 0);
const holds = (r, w, v) => (w === "any_day" || w === "none" ? true : w === "gap_up" ? _up(r.gap, v) : w === "gap_down" ? _dn(r.gap, v) : w === "up_from_open" ? _up(r.fromOpen, v) : w === "down_from_open" ? _dn(r.fromOpen, v)
  : w === "up_from_prior_close" ? _up(r.fromPc, v) : w === "down_from_prior_close" ? _dn(r.fromPc, v) : w === "above_opening_range" ? r.p > r.orH : w === "below_opening_range" ? r.p < r.orL
  : w === "near_day_high" ? r.p >= r.hiSo * (1 - v / 100) : w === "near_day_low" ? r.p <= r.loSo * (1 + v / 100)
  : w === "up_last_30min" ? _up(r.last30, v) : w === "down_last_30min" ? _dn(r.last30, v) : w === "stronger_than_spy" ? _up(r.vsSpy, v) : w === "weaker_than_spy" ? _dn(r.vsSpy, v)
  : w === "spy_up_last_30min" ? _up(r.spy30, v) : w === "spy_down_last_30min" ? _dn(r.spy30, v) : w === "below_day_high" ? _up(r.offHigh, v) : w === "above_day_low" ? _up(r.offLow, v) : false);

// every trade the test would have made. tables: { SYM: [sessions] }. -> [{ d, sym, m, bp }] (bp signed for the side taken, before costs)
function trades(test, tables, universe) {
  const out = [], sign = test.side === "short" ? -1 : 1, checks = test.at === EVERY ? CHECKS : [test.at];
  const mk = needsMarket(test) ? new Map(((tables && tables[MARKET]) || []).map(S => [S.d, S])) : null;
  for (const sym of symbolsOf(test, universe || {})) {
    for (const S of (tables && tables[sym]) || []) {
      const M = mk ? (sym === MARKET ? S : mk.get(S.d)) : null;
      if (mk && !M) continue;                                             // no market session for that day: the condition cannot be judged
      for (const T of checks) {
        if (/opening_range/.test(test.when + test.and) && T <= OPEN + TF) continue;
        const r = rowAt(S, T, test.then, M);
        if (!r || r.out == null) continue;
        if (holds(r, test.when, test.value) && holds(r, test.and, test.andValue)) { out.push({ d: S.d, sym, m: T, bp: +(sign * r.out * 100).toFixed(2) }); break; }   // the first check of the day, once
      }
    }
  }
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.sym < b.sym ? -1 : 1));
}
// trades -> the figures shown. The t-value is over days: each day's trades are averaged first.
function summary(list, costBp) {
  if (!list.length) return { trades: 0, days: 0 };
  const byDay = {}; for (const x of list) (byDay[x.d] || (byDay[x.d] = [])).push(x.bp);
  const dm = Object.values(byDay).map(a => a.reduce((p, c) => p + c, 0) / a.length), n = dm.length;
  const mean = list.reduce((p, c) => p + c.bp, 0) / list.length, mDay = dm.reduce((p, c) => p + c, 0) / n;
  const sd = n > 1 ? Math.sqrt(dm.reduce((p, c) => p + (c - mDay) * (c - mDay), 0) / (n - 1)) : 0;
  return { trades: list.length, days: n, mean_bp: r2(mean), after_cost_bp: r2(mean - costBp), win_pct: Math.round(100 * list.filter(x => x.bp > 0).length / list.length), t_over_days: n >= 5 && sd > 1e-6 ? +(mDay / (sd / Math.sqrt(n))).toFixed(1) : null };   // 12/29: identical days gave a spread of 1e-14 and a t of 1e16
}
// a card with a test -> what the agent is shown. filedDay: sessions after it are the forward count.
function evaluate(card, tables, universe, opt = {}) {
  const t = card && card.test; if (!t) return null;
  const all = trades(t, tables, universe), syms = symbolsOf(t, universe || {}).filter(k => tables && tables[k] && tables[k].length);
  let from = null, to = null; const fwdSessions = new Set(); for (const k of syms) for (const S of tables[k]) { if (!from || S.d < from) from = S.d; if (!to || S.d > to) to = S.d; if (S.d > card.day) fwdSessions.add(S.d); }
  return judge(card, all, { from, to, symbols: syms.length, fwdSessions: fwdSessions.size }, opt);
}
// 12/29: the same verdict from trades gathered one symbol at a time (the evening run no longer holds every symbol's year at once).
// all: every trade of the test; cover: { from, to, symbols (with history), fwdSessions (sessions after the card's day) }
function judge(card, all, cover, opt = {}) {
  const t = card && card.test; if (!t) return null;
  const cost = opt.costBp != null ? opt.costBp : 2, fwdSessions = { size: (cover && cover.fwdSessions) || 0 }, from = cover && cover.from, to = cover && cover.to, syms = { length: (cover && cover.symbols) || 0 };
  if (!syms.length) return { tested: label(t), error: "no history could be read for its symbols" };
  all = (all || []).slice().sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.sym < b.sym ? -1 : 1));
  const hist = summary(all.filter(x => x.d <= card.day), cost), fwd = summary(all.filter(x => x.d > card.day), cost);
  const res = { tested: label(t), covers: { from, to, symbols: syms.length }, assumed_cost_bp: cost, history_before_filing: hist, since_filed: Object.assign({ sessions: fwdSessions.size }, fwd) };
  const hGood = hist.days >= MIN_DAYS && hist.after_cost_bp > 0 && hist.t_over_days != null && hist.t_over_days >= 2, hBad = hist.days >= MIN_DAYS && hist.after_cost_bp <= 0;
  let standing = "open", reading;
  if (fwd.days >= FWD_DAYS && fwd.after_cost_bp > 0 && fwd.t_over_days != null && fwd.t_over_days >= FWD_T) { standing = "candidate"; reading = `since it was filed it has paid after costs on ${fwd.days} days (t ${fwd.t_over_days}): a candidate for a harness test. Nothing changes until that test passes.`; }
  else if (fwd.days >= FWD_DAYS && fwd.after_cost_bp <= 0) { standing = "forward against"; reading = `since it was filed it has not paid after costs on ${fwd.days} days: the forward count is against it.`; }
  else if (hist.days < MIN_DAYS) reading = `it happened on ${hist.days} day(s) in the history: too few to say anything.`;
  else if (hBad) { standing = "history against"; reading = `in the history before filing it did not pay after costs (${hist.after_cost_bp} bp a trade on ${hist.days} days). The forward count (${fwd.days} of ${FWD_DAYS} days) is still running.`; }
  else reading = `${hGood ? "the history before filing agrees" : "the history before filing is not clear"} (${hist.after_cost_bp} bp a trade after costs, t ${hist.t_over_days == null ? "n/a" : hist.t_over_days}, ${hist.days} days). That is a description of bars you had already seen. The forward count decides: ${fwd.days} of ${FWD_DAYS} days so far.`;
  res.standing = standing; res.reading = reading;
  return res;
}
// what chance alone gives: the best t among k unrelated cards with no edge is about sqrt(2 ln k)
const bestByChance = (k) => (k >= 2 ? +Math.sqrt(2 * Math.log(k)).toFixed(1) : null);

module.exports = { MARKET, needsMarket, WHEN, THEN, SETS, SIDES, EVERY, CHECKS, MIN_DAYS, FWD_DAYS, FWD_T, cleanTest, label, symbolsOf, rowAt, holds, trades, summary, evaluate, judge, bestByChance };
