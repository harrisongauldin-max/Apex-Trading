// tests/sessionClock.js — preloaded by tests/run.js on a day the market is closed or closes early (12/12).
// Four test files drive the REAL entry engine, which refuses option entries unless today is a full session (the 11/25
// calendar rule). Run on a Saturday they failed for that reason alone. With APEX_TEST_SHIFT_MS set, every "now" in the test
// process is moved back by that many milliseconds, to the same clock time on the most recent full session. Production
// never loads this file.
"use strict";
const SHIFT = +process.env.APEX_TEST_SHIFT_MS || 0;
if (SHIFT) {
  const RealDate = Date;
  class SessionDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() - SHIFT); else super(...a); }
    static now() { return RealDate.now() - SHIFT; }
  }
  global.Date = SessionDate;
}
