// mrStrategy.js — a CLEAN, self-contained mean-reversion entry, faithful to the literature.
//
// WHY THIS EXISTS: APEX's entry engine is a momentum/breakout web (OR-break structure, momentum
// confirmation, falling-knife veto) with a VIX>=25-gated MR channel bolted on and mostly dormant.
// Surgically mutating that web into a mean-reversion system produces a THIRD hybrid — the exact
// "committed to neither" disease. Instead this module implements the literature's MR entry as one
// coherent decision, so it can run as its own strategy and be measured on its own terms.
//
// THE LITERATURE'S MEAN-REVERSION SETUP (each gate traced to its source; see project context log §4):
//   1. REGIME (dealer gamma) — MR works only in POSITIVE gamma: dealers sell rallies / buy dips, so
//      price pins and ranges. In negative gamma they amplify and price trends; fading is a falling
//      knife. So: fade ONLY in positive-gamma. [SpotGamma/MenthorQ; the regime input APEX lacked.]
//   2. LOCATION (levels) — enter AT a level, not "oversold in the middle of nowhere": the put wall
//      (downside magnet/support) for a fade-up, the call wall for a fade-down, or the VWAP band.
//      [Harris, microstructure; the gamma walls from gex.js.]
//   3. EXTREME + STRETCH (confluence) — oversold/overbought AND stretched from VWAP. A CONJUNCTION,
//      not a score sum (summing a good signal with noise produces noise — why APEX's score is
//      anti-predictive). [Chan; Aronson.]
//   4. INVALIDATION LEVEL — a MEASUREMENT, not the exit (12/10, rule alignment). The level (INVALIDATION_PCT past entry) is
//      stamped on the position and scored ("SHADOW INVALIDATION", thesis target-vs-invalidation in the EOD report). The exit
//      that trades is in exitEngine: -18% premium stop, +30% take-profit, the lock ladder and the max hold. Replayed 11/17 on
//      the 7 fades that reached the level: exiting there made -$404 against -$298 actual, so it was not adopted. [Chan.]
//
// This module DECIDES; it does not place orders. It returns a fade decision only when the full
// confluence aligns — otherwise it stands down (standing down is the correct action most of the time).

// --- tunables (conservative defaults; every one is a hypothesis to be tested on paper) ---
const MR = {
  REQUIRE_POSITIVE_GAMMA: true,   // core regime gate. If GEX is unavailable, fall back to ADX proxy below.
  ADX_RANGE_MAX:          15,     // proxy regime when GEX missing: low ADX = range. Gamma is the real signal.
  RSI_OVERSOLD:           30,     // fade-up trigger (buy call)
  RSI_OVERBOUGHT:         65,     // 9/14 (Harrison): loosened 70->65. Put-fade (overbought->buy put) in POS gamma is the validated edge; at 65-70 it still reached +0.4% fav ~49% (vs 57% strict) — more fires, thinner edge. Call side (OVERSOLD) left STRICT — fade-up is weak on this tape.
  VWAP_STRETCH_PCT:       0.19,   // must be stretched at least this far from VWAP (mean)
  WALL_PROXIMITY_PCT:     0.30,   // 9/22 (Harrison): tightened 0.35→0.30. DATA: fades ≤0.30% from the wall reverted 43% vs 22% mid-range (n=87 vs 74). The wall IS the fade signal (dealers defend it) — proven on tape, not just literature.
  WALL_REQUIRE_INTACT:    true,   // 10/14 (Harrison): the wall must still be on the near side — a put wall BELOW price for a call fade, a call wall ABOVE price for a put fade. Was Math.abs(), so price already 0.3% THROUGH the wall counted as "at the wall". Telemetry 10/1-10/14 (Gate-2 setups): intact n=18, +0.12% at 30m, 83% right way; broken n=23, -0.12%, 17%. Same sign in both halves of the sample. Support only holds from the side it supports.
  REQUIRE_WALL:           false,  // 9/22: when true, ONLY fade at a wall (drop the vwap-band fallback = the weak 22% mid-range group). Default false = still take band-fades but TAGGED (locationSource) so we can measure wall vs band separately, THEN flip true if band-fades confirm weak. Governing principle: measure before restricting.
  // 10/15 (Harrison): OFF. The flow harness ran exactly this rule (fade >= 0.40% from VWAP, out at VWAP or 60 min) on
  // 10 years of SPY/QQQ: Sharpe −0.91 / −1.06, negative in nearly every VIX tercile. No gamma conditioning there, but no
  // APEX evidence that positive gamma rescues it either — it fails §0's data leg. Wall-located fades (BOTH) are unchanged.
  ALLOW_VWAP_BAND:        false,  // was true: if no wall nearby, a deep VWAP-band stretch also counts as a location
  VWAP_BAND_PCT:          0.40,   // the VWAP-band distance that qualifies as a location on its own
  INVALIDATION_PCT:       0.25,   // thesis dead if price extends this % beyond entry against the fade
  // ── 9/29 (Harrison): NEGATIVE-GAMMA FADE. Data: neg-gamma fades revert MORE than pos-gamma (39% vs 18%),
  // and the precise setup "at a wall + CVD-exhaustion" reverts 64% (n=56) vs 35% neither. Literature
  // (SpotGamma: fade the overshoot AT the wall; Sinclair: only after flow EXHAUSTS) + expert panel + data
  // all converge. So: ALSO fade in neg gamma, but ONLY when at-wall AND CVD shows exhaustion (flow stalling/
  // turning against the push). Pos-gamma path unchanged. Measure-first via a flag, then confirm live.
  // 12/10 (Harrison, rule alignment): OFF. The 10/28 note below set its own stop: "review after ~20 fades; switch back to
  // false if it loses". At 43 negative-gamma fades it was -$329. It also bet on reversal in the regime where the straddle and
  // the literature (Baltussen et al. 2021) expect moves to carry. Positive-gamma fades are unchanged.
  NEG_GAMMA_FADE:         false,  // was true 10/28-12/10. 10/28 (Harrison): ON AGAIN AS A PAPER EXPERIMENT — "just let it run, it's paper". SPY/QQQ read negative
                                  // gamma on every scan since 10/19, so the fade sleeve has been off for 8 straight sessions. Strict path
                                  // only (at an intact wall AND CVD exhaustion). Tagged gamma:neg-neg-fade in the reason/outcome so it is
                                  // scored separately. Review after ~20 fades; switch back to false if it loses. Prior note:
                                  // 10/15 (Harrison): OFF. Contradicts the literature this module is built on (gate 1 above; Baltussen,
                                  // Da, Lammers & Martens 2021: intraday momentum is concentrated on negative-gamma days). Backed only by
                                  // APEX data (n=56, 9/29); live it went 0/2 on 10/14. Set true only with new evidence.
  NEG_REQUIRE_WALL:       true,   // neg-gamma fade REQUIRES at-wall (the 47% vs 35% split); no vwap-band fallback in neg
  NEG_REQUIRE_CVD_EXHAUST:true,   // neg-gamma fade REQUIRES CVD exhaustion at the level (the 51% vs 36% split; stacked = 64%)
};

// signals: { rsi, vwapPct, adx }         (vwapPct = (px - vwap)/vwap * 100)
// gex:     { regime:'pos'|'neg', callWall, putWall, distCallWallPct, distPutWallPct } | null
// px:      current underlying price
// returns: { fire, side, reason, entryPx, invalidationPx, location, regimeSource } | { fire:false, reason }
function evaluateMRFade(signals = {}, gex, px, cfg = MR) {
  const rsi  = signals.rsi;
  const vwap = signals.vwapPct;
  const adx  = signals.adx;
  if (rsi == null || vwap == null || !(px > 0)) return { fire: false, reason: "missing signals" };

  // --- Gate 1: REGIME (positive gamma; ADX-low proxy only if GEX absent) ---
  let regimeOK, regimeSource;
  let _negFade = false;
  if (gex && gex.regime) {
    if (gex.regime === "pos") { regimeOK = true; }
    else if (gex.regime === "neg" && cfg.NEG_GAMMA_FADE) { regimeOK = true; _negFade = true; }   // 9/29: neg-gamma fade path (strict conditions enforced at Gate 3)
    else { regimeOK = !cfg.REQUIRE_POSITIVE_GAMMA; }
    regimeSource = `gamma:${gex.regime}${_negFade ? "-neg-fade" : ""}`;
  } else {
    regimeOK = (adx != null && adx <= cfg.ADX_RANGE_MAX);   // proxy — the real gate is gamma
    regimeSource = `adx-proxy:${adx != null ? adx.toFixed(0) : "?"}`;
  }
  if (!regimeOK) return { fire: false, reason: `regime not fade-friendly (${regimeSource})`, regimeSource };

  // --- Gate 2: which side, from the extreme (fade the extreme) ---
  let side = null;
  if (rsi <= cfg.RSI_OVERSOLD  && vwap <= -cfg.VWAP_STRETCH_PCT) side = "call";   // oversold + below VWAP -> fade UP
  if (rsi >= cfg.RSI_OVERBOUGHT && vwap >=  cfg.VWAP_STRETCH_PCT) side = "put";    // overbought + above VWAP -> fade DOWN
  if (!side) return { fire: false, reason: `no extreme+stretch (rsi ${rsi}, vwap ${vwap.toFixed(2)}%)`, regimeSource };

  // 9/29: CVD EXHAUSTION — the flow driving the overshoot is stalling/turning. fade-down (price pushed UP,
  // side=put): exhaustion = up-flow no longer building (cvdSlope <= 0). fade-up (price pushed DOWN, side=call):
  // exhaustion = down-flow no longer building (cvdSlope >= 0). Only consumed by the neg-gamma gate below.
  const _cs = signals.cvdSlope;
  signals.cvdExhaust = (_cs == null) ? null
    : (side === "put" ? (_cs <= 0) : (_cs >= 0));

  // --- Gate 3: LOCATION — at a gamma wall, or (optionally) a deep VWAP-band stretch ---
  let location = null;
  if (gex) {
    const wallDist = side === "call" ? gex.distPutWallPct : gex.distCallWallPct;   // fade-up buys support at the PUT wall
    const wall     = side === "call" ? gex.putWall        : gex.callWall;
    if (wall != null && wallDist != null && Math.abs(wallDist) <= cfg.WALL_PROXIMITY_PCT) {
      // distPutWallPct = (putWall - px)/px: <= 0 means the put wall is still below price (intact) for a call fade;
      // distCallWallPct = (callWall - px)/px: >= 0 means the call wall is still above price for a put fade.
      const _intact = side === "call" ? wallDist <= 0 : wallDist >= 0;
      if (_intact || !cfg.WALL_REQUIRE_INTACT) {
        location = `${side === "call" ? "put" : "call"}-wall@${wall} (${wallDist.toFixed(2)}%)`;
      } else {
        // 10/14: price is already through the wall — the support/resistance failed. No wall fade, and no band fallback either.
        return { fire: false, reason: `wall already broken — price ${Math.abs(wallDist).toFixed(2)}% through the ${side === "call" ? "put" : "call"} wall @${wall}`, regimeSource, side };
      }
    }
  }
  let locationSource = location ? "wall" : null;
  // 9/29: NEG-GAMMA FADE strict gate — must be AT A WALL and CVD-EXHAUSTING (the 64% n=56 setup).
  if (_negFade) {
    if (!location && cfg.NEG_REQUIRE_WALL) {
      return { fire: false, reason: `neg-gamma fade but NOT at a wall (needs at-wall; data 47% vs 35%)`, regimeSource, side };
    }
    if (cfg.NEG_REQUIRE_CVD_EXHAUST && signals.cvdExhaust !== true) {
      const _why = signals.cvdExhaust == null ? "no CVD data" : "CVD still pushing (not exhausted)";
      return { fire: false, reason: `neg-gamma fade at wall but ${_why} — need exhaustion (data 51% vs 36%, stacked 64%)`, regimeSource, side };
    }
  }
  if (!location && cfg.REQUIRE_WALL) {
    return { fire: false, reason: `extreme + stretched but NOT at a wall — mid-range fade (data: 22% revert vs 43% at-wall); REQUIRE_WALL on, standing down`, regimeSource, side };
  }
  if (!location && cfg.ALLOW_VWAP_BAND && Math.abs(vwap) >= cfg.VWAP_BAND_PCT) {
    location = `vwap-band ${vwap.toFixed(2)}%`; locationSource = "vwap-band";   // 9/22: tagged — vwap-band fades are the WEAKER mid-range group (22% revert); measure them separately before trusting
  }
  if (!location) return { fire: false, reason: `extreme but not AT a level (no wall/band) — "oversold in the middle of nowhere"`, regimeSource, side };

  // --- all gates aligned: fire the fade, with an invalidation level that is recorded and scored (not an exit; see note 4) ---
  const invalidationPx = side === "call"
    ? px * (1 - cfg.INVALIDATION_PCT / 100)    // long call (fade up): dead if price makes a decisive new low
    : px * (1 + cfg.INVALIDATION_PCT / 100);   // long put  (fade down): dead if price makes a decisive new high
  return {
    fire: true, side, regimeSource, location, locationSource,   // 9/22: which path qualified (wall = strong 43%, vwap-band = weak 22%) — for measuring before REQUIRE_WALL
    entryPx: px, invalidationPx,
    reason: `MR fade ${side} — ${regimeSource}, ${location}, rsi ${rsi}, vwap ${vwap.toFixed(2)}% [confluence]`,
  };
}

// 12/23: MEASUREMENT ONLY. The fade's walls are the heaviest call and put strikes wherever the price is (gex.js), and a wall the
// price is already through is not faded (10/14). The other convention takes the heaviest put strike at or below the price and
// the heaviest call strike at or above it, so there is always a wall on the near side. Whether a fade at THAT wall works is not
// known: no APEX data, and the published definitions differ. This answers, for a setup the rule declined: would the same rule
// have fired with the near-side walls in place of its own? -> { side, wall, distPct, ruleWall, declined } | null. Never trades.
function sideWallShadow(signals, gex, px, cfg = MR) {
  if (!gex || !(px > 0)) return null;
  const up = gex.callWallUp, dn = gex.putWallDn;
  if (!(up > 0) && !(dn > 0)) return null;
  if ((up || null) === (gex.callWall || null) && (dn || null) === (gex.putWall || null)) return null;   // the same walls: nothing to measure
  const sig = () => ({ rsi: signals.rsi, vwapPct: signals.vwapPct, adx: signals.adx, cvdSlope: signals.cvdSlope });
  const real = evaluateMRFade(sig(), gex, px, cfg);
  if (real.fire) return null;
  const alt = evaluateMRFade(sig(), Object.assign({}, gex, { callWall: up > 0 ? up : null, putWall: dn > 0 ? dn : null,
    distCallWallPct: up > 0 ? (up - px) / px * 100 : null, distPutWallPct: dn > 0 ? (dn - px) / px * 100 : null }), px, cfg);
  if (!alt.fire || alt.locationSource !== "wall") return null;
  const wall = alt.side === "call" ? dn : up, ruleWall = alt.side === "call" ? gex.putWall : gex.callWall;
  if (wall === ruleWall) return null;                                                                      // it was declined for something other than the wall
  return { side: alt.side, wall, distPct: +(((wall - px) / px) * 100).toFixed(3), ruleWall: ruleWall > 0 ? ruleWall : null,
           declined: /already broken/.test(real.reason || "") ? "wall-broken" : /NOT at a wall|not AT a level/.test(real.reason || "") ? "no-wall-near" : "other", neg: /neg-fade/.test(alt.regimeSource || "") };
}

// 12/27: minutes left of the 30-minute put block that follows a macro-reversal close, or null when none is running. The
// score path has always honoured it; the fade path never looked. 12/18, 9:46-9:55: the reversal rule closed a fade put, the
// log said "puts blocked 30min", and the fade bought another put within seconds (eight closes in nine minutes; the false
// reversal itself was fixed on 12/22). Puts only: a rally that closes every put says nothing against a call fade.
const POST_REVERSAL_MIN = 30;
function reversalHold(side, reversalAt, nowMs = Date.now(), min = POST_REVERSAL_MIN) {
  if (side !== "put" || !(reversalAt > 0)) return null;
  const left = min - (nowMs - reversalAt) / 60000;
  return left > 0 && left <= min ? +left.toFixed(1) : null;
}

module.exports = { evaluateMRFade, sideWallShadow, reversalHold, POST_REVERSAL_MIN, MR };
