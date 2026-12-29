// 12/29 (12/28 review, fault 5): an option's days to expiry are calendar days from today's ET date. The old count,
// round((expiry at midnight UTC - the ET wall clock read as UTC) / 1 day), lost a day once the ET clock passed noon:
// at 14:23 ET on 12/28 the 12/31 contract read 2DTE, and a 3-day request matched one day further out.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs"), path = require("path");
const E = require(H.R("tradingTime.js")), X = require(H.R("execution.js"));
const RealDate = Date;
const at = (iso) => { const t = RealDate.parse(iso); global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } }; };
const old = (exp) => { const today = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" })); return Math.round((new Date(exp) - today) / 86400000); };
try {
  H.ok(E.calendarDTE("2026-12-31", "2026-12-28") === 3 && E.calendarDTE("2026-12-28", "2026-12-28") === 0 && E.calendarDTE("2027-01-04", "2026-12-28") === 7 && E.calendarDTE("2026-12-31T00:00:00Z", "2026-12-28") === 3 && E.calendarDTE("", "2026-12-28") === 0 && E.calendarDTE(null) === 0,
    "calendar days between two dates; a missing date counts 0");
  H.ok(E.calendarDTE("2027-03-12", "2027-03-05") === 7 && E.calendarDTE("2027-11-12", "2027-11-05") === 7, "a week that holds a clock change is still seven days");
  for (const [when, label] of [["2026-12-28T14:35:00Z", "9:35"], ["2026-12-28T16:59:00Z", "11:59"], ["2026-12-28T17:01:00Z", "12:01"], ["2026-12-28T19:23:00Z", "14:23"], ["2026-12-28T20:55:00Z", "15:55"]]) {
    at(when);
    H.ok(E.calendarDTE("2026-12-31") === 3 && E.calendarDTE("2026-12-28") === 0 && E.calendarDTE("2026-12-29") === 1, `at ${label} ET on 12/28 the 12/31 contract is 3 days out, today's is 0, tomorrow's is 1`);
  }
  at("2026-12-28T19:23:00Z"); H.ok(old("2026-12-31") === 2 && old("2026-12-29") === 0, "(the old count at 14:23 ET: 12/31 read 2 and tomorrow's contract read 0)");
  at("2026-12-28T15:00:00Z"); H.ok(old("2026-12-31") === 3, "(and before noon it was right, which is why the fault showed only in the afternoon)");
  at("2026-12-29T03:30:00Z"); H.ok(E.calendarDTE("2026-12-31") === 3, "late evening in New York is still that day, though it is already tomorrow in UTC");
  at("2026-07-06T19:23:00Z"); H.ok(E.calendarDTE("2026-07-09") === 3 && E.calendarDTE("2026-07-06") === 0, "the same in summer time");
  global.Date = RealDate;
  const src = fs.readFileSync(path.join(__dirname, "..", "execution.js"), "utf8"), fc = src.slice(src.indexOf("async function findContract("), src.indexOf("async function findContract(") + 9000);
  H.ok(/const aDTE = _calDTE\(a\.expiration_date\);/.test(fc) && /const bDTE = _calDTE\(b\.expiration_date\);/.test(fc) && /const expDTE = _calDTE\(c\.expiration_date\);/.test(fc) && !/new Date\([abc]\.expiration_date\) - today/.test(src),
    "contract selection orders equal strikes and applies its caps on calendar days");
  H.ok(X.calendarDTE === E.calendarDTE && E.calendarDTE("Dec 31, 2026", "2026-12-28") === 3 && E.calendarDTE("not a date", "2026-12-28", 30) === 30 && Number.isNaN(E.calendarDTE(undefined, "2026-12-28", NaN)), "one count for the whole option book; a date in another form is read, and one that cannot be read gives the caller's default");
  { const files = ["agent.js", "closeEngine.js", "exitEngine.js", "reconciler.js", "reporting.js", "execution.js"], bad = files.filter(f => /new Date\((pos|p|contract|[abc])\.(expDate|expiration_date)\) - /.test(fs.readFileSync(path.join(__dirname, "..", f), "utf8")) || /new Date\(expDate\) - new Date\(\)/.test(fs.readFileSync(path.join(__dirname, "..", f), "utf8")));
    const ex = fs.readFileSync(path.join(__dirname, "..", "exitEngine.js"), "utf8");
    H.ok(bad.length === 0 && /const dte       = Math\.max\(1, require\('\.\/tradingTime'\)\.calendarDTE\(pos\.expDate, null, NaN\)\);/.test(ex) && /const dteDaysLeft = pos\.expDate \? Math\.max\(0, require\('\.\/tradingTime'\)\.calendarDTE\(pos\.expDate, null, 30\)\) : 30;/.test(ex),
      "the exit engine, the close record, the reconciler and the reports use it too (they read a day short from 7 am ET: the day before expiry read 0 and escaped the expiry-urgency rule)", bad.join()); }
  H.ok(/contract\.expiration_date \? calendarDTE\(contract\.expiration_date\) : 0/.test(src) && !/new Date\(contract\.expiration_date\) - new Date\(\)/.test(src), "the cached contract's age check uses the same count");
} catch (e) { global.Date = RealDate; H.ok(false, "expirydays.test crashed: " + (e && e.stack || e)); }
H.done();
