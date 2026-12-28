// ============================================================
// ARGO SCORE TELEMETRY  (V3.2 — 6/23)
// Compact, decision-relevant trace of the scan. One CSV row per ticker on
// MATERIAL CHANGE (score moves >= SCORE_DELTA, isMR flip, blocker change, or
// intraday-RSI tier crossing) plus a forced heartbeat row every HEARTBEAT_MS so
// flat stretches still show continuity. Projects fields the scanner already
// computed — NO new computation, NO extra data fetch. Buffered in
// state._telemetryBuffer and flushed to argo:telemetry:<date> by
// saveTelemetryToRedis (state.js), which rides the daily-log save cadence.
//
// Goal: turn a ~6,000-line raw day into a few hundred signal rows that show the
// score trend AND what drove it, light enough to digest whole.
// ============================================================

const HEARTBEAT_MS = 2 * 60 * 1000;   // 7/30: 5min -> 2min. Rows are event-driven (material
                                      // score/gate/tier change); this is only the FLOOR for a
                                      // quiet tape. 7/30 averaged ~1.4 min/row already, so the
                                      // extra volume is modest and MAX_ROWS 6000 is untouched.
const SCORE_DELTA  = 3;               // |score| move that counts as material
const MAX_ROWS     = 6000;            // safety cap on a runaway day
const BLOCKER_MAX  = 60;              // truncate the headline blocker text

const TELEMETRY_HEADER = "time,tkr,px,iRSI,dRSI,call,put,isMR,curl,vwap%,blocker,drivers,shadow,adx,gate,pgate,isC,isP,volPace,breadth,gexRegime,netGexM,callWall,putWall,distCW,distPW,cumVolDelta,cvdSlope,gexNear,netGexNearM,flipLvl,distFlip,sessOpen,prevClose,gapTrue,openType,o15Ret,ibHi,ibLo,ibRngPct,ibExt,rngVsIB,pdH,pdL,pdVW,pdPOC,dPOC,posVsPd,evt,vixEst,vixSrc,vixyRaw,vixPrev,vix9dPrev,vix3mPrev,term9d,term3m,intN,intAdvPct,intVwapPct,intUpMinPct,intCumTick,gexRaw,orHi,orLo,orTHi,orTLo,rROD,hedgeFlow,rebalDir,pinStrike,distPin,toME,fromMS,tom,cwRaw,pwRaw,cwUp,pwDn";

// intraday-RSI tier — a crossing is "material" so dips/spikes always log a row
function _rsiTier(r) {
  if (r == null) return "na";
  if (r <= 30) return "deep";   // deeply oversold
  if (r <= 42) return "os";     // oversold
  if (r <= 48) return "near";   // near oversold
  if (r < 65)  return "mid";    // neutral
  if (r < 72)  return "elev";   // elevated
  return "ob";                  // overbought
}

// top-3 score components by |magnitude| → "Regime+20;dip+12;IVP-8" (the "why")
function topDrivers(reasons) {
  if (!Array.isArray(reasons)) return "";
  const scored = [];
  for (const r of reasons) {
    const m = /\(([+-]\d+)\)/.exec(String(r));   // the (+N)/(-N) score tag
    if (!m) continue;
    const v = parseInt(m[1], 10);
    if (!v) continue;
    let label = String(r).split(/\s+/)[0].replace(/[^A-Za-z0-9]/g, "").slice(0, 10) || "x";
    scored.push({ v, label, mag: Math.abs(v) });
  }
  scored.sort((a, b) => b.mag - a.mag);
  return scored.slice(0, 3).map(d => `${d.label}${d.v > 0 ? "+" : ""}${d.v}`).join(";");
}

// Pull the four shadow turn-confirmation booleans from the [MR-SHADOW] reason line (logging-only
// gates added 6/30). Emits a compact "L1A0V0C0" tag (lift/age/vwap/combo) or "" if no flush row.
// Kept separate from topDrivers because the shadow line intentionally has no (+N) score tag.
function shadowTag(reasons) {
  if (!Array.isArray(reasons)) return "";
  const line = reasons.find(r => String(r).includes("[MR-SHADOW]"));
  if (!line) return "";
  const g = (re) => (re.exec(line) || [,"?"])[1];
  return `L${g(/lift [\d.]+pt=(\d)/)}A${g(/lowAge [\d.]+m=(\d)/)}V${g(/vwapReclaim=(\d)/)}C${g(/COMBO\(lift&age\)=(\d)/)}`;
}

function _etTime() {
  return new Date().toLocaleTimeString("en-US", { hour12: false, timeZone: "America/New_York" });
}

function _csv(s) {
  s = String(s == null ? "" : s);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// rec: { tkr, px, iRSI, dRSI, call, put, isMR, curl, vwapPct, blocker, callReasons, putReasons, direction }
// Returns true if a row was written. Never throws — instrumentation must not halt a scan.
function _vetoGate(vwapPct, iRSI, adx) {
  // Scan-level shadow of the call falling-knife veto (entryEngine _intradayDown).
  // Reflects the veto's INPUTS at scan time, not the final entry decision (which also
  // weighs bull_curl / reversal carve-outs). Constants mirror entryEngine exactly:
  //   CARVE_CALL_VWAP_BREAK 0.5% below own VWAP · CALL_MACD_CARVEOUT_RSI 35 · ADX_TREND_MIN 20.
  if (vwapPct == null) return "";
  if (vwapPct > -0.5) return "ok";                       // not a real break below own VWAP
  if (iRSI != null && iRSI <= 35) return "os-carve";     // oversold → carve-exempt (allowed)
  if (adx == null) return "below?";                      // below VWAP, ADX unknown
  return adx >= 20 ? "VETO" : "chop";                    // trending → veto fires; low-ADX chop → relaxed
}

function _putGate(state, rec) {
  // Scan-level shadow of the PUT breakdown trigger (scoring.js PUT_BREAKDOWN_MODE).
  // 7/28: this previously mirrored only the depth/ADX constants and knew NOTHING about the
  // episode-age gate or the EARLY tier added the same day — so it would print "deep" on scans
  // scoring actually rejects as stale, and "no" on scans where EARLY fires. An observability
  // column that disagrees with the logic it observes is worse than no column, because the
  // analysis built on it is silently wrong. Now mirrors all three tiers plus the gate.
  const vwapPct = rec.vwapPct, adx = rec.adx;
  if (vwapPct == null) return "";
  const depth = -vwapPct;                       // positive = below own VWAP
  const tkr   = rec.tkr;

  // episode freshness — same rule as scoring (BD_EPISODE_MAX_MIN = 30)
  const ep     = state._bdEpisode && state._bdEpisode[tkr];
  const epAge  = (ep && ep.active) ? (Date.now() - ep.startedAt) / 60000 : 0;
  const fresh  = !ep || !ep.active || epAge <= 30;

  // EARLY structural tier — opening-range break + a rate corroborator
  const or       = state._openRange && state._openRange[tkr];
  const orBreak  = !!(or && or.locked && rec.px > 0 && rec.px < or.low);
  const vwapTurn = ((state._vwapSlope && state._vwapSlope[tkr]) ?? 0) <= -0.0005;
  const bRoll    = (state._breadthMomentum ?? 0) <= -10;
  if (fresh && orBreak && (vwapTurn || bRoll)) return "early";

  if (adx == null) return depth >= 0.3 ? "below?" : "no";
  const deep = depth >= 0.5 && adx >= 30;
  const conf = depth >= 0.3 && adx >= 20;
  if (!fresh && (deep || conf)) return "stale";   // qualifies on depth/ADX but the episode aged out
  if (deep) return "deep";
  if (conf) return "confirmed";
  return "no";
}

function recordTelemetry(state, rec) {
  try {
    if (!state._telemetryBuffer) state._telemetryBuffer = [];
    if (!state._telemetryLast)   state._telemetryLast   = {};
    const now  = Date.now();
    const prev = state._telemetryLast[rec.tkr];
    const tier = _rsiTier(rec.iRSI);
    const gate  = _vetoGate(rec.vwapPct, rec.iRSI, rec.adx);
    const pgate = _putGate(state, rec);
    const _is   = (state._intradayScore || {})[rec.tkr] || {};   // intraday score, logging-only

    const _shadowNow = shadowTag(rec.direction === "put" ? rec.putReasons : rec.callReasons);
    const material =
      !prev ||
      Math.abs((rec.call || 0) - (prev.call || 0)) >= SCORE_DELTA ||
      Math.abs((rec.put  || 0) - (prev.put  || 0)) >= SCORE_DELTA ||
      (!!rec.isMR !== !!prev.isMR) ||
      ((rec.blocker || "") !== (prev.blocker || "")) ||
      (_shadowNow !== (prev.shadow || "")) ||
      (tier !== prev.tier) ||
      (gate !== (prev.gate || "")) ||
      (pgate !== (prev.pgate || "")) ||
      (Math.abs((_is.call ? _is.call.score : 0) - (prev.isC || 0)) >= 8) ||
      (now - (prev.ts || 0)) >= HEARTBEAT_MS;
    if (!material) return false;

    const drivers = topDrivers(rec.direction === "put" ? rec.putReasons : rec.callReasons);
    const shadow  = shadowTag(rec.direction === "put" ? rec.putReasons : rec.callReasons);
    const blocker = String(rec.blocker || "").replace(/\s+/g, " ").trim().slice(0, BLOCKER_MAX);

    const row = [
      _etTime(),
      rec.tkr,
      Number(rec.px || 0).toFixed(2),
      rec.iRSI == null ? "" : Number(rec.iRSI).toFixed(0),
      rec.dRSI == null ? "" : Number(rec.dRSI).toFixed(0),
      rec.call == null ? "" : rec.call,
      rec.put  == null ? "" : rec.put,
      rec.isMR ? "Y" : "N",
      rec.curl || "none",
      // 8/14: PRECISION 1dp -> 3dp. The source at scanner.js:2604 is a full-precision float, but
      // this rounded it to ONE decimal, collapsing 2,462 observations into ten distinct values.
      // The 8/14 VWAP thresholds were then calibrated off that quantized proxy — and landed
      // between the +0.10 and +0.20 buckets, which together hold 24% of all mass. A 0.05% shift
      // in the threshold moves the firing rate several-fold and the rounded data cannot tell you
      // which way. 3dp gives 0.001% resolution so the next calibration reads the real distribution.
      rec.vwapPct == null ? "" : (rec.vwapPct >= 0 ? "+" : "") + Number(rec.vwapPct).toFixed(3),
      blocker,
      drivers,
      shadow,
      rec.adx == null ? "" : Number(rec.adx).toFixed(0),
      gate,
      pgate,
      _is.call ? _is.call.score : "",
      _is.put  ? _is.put.score  : "",
      rec.volPace == null ? "" : Number(rec.volPace).toFixed(3),   // 8/24: the direction signal, now on the tape
      rec.breadth == null ? "" : Number(rec.breadth).toFixed(0),
      rec.gexRegime || "",                                          // 8/24: dealer-gamma regime — the literature's key missing input
      rec.netGexM  == null ? "" : rec.netGexM,
      rec.callWall == null ? "" : rec.callWall,
      rec.putWall  == null ? "" : rec.putWall,
      rec.distCW   == null ? "" : rec.distCW,
      rec.distPW   == null ? "" : rec.distPW,
      rec.cumVolDelta == null ? "" : Math.round(rec.cumVolDelta),   // 9/15: cumulative bar-based volume delta (order-flow proxy) — measurement-only, testing trend-vs-chop separation
      rec.cvdSlope    == null ? "" : Number(rec.cvdSlope).toFixed(0),
      rec.gexNear     == null ? "" : rec.gexNear,          // 9/30: nearest-expiry regime (v1 read) — compare vs full-book gexRegime
      rec.netGexNearM == null ? "" : rec.netGexNearM,
      rec.flipLvl     == null ? "" : rec.flipLvl,          // 9/30: GEX v2 gamma-flip level
      rec.distFlip    == null ? "" : rec.distFlip,         // 9/30: % distance spot -> flip (negative = spot above flip)
      // 10/6: day context (dayContext.js) — session ref, opening type, initial balance, prior-day levels, event tag
      rec.sessOpen   == null ? "" : rec.sessOpen,
      rec.prevClose  == null ? "" : rec.prevClose,
      rec.gapTrue    == null ? "" : rec.gapTrue,
      rec.openType   == null ? "" : rec.openType,
      rec.o15Ret     == null ? "" : rec.o15Ret,
      rec.ibHi       == null ? "" : rec.ibHi,
      rec.ibLo       == null ? "" : rec.ibLo,
      rec.ibRngPct   == null ? "" : rec.ibRngPct,
      rec.ibExt      == null ? "" : rec.ibExt,
      rec.rngVsIB    == null ? "" : rec.rngVsIB,
      rec.pdH        == null ? "" : rec.pdH,
      rec.pdL        == null ? "" : rec.pdL,
      rec.pdVW       == null ? "" : rec.pdVW,
      rec.pdPOC      == null ? "" : rec.pdPOC,
      rec.dPOC       == null ? "" : rec.dPOC,
      rec.posVsPd    == null ? "" : rec.posVsPd,
      rec.evt        == null ? "" : rec.evt,
      // 10/6: VIX anchoring/term structure (vixContext.js) + internals proxy (marketInternals.js)
      rec.vixEst      == null ? "" : rec.vixEst,
      rec.vixSrc      == null ? "" : rec.vixSrc,
      rec.vixyRaw     == null ? "" : rec.vixyRaw,
      rec.vixPrev     == null ? "" : rec.vixPrev,
      rec.vix9dPrev   == null ? "" : rec.vix9dPrev,
      rec.vix3mPrev   == null ? "" : rec.vix3mPrev,
      rec.term9d      == null ? "" : rec.term9d,
      rec.term3m      == null ? "" : rec.term3m,
      rec.intN        == null ? "" : rec.intN,
      rec.intAdvPct   == null ? "" : rec.intAdvPct,
      rec.intVwapPct  == null ? "" : rec.intVwapPct,
      rec.intUpMinPct == null ? "" : rec.intUpMinPct,
      rec.intCumTick  == null ? "" : rec.intCumTick,
      rec.gexRaw      == null ? "" : rec.gexRaw,         // 10/6: regime before hysteresis
      rec.orHi        == null ? "" : rec.orHi,           // 10/6: APEX opening range (sampled scan prices, locks 9:45)
      rec.orLo        == null ? "" : rec.orLo,
      rec.orTHi       == null ? "" : rec.orTHi,          // 10/6: textbook opening range (9:30-9:44 bar highs/lows)
      rec.orTLo       == null ? "" : rec.orTLo,
      // 10/15: flow state (flows.js) — measurement only
      rec.rROD        == null ? "" : rec.rROD,          // % from the prior close (Baltussen et al. predictor)
      rec.hedgeFlow   == null ? "" : rec.hedgeFlow,     // with-move (dealers short gamma) | against-move
      rec.rebalDir    == null ? "" : rec.rebalDir,      // end-of-day rebalancing direction: buy | sell | flat
      rec.pinStrike   == null ? "" : rec.pinStrike,     // nearest-expiry max-OI strike within 2%
      rec.distPin     == null ? "" : rec.distPin,       // % from price to the pin strike
      rec.toME        == null ? "" : rec.toME,          // trading days to month end (0 = last trading day)
      rec.fromMS      == null ? "" : rec.fromMS,        // trading day of month (1 = first)
      rec.tom         == null ? "" : rec.tom,           // turn of month (last day or first three)
      rec.cwRaw       == null ? "" : rec.cwRaw,         // call wall before hysteresis
      rec.pwRaw       == null ? "" : rec.pwRaw,         // put wall before hysteresis
      rec.cwUp        == null ? "" : rec.cwUp,          // 12/27: heaviest call strike AT OR ABOVE the price (callWall can sit below it; no rule reads this)
      rec.pwDn        == null ? "" : rec.pwDn,          // 12/27: heaviest put strike AT OR BELOW the price
    ].map(_csv).join(",");

    try { require('./state').rolloverBuffers(); } catch (_) {}   // 10/7: never append to a prior day's buffer
    if (!state._telemetryBuffer) state._telemetryBuffer = [];
    state._telemetryBuffer.push(row);
    if (state._telemetryBuffer.length > MAX_ROWS)
      state._telemetryBuffer = state._telemetryBuffer.slice(-MAX_ROWS);

    state._telemetryLast[rec.tkr] = {
      call: rec.call, put: rec.put, isMR: !!rec.isMR, blocker: rec.blocker || "", tier, ts: now, shadow: _shadowNow, gate, pgate, isC: _is.call ? _is.call.score : 0,
    };
    return true;
  } catch (_) {
    return false;   // never halt a scan over telemetry
  }
}

function telemetryCSV(rows) {
  // 10/15: time-sorted. Rows merged back after a restart used to land out of order (10/14: two 11:14 rows first).
  // Stable sort on the leading HH:MM:SS field; rows without one keep their place at the end.
  const sorted = Array.isArray(rows) ? rows.slice().sort((a, b) => {
    const ta = /^\d\d:\d\d:\d\d/.test(a) ? a.slice(0, 8) : "99", tb = /^\d\d:\d\d:\d\d/.test(b) ? b.slice(0, 8) : "99";
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  }) : [];
  return TELEMETRY_HEADER + "\n" + sorted.join("\n");
}

module.exports = { recordTelemetry, telemetryCSV, topDrivers, TELEMETRY_HEADER };
