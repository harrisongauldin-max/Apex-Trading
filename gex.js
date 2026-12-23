// gex.js — DEALER-GAMMA / GEX regime, computed from the option chain APEX fetches.
//
// v1 (8/24): nearest single future expiry, net sign only.
// v2 (9/30, Harrison): full-book version. The published GEX research uses dealers' whole options book, not
// one day of it; the v1 single-expiry read did not reproduce the literature on APEX's tape (neg "regime"
// days moved no more than pos days). v2:
//   1. AGGREGATES every expiry in the fetched chain (fetchGexChain v2 = first N future expiries,
//      strikes +/-5% of spot). Longer expiries carry less gamma per contract, so gamma*OI weights them
//      naturally — no hand-tuned expiry weights.
//   2. WALLS from total |gamma|*OI per STRIKE across expiries (not one day's).
//   3. GAMMA-FLIP level: reprices each contract's gamma (Black-Scholes, its own IV and time-to-expiry)
//      across a spot grid and finds where net GEX crosses zero — the level the literature treats as the
//      real regime boundary. Cached per chain fetch (WeakMap on the row array), recomputed only if spot
//      drifts >2% from the grid centre.
//   4. Also reports the NEAR-expiry-only regime (the v1 number) as regimeNear/netGexNearM so the two can
//      be compared in logs before trusting v2.
//
// Output shape is a superset of v1: regime, netGEX, netGexM, callWall, putWall, distCallWallPct,
// distPutWallPct, nStrikes are unchanged in meaning (now full-book), so mr-fade, the itrend gate and
// telemetry keep working.
//
// Assumptions (unchanged from v1, stated plainly):
//   - Sign convention: dealers long calls / short puts (the standard naive GEX assumption). Real dealer
//     positioning can differ; this is the same approximation the public GEX work uses.
//   - 0DTE is excluded upstream (Alpaca returns no greeks/OI for same-day expiry). 0DTE carries a lot of
//     gamma in SPY, so the full-book read still under-counts the very nearest positioning.

const CONTRACT = 100;
const _flipCache = new WeakMap();

function _normPdf(x) { return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI); }

// 11/04 (Harrison): same-day expiries (0DTE). Alpaca gives no greeks for them, so APEX prices their gamma itself:
// implied vol from the option's mid quote (Black-Scholes, r ~ 0), then gamma at that IV. Helpers below.
function _normCdf(x) {   // Abramowitz-Stegun 26.2.17, |err| < 7.5e-8
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-0.5 * x * x);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}
function bsPrice(S, K, T, iv, type) {
  if (!(S > 0) || !(K > 0) || !(T > 0) || !(iv > 0)) return null;
  const v = iv * Math.sqrt(T), d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v, d2 = d1 - v;
  return type === "put" ? K * _normCdf(-d2) - S * _normCdf(-d1) : S * _normCdf(d1) - K * _normCdf(d2);
}
// implied vol by bisection on [1%, 500%]; null if the price is outside what any vol can produce
function impliedVol(price, S, K, T, type) {
  if (!(price > 0) || !(S > 0) || !(K > 0) || !(T > 0)) return null;
  let lo = 0.01, hi = 5;
  const pLo = bsPrice(S, K, T, lo, type), pHi = bsPrice(S, K, T, hi, type);
  if (pLo == null || pHi == null || price < pLo - 1e-9 || price > pHi + 1e-9) return null;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (bsPrice(S, K, T, m, type) > price) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

// Black-Scholes gamma (r ~ 0 over these horizons). Returns 0 on bad inputs.
function _bsGamma(S, K, T, iv) {
  if (!(S > 0) || !(K > 0) || !(T > 0) || !(iv > 0)) return 0;
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v;
  return _normPdf(d1) / (S * v);
}

function _sumGO(rows) {
  let g = 0;
  for (const r of rows) g += (+r.gamma || 0) * (+r.oi || 0);
  return g;
}

// |gamma|*OI aggregated per strike across expiries; returns the heaviest strike (of the strikes that pass `keep`, when given).
function _wall(rows, keep) {
  const byStrike = new Map();
  for (const r of rows || []) {
    const s = +r.strike || 0;
    if (!(s > 0) || (keep && !keep(s))) continue;
    byStrike.set(s, (byStrike.get(s) || 0) + Math.abs(+r.gamma || 0) * Math.abs(+r.oi || 0));
  }
  let best = null, bestW = -Infinity;
  for (const [s, w] of byStrike) if (w > bestW) { bestW = w; best = s; }
  return best;
}

// Net GEX (per 1% move) if the underlying were at S, repricing gamma from IV/T.
function _netAt(S, callRows, putRows) {
  let c = 0, p = 0;
  for (const r of callRows) if (r.iv > 0 && r.T > 0) c += _bsGamma(S, r.strike, r.T, r.iv) * (+r.oi || 0);
  for (const r of putRows)  if (r.iv > 0 && r.T > 0) p += _bsGamma(S, r.strike, r.T, r.iv) * (+r.oi || 0);
  return (c - p) * CONTRACT * S * S * 0.01;
}

// Zero-crossing of net GEX over a +/-5% grid, nearest to spot. null if net GEX never changes sign.
function _computeFlip(callRows, putRows, spot) {
  const hasIV = callRows.some(r => r.iv > 0 && r.T > 0) && putRows.some(r => r.iv > 0 && r.T > 0);
  if (!hasIV) return { flipLevel: null, flipNote: "no-iv" };
  const pts = [];
  for (let i = -50; i <= 50; i++) {
    const S = spot * (1 + i * 0.001);
    pts.push([S, _netAt(S, callRows, putRows)]);
  }
  let best = null, bestDist = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [s0, n0] = pts[i - 1], [s1, n1] = pts[i];
    if (n0 === 0 || (n0 < 0) !== (n1 < 0)) {
      const x = n0 === 0 ? s0 : s0 + (s1 - s0) * (0 - n0) / (n1 - n0);   // linear interpolation
      const d = Math.abs(x - spot);
      if (d < bestDist) { bestDist = d; best = x; }
    }
  }
  if (best === null) return { flipLevel: null, flipNote: pts[50][1] >= 0 ? "all-pos" : "all-neg" };
  return { flipLevel: parseFloat(best.toFixed(2)), flipNote: "ok" };
}

function _flipCached(callRows, putRows, spot) {
  const c = _flipCache.get(callRows);
  if (c && c.putRows === putRows && Math.abs(spot - c.centre) / c.centre < 0.02) return c.result;
  const result = _computeFlip(callRows, putRows, spot);
  _flipCache.set(callRows, { putRows, centre: spot, result });
  return result;
}

// callRows / putRows: [{ strike, gamma, oi, iv?, T?, exp? }]; spot: underlying price.
function computeGEX(callRows, putRows, spot) {
  callRows = callRows || []; putRows = putRows || [];
  if (!(spot > 0) || (!callRows.length && !putRows.length)) return null;

  const scale = CONTRACT * spot * spot * 0.01;              // GEX per 1% move
  const netGEX = (_sumGO(callRows) - _sumGO(putRows)) * scale;

  // near-expiry-only read (= the v1 number) for comparison
  // "near" keeps its v1 meaning: the nearest FUTURE expiry (0DTE rows are flagged z0 and counted separately)
  const exps = [...new Set([...callRows, ...putRows].filter(r => !r.z0).map(r => r.exp).filter(Boolean))].sort();
  let netGexNear = netGEX;
  if (exps.length > 1 || callRows.some(r => r.z0) || putRows.some(r => r.z0)) {
    const near = exps[0];
    netGexNear = (_sumGO(callRows.filter(r => r.exp === near && !r.z0)) - _sumGO(putRows.filter(r => r.exp === near && !r.z0))) * scale;
  }
  // 11/04: the 0DTE share, and what the regime would be WITHOUT it (logged side by side)
  const net0dte = (_sumGO(callRows.filter(r => r.z0)) - _sumGO(putRows.filter(r => r.z0))) * scale;
  const netEx0 = netGEX - net0dte;

  // walls stay on FUTURE expiries only: 0DTE gamma near expiry is enormous and would swamp them, and the wall-based
  // mean-reversion fades (9 of 10 so far) were built and tested on walls without 0DTE. The regime and flip include it.
  const _cF = callRows.filter(r => !r.z0), _pF = putRows.filter(r => !r.z0);
  const callWall = _wall(_cF), putWall = _wall(_pF);
  // 12/23: WHERE THE WALLS ARE. The call wall is the heaviest call strike and the put wall the heaviest put strike, wherever the
  // price is (the SpotGamma definition: the strike with the largest call / put gamma). Gamma is largest at the money, so after a
  // fast move both can sit on the "wrong" side: 12/22 SPY 724.7-729 all day with the call wall at 725 and the put wall at 730;
  // on every session from 12/14 to 12/22 one of SPY's or QQQ's walls was through the price for part of the day, and on four of
  // the six for nearly all of SPY's. That is not an error here, and the fades
  // handle it on purpose (10/14: no fade at a wall the price is already through). What was missing is saying so, and any
  // measurement of the other convention (the heaviest call strike AT OR ABOVE the price, the heaviest put strike AT OR BELOW it).
  // Both are reported from here on; callWallUp / putWallDn are MEASUREMENT ONLY and no rule reads them.
  const callWallUp = _wall(_cF, s => s >= spot), putWallDn = _wall(_pF, s => s <= spot);
  const _pct = (lvl) => (lvl > 0 ? parseFloat((((lvl - spot) / spot) * 100).toFixed(3)) : null);
  const flip = _flipCached(callRows, putRows, spot);

  return {
    netGEX: Math.round(netGEX),
    netGexM: Math.round(netGEX / 1e6),                      // millions, for the tape
    regime: netGEX >= 0 ? "pos" : "neg",                    // FULL-BOOK regime (v2)
    netGexNearM: Math.round(netGexNear / 1e6),
    regimeNear: netGexNear >= 0 ? "pos" : "neg",            // nearest-expiry regime (what v1 reported)
    nExpiries: (exps.length || 1) + (net0dte !== 0 || callRows.some(r => r.z0) ? 1 : 0),
    net0dteM: Math.round(net0dte / 1e6),
    regimeEx0: netEx0 >= 0 ? "pos" : "neg",
    n0dte: callRows.filter(r => r.z0).length + putRows.filter(r => r.z0).length,
    callWall, putWall,
    distCallWallPct: (callWall > 0) ? parseFloat((((callWall - spot) / spot) * 100).toFixed(3)) : null,
    distPutWallPct:  (putWall  > 0) ? parseFloat((((putWall  - spot) / spot) * 100).toFixed(3)) : null,
    callWallUp, putWallDn, distCallWallUpPct: _pct(callWallUp), distPutWallDnPct: _pct(putWallDn),   // 12/23: measurement only
    flipLevel: flip.flipLevel,
    distFlipPct: (flip.flipLevel > 0) ? parseFloat((((flip.flipLevel - spot) / spot) * 100).toFixed(3)) : null,
    flipNote: flip.flipNote,                                 // ok | all-pos | all-neg | no-iv
    nStrikes: callRows.length + putRows.length,
  };
}

// 10/6 (Harrison): regime HYSTERESIS. Keeps the previous label unless the new reading is decisive
// (|netGexM| >= thresholdM). Resets each ET day. Records the unadjusted label as g.regimeRaw. Mutates and returns g.
function applyRegimeHysteresis(state, ticker, g, thresholdM) {
  if (!g || !state) return g;
  g.regimeRaw = g.regime;
  if (!(thresholdM > 0)) return g;
  if (!state._gexRegHyst) state._gexRegHyst = {};
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const prev = state._gexRegHyst[ticker];
  if (prev && prev.day === day && g.regime !== prev.regime && Math.abs(g.netGexM) < thresholdM) {
    g.regime = prev.regime;            // weak opposite reading — hold the label
    g.regimeHeld = true;
  }
  state._gexRegHyst[ticker] = { regime: g.regime, day };
  return g;
}

// 10/15 (Harrison): WALL HYSTERESIS. When two strikes carry nearly the same gamma x OI, the "wall" jumped between them
// with each chain refresh (10/14: SPY call wall changed 12 times — 770/775/780/785 — QQQ 8), and MR-fade uses the wall
// as an entry condition. A new strike becomes the wall only after it has been the raw winner continuously for holdMin
// minutes; otherwise the previous wall is kept. Resets each ET day. Distances are recomputed against the held wall.
// Records the unadjusted strikes as g.callWallRaw / g.putWallRaw. Mutates and returns g.
function applyWallHysteresis(state, ticker, g, spot, holdMin) {
  if (!g || !state || !(spot > 0)) return g;
  g.callWallRaw = g.callWall; g.putWallRaw = g.putWall;
  if (!(holdMin > 0)) return g;
  if (!state._gexWallHyst) state._gexWallHyst = {};
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }), now = Date.now();
  let h = state._gexWallHyst[ticker];
  if (!h || h.day !== day) h = state._gexWallHyst[ticker] = { day, call: null, put: null };
  for (const side of ["call", "put"]) {
    const raw = g[side + "Wall"];
    if (!(raw > 0)) continue;
    let w = h[side];
    if (!w) { h[side] = { held: raw, cand: null, since: 0 }; continue; }
    if (raw === w.held) { w.cand = null; w.since = 0; }
    else if (raw !== w.cand) { w.cand = raw; w.since = now; }
    else if (now - w.since >= holdMin * 60000) { w.held = raw; w.cand = null; w.since = 0; }
    if (w.held !== raw) { g[side + "Wall"] = w.held; g[side + "WallHeld"] = true; }
  }
  if (g.callWall > 0) g.distCallWallPct = parseFloat((((g.callWall - spot) / spot) * 100).toFixed(3));
  if (g.putWall > 0)  g.distPutWallPct  = parseFloat((((g.putWall  - spot) / spot) * 100).toFixed(3));
  return g;
}

// 12/23: where the walls in use stand against the price, in words, for the log and the agent. -> { call, put, crossed }
// call / put: "above" | "below" | "at" | null (no wall). crossed: the call wall is under the put wall.
function wallSides(g, spot) {
  if (!g || !(spot > 0)) return { call: null, put: null, crossed: false };
  const side = (w) => (!(w > 0) ? null : w > spot ? "above" : w < spot ? "below" : "at");
  return { call: side(g.callWall), put: side(g.putWall), crossed: g.callWall > 0 && g.putWall > 0 && g.callWall < g.putWall };
}

module.exports = { computeGEX, applyRegimeHysteresis, applyWallHysteresis, wallSides, bsGamma: _bsGamma, bsPrice, impliedVol };
