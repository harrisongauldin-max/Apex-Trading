// handoff.js — 11/08 (Harrison): ONE trading process at a time across a Railway deploy overlap.
// On 11/05, 5 of 9 deploys overlapped mid-session: for a few seconds two copies of APEX ran at once. Two risks:
//   1. both copies place the same order (the 10:00 straddle, the 9:35 stock entries);
//   2. the old copy's shutdown save lands AFTER the new copy loaded state, so the new copy runs on stale state and its
//      next save overwrites the old copy's final trades.
// Fix: a new process that boots while the previous one still looks alive HOLDS — no scans, no sleeve ticks, no 3:30/3:45/
// 3:58 actions, no state saves to Redis — until the old process writes the hand-off mark after its final save (or 90 s
// pass). It then reloads state from Redis and starts trading. A process that is held when it gets SIGTERM skips its state
// save (its state is the stale copy). Cost: one SET per shutdown, a GET every 3 s during a hold (<= 30 per deploy).
'use strict';
const crypto = require('crypto');
const KEY = 'apex:handoff';
const BOOT_ID = `${(process.env.RAILWAY_DEPLOYMENT_ID || 'local').slice(0, 8)}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
let held = false, heldSince = 0, heldWhy = '', waiters = [];

const isHeld = () => held;
const info = () => ({ held, heldSince, heldWhy, bootId: BOOT_ID });
function hold(why) { held = true; heldSince = Date.now(); heldWhy = why || ''; }
function release() { held = false; const w = waiters; waiters = []; for (const f of w) { try { f(true); } catch (_) {} } }
// resolves true when released, false on timeout (callers then go ahead anyway — a missed 3:58 exit is worse than a late one)
function waitReady(maxMs = 90000) {
  if (!held) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => { waiters = waiters.filter(f => f !== done); resolve(false); }, maxMs);
    const done = (v) => { clearTimeout(t); resolve(v); };
    waiters.push(done);
  });
}
// The previous process looks alive: its last scan stamp is recent and it left neither a shutdown nor a crash record after it.
// 11/30: "recent" was 60 s — but the stamp only reaches Redis with the routine state save, every REDIS_SAVE_INTERVAL (2 min),
// so a live process's stamp is up to ~2 min old and the hold engaged about half the time. It did not engage on either
// mid-session deploy of 11/25 (stamps 125 s and 111 s old; the two processes overlapped 5 s and 3 s), nor in any log since it
// was built on 11/08. Now 4 minutes (2 x the save interval). A restart of the SAME deploy has no second process, so it never holds.
const STAMP_MAX_AGE_MS = 240000;
function overlapSuspected({ lastScan, lastShutdown, lastCrash, now = Date.now(), sameDeploy = false, maxAgeMs = STAMP_MAX_AGE_MS } = {}) {
  if (sameDeploy) return false;
  const alive = lastScan ? (typeof lastScan === 'number' ? lastScan : Date.parse(lastScan)) : 0;
  if (!alive || now - alive > maxAgeMs) return false;
  if (lastShutdown && lastShutdown.at >= alive - 5000) return false;
  if (lastCrash && lastCrash.at >= alive - 5000) return false;
  return true;
}
// 12/29: what the [BOOT] line says about the process before this one. The old line compared the last shutdown with the last
// SAVED scan, so (a) before the open, with no scan since yesterday's close, any shutdown from last night read as "the previous
// process shut down cleanly", three boots in a row on 12/28, although each [SHUTDOWN] line followed its boot by 5 seconds; and
// (b) "last scanned at" gave the saved stamp, up to one save interval (2 minutes) behind the live process. Now a shutdown or a
// crash counts as the previous process's own only if it is later than that process's boot; otherwise that process was still
// running when this one read the state (a deploy overlap), and the line says so. Wording only: the hold is overlapSuspected's.
function bootNote({ prevBoot, lastShutdown, lastCrash, lastScanMs, fmt = (ms) => String(ms) } = {}) {
  // Time alone is not enough: across an overlap the process BEFORE the previous one shuts down a few seconds after the previous
  // one starts. So the record must also be the previous process's by name: its boot id when both carry one (from 12/29), else
  // its deploy id (a restart of the same deploy has no second process, so there the time decides).
  const pb = prevBoot && prevBoot.at ? prevBoot.at : null, since = pb != null ? pb : (lastScanMs || 0) - 5000;
  const own = (r) => { if (!r || !(r.at >= since)) return null; if (pb == null) return r;
    if (r.bootId && prevBoot.bootId) return r.bootId === prevBoot.bootId ? r : null;
    return !r.deploy || !prevBoot.deploy || String(r.deploy).slice(0, 8) === String(prevBoot.deploy).slice(0, 8) ? r : null; };
  const sd = own(lastShutdown), cr = own(lastCrash);
  if (cr && (!sd || cr.at >= sd.at)) return `previous process CRASHED at ${fmt(cr.at)} (${cr.msg})`;
  if (sd) return `previous process shut down cleanly (${sd.signal} at ${fmt(sd.at)})`;
  const scan = lastScanMs ? `its last saved scan was ${fmt(lastScanMs)} (the saved state can trail the live process by up to 2 minutes)` : "it has no saved scan";
  return pb != null ? `previous process (started ${fmt(pb)}) had written no shutdown when this one read the state: still running (a deploy overlap; its [SHUTDOWN] line should follow) or killed without warning; ${scan}`
                    : `no record of the previous process's start; ${scan}`;
}
async function writeMark(redisFetch, url, token, extra = {}) {
  if (!url || !token) return false;
  const body = JSON.stringify([['set', KEY, JSON.stringify({ bootId: BOOT_ID, at: Date.now(), ...extra }), 'EX', '900']]);
  const r = await redisFetch(`${url}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body });
  const j = await r.json().catch(() => null);
  return !!(j && j[0] && !j[0].error);
}
async function readMark(redisFetch, url, token) {
  if (!url || !token) return null;
  const r = await redisFetch(`${url}/get/${KEY}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => null);
  if (!j || j.result == null) return null;
  try { return typeof j.result === 'string' ? JSON.parse(j.result) : j.result; } catch (_) { return null; }
}
// poll for a mark written by ANOTHER process at/after (boot - 2 min). -> { ok, mark, waitedMs }
async function waitForMark({ read, bootAt = Date.now(), maxMs = 90000, everyMs = 3000, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now() }) {
  const t0 = now();
  for (;;) {
    let m = null; try { m = await read(); } catch (_) { m = null; }
    if (m && m.bootId !== BOOT_ID && +m.at >= bootAt - 120000) return { ok: true, mark: m, waitedMs: now() - t0 };
    if (now() - t0 >= maxMs) return { ok: false, mark: m, waitedMs: now() - t0 };
    await sleep(everyMs);
  }
}

module.exports = { KEY, BOOT_ID, isHeld, info, hold, release, waitReady, overlapSuspected, bootNote, writeMark, readMark, waitForMark, STAMP_MAX_AGE_MS };
