// 11/08: deploy hand-off — a new process that boots while the old one is alive holds (no trades, no saves) until the old
// one writes the hand-off mark after its final save, then reloads state.
"use strict";
const H = require("./helpers"); H.quiet();
const HO = require(H.R("handoff.js"));
const now = Date.now();
H.ok(HO.overlapSuspected({ lastScan: now - 8000, now }) === true, "previous process scanned 8 s ago, no shutdown record -> overlap (hold)");
H.ok(HO.overlapSuspected({ lastScan: now - 8000, lastShutdown: { at: now - 2000 }, now }) === false, "it already shut down cleanly -> no hold");
{ // 12/29: the [BOOT] line's account of the previous process
  const f = (ms) => "t" + ms, B = (o) => HO.bootNote(Object.assign({ fmt: f }, o));
  H.ok(/^previous process shut down cleanly \(SIGTERM at t900\)$/.test(B({ prevBoot: { at: 500 }, lastShutdown: { at: 900, signal: "SIGTERM" }, lastScanMs: 800 })), "a shutdown after the previous process started is its own");
  const ov = B({ prevBoot: { at: 1000 }, lastShutdown: { at: 400, signal: "SIGTERM" }, lastScanMs: 300 });
  H.ok(/started t1000\) had written no shutdown/.test(ov) && /deploy overlap/.test(ov) && /last saved scan was t300/.test(ov) && !/shut down cleanly/.test(ov), "a shutdown OLDER than the previous process's start is not its own (12/28: three pre-market boots each claimed last night's shutdown)");
  H.ok(/CRASHED at t950 \(boom\)/.test(B({ prevBoot: { at: 500 }, lastShutdown: { at: 600, signal: "SIGTERM" }, lastCrash: { at: 950, msg: "boom" }, lastScanMs: 800 })), "the later of a crash and a shutdown is reported");
  H.ok(/shut down cleanly/.test(B({ prevBoot: { at: 500 }, lastShutdown: { at: 990, signal: "SIGTERM" }, lastCrash: { at: 600, msg: "old" }, lastScanMs: 800 })) && /it has no saved scan/.test(B({ prevBoot: { at: 5 } })) && /no record of the previous process's start; its last saved scan was t70/.test(B({ lastScanMs: 70 })), "an older crash does not outrank a clean shutdown; missing records are said, not guessed");
  // 12/28 as it happened: P0 starts 20:46:22, the process before it shuts down 20:46:27, P1 starts 2:31 and reads both
  H.ok(/had written no shutdown/.test(B({ prevBoot: { at: 1000, deploy: "bbbbbbbb", bootId: "p0" }, lastShutdown: { at: 1005, signal: "SIGTERM", deploy: "aaaaaaaa-1111" }, lastScanMs: 900 })) &&
       /had written no shutdown/.test(B({ prevBoot: { at: 1000, deploy: "bbbbbbbb", bootId: "p0" }, lastShutdown: { at: 1005, signal: "SIGTERM", deploy: "bbbbbbbb-2", bootId: "px" }, lastScanMs: 900 })) &&
       /shut down cleanly/.test(B({ prevBoot: { at: 1000, deploy: "bbbbbbbb", bootId: "p0" }, lastShutdown: { at: 1500, signal: "SIGTERM", deploy: "bbbbbbbb-2222", bootId: "p0" }, lastScanMs: 900 })) &&
       /shut down cleanly/.test(B({ prevBoot: { at: 1000, deploy: "bbbbbbbb" }, lastShutdown: { at: 1500, signal: "SIGTERM", deploy: "bbbbbbbb-2222" }, lastScanMs: 900 })),
       "a shutdown just AFTER the previous process started, by the process before it, is not the previous process's: the record must carry its boot id, or its deploy id on older records");
  { const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
    H.ok(/_lastShutdown = \{ signal, at: Date\.now\(\), deploy: [^}]*bootId: HANDOFF\.BOOT_ID \}/.test(src) && !/_lastCrash = \{ (?!bootId: HANDOFF\.BOOT_ID)/.test(src), "shutdown and crash records carry the boot id of the process that wrote them"); }
  H.ok(/HANDOFF\.bootNote\(\{ prevBoot: state\._bootInfo,/.test(require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8")), "server.js reads the previous boot record before it writes its own");
}
H.ok(HO.overlapSuspected({ lastScan: now - 8000, lastCrash: { at: now - 1000 }, now }) === false, "it crashed -> no hold");
H.ok(HO.overlapSuspected({ lastScan: now - 5 * 60000, now }) === false && HO.overlapSuspected({ now }) === false, "no scan stamp in the last 4 minutes (night, weekend) -> no hold");
// 11/30: the stamp reaches Redis only with the 2-minute routine save, so a LIVE process's stamp is up to ~2 min old
H.ok(HO.overlapSuspected({ lastScan: now - 125000, now }) === true && HO.overlapSuspected({ lastScan: now - 111000, now }) === true, "the two 11/25 mid-session deploys (stamps 125 s and 111 s old) now hold");
H.ok(HO.STAMP_MAX_AGE_MS >= 2 * require(H.R("constants.js")).REDIS_SAVE_INTERVAL, "the alive window covers two routine state saves");
H.ok(HO.overlapSuspected({ lastScan: now - 8000, now, sameDeploy: true }) === false, "a restart of the SAME deploy has no second process -> never holds");
H.ok(HO.overlapSuspected({ lastScan: new Date(now - 3000).toISOString(), now }) === true, "accepts the ISO lastScan string state stores");

(async () => {
  // hold / waitReady / release
  H.ok(HO.isHeld() === false && (await HO.waitReady(10)) === true, "not held: waitReady resolves at once");
  HO.hold("test");
  const late = HO.waitReady(20), soon = HO.waitReady(5000);
  H.ok((await late) === false && HO.isHeld(), "held: waitReady times out (false) — callers then go ahead anyway");
  HO.release();
  H.ok((await soon) === true && !HO.isHeld(), "release() wakes every waiter");

  // waitForMark with a fake clock
  let t = 0; const clock = () => t, sleep = async (ms) => { t += ms; };
  let marks = [null, null, { bootId: HO.BOOT_ID, at: 1e12 }, { bootId: "other", at: 1 }, { bootId: "other", at: 1e12 }];
  let i = 0; const read = async () => marks[Math.min(i++, marks.length - 1)];
  const r = await HO.waitForMark({ read, bootAt: 1e12, maxMs: 90000, everyMs: 3000, sleep, now: clock });
  H.ok(r.ok && r.mark.bootId === "other" && r.waitedMs === 12000, "ignores no mark, its OWN mark and a stale mark; takes the other process's fresh one", JSON.stringify(r));
  t = 0; i = 0; marks = [null];
  const r2 = await HO.waitForMark({ read, bootAt: 1e12, maxMs: 9000, everyMs: 3000, sleep, now: clock });
  H.ok(!r2.ok && r2.waitedMs >= 9000, "no mark: gives up after the cap (killed without warning) and the caller proceeds");
  t = 0; const r3 = await HO.waitForMark({ read: async () => { throw new Error("redis down"); }, bootAt: 0, maxMs: 6000, everyMs: 3000, sleep, now: clock });
  H.ok(!r3.ok, "Redis errors while polling are survived (timeout path)");

  // write/read round trip through a fake Upstash
  const kv = {};
  const fake = async (url, opts = {}) => {
    if (/\/pipeline$/.test(url)) { const cmds = JSON.parse(opts.body); for (const c of cmds) if (c[0] === "set") kv[c[1]] = c[2]; return { json: async () => cmds.map(() => ({ result: "OK" })) }; }
    const m = url.match(/\/get\/(.+)$/); return { json: async () => ({ result: kv[decodeURIComponent(m[1])] ?? null }) };
  };
  const okW = await HO.writeMark(fake, "https://x", "tok", { signal: "SIGTERM", saved: true });
  const back = await HO.readMark(fake, "https://x", "tok");
  H.ok(okW && back && back.bootId === HO.BOOT_ID && back.signal === "SIGTERM" && back.saved === true && back.at > 0, "mark round-trips (SET with 15-min expiry, GET)", JSON.stringify(back));
  H.ok((await HO.writeMark(fake, "", "")) === false && (await HO.readMark(fake, "", "")) === null, "no Redis configured: no-ops");

  // wiring (source checks)
  const srv = H.read("server.js"), st = H.read("state.js");
  H.ok(/if \(isShuttingDown \|\| HANDOFF\.isHeld\(\)\) return;\s*\/\/ 11\/08: no scans/.test(srv), "scan loop: nothing while shutting down or held");
  H.ok(/if \(isShuttingDown \|\| HANDOFF\.isHeld\(\)\) return; SIP\.tick\(/.test(srv), "stocks sleeve clock: nothing while held");
  H.ok((srv.match(/await HANDOFF\.waitReady\(45000\);/g) || []).length === 3, "3:30 entry, 3:58 exit and 3:45 flatten crons WAIT for a hand-off (then go ahead) instead of skipping");
  H.ok(/const _wasHeld = HANDOFF\.isHeld\(\);/.test(srv) && /for \(let i = 1; i <= 3 && !_wasHeld; i\+\+\)/.test(srv) && /HANDOFF\.writeMark\(redisFetch, REDIS_URL, REDIS_TOKEN/.test(srv),
       "shutdown: a held process doesn't save its stale state; every process writes the mark after its save");
  const iSave = srv.indexOf("for (let i = 1; i <= 3 && !_wasHeld; i++)"), iMark = srv.indexOf("HANDOFF.writeMark(redisFetch");
  H.ok(iSave > 0 && iMark > iSave, "the mark is written AFTER the final state save");
  H.ok(/HANDOFF\.overlapSuspected\(\{ lastScan: _alive, lastShutdown: _ls, lastCrash: _lc, sameDeploy: !!_prevDep && _prevDep === _dep \}\)/.test(srv) && /Object\.assign\(state, fresh, keep\);/.test(srv) && /HANDOFF\.release\(\);/.test(srv),
       "boot: hold on a suspected overlap, reload state after the hand-off, then release");
  H.ok(/if \(require\('\.\/handoff'\)\.isHeld\(\)\) return;/.test(st), "redisSave: no Redis write while held");
  H.done();
})().catch(e => { console.log("  FAIL  harness error: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); process.exit(1); });
