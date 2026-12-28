// flowFade.js — harness test T22, the 47th trial: FADE A MOVE THAT IS ALREADY 2x.
//
// Where it comes from. T19 (12/27) asked whether following an extended stock pays; it failed. Its table, which was NOT a
// pre-registered trial, showed that at half-hour checks where a symbol had moved 2x or more its average move for that time of
// day, the next 60 minutes went against the move: the agent's twelve stocks -8.1 bp (t -12.1), its six funds -6.3 bp (t -15.0).
// Harrison, 12/27: "What would an expert trader rule here"; 12/28, to writing the fade up as a trial of its own: "Yes".
// On 12/27 I argued against the fade on cost, quoting 12-15 bp for the agent's stock trades; the cost measured on 12/28 from
// its own fills is 2.6 bp a round trip. That argument was wrong, so the fade gets a proper test.
//
// What makes it a test and not a re-reading of T19: THE SYMBOLS ARE NEW. The eighteen symbols the table was read from are
// not in it. Sixteen large stocks that the harness has never downloaded, across sectors, fixed below before any of their
// bars was seen; the rule, the cost and the pass line are fixed in flowBacktest.PASS.T22. Read-only: places no trades.
'use strict';
const FB = require('./flowBacktest');
const STD = require('./flowStd');
const FC = require('./flowChase');

const CFG = {
  K: 2.0,                                                // "already 2x": the multiple the no-chase gate refuses at
  HOLD: FC.CFG.HOLD,                                     // 60 minutes, as T19
  COST_BP: 1,                                            // per side; the grade also needs alpha at TWICE this
  MIN_DAYS: 2000,
  REV: FC.CFG.REV,                                       // the rules for which days count (flowChase.rowsOf)
  // The holdout: not the agent's twelve stocks, not its funds, not T17's eight funds. Chosen 12/28 for size, liquidity and a
  // listing before 2016; three or fewer from a sector; only two technology names, neither among the nine "big tech".
  HOLDOUT: ['BAC', 'WFC', 'GS', 'JNJ', 'UNH', 'PFE', 'PG', 'KO', 'WMT', 'HD', 'CVX', 'CAT', 'BA', 'CSCO', 'INTC', 'DIS'],
};
// one row a day: the first check (10:00-14:30) at which the move from the open is CFG.K times its 14-session average or more
const rowsOf = (bars) => FC.rowsOf(bars, { k: CFG.K });
const staleOf = (to, asOf) => (to && asOf ? Math.round((Date.parse(asOf + 'T12:00:00Z') - Date.parse(to + 'T12:00:00Z')) / 864e5) : null);

// bySym: { BAC: rowsOf(...), ... } · daily: { SPY: { date: adjClose }, BIL: { date: adjClose } }
function t22(bySym, daily, opts = {}) {
  const need = CFG.HOLDOUT, miss = need.filter(k => !(bySym && bySym[k] && bySym[k].rows && bySym[k].rows.length));
  const has = (k) => daily && daily[k] && Object.keys(daily[k]).length > 300;
  if (miss.length || !has('SPY') || !has('BIL'))
    return { note: `no data for ${miss.concat(['SPY', 'BIL'].filter(k => !has(k)).map(k => k + ' (daily)')).join(', ')}`, pass: false, grade: 'INCOMPLETE', symbols: need };
  const ds = Object.keys(daily.SPY).filter(d => daily.SPY[d] > 0 && daily.BIL[d] > 0).sort(), mOf = {};
  for (let i = 1; i < ds.length; i++) mOf[ds[i]] = daily.SPY[ds[i]] / daily.SPY[ds[i - 1]] - 1 - (daily.BIL[ds[i]] / daily.BIL[ds[i - 1]] - 1);
  const c = 2 * CFG.COST_BP / 1e4, N = need.length;
  // the fade's result is the NEGATIVE of the move's continuation (r.ret is in the direction of the move so far)
  const acc = {};
  for (const k of need) for (const r of bySym[k].rows) {
    if (mOf[r.date] == null) continue;
    const a = acc[r.date] || (acc[r.date] = { date: r.date, x: 0, x2: 0, xd: 0, g: 0, n: 0, m: mOf[r.date] });
    if (!r.n) continue;
    a.g += -r.ret / N; a.x += (-r.ret - c) / N; a.x2 += (-r.ret - 2 * c) / N; a.xd += (-r.late - c) / N; a.n++;
  }
  const rows = Object.values(acc).sort((a, b) => (a.date < b.date ? -1 : 1));
  const each = {}; let dataOk = true;
  for (const k of need) {
    const t = bySym[k], tr = t.rows.filter(r => r.n && mOf[r.date] != null), stale = staleOf(t.to, opts.asOf);
    const ok = t.days >= CFG.MIN_DAYS && stale != null && stale <= FB.MAX_STALE_DAYS;
    if (!ok) dataOk = false;
    each[k] = { days: t.days, from: t.from, to: t.to, staleDays: stale, ok, gaps: (t.gaps || []).length, halfDays: t.halfDays || 0, trades: tr.length, perTrade: FB.summ(tr.map(r => -r.ret * 1e4)),
                afterUp: FB.summ(tr.filter(r => r.dir > 0).map(r => -r.ret * 1e4)), afterDown: FB.summ(tr.filter(r => r.dir < 0).map(r => -r.ret * 1e4)) };
  }
  const spyStale = staleOf(ds[ds.length - 1], opts.asOf);
  const score = STD.stdScore(rows, { tier: 'B', trials: opts.trials || FB.TRIALS_TO_DATE, complete: dataOk && spyStale != null && spyStale <= FB.MAX_STALE_DAYS });
  const tr = (f) => FB.summ(need.flatMap(k => bySym[k].rows.filter(r => r.n && mOf[r.date] != null && (!f || f(r))).map(r => -r.ret * 1e4)));
  const when = (lo, hi) => (r) => r.T >= lo && r.T <= hi, mult = (lo, hi) => (r) => r.mult >= lo && r.mult < hi;
  return { symbols: need, from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, n: rows.length, score, each,
           gross: FB.summ(rows.map(r => r.g * 1e4)), grossHalves: FB.halves(rows, r => r.g * 1e4), perDay: FB.summ(rows.map(r => r.x * 1e4)), byYear: FB.byYear(rows, r => r.x * 1e4),
           tradesPerDay: rows.length ? rows.reduce((a, r) => a + r.n, 0) / rows.length : 0,
           perTrade: { all: tr(), afterUp: tr(r => r.dir > 0), afterDown: tr(r => r.dir < 0), morning: tr(when(600, 630)), midday: tr(when(660, 750)), afternoon: tr(when(780, 870)),
                       x2to3: tr(mult(2, 3)), x3up: tr(mult(3, Infinity)) },
           trials: 1, trialsToDate: opts.trials || FB.TRIALS_TO_DATE, asOf: opts.asOf || null, rev: CFG.REV, pass: score.pass, grade: score.grade };
}

function verdict(res) {
  if (!res || res.note || res.grade === 'INCOMPLETE') return 'not run or incomplete: no reading';
  if (res.pass) return 'fading a move that was already 2x paid over the next hour on sixteen stocks it had never been looked at on, after costs (PASS)';
  if (res.gross && res.gross.mean > 0 && res.gross.t >= 3) return 'the move did come back on the new stocks, but not by enough to pass after costs and delay (fail)';
  return 'on the new stocks the move did not clearly come back (fail)';
}

function t22Report(res, sources = {}) {
  const L = [], f2 = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  const fs = (s) => (s && s.n ? `${f2(s.mean)} bp (t ${f2(s.t)}, hit ${(s.hit * 100).toFixed(0)}%, n ${s.n})` : 'n/a');
  L.push('APEX FLOW HARNESS v2.2 — T22: fade a move that is already 2x (read-only; places no trades)');
  L.push(`Sources: ${Object.entries(sources).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'Alpaca 15-minute bars (split-adjusted), Alpaca daily SPY and BIL'}`);
  L.push(`New trials reported: 1 (pass or fail); ${res.trialsToDate || FB.TRIALS_TO_DATE} trials behind the harness to date. Run as of ${res.asOf || '—'}.`);
  L.push('');
  L.push(`════════ T22 Fade a 2x move for ${CFG.HOLD} minutes — ${CFG.HOLDOUT.join(', ')} as one equal-weight portfolio (the holdout: none of them was in T19) ════════`);
  if (res.note) L.push(`   not run — ${res.note}`);
  else {
    L.push(`${res.grade}   (${res.from} → ${res.to}, ${res.n} days)`);
    L.push(`   reading: ${verdict(res)}`);
    L.push(...STD.stdLines(res.score, { period: '15-minute bar' }));
    L.push(`   per day, net of ${2 * CFG.COST_BP} bp a round trip: ${fs(res.perDay)} · ${res.tradesPerDay.toFixed(1)} trades a day across the sixteen`);
    L.push(`   BEFORE costs, per day: ${fs(res.gross)} · halves: 2016-20 ${fs(res.grossHalves.h1)} | 2021-on ${fs(res.grossHalves.h2)}`);
    L.push(`   by year (bp a day, net): ${Object.entries(res.byYear).map(([y, s]) => `${y} ${f2(s.mean, 1)}`).join('  ')}`);
    L.push(`   not graded — per trade, before costs: all ${fs(res.perTrade.all)} · short after an up move ${fs(res.perTrade.afterUp)} · long after a down move ${fs(res.perTrade.afterDown)}`);
    L.push(`   not graded — by when it first reached 2x: 10:00-10:30 ${fs(res.perTrade.morning)} · 11:00-12:30 ${fs(res.perTrade.midday)} · 13:00-14:30 ${fs(res.perTrade.afternoon)}`);
    L.push(`   not graded — by how far it had gone: 2x to 3x ${fs(res.perTrade.x2to3)} · 3x or more ${fs(res.perTrade.x3up)}`);
    L.push('   not graded — each symbol alone, per trade before costs:');
    for (const k of CFG.HOLDOUT) { const e = res.each[k]; L.push(`      ${k.padEnd(5)} ${fs(e.perTrade)} · after up ${f2(e.afterUp.mean, 1)} / after down ${f2(e.afterDown.mean, 1)} · ${e.days} days to ${e.to}${e.halfDays ? ` · ${e.halfDays} half days left out` : ''}${e.gaps ? ` · ${e.gaps} day(s) dropped as data breaks` : ''}${e.ok ? '' : `  ⚠ ${e.days < CFG.MIN_DAYS ? 'under ' + CFG.MIN_DAYS + ' days' : 'data ' + e.staleDays + ' days old'}`}`); }
  }
  L.push('');
  L.push('PRE-REGISTERED PASS LINE (written 12/28, before any bar of the sixteen was downloaded)');
  L.push(`  STD: ${FB.PASS.STD}`);
  L.push(`  T22: ${FB.PASS.T22}`);
  L.push('');
  L.push('Limits: 15-minute bars, so an entry is at a bar close and nothing between closes is seen. A short needs a borrow and an');
  L.push('uptick-rule day forbids some: neither is modelled. The cost is assumed (1 bp a side); the agent\'s own stock round trips have');
  L.push('measured 2.6 bp on paper fills, and the grade asks for the result at 4 bp. Bars are split-adjusted, not dividend-adjusted.');
  L.push('A pass makes the fade a CANDIDATE for the agent, shadowed first; it does not switch anything on.');
  return L.join('\n');
}

// the compact copy for the agent's record, once the test has a grade
function agentFacts(res) {
  if (!res || res.note || res.grade === 'INCOMPLETE' || !res.score) return null;
  const s = (x) => (x && x.n ? { per_trade_bp: +x.mean.toFixed(1), t: x.t == null ? null : +x.t.toFixed(1), trades: x.n } : null);
  return { as_of: res.asOf || res.to, history: `${res.from} to ${res.to}, 15-minute bars, ${CFG.HOLDOUT.length} stocks that were not in the table it came from`, result: verdict(res), grade: res.grade,
           rule: `at the first half-hour check (10:00-14:30) where the move from the open is ${CFG.K}x its 14-session average or more, take the other side for ${CFG.HOLD} minutes`,
           before_costs: s(res.perTrade.all), short_after_an_up_move: s(res.perTrade.afterUp), long_after_a_down_move: s(res.perTrade.afterDown),
           read_it_as: res.pass ? 'a passed test on new stocks; not yet a rule here: it is shadowed on your own tape first' : 'a failed test: no evidence for fading a strong move' };
}

module.exports = { CFG, rowsOf, t22, t22Report, verdict, agentFacts };
