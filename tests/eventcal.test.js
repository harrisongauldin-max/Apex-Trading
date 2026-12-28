// 12/27: the event calendar held 2026 only, and every date after 12/31 tagged "nocal": no FOMC, CPI or jobs-report day on the
// agent's event clock, in the telemetry tape or on the dashboard from the first session of 2027. The 2027 dates were read on
// 12/27/2026 from the Federal Reserve's FOMC calendar and the two BLS release schedules. This file checks the table against
// itself and against the exchange calendar; it cannot check it against the sources.
"use strict";
const H = require("./helpers"); H.quiet();
const DC = require(H.R("dayContext.js")), TT = require(H.R("tradingTime.js")), A = require(H.R("agentSleeve.js"));
const dow = (d) => new Date(d + "T12:00:00Z").getUTCDay();
const days = (y) => { const o = []; for (let t = Date.parse(`${y}-01-01T12:00:00Z`); new Date(t).getUTCFullYear() === y; t += 864e5) o.push(new Date(t).toISOString().slice(0, 10)); return o; };

// 2026 is as it was
H.ok(DC.eventTags("2026-12-09") === "FOMC" && DC.eventTags("2026-12-08") === "preFOMC" && DC.eventTags("2026-12-10") === "CPI" && DC.eventTags("2026-12-04") === "NFP" && DC.eventTags("2026-12-18") === "QOPEX" && DC.eventTags("2026-12-28") === ""
  && DC.CAL[2026].FOMC.length === 8 && DC.CAL[2026].CPI.length === 12 && DC.CAL[2026].NFP.length === 12 && !DC.CAL[2026].FEDMTG,
  "2026: unchanged (12/9 FOMC, 12/8 the day before, 12/10 CPI, 12/4 jobs, 12/18 quarterly expiry, 12/28 nothing)");

// 2027 is loaded
const c = DC.CAL[2027], all27 = days(2027);
H.ok(!!c && all27.every(d => DC.eventTags(d) !== "nocal") && DC.eventTags("2027-01-04") === "" && DC.eventTags("2028-01-04") === "nocal", "2027: no date tags \"nocal\" any more (2028 still does, until its dates are loaded)");
H.ok(c.FOMC.join() === "2027-01-27,2027-03-17,2027-04-28,2027-06-09,2027-07-28,2027-09-15,2027-11-17" && c.FOMC.every(d => dow(d) === 3 && TT.sessionMinutes(d) === 390),
  "2027 FOMC: the seven decision days on the Fed's calendar, each a Wednesday and a full session (no December meeting is listed)");
H.ok(c.CPI.length === 12 && c.NFP.length === 12 && c.CPI.every((d, i) => +d.slice(5, 7) === i + 1 && TT.sessionMinutes(d) === 390) && c.NFP.every((d, i) => +d.slice(5, 7) === i + 1 && dow(d) === 5 && TT.sessionMinutes(d) === 390)
  && c.CPI.join() === "2027-01-13,2027-02-11,2027-03-10,2027-04-13,2027-05-12,2027-06-10,2027-07-14,2027-08-11,2027-09-14,2027-10-14,2027-11-10,2027-12-10"
  && c.NFP.join() === "2027-01-08,2027-02-05,2027-03-05,2027-04-02,2027-05-07,2027-06-04,2027-07-02,2027-08-06,2027-09-03,2027-10-08,2027-11-05,2027-12-03",
  "2027 CPI and jobs report: one a month, every one a full session, every jobs report a Friday");
H.ok(c.HOLIDAYS.slice().sort().join() === [...TT.HOLIDAYS].filter(d => d.startsWith("2027")).sort().join() && DC.CAL[2026].HOLIDAYS.slice().sort().join() === [...TT.HOLIDAYS].filter(d => d.startsWith("2026")).sort().join(),
  "the holiday lists agree with the exchange calendar in tradingTime.js, both years");
H.ok(DC.eventTags("2027-01-27") === "FOMC" && DC.eventTags("2027-01-26") === "preFOMC" && DC.eventTags("2027-01-13") === "CPI" && DC.eventTags("2027-01-08") === "NFP" && DC.eventTags("2027-01-15") === "OPEX" && DC.eventTags("2027-03-19") === "QOPEX"
  && DC.eventTags("2027-07-02") === "NFP" && DC.eventTags("2027-12-10") === "CPI" && DC.eventTags("2027-12-17") === "QOPEX",
  "2027 tags: 1/27 FOMC, 1/26 the day before, 1/13 CPI, 1/8 jobs, 1/15 monthly expiry, 3/19 and 12/17 quarterly");
H.ok(DC.monthlyOpex(2027, 6) === "2027-06-17" && DC.eventTags("2027-06-17") === "QOPEX" && DC.eventTags("2027-06-18") === "" && TT.sessionMinutes("2027-06-18") === 0,
  "June 2027: the third Friday (6/18) is a market holiday, so the quarterly expiry is Thursday 6/17");
// the October entry the Fed's page lists as a strategy meeting: on the calendar, not called a rate decision
H.ok(c.FEDMTG.join() === "2027-10-27" && DC.eventTags("2027-10-27") === "FEDMTG" && DC.eventTags("2027-10-26") === "" && !c.FOMC.includes("2027-10-27"),
  "10/27/2027 (listed as a Monetary Policy Strategy Meeting) carries its own tag: not FOMC, and no 'day before' on 10/26");
// what the agent is shown
const e27 = A.eventsOn("2027-01-27"), eOct = A.eventsOn("2027-10-27"), eJan = A.eventsOn("2027-01-08"), eNone = A.eventsOn("2027-01-04");
H.ok(JSON.stringify(e27) === JSON.stringify([{ what: "the FOMC rate decision (press conference 14:30)", at: 840 }]) && eJan.length === 1 && eJan[0].at === 510 && /jobs report/.test(eJan[0].what) && eNone.length === 0
  && eOct.length === 1 && eOct[0].at === null && /Monetary Policy Strategy Meeting \(no rate decision is listed for it\)/.test(eOct[0].what),
  "the agent's event clock: 1/27 the decision at 14:00, 1/8 the jobs report at 8:30, 10/27 a note with no time, an ordinary day nothing", JSON.stringify(eOct));
H.ok(TT.isOpenNow(Date.parse("2027-01-04T15:00:00Z")) && !TT.isOpenNow(Date.parse("2027-01-01T15:00:00Z")), "the first session of 2027 is Monday 1/4 (1/1 is closed)");
H.done();
