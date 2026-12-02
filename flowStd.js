// flowStd.js — 12/1 (Harrison): the v1.6 PASS STANDARD for the flow harness. Pure maths, no I/O, no dependency on the harness.
//
// Why: 12/1 research review. "Sharpe >= 0.5 over 11 years" is a t-statistic of about 1.66, and the best of ~40 trials of pure
// noise would show a Sharpe of about 0.66 over the same span — so the old line could not tell an edge from luck. A raw
// Sharpe also flatters anything that is partly just "long stocks" or that sits in cash. From v1.6 on a test is graded on
// ALPHA: what the rule earns over T-bills that SPY buy-and-hold does not explain, with a t-statistic.
//   Tier A  peer-reviewed AND replicated out of sample by another study, run at the paper's parameters, one specification: t >= 2.5
//   Tier B  working paper, single study, or any APEX-specific choice of parameters or instruments:                          t >= 3.0
//           (Harvey, Liu & Zhu, RFS 2016: a new factor should clear t of about 3.0)
//   Tier C  in-house idea: deflated Sharpe ratio >= 0.95 at the number of trials run to date (Bailey & López de Prado 2014)
// Every tier also needs alpha > 0 in both halves, alpha t >= 2.0 at TWICE the assumed trading cost, and alpha > 0 with every
// trade made one period late — where the rule has a cost to double or a trade to delay.
'use strict';
const TO = require('./trendOptions');

const SPLIT = '2021-01-01';
const TIER_T = { A: 2.5, B: 3.0 };
const DSR_MIN = 0.95, COST2_T = 2.0, MIN_HALF_DAYS = 250;
const EULER = 0.5772156649015329;

// OLS of x on m with an intercept; the intercept's standard error is heteroskedasticity-robust (White, HC1).
// x = the rule's daily return over T-bills; m = the benchmark's. Returns alpha per day and per year (x252).
function alphaStats(x, m) {
  const n = Math.min(x.length, m.length);
  if (n < 30) return { n, alpha: null, alphaAnn: null, beta: null, se: null, t: null };
  let sx = 0, sm = 0;
  for (let i = 0; i < n; i++) { sx += x[i]; sm += m[i]; }
  const mx = sx / n, mm = sm / n;
  let smm = 0, smx = 0;
  for (let i = 0; i < n; i++) { smm += (m[i] - mm) ** 2; smx += (m[i] - mm) * (x[i] - mx); }
  const beta = smm > 0 ? smx / smm : 0, alpha = mx - beta * mm;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const e = x[i] - alpha - beta * m[i], c = 1 / n - (smm > 0 ? mm * (m[i] - mm) / smm : 0);
    v += c * c * e * e;
  }
  const se = Math.sqrt(v * n / (n - 2));
  return { n, alpha, alphaAnn: alpha * 252, beta, se, t: se > 0 ? alpha / se : null };
}

// Deflated Sharpe ratio: the chance the true Sharpe is above what the BEST of `trials` unrelated noise strategies would
// show over the same number of days. The spread of Sharpe estimates across trials is taken at its no-skill value, 1/(n-1)
// per day (the trials here are different rules on different data, so there is no shared sample to measure it from).
function deflatedSharpe(x, trials = 1) {
  const v = x.filter(z => z != null && isFinite(z)), n = v.length;
  if (n < 30) return { n, sharpe: null, noiseBest: null, dsr: null, trials };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const z of v) { const d = z - mean; m2 += d * d; m3 += d * d * d; m4 += d * d * d * d; }
  m2 /= n; m3 /= n; m4 /= n;
  if (!(m2 > 0)) return { n, sharpe: null, noiseBest: null, dsr: null, trials };
  const sd = Math.sqrt(m2), sr = mean / sd, skew = m3 / (sd ** 3), kurt = m4 / (m2 * m2);
  const N = Math.max(1, Math.round(trials));
  const sr0 = N > 1 ? Math.sqrt(1 / (n - 1)) * ((1 - EULER) * TO.invNorm(1 - 1 / N) + EULER * TO.invNorm(1 - 1 / (N * Math.E))) : 0;
  const den = Math.sqrt(Math.max(1e-12, 1 - skew * sr + (kurt - 1) / 4 * sr * sr));
  return { n, sharpe: sr * Math.sqrt(252), noiseBest: sr0 * Math.sqrt(252), dsr: TO.normCdf((sr - sr0) * Math.sqrt(n - 1) / den), skew, kurt, trials: N };
}

// rows: [{ date, x, m, x2?, xd? }] — x = net daily return over T-bills, m = benchmark's, x2 = at twice the cost,
// xd = with every trade one period late. x2 / xd may be absent (null on any row): that check is then "does not apply".
// opts: { tier: 'A'|'B'|'C', trials, complete } — complete === false forces INCOMPLETE (stale or missing data).
function stdScore(rows, opts = {}) {
  const tier = (TIER_T[opts.tier] || opts.tier === 'C') ? opts.tier : 'B';
  const rs = (rows || []).filter(r => r && isFinite(r.x) && isFinite(r.m));
  const pick = (a, k) => alphaStats(a.map(r => r[k]), a.map(r => r.m));
  const a = rs.filter(r => r.date < SPLIT), b = rs.filter(r => r.date >= SPLIT);
  const full = pick(rs, 'x'), h1 = pick(a, 'x'), h2 = pick(b, 'x');
  const has = (k) => rs.length > 0 && rs.every(r => r[k] != null && isFinite(r[k]));
  const cost2 = has('x2') ? pick(rs, 'x2') : null, late = has('xd') ? pick(rs, 'xd') : null;
  const dsr = deflatedSharpe(rs.map(r => r.x), opts.trials || 1);
  const checks = {
    tier: tier === 'C' ? (dsr.dsr != null && dsr.dsr >= DSR_MIN) : (full.t != null && full.t >= TIER_T[tier]),
    halves: h1.alpha > 0 && h2.alpha > 0,
    cost2: cost2 ? (cost2.t != null && cost2.t >= COST2_T) : null,
    late: late ? late.alpha > 0 : null,
  };
  const ok = checks.tier && checks.halves && checks.cost2 !== false && checks.late !== false;
  const complete = opts.complete !== false && a.length >= MIN_HALF_DAYS && b.length >= MIN_HALF_DAYS;
  return { tier, need: tier === 'C' ? `deflated Sharpe >= ${DSR_MIN}` : `alpha t >= ${TIER_T[tier].toFixed(1)}`, n: rs.length,
           from: rs.length ? rs[0].date : null, to: rs.length ? rs[rs.length - 1].date : null,
           full, h1, h2, cost2, late, dsr, checks, pass: !!(complete && ok), grade: complete ? (ok ? 'PASS' : 'fail') : 'INCOMPLETE' };
}

// Report lines for one score (shared by every report that prints the v1.6 standard).
function stdLines(s, o = {}) {
  const f = (x, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d));
  const pc = (x) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(1) + '%');
  const al = (z) => (z && z.alpha != null ? `${pc(z.alphaAnn)} a year (t ${f(z.t)})` : 'n/a');
  const yn = (c) => (c == null ? 'does not apply' : c ? 'met' : 'NOT met');
  const L = [];
  L.push(`   v1.6 standard, tier ${s.tier} (${s.need}): ${s.grade}${o.note ? '   — ' + o.note : ''}`);
  L.push(`   alpha vs SPY buy-and-hold ${al(s.full)}, beta ${f(s.full.beta)} [${yn(s.checks.tier)}] · halves: ${o.h1 || '2016-20'} ${al(s.h1)} | 2021-on ${al(s.h2)} [${yn(s.checks.halves)}]`);
  L.push(`   at twice the cost: ${s.cost2 ? `alpha ${al(s.cost2)}, needs t >= ${COST2_T.toFixed(1)}` : (o.noCost || 'no trading cost to double')} [${yn(s.checks.cost2)}] · one ${o.period || 'session'} late: ${s.late ? `alpha ${al(s.late)}, needs > 0` : (o.noLate || 'no trade to delay')} [${yn(s.checks.late)}]`);
  L.push(`   Sharpe over T-bills ${f(s.dsr.sharpe)} · the best of ${s.dsr.trials} noise trials would show about ${f(s.dsr.noiseBest)} · deflated Sharpe ${s.dsr.dsr == null ? '—' : s.dsr.dsr.toFixed(2)}${s.tier === 'C' ? '' : ' (for information; graded on alpha)'}`);
  return L;
}

module.exports = { alphaStats, deflatedSharpe, stdScore, stdLines, TIER_T, DSR_MIN, COST2_T, SPLIT };
