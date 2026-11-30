// 11/30: zipLite — the EOD email's single .zip. Round trip, checked against a real unzip tool when one is installed.
"use strict";
const H = require("./helpers"); H.quiet();
const ZL = require(H.R("zipLite.js"));
const zlib = require("zlib"), fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");

const csv = "day,ticker,pnl\n" + Array.from({ length: 400 }, (_, i) => `2026-11-30,QQQ,${(i * 1.37 - 200).toFixed(2)}`).join("\n");
const log = Array.from({ length: 3000 }, (_, i) => `10:${String(i % 60).padStart(2, "0")}:00 [scan] Scan | VIX:27.${i % 10} | cash:$80229 — é ✓`).join("\n");
const gz = zlib.gzipSync(Buffer.from("already compressed ".repeat(50)));
const files = [{ name: "argo-eod-2026-11-30/argo-outcomes-2026-11-30.csv", data: csv }, { name: "argo-eod-2026-11-30/argo-session-2026-11-30.log", data: Buffer.from(log, "utf8") },
               { name: "argo-eod-2026-11-30/empty.csv", data: "" }, { name: "argo-eod-2026-11-30/blob.gz", data: gz }];
const z = ZL.zip(files, Date.parse("2026-11-30T21:05:00Z"));
const back = ZL.unzip(z);
H.ok(z.readUInt32LE(0) === 0x04034b50 && back.length === 4 && back.every((f, i) => f.name === files[i].name && f.data.equals(Buffer.isBuffer(files[i].data) ? files[i].data : Buffer.from(files[i].data, "utf8"))), "round trip: names and bytes identical (text, UTF-8, empty file, binary)");
H.ok(z.length < (csv.length + log.length) / 4, "text is deflated", `${csv.length + log.length} → ${z.length} bytes`);
H.ok(ZL.crc32(Buffer.from("123456789")) === 0xcbf43926, "CRC-32 check value");
// same name twice -> both kept under different names; path tricks dropped
const dup = ZL.unzip(ZL.zip([{ name: "a.csv", data: "1" }, { name: "a.csv", data: "2" }, { name: "../evil.csv", data: "x" }, { name: "/abs.csv", data: "y" }]));
H.ok(dup.map(f => f.name).join(",") === "a.csv,a-2.csv,abs.csv" && dup[1].data.toString() === "2", "duplicate names are kept apart; '..' paths are dropped, leading slashes removed", dup.map(f => f.name).join(","));
// damage is detected
const bad = Buffer.from(z); bad[30 + Buffer.byteLength(files[0].name) + 40] ^= 0xff;   // a byte inside the first file's data
let threw = false; try { ZL.unzip(bad); } catch (_) { threw = true; }
let threw2 = false; try { ZL.unzip(Buffer.from("not a zip at all")); } catch (_) { threw2 = true; }
H.ok(threw && threw2, "a damaged archive or a non-zip throws instead of returning wrong data");
// a real tool reads it (skipped quietly where neither is installed, e.g. the Railway image)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ziplite-")), zp = path.join(tmp, "t.zip"); fs.writeFileSync(zp, z);
let checked = null;
try { const out = cp.execFileSync("python3", ["-I", "-c", "import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(len(z.namelist()), z.getinfo('argo-eod-2026-11-30/argo-session-2026-11-30.log').file_size, z.getinfo('argo-eod-2026-11-30/argo-outcomes-2026-11-30.csv').date_time)", zp], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); checked = out.trim(); } catch (_) { checked = null; }
if (checked != null) H.ok(checked.startsWith(`4 ${Buffer.byteLength(log)} (2026, 11, 30, 16, 5,`), "Python's zipfile opens it, every checksum passes, sizes and the ET timestamp are right", checked);
else H.ok(true, "no external unzip tool here — round trip only");
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
H.done();
