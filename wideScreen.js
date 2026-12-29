// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// WIDE SCREEN (12/29, prototype). It reads bars: no order, no model call. Step 1 ran it as a shadow for an hour; from step 2
// the same day the agent sleeve is offered its first names of the day (agentSleeve.js CFG.WIDE_ENABLED).
//
// Harrison, 12/29: "why dont we diversify?" ... "is there a way to show the stocks without using tokens? ... we still have
// all the automated trading on apex with no agentic input. is there a way we can use that prebuilt plumbing" ... "every 5
// minutes feels like way to long for each scan" ... "lets go ahead and get a prototype for today".
//
// Nine of the agent's twelve stocks are big tech. A row in its packet costs tokens at every decision, so a longer fixed
// list is the expensive way to widen it. This is the cheap way: code watches a wide list of liquid large caps in every
// sector, once a minute (the grain of the volume data), and names the few where something is happening. Step 1, this
// file: run it live, log what it WOULD promote, and write the day to a file, so the first evening shows how often it
// fires and what those names did next. Step 2 (not here): hand the promoted names to the agent.
//
// THE TWO READINGS, per symbol, each minute from 9:45 ET:
//   rel_volume   today's regular-session volume so far / its average to the same minute over the last BASE_DAYS full
//                sessions (15-minute bars, interpolated inside a bar)
//   move_x       its move from today's open / its average absolute move from the open by the same time over those
//                sessions (signed: + up, - down). The same idea as the agent's no-chase column.
//   vs_list      rel_volume / the median rel_volume of the whole list at that minute. 12/29, first morning: a holiday week,
//                the whole market at about 0.6x its usual volume and the busiest name on the list at 1.03x. A fixed line on
//                rel_volume names nobody on such a day and everybody on a day the whole market trades double (an index
//                rebalance, an options expiry). What marks a stock as in play is its volume against the day's crowd.
// PROMOTED: vs_list >= RVOL_MIN and rel_volume >= RVOL_FLOOR (at least its own usual volume) on HOLD consecutive minutes,
// once a symbol a day, at most MAX_DAY a day.
// Ranked on volume, not on the move: a screen that promotes whatever has moved most hands the agent the entries its
// no-chase gate refuses. Published basis for volume as the key: Zarattini, Barbon and Aziz (2024), "A Profitable Day
// Trading Strategy for the U.S. Equity Market" (stocks in play, ranked by relative volume). That paper is about the
// opening range in small and mid caps; whether it carries to large caps through the day is exactly what this file's
// record is for (§0: literature AND APEX data). Nothing here is a rule.
//
// Everything is a function of bars, so a restart loses nothing: the day is read again from the first minute.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const C = require("./constants");
const TT = require("./tradingTime");

const CFG = {
  ENABLED: C.WIDE_SCREEN_ENABLED !== false,
  BASE_DAYS: 14, BASE_MIN_DAYS: 8, BASE_BACK_DAYS: 27,   // full sessions in the baseline; fewest to use a symbol; calendar days read
  // 12/29, first live minute: 39 of 85 symbols had a baseline. Alpaca's pages are small (about 1,000 bars whatever is asked,
  // see fetchBarsMulti's note of 12/27) and the reader stops at 40 pages, symbol by symbol: one request for 85 symbols'
  // history ended in the middle of the alphabet. So long reads go a few symbols at a time, each well under the cap.
  BASE_CHUNK: 8, DAY_CHUNK: 20, BASE_OK_SHARE: 0.5,
  // 12/29 evening: the baseline is some 90 requests. On its first day it was read at 9:46 ET, in the session, and an
  // account read timed out twenty seconds later (cause not established). It is the same all day and depends only on
  // earlier sessions, so it is now read from BASE_FROM (9:00 ET), before the open, and the long reads pause CHUNK_PACE_MS
  // between requests. If the pre-open read fails it is still read after the open, as before.
  BASE_FROM: 540, CHUNK_PACE_MS: 250, BASE_TRIES: 8,
  FROM: 585, TO: 930,                                      // promotions between 9:45 and 15:30 ET
  RVOL_MIN: 2.0, RVOL_FLOOR: 1.0, HOLD: 2, MAX_DAY: 12, MED_MIN: 20,   // MED_MIN: fewest symbols with a reading for a median to mean anything
  CHECKS: [600, 630, 660, 690, 720, 750, 780, 810, 840, 870, 900, 930],   // the half-hour table
  LOG_TOP: 5,
};
// Liquid large caps outside the agent's own twelve, by sector. A hand-made first list: the evening's file says which
// names never do anything and which sectors are thin.
const GROUPS = {
  financials:  ["BAC", "WFC", "GS", "MS", "C", "SCHW", "AXP", "V", "MA", "COF", "BLK"],
  energy:      ["CVX", "COP", "SLB", "OXY", "EOG", "MPC"],
  "health care": ["UNH", "JNJ", "PFE", "MRK", "ABBV", "TMO", "ABT", "AMGN", "BMY", "CVS", "GILD"],
  industrials: ["CAT", "BA", "GE", "HON", "UPS", "RTX", "DE", "LMT", "UNP", "FDX"],
  staples:     ["WMT", "COST", "PG", "KO", "PEP", "PM", "MDLZ"],
  consumer:    ["HD", "MCD", "NKE", "SBUX", "LOW", "TGT", "DIS", "BKNG", "GM", "F"],
  tech:        ["ORCL", "CRM", "ADBE", "NFLX", "INTC", "QCOM", "MU", "CSCO", "IBM", "PLTR", "UBER", "TXN", "AMAT", "NOW", "PANW"],
  telecom:     ["T", "VZ", "CMCSA"],
  materials:   ["LIN", "FCX", "NEM"],
  utilities:   ["NEE", "SO"],
  "real estate": ["AMT"],
};
const GROUP_OF = {}; for (const [g, l] of Object.entries(GROUPS)) for (const k of l) GROUP_OF[k] = g;
const SYMS = Object.keys(GROUP_OF);

const _fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
function etParts(ms = Date.now()) {
  const p = {}; for (const x of _fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, min: (+p.hour % 24) * 60 + (+p.minute), sec: +p.second };
}
const hhmm = (m) => `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, "0")}`;
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const pct = (a, b) => (a > 0 && b > 0 ? r2((a / b - 1) * 100) : null);

// ───────────────────────── pure: the baseline ─────────────────────────
// bars: Alpaca bars of one symbol (15-minute, any hours). -> { n, cum: { slotEnd: avg volume to it }, mv: { slotEnd: avg |move from open| } }
function baselineOf(bars, day) {
  const by = {};
  for (const b of bars || []) {
    const t = Date.parse(b.t); if (!Number.isFinite(t)) continue;
    const p = etParts(t); if (p.day >= day || p.min < 570 || p.min >= 960) continue;
    (by[p.day] || (by[p.day] = [])).push({ m: p.min, o: +b.o, c: +b.c, v: +b.v || 0 });
  }
  const days = Object.keys(by).filter(d => TT.sessionMinutes(d) === 390 && by[d].length >= 20).sort().slice(-CFG.BASE_DAYS);
  if (days.length < CFG.BASE_MIN_DAYS) return null;
  const cum = {}, mv = {}, cnt = {};
  for (const d of days) {
    const bs = by[d].sort((a, b) => a.m - b.m), open = bs[0].o; let v = 0;
    if (!(open > 0)) continue;
    for (const b of bs) { v += b.v; const e = b.m + 15; cum[e] = (cum[e] || 0) + v; mv[e] = (mv[e] || 0) + Math.abs(b.c / open - 1); cnt[e] = (cnt[e] || 0) + 1; }
  }
  for (const e of Object.keys(cnt)) { if (cnt[e] < CFG.BASE_MIN_DAYS) { delete cum[e]; delete mv[e]; continue; } cum[e] /= cnt[e]; mv[e] /= cnt[e]; }
  return Object.keys(cum).length >= 20 ? { n: days.length, cum, mv } : null;
}
// the usual value at minute-end m: straight line between the bar closes either side (0 at the open)
function usualAt(tab, m) {
  if (!tab || !(m > 570)) return null;
  const lo = 570 + Math.floor((m - 570) / 15) * 15, hi = lo + 15, a = lo === 570 ? 0 : tab[lo], b = tab[hi];
  if (m === lo) return a > 0 ? a : null;
  if (!(b > 0) || a == null) return null;
  return a + (b - a) * (m - lo) / 15;
}

// ───────────────────────── pure: today ─────────────────────────
// bars: 1-minute bars of one symbol. -> { open, mins: [{ e (minute-end), c, cum }] } for the regular session of `day`
function dayOf(bars, day) {
  const mins = []; let open = null, cum = 0;
  for (const b of (bars || []).slice().sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0))) {
    const t = Date.parse(b.t); if (!Number.isFinite(t)) continue;
    const p = etParts(t); if (p.day !== day || p.min < 570 || p.min >= 960) continue;
    if (open == null) open = +b.o;
    cum += +b.v || 0; mins.push({ e: p.min + 1, c: +b.c, cum });
  }
  return open > 0 && mins.length ? { open, mins } : null;
}
// the last minute at or before m (a minute with no trade keeps the one before)
function at(d, m) { if (!d) return null; let r = null; for (const x of d.mins) { if (x.e > m) break; r = x; } return r; }
function reading(d, base, m) {
  const x = at(d, m); if (!x || !base) return null;
  const uc = usualAt(base.cum, m), um = usualAt(base.mv, m);
  return { p: x.c, from_open_pct: pct(x.c, d.open), rel_volume: uc > 0 ? r2(x.cum / uc) : null, move_x: um > 0 ? r2((x.c / d.open - 1) / um) : null };
}
// the list's median rel_volume at minute m (null with fewer than MED_MIN readings)
function medianAt(days, bases, m) {
  const v = []; for (const k of Object.keys(days)) { const r = reading(days[k], bases[k], m); if (r && r.rel_volume != null) v.push(r.rel_volume); }
  if (v.length < CFG.MED_MIN) return null;
  v.sort((a, b) => a - b); const h = v.length >> 1;
  return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
}
const vsList = (r, med) => (r && r.rel_volume != null && med > 0 ? r2(r.rel_volume / med) : null);
// every promotion of the day up to minute `upTo`, in time order. days: { sym: dayOf }, bases: { sym: baselineOf }
function promotions(days, bases, upTo) {
  const out = [], run = {}, done = new Set(), last = Math.min(upTo, CFG.TO);
  for (let m = CFG.FROM; m <= last; m++) {
    const hits = [], med = medianAt(days, bases, m);
    if (med == null) continue;
    for (const k of Object.keys(days)) {
      if (done.has(k)) continue;
      const d = days[k], x = at(d, m);
      if (!x || x.e !== m) { continue; }                                // no bar closed this minute: neither a hit nor a break
      const r = reading(d, bases[k], m), vl = vsList(r, med);
      if (vl != null && vl >= CFG.RVOL_MIN && r.rel_volume >= CFG.RVOL_FLOOR) { run[k] = (run[k] || 0) + 1; if (run[k] >= CFG.HOLD) hits.push({ m, sym: k, group: GROUP_OF[k] || "", ...r, vs_list: vl, list_median: r2(med) }); }
      else run[k] = 0;
    }
    for (const h of hits.sort((a, b) => b.vs_list - a.vs_list)) { if (out.length >= CFG.MAX_DAY) return out; done.add(h.sym); out.push(h); }
  }
  return out;
}
function fwd(d, m, mins, closeAt) {
  const a = at(d, m), to = mins == null ? closeAt : m + mins; if (!a || to > closeAt) return null;
  const b = at(d, to); return b && b.e > m ? pct(b.c, a.c) : null;
}
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const csv = (rows) => rows.map(r => r.map(v => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(",")).join("\n") + "\n";
const TABLE_COLS = ["day", "time", "symbol", "group", "price", "from_open_pct", "rel_volume", "vs_list", "move_x", "last_30min_pct", "promoted_at", "next_30min_pct", "next_60min_pct", "to_close_pct"];
const PROMO_COLS = ["day", "time", "symbol", "group", "price", "rel_volume", "vs_list", "list_median", "move_x", "from_open_pct", "next_30min_pct", "next_60min_pct", "to_close_pct", "with_move_30min_pct", "with_move_60min_pct", "with_move_to_close_pct"];
function tableCSV(day, days, bases, promos, upTo) {
  const closeAt = 570 + TT.sessionMinutes(day), pa = {}; for (const p of promos) pa[p.sym] = hhmm(p.m);
  const rows = [TABLE_COLS];
  for (const m of CFG.CHECKS) { if (m > upTo || m > closeAt) break; const med = medianAt(days, bases, m);
    for (const k of Object.keys(days).sort()) { const d = days[k], r = reading(d, bases[k], m); if (!r) continue; const ago = at(d, m - 30);
      rows.push([day, hhmm(m), k, GROUP_OF[k] || "", r.p, r.from_open_pct, r.rel_volume, vsList(r, med), r.move_x, ago ? pct(r.p, ago.c) : null, pa[k] || "", fwd(d, m, 30, Math.min(upTo, closeAt)), fwd(d, m, 60, Math.min(upTo, closeAt)), upTo >= closeAt ? fwd(d, m, null, closeAt) : null]); } }
  return csv(rows);
}
function promoCSV(day, days, promos, upTo) {
  const closeAt = 570 + TT.sessionMinutes(day), lim = Math.min(upTo, closeAt), rows = [PROMO_COLS];
  for (const p of promos) { const d = days[p.sym], s = sgn(p.from_open_pct), f30 = fwd(d, p.m, 30, lim), f60 = fwd(d, p.m, 60, lim), fc = upTo >= closeAt ? fwd(d, p.m, null, closeAt) : null, w = (x) => (x == null || !s ? null : r2(s * x));
    rows.push([day, hhmm(p.m), p.sym, p.group, p.p, p.rel_volume, p.vs_list, p.list_median, p.move_x, p.from_open_pct, f30, f60, fc, w(f30), w(f60), w(fc)]); }
  return csv(rows);
}

// ───────────────────────── the loop ─────────────────────────
let _fetch = null;                                       // tests put a reader here
const fetchBars = (syms, a, b, tf) => (_fetch || require("./agentSleeve").fetchBarsMulti)(syms, a, b, tf, "raw", { maxPages: 40 });
// the same read a few symbols at a time -> { bars: { SYM: [...] }, failed: symbols whose request failed }
async function fetchChunked(syms, a, b, tf, size) {
  const bars = {}, failed = []; let lastErr = null;
  for (let i = 0; i < syms.length; i += size) {
    const part = syms.slice(i, i + size);
    if (i > 0 && CFG.CHUNK_PACE_MS > 0) await new Promise(r => setTimeout(r, CFG.CHUNK_PACE_MS));
    try { Object.assign(bars, await fetchBars(part, a, b, tf)); } catch (e) { failed.push(...part); lastErr = e; }
  }
  if (failed.length === syms.length && lastErr) throw lastErr;
  return { bars, failed };
}
let _m = { day: null, bases: null, baseTry: 0, raw: {}, lastT: null, upTo: 0, logged: new Set(), topAt: 0, minKey: -1, err: 0 };
let _busy = false;
const fresh = (day) => ({ day, bases: null, baseTry: 0, raw: {}, lastT: null, upTo: 0, logged: new Set(), topAt: 0, minKey: -1, err: 0 });
const openISO = (day) => { for (const off of ["-05:00", "-04:00"]) { const t = new Date(`${day}T09:30:00${off}`); if (etParts(t.getTime()).min === 570) return t.toISOString(); } return new Date(`${day}T14:30:00Z`).toISOString(); };

// The baseline is the same all day, so it is kept in the saved state: a restart (every deploy is one) does not read it again.
const slim = (b) => { const cum = {}, mv = {}; for (const e of Object.keys(b.cum)) { cum[e] = Math.round(b.cum[e]); mv[e] = +b.mv[e].toFixed(6); } return { n: b.n, cum, mv }; };
async function loadBase(day, log, state) {
  const kept = state && state._wideBase;
  if (kept && kept.day === day && kept.bases && Object.keys(kept.bases).length >= SYMS.length * CFG.BASE_OK_SHARE) return kept.bases;
  const start = new Date(Date.parse(day + "T12:00:00Z") - CFG.BASE_BACK_DAYS * 86400000).toISOString(), end = openISO(day);
  const { bars, failed } = await fetchChunked(SYMS, start, end, "15Min", CFG.BASE_CHUNK), out = {};
  for (const k of SYMS) { const b = baselineOf(bars[k], day); if (b) out[k] = slim(b); }
  const n = Object.keys(out).length, ok = n >= SYMS.length * CFG.BASE_OK_SHARE;
  if (log) log(ok ? "scan" : "warn", `[WIDE-SCREEN] baseline: ${n} of ${SYMS.length} symbols have ${CFG.BASE_MIN_DAYS}+ full sessions of 15-minute history${n ? ` (most: ${Math.max(...Object.values(out).map(b => b.n))} sessions)` : ""}${failed.length ? `; ${failed.length} could not be read` : ""}${ok ? "" : ": too few, it is read again next minute"} | reads bars only: no order, no model call`);
  if (!ok) return null;
  if (state) state._wideBase = { day, bases: out };
  return out;
}
// Bring today's 1-minute bars up to now: the whole day the first time, then the last REREAD_MIN minutes again each time.
// Bars are not published for every symbol at the same instant, and a late trade can change a bar already read, so a read
// that started exactly where the last one ended would lose one symbol's bar for good. Kept by timestamp: a re-read replaces.
const REREAD_MIN = 4;
async function refresh(day, nowMs, whole) {
  const start = _m.lastT && !whole ? new Date(Date.parse(_m.lastT) - REREAD_MIN * 60000).toISOString() : openISO(day);
  const long = whole || !_m.lastT;                                    // from the open: thousands of bars, so a few symbols at a time
  const { bars } = await fetchChunked(SYMS, start, new Date(nowMs).toISOString(), "1Min", long ? CFG.DAY_CHUNK : SYMS.length);
  if (whole) { _m.raw = {}; _m.lastT = null; }
  for (const [k, v] of Object.entries(bars || {})) for (const b of v || []) { if (!b || !b.t) continue; (_m.raw[k] || (_m.raw[k] = {}))[b.t] = b; if (!_m.lastT || b.t > _m.lastT) _m.lastT = b.t; }
}
const daysNow = (day) => { const o = {}; for (const k of SYMS) { const d = _m.raw[k] && _m.bases && _m.bases[k] ? dayOf(Object.values(_m.raw[k]), day) : null; if (d) o[k] = d; } return o; };

async function tick({ state, logEvent, markDirty, now = Date.now() } = {}) {
  if (!CFG.ENABLED || _busy) return;
  const p = etParts(now), sm = TT.sessionMinutes(p.day), closeAt = 570 + sm;
  const pre = p.min >= CFG.BASE_FROM && p.min < 571;                 // before the open: the baseline only
  if (!sm || (!pre && (p.min < 571 || p.min > closeAt + 1))) return;
  if (_m.day === p.day && (p.sec < 6 || _m.minKey === p.min)) return;             // once a minute, a few seconds after it closes
  _busy = true;
  try {
    if (_m.day !== p.day) _m = fresh(p.day);
    _m.minKey = p.min;
    const log = (t, l) => { if (logEvent) logEvent(t, l); };
    if (!_m.bases) { if (_m.baseTry >= CFG.BASE_TRIES) return; _m.baseTry++; _m.bases = await loadBase(p.day, log, state); if (!_m.bases) return; if (markDirty) markDirty(); }
    if (pre) return;
    await refresh(p.day, now);
    const upTo = Math.min(p.min, closeAt), days = daysNow(p.day), promos = promotions(days, _m.bases, upTo);
    _m.upTo = upTo;
    for (const q of promos) {
      if (_m.logged.has(q.sym)) continue; _m.logged.add(q.sym);
      if (q.m < upTo - 3) continue;                                    // found on a re-read after a restart: already logged by the process before
      log("scan", `[WIDE-SCREEN] promoted ${q.sym} (${q.group}) at ${hhmm(q.m)}: ${q.rel_volume}x its usual volume, ${q.vs_list}x the list's median (${q.list_median}x), ${q.from_open_pct >= 0 ? "+" : ""}${q.from_open_pct}% from the open${q.move_x != null ? ` (${Math.abs(q.move_x)}x its usual move)` : ""} at ${q.p} | ${promos.indexOf(q) + 1} of at most ${CFG.MAX_DAY} today`);
    }
    if (CFG.CHECKS.includes(upTo) && _m.topAt !== upTo) {
      _m.topAt = upTo;
      const top = Object.keys(days).map(k => ({ k, r: reading(days[k], _m.bases[k], upTo) })).filter(x => x.r && x.r.rel_volume != null).sort((a, b) => b.r.rel_volume - a.r.rel_volume).slice(0, CFG.LOG_TOP), med = medianAt(days, _m.bases, upTo);
      log("scan", `[WIDE-SCREEN] ${hhmm(upTo)} top by volume: ${top.map(x => `${x.k} ${x.r.rel_volume}x ${x.r.from_open_pct >= 0 ? "+" : ""}${x.r.from_open_pct}%`).join(", ") || "none"} | list median ${med != null ? r2(med) + "x" : "n/a"} | ${Object.keys(days).length} symbols read, ${promos.length} promoted so far`);
    }
    if (state) { state._wideScreen = { day: p.day, at: hhmm(upTo), symbols: Object.keys(days).length, baseline: Object.keys(_m.bases).length, promoted: promos.map(q => ({ at: hhmm(q.m), sym: q.sym, group: q.group, p: q.p, rel_volume: q.rel_volume, vs_list: q.vs_list, move_x: q.move_x, from_open_pct: q.from_open_pct })) }; if (markDirty) markDirty(); }
    _m.err = 0;
  } catch (e) {
    _m.err = (_m.err || 0) + 1;
    if (logEvent && (_m.err === 1 || _m.err % 30 === 0)) logEvent("warn", `[WIDE-SCREEN] this minute's read failed (${String(e && e.message || e).slice(0, 120)}); it reads again next minute (failure ${_m.err})`);
  } finally { _busy = false; }
}
// the day's two files for the EOD mail. Reads whatever bars are still missing first; [] when there is nothing to say.
async function eodFiles(day, now = Date.now(), state = null) {
  if (!CFG.ENABLED) return [];
  const sm = TT.sessionMinutes(day); if (!sm) return [];
  if (_m.day !== day) _m = fresh(day);
  if (!_m.bases) _m.bases = await loadBase(day, null, state);
  if (!_m.bases) return [];
  try { await refresh(day, now, true); } catch (_) { /* the whole-day re-read failed: what was read during the day still stands */ }
  const p = etParts(now), closeAt = 570 + sm, upTo = p.day > day ? closeAt : Math.min(p.min, closeAt), days = daysNow(day);
  if (!Object.keys(days).length) return [];
  const promos = promotions(days, _m.bases, upTo);
  return [{ filename: `argo-widescreen-${day}.csv`, text: tableCSV(day, days, _m.bases, promos, upTo) }, { filename: `argo-widescreen-promoted-${day}.csv`, text: promoCSV(day, days, promos, upTo) }];
}
const status = (state) => { const w = state && state._wideScreen; return w ? { day: w.day, at: w.at, symbols: w.symbols, baseline: w.baseline, promoted: (w.promoted || []).length, offered_to_agent: C.AGENT_SLEEVE_WIDE !== false } : { day: null, enabled: CFG.ENABLED, offered_to_agent: C.AGENT_SLEEVE_WIDE !== false }; };

module.exports = { CFG, GROUPS, GROUP_OF, SYMS, baselineOf, usualAt, dayOf, at, reading, medianAt, promotions, fwd, tableCSV, promoCSV, fetchChunked, TABLE_COLS, PROMO_COLS, tick, eodFiles, status, openISO,
  _setFetch: (f) => { _fetch = f || null; }, _reset: () => { _m = fresh(null); _busy = false; } };
