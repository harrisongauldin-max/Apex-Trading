// agentKnow.js — what the agent sleeve is told beyond prices (12/28, Harrison: "I really just need the agent to have all the
// knowledge it would need for day trading and really just general hedge fund account management"; "Get started on all").
//
// Seven things, every one of them INFORMATION ONLY: nothing in this file refuses, sizes or places a trade.
//   1. the book as one position: exposure by group, a scenario grid, and each trade split into what the market gave and what
//      the pick added                                                                              (MG-2, MG-4, MG-5)
//   2. what its trades have cost, measured from its own fills, by kind of symbol, time of day and symbol
//   3. hypothesis cards: a pattern written as a rule with a pass line, filed for a harness test    (MG-10)
//   4. standing time-of-day tables: the usual move, the half-hour range and the volume share
//   5. chart levels: prior day and week, moving averages, 20-day extremes                          (TR-11)
//   6. its own past trades on request                                                              (TR-14)
//   7. the week across every APEX sleeve, for the weekly letter and allocation note                (MG-7, MG-11)
// Pure functions: no network, no state. agentSleeve.js does the wiring.
"use strict";

const r2 = (x) => (x == null || !Number.isFinite(+x) ? null : +(+x).toFixed(2));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const tStat = (a) => { if (a.length < 3) return null; const m = mean(a), v = a.reduce((x, y) => x + (y - m) * (y - m), 0) / (a.length - 1); return v > 0 ? m / Math.sqrt(v / a.length) : null; };
const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const hhmm = (m) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`;

// ─────────── 1. the book as one position ───────────
// Groups, not GICS sectors: the question is which positions are the same bet. Nine of the twelve stocks, and the Nasdaq 100
// fund, are large technology and internet companies that rise and fall together.
const GROUP = { AAPL: "big tech", MSFT: "big tech", NVDA: "big tech", AMZN: "big tech", GOOGL: "big tech", META: "big tech", TSLA: "big tech", AVGO: "big tech", AMD: "big tech", QQQM: "big tech", QQQ: "big tech",
                JPM: "financials", XOM: "energy", LLY: "health care", SPY: "broad market", DIA: "broad market", IWM: "small caps", TLT: "treasuries", GLD: "gold" };
// 12/29: a wide-screen name counts in its own sector (the screen's "tech" with big tech: the same bet on the Nasdaq)
const WIDE_GROUP = (() => { try { const g = require("./wideScreen").GROUP_OF, o = {}; for (const k of Object.keys(g)) o[k] = g[k] === "tech" ? "big tech" : g[k]; return o; } catch (_) { return {}; } })();
const groupOf = (sym) => GROUP[sym] || WIDE_GROUP[sym] || "stocks in play";
// rows: [{ sym, usd }] (usd signed: + long, - short). budget in dollars. capPct: Harrison's number, or null (not set).
function groupView(rows, budget, capPct) {
  const g = {};
  for (const r of rows || []) { if (!r || !Number.isFinite(r.usd) || !r.usd) continue; const k = groupOf(r.sym), o = g[k] || (g[k] = { net: 0, gross: 0, n: 0 }); o.net += r.usd; o.gross += Math.abs(r.usd); o.n++; }
  const ks = Object.keys(g); if (!ks.length) return null;
  const gross = ks.reduce((a, k) => a + g[k].gross, 0), pct = (x) => (budget > 0 ? Math.round(x / budget * 100) : null);
  const out = ks.sort((a, b) => g[b].gross - g[a].gross).map(k => [k, Math.round(g[k].net), pct(g[k].net), Math.round(g[k].gross / gross * 100), g[k].n]);
  const over = capPct > 0 ? out.filter(r => r[2] != null && Math.abs(r[2]) > capPct).map(r => r[0]) : [];
  return { columns: ["group", "net_usd", "net_pct_of_budget", "share_of_gross_pct", "positions"], rows: out,
           cap_pct_of_budget: capPct > 0 ? capPct : "not set", over_cap: over.length ? over : undefined };
}
// What the book makes or loses if SPY moves and everything follows its 20-day beta. Shares are a straight line; an option
// position bends (delta, then gamma): shares_like = delta x 100, gamma_like = gamma x 100 (change in shares_like per $1).
// shares: [{ usd, beta }]   options: [{ sharesLike, gammaLike, px, beta }]
function scenarioGrid(shares, options, moves = [-2, -1, 1, 2]) {
  if (!(shares || []).length && !(options || []).length) return null;
  const rows = moves.map(mv => {
    const sh = (shares || []).reduce((a, p) => a + p.usd * (p.beta == null ? 1 : p.beta) * mv / 100, 0);
    const op = (options || []).reduce((a, p) => { const dS = (p.px || 0) * (p.beta == null ? 1 : p.beta) * mv / 100; return a + (p.sharesLike || 0) * dS + 0.5 * (p.gammaLike || 0) * dS * dS; }, 0);
    return [mv, Math.round(sh), Math.round(op), Math.round(sh + op)];
  });
  return { columns: ["spy_move_pct", "shares_usd", "options_usd", "book_usd"], rows, read_as: "every position follows its 20-day beta to SPY; options by delta and gamma, with no change in implied volatility" };
}
// What the market gave a trade: its beta x SPY's move while it was held, in the trade's direction (bp). The pick is the rest.
const mktBp = (beta, dir, p0, p1) => (p0 > 0 && p1 > 0 && dir ? r2((beta == null ? 1 : beta) * dir * (p1 / p0 - 1) * 1e4) : null);
// rows: the record's trades ({ refBp, mk }). refBp = the result at decision prices; mk = what the market gave.
function pickStats(rows) {
  const a = (rows || []).filter(t => t && t.mk != null && t.refBp != null && !t.est);
  if (!a.length) return null;
  const pk = a.map(t => t.refBp - t.mk), t = tStat(pk);
  return { trades_measured: a.length, result_mean_bp: r2(mean(a.map(x => x.refBp))), from_the_market_mean_bp: r2(mean(a.map(x => x.mk))), from_your_picks_mean_bp: r2(mean(pk)),
           picks_t: t == null ? null : r2(t), picks_won: +(pk.filter(x => x > 0).length / pk.length).toFixed(2),
           read_as: "each trade's result at decision prices, split into its 20-day beta times SPY's move while you held it (the market) and the rest (your pick). A positive result that is all market is a bet on SPY, which SPY shares make more cheaply" };
}

// ─────────── 2. what its trades have cost ───────────
// A position's cost = its result at decision prices minus its result at fill prices (both legs: spread, slippage, and the
// seconds between deciding and filling). Positive = it cost that many bp. kindOf(sym) -> "fund" | "stock" | "stock in play".
const TIME_BUCKETS = [[570, 600, "9:30-10:00"], [600, 690, "10:00-11:30"], [690, 840, "11:30-14:00"], [840, 961, "14:00-16:00"]];
function costStats(rows, kindOf, assumedBp) {
  const a = (rows || []).filter(t => t && t.refBp != null && t.retBp != null && !t.est).map(t => ({ c: t.refBp - t.retBp, sym: t.sym, em: t.em }));
  if (!a.length) return null;
  const line = (x) => ({ positions: x.length, mean_bp: r2(mean(x.map(z => z.c))), median_bp: r2(median(x.map(z => z.c))) });
  const by = (f) => { const o = {}; for (const z of a) { const k = f(z); if (k == null) continue; (o[k] || (o[k] = [])).push(z); } return o; };
  const kinds = by(z => (kindOf ? kindOf(z.sym) : null)), syms = by(z => z.sym), times = by(z => { const b = TIME_BUCKETS.find(([lo, hi]) => z.em >= lo && z.em < hi); return b ? b[2] : null; });
  return { round_trip: line(a), assumed_bp: assumedBp,
           by_kind: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, line(v)])),
           by_entry_time: Object.fromEntries(TIME_BUCKETS.map(b => b[2]).filter(k => times[k]).map(k => [k, line(times[k])])),
           by_symbol: { columns: ["symbol", "positions", "mean_bp"], rows: Object.entries(syms).filter(([, v]) => v.length >= 3).sort((x, y) => y[1].length - x[1].length).slice(0, 12).map(([k, v]) => [k, v.length, r2(mean(v.map(z => z.c)))]) },
           read_as: "what a round trip has cost you: the result at the prices you decided on minus the result at the prices you were filled at. An expected move smaller than this is not a trade" };
}

// ─────────── 4. time of day ───────────
// sessions: { SYM: [{ o, bs: [{ m, o, h, l, c, v }] }] } (15-minute bars tagged with their CLOSE minute; full sessions only).
// usual_move: average |close at T / open - 1| (%). half_hour_range: average (high - low) / open (%) over the half hour ending T.
// volume_share: average share of the session's volume traded in that half hour (%).
const HOURS = [600, 660, 720, 780, 840, 900, 960], HALVES = [600, 630, 660, 690, 720, 750, 780, 810, 840, 870, 900, 930, 960];
function todOf(S) {
  if (!S || !S.length) return null;
  const at = (x, T) => x.bs.find(z => z.m === T), usual = {}, range = {}, vol = {};
  for (const T of HALVES) {
    const mv = [], rg = [], vs = [];
    for (const x of S) {
      const b = at(x, T), a = at(x, T - 15); if (!b || !(x.o > 0)) continue;
      mv.push(Math.abs(b.c / x.o - 1) * 100);
      const hi = Math.max(b.h, a ? a.h : b.h), lo = Math.min(b.l, a ? a.l : b.l); if (hi > 0 && lo > 0) rg.push((hi - lo) / x.o * 100);
      const tot = x.bs.reduce((q, z) => q + (z.v || 0), 0); if (tot > 0) vs.push(((b.v || 0) + (a ? a.v || 0 : 0)) / tot * 100);
    }
    usual[T] = mv.length ? mean(mv) : null; range[T] = rg.length ? mean(rg) : null; vol[T] = vs.length ? mean(vs) : null;
  }
  return { usual, range, vol, n: S.length };
}
// tabs: { SYM: todOf(...) }. funds, stocks: symbol lists. ticker: the fund shown on its own row.
function todTable(tabs, ticker, funds, stocks) {
  const have = Object.keys(tabs || {}).filter(k => tabs[k]); if (!have.length) return null;
  const avg = (ks, f, T) => { const v = ks.map(k => tabs[k] && tabs[k][f][T]).filter(x => x != null); return v.length ? +mean(v).toFixed(2) : null; };
  const others = (funds || []).filter(k => k !== ticker), groups = [[ticker, [ticker]], ["your twelve stocks (average)", stocks || []], ["the other funds (average)", others]].filter(([, ks]) => ks.some(k => tabs[k]));
  return { sessions: Math.min(...have.map(k => tabs[k].n)),
           usual_move_from_open_pct: { columns: ["symbol"].concat(HOURS.map(hhmm).map(t => "by_" + t)), rows: have.map(k => [k].concat(HOURS.map(T => (tabs[k].usual[T] != null ? +tabs[k].usual[T].toFixed(2) : null)))) },
           half_hour_range_pct: { columns: ["what"].concat(HALVES.map(T => `${hhmm(T - 30)}-${hhmm(T)}`)), rows: groups.map(([name, ks]) => [name].concat(HALVES.map(T => avg(ks, "range", T)))) },
           volume_share_pct: { columns: ["what"].concat(HALVES.map(T => `${hhmm(T - 30)}-${hhmm(T)}`)), rows: groups.map(([name, ks]) => [name].concat(HALVES.map(T => avg(ks, "vol", T)))) },
           read_as: "averages over the last sessions. usual_move: how far a symbol usually is from its open by that time (the measure the no-chase gate uses). half_hour_range and volume_share: when the day's movement and trading happen; a stop narrower than the half hour's usual range is noise" };
}

// ─────────── 5. chart levels ───────────
// bars: daily bars before `day`, oldest first ({ t, h, l, c }). The prior week is the last Monday-to-Friday week before the week `day` is in.
function levelsOf(bars, day) {
  const b = (bars || []).filter(x => x && String(x.t).slice(0, 10) < day && +x.c > 0); if (!b.length) return null;
  const monday = (d) => { const x = new Date(Date.parse(d + "T12:00:00Z")); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
  const thisWk = monday(day), wkDays = b.filter(x => String(x.t).slice(0, 10) < thisWk), lastWk = wkDays.length ? monday(String(wkDays[wkDays.length - 1].t).slice(0, 10)) : null;
  const wk = lastWk ? wkDays.filter(x => monday(String(x.t).slice(0, 10)) === lastWk) : [];
  const sma = (n) => (b.length >= n ? r2(mean(b.slice(-n).map(x => +x.c))) : null), last20 = b.slice(-20);
  return { wkHigh: wk.length ? r2(Math.max(...wk.map(x => +x.h || +x.c))) : null, wkLow: wk.length ? r2(Math.min(...wk.map(x => +x.l || +x.c))) : null,
           sma20: sma(20), sma50: sma(50), hi20: r2(Math.max(...last20.map(x => +x.h || +x.c))), lo20: r2(Math.min(...last20.map(x => +x.l || +x.c))) };
}
// ctx: { SYM: { prevHigh, prevLow, prevClose, lv: levelsOf(...) } }
function levelsTable(ctx, syms) {
  const rows = (syms || []).filter(k => ctx && ctx[k]).map(k => { const c = ctx[k], v = c.lv || {}; return [k, r2(c.prevHigh), r2(c.prevLow), r2(c.prevClose), v.wkHigh != null ? v.wkHigh : null, v.wkLow != null ? v.wkLow : null, v.sma20 != null ? v.sma20 : null, v.sma50 != null ? v.sma50 : null, v.hi20 != null ? v.hi20 : null, v.lo20 != null ? v.lo20 : null]; });
  return rows.length ? { columns: ["symbol", "prior_day_high", "prior_day_low", "prior_day_close", "prior_week_high", "prior_week_low", "sma_20d", "sma_50d", "high_20d", "low_20d"], rows,
                         read_as: "daily levels as of yesterday's close: where other traders' orders tend to sit. Not signals" } : null;
}

// ─────────── 6. its own past trades, on request ───────────
// q: { symbol, setup, side } ("" = any). rows: the record, oldest first. Up to `max` most recent matches, newest first.
function tradeQuery(rows, q, max = 12) {
  const sym = clip(q && q.symbol, 8).toUpperCase(), setup = clip(q && q.setup, 24), dir = q && q.side === "long" ? 1 : q && q.side === "short" ? -1 : 0;
  const a = (rows || []).filter(t => t && (!sym || t.sym === sym) && (!setup || t.setup === setup) && (!dir || t.dir === dir));
  const res = a.map(t => (t.retBp != null ? t.retBp : t.refBp)).filter(x => x != null);
  return { asked: { symbol: sym || "any", setup: setup || "any", side: dir ? (dir > 0 ? "long" : "short") : "any" }, trades: a.length,
           mean_bp: res.length ? r2(mean(res)) : null, won: res.length ? +(res.filter(x => x > 0).length / res.length).toFixed(2) : null,
           columns: ["day", "symbol", "side", "setup", "entered", "minutes", "result_bp", "best_bp", "worst_bp", "closed_by"],
           most_recent: a.slice(-max).reverse().map(t => [t.day, t.sym, t.dir > 0 ? "long" : "short", t.setup || null, t.em != null ? hhmm(t.em) : null, t.mins != null ? t.mins : null, t.retBp != null ? t.retBp : t.refBp, t.best != null ? t.best : null, t.worst != null ? t.worst : null, t.why || null]),
           note: a.length < 10 ? "fewer than 10 trades: a description, not evidence" : undefined };
}

// ─────────── 3. hypothesis cards ───────────
// A card is a pattern the agent believes in, written so that it can be tested: what is claimed, the rule exactly, what is
// measured, and the line it must pass. A card is NOT a rule: it changes nothing until a harness test is written from it and
// passes (§0). At most CARDS_PER_REVIEW a review; CARDS_KEEP kept.
const CARDS_PER_REVIEW = 2, CARDS_KEEP = 60;
function cleanCards(arr) {
  const out = [];
  for (const c of Array.isArray(arr) ? arr : []) {
    const card = { claim: clip(c && c.claim, 220), rule: clip(c && c.rule, 320), measure: clip(c && c.measure, 200), pass_line: clip(c && c.pass_line, 220) };
    if (c && c.test && typeof c.test === "object") card.test = c.test;        // 12/28 (L68): carried as sent; agentSleeve cleans it (agentCards.cleanTest) or drops it
    if (card.claim.length >= 12 && card.rule.length >= 12 && card.pass_line.length >= 6) out.push(card);
    if (out.length >= CARDS_PER_REVIEW) break;
  }
  return out;
}
function cardsAdd(mem, day, cards) {
  if (!mem || !cards || !cards.length) return [];
  if (!Array.isArray(mem.cards)) mem.cards = [];
  const added = [];
  for (const c of cards) {
    if (mem.cards.some(x => x.claim === c.claim || x.rule === c.rule)) continue;                 // the same card again is not a new card
    const id = "H" + ((mem.cardSeq = (mem.cardSeq || 0) + 1));
    const row = Object.assign({ id, day, status: "open" }, c); mem.cards.push(row); added.push(row);
  }
  if (mem.cards.length > CARDS_KEEP) mem.cards = mem.cards.slice(-CARDS_KEEP);
  return added;
}
const cardsView = (mem, n = 12) => ((mem && mem.cards) || []).slice(-n).map(c => ({ id: c.id, filed: c.day, status: c.status, claim: c.claim, rule: c.rule, measure: c.measure || undefined, pass_line: c.pass_line, test: c.test_reads || undefined, result: c.result || undefined }));

// ─────────── 7. the week across every sleeve ───────────
const mondayOf = (d) => { const x = new Date(Date.parse(d + "T12:00:00Z")); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
// state: APEX's state. day: the week's last session. Each line: { sleeve, trades, usd, days } for the Monday-to-`day` week and
// for the four weeks before it. Sources: the stocks sleeve's and the QQQ sleeve's own day histories, the option book's
// closed trades, and the agent's own days (agentDays: [{ day, usd }] dollars, trades from its record).
function weekAcross(state, day, agent) {
  const wk = mondayOf(day), from4 = new Date(Date.parse(wk + "T12:00:00Z") - 28 * 86400000).toISOString().slice(0, 10);
  const inWk = (d) => d >= wk && d <= day, in4 = (d) => d >= from4 && d < wk;
  const sum = (rows, pick) => ({ trades: rows.reduce((a, r) => a + (pick(r).n || 0), 0), usd: Math.round(rows.reduce((a, r) => a + (pick(r).u || 0), 0)), days: rows.length });
  const out = [];
  const sip = ((state && state._sipHist && state._sipHist.days) || []).filter(d => d && d.day), sp = (r) => ({ n: (r.liveActual || {}).n, u: (r.liveActual || {}).u });
  if (sip.length) out.push(Object.assign({ sleeve: "stocks in play (shares)" }, { this_week: sum(sip.filter(d => inWk(d.day)), sp), four_weeks_before: sum(sip.filter(d => in4(d.day)), sp) }));
  const qm = ((state && state._qmomHist && state._qmomHist.days) || []).filter(d => d && d.day), qp = (r) => ({ n: r.n, u: r.pnl });
  if (qm.length) out.push({ sleeve: "QQQ intraday momentum (shares)", this_week: sum(qm.filter(d => inWk(d.day)), qp), four_weeks_before: sum(qm.filter(d => in4(d.day)), qp) });
  const ct = ((state && state.closedTrades) || []).filter(t => t && t.closeTime > 0 && Number.isFinite(+t.pnl) && !t._agentHold && !t._agent);
  if (ct.length) {
    const dOf = (t) => new Date(t.closeTime).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const line = (f) => { const a = ct.filter(t => f(dOf(t))); return { trades: a.length, usd: Math.round(a.reduce((x, t) => x + +t.pnl, 0)), days: new Set(a.map(dOf)).size }; };
    out.push({ sleeve: "option book (fades, straddles)", this_week: line(inWk), four_weeks_before: line(in4) });
  }
  if (agent) out.push(Object.assign({ sleeve: "the agent (you)" }, agent));
  return out.length ? { week_of: wk, through: day, sleeves: out, read_as: "dollars realized on a paper account; the four weeks before are the comparison, not a forecast. A sleeve with few trades has shown little either way" } : null;
}

module.exports = { GROUP, groupOf, groupView, scenarioGrid, mktBp, pickStats, TIME_BUCKETS, costStats, HOURS, HALVES, todOf, todTable, levelsOf, levelsTable, tradeQuery,
                   CARDS_PER_REVIEW, CARDS_KEEP, cleanCards, cardsAdd, cardsView, mondayOf, weekAcross };
