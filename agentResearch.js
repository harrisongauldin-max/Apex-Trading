"use strict";
// agentResearch.js — what a desk can read about a company (12/30, the desk, phase 2).
//
// WHY: until now the agent saw prices, one feed's headlines, and whether a stock reports today. A trader's thesis about a
// company starts from more than that: what the company is, how its last reports went against what was expected, when it
// reports next, where the analysts who cover it stand, and what has been written about it since yesterday.
//
// SOURCE: Finnhub, the key already set for the earnings calendar (free plan, 60 calls a minute). One "file" per stock:
//   company   /stock/profile2          name, industry, market value
//   metric    /stock/metric            52-week high and low, beta
//   earnings  /stock/earnings          the last four reports: EPS against the estimate
//   next      /calendar/earnings       the next report date, asked 30 days ahead (the free plan's calendar reaches about a month)
//   analysts  /stock/recommendation    how many analysts say buy / hold / sell, by month (not day-of changes)
//   grades    /stock/upgrade-downgrade single upgrades and downgrades. May not be on the free plan: asked once, and if the
//                                      answer is 401/403 it is marked off for the day and the agent is told so.
//   news      /company-news            headlines with the source's own summary, since the session before
//
// WHAT IT IS NOT: no revenue or guidance figures, no price targets, no transcripts, no economic releases (all paid).
// Everything here that is text (names, headlines, summaries) is outside text: it is clipped, stripped of control
// characters, and handed to the model as data under a key that says so.
//
// This file does no trading and holds no state: parsers, one paced reader, and the two views. agentSleeve.js owns the
// queue, the day's files and where they are shown.

const ENDPOINTS = ["company", "metric", "earnings", "next", "analysts", "grades", "news"];
const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;
const text = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

// the request for each part. `day` is today's ET date, `from` the session before it.
const PATHS = {
  company:  (k) => `/stock/profile2?symbol=${encodeURIComponent(k)}`,
  metric:   (k) => `/stock/metric?symbol=${encodeURIComponent(k)}&metric=all`,
  earnings: (k) => `/stock/earnings?symbol=${encodeURIComponent(k)}&limit=4`,
  next:     (k, day) => `/calendar/earnings?from=${day}&to=${addDays(day, 30)}&symbol=${encodeURIComponent(k)}`,
  analysts: (k) => `/stock/recommendation?symbol=${encodeURIComponent(k)}`,
  grades:   (k) => `/stock/upgrade-downgrade?symbol=${encodeURIComponent(k)}`,
  news:     (k, day, from) => `/company-news?symbol=${encodeURIComponent(k)}&from=${from || day}&to=${day}`,
};

// ---------- parsers: each takes the response body and returns the part, or null when the body does not carry it ----------
function parseCompany(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const name = text(b.name, 48), industry = text(b.finnhubIndustry, 40), cap = num(b.marketCapitalization);   // in millions of dollars
  if (!name && !industry && cap == null) return null;
  return { name: name || null, industry: industry || null, cap_bn: cap != null && cap > 0 ? (cap >= 10000 ? Math.round(cap / 1000) : r1(cap / 1000)) : null };
}
function parseMetric(b) {
  const m = b && typeof b === "object" && b.metric && typeof b.metric === "object" ? b.metric : null;
  if (!m) return null;
  const hi = num(m["52WeekHigh"]), lo = num(m["52WeekLow"]), beta = num(m.beta);
  if (!(hi > 0) && !(lo > 0) && beta == null) return null;
  return { hi52: hi > 0 ? r2(hi) : null, lo52: lo > 0 ? r2(lo) : null, beta: beta != null ? r2(beta) : null };
}
function parseEarnings(b) {
  if (!Array.isArray(b)) return null;
  // 12/31: a row with an estimate and no actual is the quarter still to be reported (12/30: NVDA's newest row was dated the next day
  // and read as a report). Only reported quarters are kept. `period` is the fiscal quarter's END, not the day it was reported.
  const rows = b.filter(x => x && isDate(x.period) && num(x.actual) != null).sort((a, c) => (a.period < c.period ? 1 : -1)).slice(0, 4)
    .map(x => { const a = num(x.actual), e = num(x.estimate), sp = num(x.surprisePercent);
      return { period: x.period, actual: a != null ? r2(a) : null, estimate: e != null ? r2(e) : null,
               surprise_pct: sp != null ? r1(sp) : a != null && e != null && Math.abs(e) > 1e-9 ? r1((a - e) / Math.abs(e) * 100) : null }; });
  return rows;                                                         // [] is an answer: no reports on file
}
// the next report on or after `day` -> { date, hour } | { none: true } (the calendar answered and has no date inside its reach)
function parseNext(b, day, sym) {
  const rows = b && typeof b === "object" && Array.isArray(b.earningsCalendar) ? b.earningsCalendar : null;
  if (!rows) return null;
  const mine = rows.filter(x => x && x.symbol === sym && isDate(x.date) && x.date >= day).sort((a, c) => (a.date < c.date ? -1 : 1))[0];
  if (!mine) return { none: true };
  const hr = String(mine.hour || "").toLowerCase();
  return { date: mine.date, hour: hr === "bmo" || hr === "amc" || hr === "dmh" ? hr : null };
}
function parseAnalysts(b) {
  if (!Array.isArray(b)) return null;
  const rows = b.filter(x => x && isDate(x.period)).sort((a, c) => (a.period < c.period ? 1 : -1));
  if (!rows.length) return { none: true };
  const one = (x) => ({ month: x.period.slice(0, 7), buy: (num(x.strongBuy) || 0) + (num(x.buy) || 0), hold: num(x.hold) || 0, sell: (num(x.sell) || 0) + (num(x.strongSell) || 0) });
  const now = one(rows[0]);
  return rows[1] ? Object.assign(now, { before: one(rows[1]) }) : now;
}
// single rating changes in the last `days` days -> [{ date, firm, action, from, to }] newest first
function parseGrades(b, nowMs, days = 30, max = 3) {
  if (!Array.isArray(b)) return null;
  return b.filter(x => x && num(x.gradeTime) != null && x.gradeTime * 1000 <= nowMs + 86400000 && x.gradeTime * 1000 >= nowMs - days * 86400000)
    .sort((a, c) => c.gradeTime - a.gradeTime).slice(0, max)
    .map(x => ({ date: new Date(x.gradeTime * 1000).toISOString().slice(0, 10), firm: text(x.company, 28) || null, action: text(x.action, 12) || null, from: text(x.fromGrade, 18) || null, to: text(x.toGrade, 18) || null }));
}
// headlines since `sinceMs`, newest first, one per headline text -> [{ t, source, headline, summary }]
function parseNews(b, sinceMs, nowMs, max = 5, o = {}) {
  if (!Array.isArray(b)) return null;
  const seen = new Set(), out = [];
  for (const x of b.filter(z => z && num(z.datetime) != null && text(z.headline, 10)).sort((a, c) => c.datetime - a.datetime)) {
    const t = x.datetime * 1000; if (t < sinceMs || t > nowMs + 600000) continue;
    const h = text(x.headline, o.headLen || 140), key = h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); if (!key || seen.has(key)) continue;
    seen.add(key);
    const sum = text(x.summary, o.sumLen || 260);
    out.push({ t, source: text(x.source, 24) || null, headline: h, summary: sum && sum.toLowerCase() !== h.toLowerCase() ? sum : null });
    if (out.length >= max) break;
  }
  return out;
}
const PARSE = {
  company: (b) => parseCompany(b), metric: (b) => parseMetric(b), earnings: (b) => parseEarnings(b), next: (b, c) => parseNext(b, c.day, c.sym),
  analysts: (b) => parseAnalysts(b), grades: (b, c) => parseGrades(b, c.now), news: (b, c) => parseNews(b, c.since, c.now, c.newsMax),
};

// ---------- the reader ----------
// one part of one file -> { status: "ok" | "denied" | "limit" | "fail", value }. Never throws.
async function readPart(fin, name, c) {
  let r = null;
  try { r = await fin(PATHS[name](c.sym, c.day, c.from)); } catch (_) { return { status: "fail" }; }
  const st = r && r.status;
  if (st === 401 || st === 403) return { status: "denied" };
  if (st === 429) return { status: "limit" };
  if (st !== 200) return { status: "fail" };
  // the free plan answers some paid endpoints with 200 and a message in place of the data
  if (r.body && typeof r.body === "object" && !Array.isArray(r.body) && typeof r.body.error === "string") return { status: /access|premium|plan|permission|subscri/i.test(r.body.error) ? "denied" : /limit/i.test(r.body.error) ? "limit" : "fail" };
  let v = null; try { v = PARSE[name](r.body, c); } catch (_) { v = null; }
  return v == null ? { status: "fail" } : { status: "ok", value: v };
}
// A whole file for one stock. opt: { day, from (the session before), now (ms), since (ms: news from here), newsMax, off: {} (parts not on
// this plan, kept by the caller for the day), only: [parts] | undefined, pause: async (ms) => void, pace (ms between calls),
// limitWait (ms after a 429), alive: () => bool }.
// -> { sym, at, <parts that answered>, miss: [parts that failed], stopped?: "limit" | "aborted" }. A part marked off is neither read nor missed.
async function buildFile(fin, sym, opt) {
  const c = { sym, day: opt.day, from: opt.from, now: opt.now, since: opt.since, newsMax: opt.newsMax || 5 };
  const file = { sym, at: opt.now, miss: [] }, pause = opt.pause || (async () => {}), alive = opt.alive || (() => true);
  let first = true, limits = 0;
  for (const name of (opt.only || ENDPOINTS)) {
    if (opt.off && opt.off[name]) continue;
    if (!alive()) { file.stopped = "aborted"; break; }
    if (!first) await pause(opt.pace || 0);
    first = false;
    let r = await readPart(fin, name, c);
    if (r.status === "limit") {
      limits++; await pause(opt.limitWait || 0);
      if (!alive()) { file.stopped = "aborted"; break; }
      r = await readPart(fin, name, c);
      if (r.status === "limit") { file.miss.push(name); file.stopped = "limit"; break; }
    }
    if (r.status === "ok") file[name] = r.value;
    else if (r.status === "denied") { if (opt.off) opt.off[name] = "not on this data plan"; }
    else file.miss.push(name);
  }
  if (limits) file.limits = limits;
  return file;
}
// did the file get anything at all
const hasAny = (f) => !!f && ENDPOINTS.some(k => f[k] != null);

// ---------- the views ----------
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monWord = (ym) => { const i = +String(ym).slice(5, 7) - 1; return MON[i] || ym; };
const capWord = (bn) => (bn == null ? null : bn >= 1000 ? `$${r2(bn / 1000)} trillion` : bn >= 1 ? `$${bn} billion` : `$${Math.round(bn * 1000)} million`);
const hourWord = { bmo: "before the open", amc: "after the close", dmh: "during market hours" };
// One short row for a table. x: { day, sessionsUntil: (date) => n | null, last: price | null }.
function rowOf(f, x = {}) {
  if (!hasAny(f)) return null;
  const o = { symbol: f.sym };
  if (f.company) o.company = [f.company.name, f.company.industry, capWord(f.company.cap_bn)].filter(Boolean).join(", ") || undefined;
  if (f.metric && x.last > 0 && f.metric.hi52 > 0 && f.metric.lo52 > 0 && f.metric.hi52 > f.metric.lo52)
    o.in_52wk_range_0_to_1 = r2(Math.min(1, Math.max(0, (x.last - f.metric.lo52) / (f.metric.hi52 - f.metric.lo52))));
  if (f.metric && f.metric.beta != null) o.beta = f.metric.beta;
  if (f.next) {
    if (f.next.none) o.next_report = "none on the calendar in the next 30 days";
    else { const n = x.sessionsUntil ? x.sessionsUntil(f.next.date) : null;
      o.next_report = f.next.date === x.day ? `TODAY${f.next.hour ? " " + hourWord[f.next.hour] : " (time not given)"}` : `${f.next.date}${f.next.hour ? " " + hourWord[f.next.hour] : ""}${n != null ? ` (${n} session${n === 1 ? "" : "s"} away)` : ""}`; }
  }
  if (f.earnings && f.earnings.length) { o.last_reported_quarter_ended = f.earnings[0].period; o.eps_surprise_pct_last_reports_newest_first = f.earnings.map(e => e.surprise_pct); }
  if (f.analysts && !f.analysts.none) {
    const a = f.analysts, b = a.before;
    o.analysts = `${a.buy} buy, ${a.hold} hold, ${a.sell} sell (${monWord(a.month)})` + (b && (b.buy !== a.buy || b.hold !== a.hold || b.sell !== a.sell) ? `; ${monWord(b.month)}: ${b.buy}/${b.hold}/${b.sell}` : b ? "; unchanged from the month before" : "");
  }
  if (f.grades && f.grades.length) o.rating_changes_last_30d = f.grades.map(g => [g.date, g.firm, g.action, g.from && g.to ? `${g.from} to ${g.to}` : g.to || g.from].filter(Boolean).join(" "));
  return o;
}
// the row plus what has been written. hm: (ms) => "12/29 16:05" in ET
function fullOf(f, x = {}) {
  const o = rowOf(f, x); if (!o) return null;
  if (f.earnings && f.earnings.length) o.last_reports = f.earnings.map(e => ({ quarter_ending: e.period, eps: e.actual, expected: e.estimate, surprise_pct: e.surprise_pct }));
  if (f.news) o.news_untrusted = f.news.map(n => ({ at: x.hm ? x.hm(n.t) : new Date(n.t).toISOString().slice(0, 16), source: n.source || undefined, headline: n.headline, summary: n.summary || undefined }));
  if (f.miss && f.miss.length) o.could_not_be_read = f.miss;
  return o;
}
// one short phrase for a table of names in play: "Biotechnology, $900 million; reports TODAY after the close"
function tagOf(f, x = {}) {
  if (!hasAny(f)) return null;
  const a = f.company ? [f.company.industry, capWord(f.company.cap_bn)].filter(Boolean).join(", ") : "";
  let b = "";
  if (f.next && !f.next.none) { const n = x.sessionsUntil ? x.sessionsUntil(f.next.date) : null; if (f.next.date === x.day) b = `reports TODAY${f.next.hour ? " " + hourWord[f.next.hour] : ""}`; else if (n != null && n <= 5) b = `reports in ${n} session${n === 1 ? "" : "s"}`; }
  return [a, b].filter(Boolean).join("; ") || null;
}

module.exports = { ENDPOINTS, PATHS, parseCompany, parseMetric, parseEarnings, parseNext, parseAnalysts, parseGrades, parseNews, readPart, buildFile, hasAny, rowOf, fullOf, tagOf, capWord, text, addDays };
