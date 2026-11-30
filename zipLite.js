// zipLite.js — 11/30 (Harrison): one .zip for the EOD email instead of 10-15 separate attachments.
// A plain ZIP writer (deflate, no zip64, no encryption) on Node's built-in zlib — no dependency added. Files are small
// (a day's CSVs and the session log, a few MB at most), so everything is built in memory.
// unzip() reads back what zip() writes (and ordinary deflate/stored zips); the tests use it and so can a route.
"use strict";
const zlib = require("zlib");

let _table = null;
function crc32(buf) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;        // Node 20.15+ / 22.2+
  if (!_table) { _table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; _table[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = _table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// DOS date/time fields from wall-clock parts { y, mo, d, h, mi, s }
function dosStamp(p) {
  const time = ((p.h & 31) << 11) | ((p.mi & 63) << 5) | ((p.s >> 1) & 31);
  const date = ((Math.max(0, p.y - 1980) & 127) << 9) | ((p.mo & 15) << 5) | (p.d & 31);
  return { time, date };
}
function etParts(ms) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms));
  const g = (t) => +f.find(x => x.type === t).value;
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
}

// files: [{ name: "folder/file.csv", data: Buffer | string }]  ->  Buffer (.zip). File times are ET wall-clock.
function zip(files, nowMs = Date.now()) {
  const { time, date } = dosStamp(etParts(nowMs));
  const locals = [], centrals = []; let offset = 0;
  const seen = new Set();
  for (const f of files || []) {
    if (!f || !f.name) continue;
    let name = String(f.name).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!name || name.split("/").includes("..")) continue;
    for (let k = 2; seen.has(name); k++) name = String(f.name).replace(/(\.[^./]+)?$/, `-${k}$1`);   // never two entries with one name
    seen.add(name);
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data == null ? "" : f.data), "utf8");
    const def = zlib.deflateRawSync(raw, { level: 9 });
    const stored = def.length >= raw.length;                 // already-compressed data: store it
    const body = stored ? raw : def, nm = Buffer.from(name, "utf8"), crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);   // 0x0800: names are UTF-8
    lh.writeUInt16LE(stored ? 0 : 8, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(stored ? 0 : 8, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nm.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, body); centrals.push(ch, nm);
    offset += 30 + nm.length + body.length;
  }
  const cd = Buffer.concat(centrals), n = centrals.length / 2;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, end]);
}

// Buffer (.zip) -> [{ name, data: Buffer }]. Throws on a damaged archive (bad signature or checksum).
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip (no end record)");
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString("utf8");
    if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error("bad local header: " + name);
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), body = buf.slice(start, start + csize);
    const data = method === 0 ? Buffer.from(body) : method === 8 ? zlib.inflateRawSync(body) : null;
    if (!data) throw new Error(`unsupported compression (${method}): ${name}`);
    if (data.length !== usize || crc32(data) !== crc) throw new Error("checksum mismatch: " + name);
    if (!name.endsWith("/")) out.push({ name, data });
    p += 46 + nl + xl + cl;
  }
  return out;
}

module.exports = { zip, unzip, crc32 };
