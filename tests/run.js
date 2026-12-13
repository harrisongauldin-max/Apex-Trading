#!/usr/bin/env node
// tests/run.js — APEX regression suite runner (10/12).  Usage:  npm test   |   node tests/run.js [filter]
// Each *.test.js runs in its OWN process (module state is global in APEX, so tests must not share it).
// No network, no Redis, no Alpaca: tests mock the broker. Exit code is non-zero if anything fails.
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const filter = process.argv[2] || "";
const files = fs.readdirSync(dir).filter(f => f.endsWith(".test.js") && f.includes(filter)).sort();
// 12/12: on a weekend, holiday or half day, run every test as of the same clock time on the most recent full session
// (see tests/sessionClock.js). On a full session day nothing is shifted.
let shiftMs = 0;
try {
  const TT = require(path.join(dir, "..", "tradingTime.js"));
  const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  for (let i = 0; i <= 10; i++) { if (TT.sessionMinutes(etDay(Date.now() - i * 86400000)) === 390) { shiftMs = i * 86400000; break; } }
} catch (_) { shiftMs = 0; }
if (shiftMs) console.log(`(today is not a full session: tests run as of ${shiftMs / 86400000} day(s) ago)\n`);
let failed = 0, t0 = Date.now();
console.log(`APEX regression suite — ${files.length} file(s)\n`);
for (const f of files) {
  const s = Date.now();
  console.log(`▶ ${f}`);
  const r = spawnSync(process.execPath, [...(shiftMs ? ["-r", path.join(dir, "sessionClock.js")] : []), path.join(dir, f)], { cwd: path.join(dir, ".."), encoding: "utf8", timeout: 180000,
                      env: { ...process.env, NODE_NO_WARNINGS: "1", TZ: "UTC", APEX_TEST_SHIFT_MS: String(shiftMs) } });   // 11/08: Railway runs in UTC; date code assumes it
  const out = (r.stdout || "") + (r.status !== 0 && r.stderr ? r.stderr.split("\n").slice(0, 8).map(l => "  ! " + l).join("\n") : "");
  process.stdout.write(out.endsWith("\n") ? out : out + "\n");
  if (r.status !== 0) { failed++; console.log(`  ✗ ${f} FAILED${r.signal ? " (" + r.signal + ")" : ""}\n`); }
  else console.log(`  ✓ ${f} (${((Date.now() - s) / 1000).toFixed(1)}s)\n`);
}
console.log(`${failed ? "✗" : "✓"} ${files.length - failed}/${files.length} test files passed in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
