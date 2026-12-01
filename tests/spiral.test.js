// 11/30: the loss-streak ("spiral") block must record when it started. It never did, so the scanner read its age as
// Infinity and cleared it on the next pass — "auto-cleared after Infinitymin" in every log since 10/20.
"use strict";
const H = require("./helpers"); H.quiet();
const ce = H.read("closeEngine.js"), sc = H.read("scanner.js");
H.ok(/state\._spiralActive = posType;[\s\S]{0,400}state\._spiralActiveSince = Date\.now\(\);/.test(ce), "closeEngine.js: activating the block stamps its start time");
H.ok(/state\._spiralActive = null; state\._spiralActiveSince = null;/.test(ce), "closeEngine.js: a win that breaks the streak clears the stamp too");
H.ok(/const _spiralAgeMin = state\._spiralActiveSince \? \(Date\.now\(\) - state\._spiralActiveSince\) \/ 60000 : Infinity;/.test(sc) && /if \(_spiralAgeMin >= SPIRAL_COOLDOWN_MIN\)/.test(sc), "scanner.js: the block's age is measured from that stamp against the cooldown");
// the same arithmetic the scanner does: a block set now is 0 minutes old (held); without a stamp it was Infinity (cleared at once)
const age = (since, now) => (since ? (now - since) / 60000 : Infinity), now = Date.now(), CD = require(H.R("constants.js")).SPIRAL_COOLDOWN_MIN;
H.ok(age(now, now) < CD && age(now - (CD + 1) * 60000, now) >= CD && age(undefined, now) === Infinity, `a stamped block holds for the ${CD}-minute cooldown, then clears; an unstamped one (the bug) clears immediately`);
H.done();
