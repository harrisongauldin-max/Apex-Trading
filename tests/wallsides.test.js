// 12/23 (Harrison: "fix these" — "SPY's call wall below its put wall in the option book's telemetry").
// What the code does: the call wall is the heaviest call strike (|gamma| x OI over the future expiries) and the put wall the
// heaviest put strike, wherever the price is. Gamma is largest at the money, so after a fast move both sit next to the price
// and either can be on the far side of it: 12/22, SPY 724.7-729 all day, call wall 725, put wall 730. The fades are built on
// that definition and refuse a wall the price is already through (10/14), so it is left as it is. What changes:
//   - the log says where each wall is and what the heaviest strike on the near side is;
//   - the agent, which was sent the two walls as bare numbers, is told when one is on the far side of the price;
//   - the near-side walls (heaviest call strike at or above the price, heaviest put strike at or below it) are computed, read by
//     no rule, and a fade the rule declined that it would have taken at a near-side wall is marked in the gate-shadow ledger.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const GEX = require(H.R("gex.js"));
const { evaluateMRFade, sideWallShadow, MR } = require(H.R("mrStrategy.js"));
const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol == null ? 0.0011 : tol);
const row = (strike, gamma, oi, o) => Object.assign({ strike, gamma, oi, iv: 0.15, T: 5 / 365, exp: "2026-12-28" }, o || {});

(async () => {
  try {
    // =============== the walls, as on 12/22 ===============
    // calls: 725 heaviest, then 735, 730; puts: 730 heaviest, then 720, 725
    const C = [row(720, 0.02, 3000), row(725, 0.06, 9000), row(730, 0.05, 4000), row(735, 0.03, 8000), row(740, 0.01, 9000)];
    const Pt = [row(715, 0.01, 9000), row(720, 0.03, 8000), row(725, 0.05, 3000), row(730, 0.06, 9000), row(735, 0.02, 2000)];
    const g = GEX.computeGEX(C, Pt, 727);
    H.ok(g.callWall === 725 && g.putWall === 730 && near(g.distCallWallPct, (725 - 727) / 727 * 100) && near(g.distPutWallPct, (730 - 727) / 727 * 100),
      "the walls the fades use are unchanged: the heaviest call strike and the heaviest put strike, wherever the price is (725 and 730 with the price at 727)", JSON.stringify([g.callWall, g.putWall]));
    H.ok(g.callWallUp === 735 && g.putWallDn === 720 && near(g.distCallWallUpPct, (735 - 727) / 727 * 100) && near(g.distPutWallDnPct, (720 - 727) / 727 * 100),
      "measured beside them: the heaviest call strike at or above the price (735) and the heaviest put strike at or below it (720)", JSON.stringify([g.callWallUp, g.putWallDn]));
    { const s = GEX.wallSides(g, 727);
      H.ok(s.call === "below" && s.put === "above" && s.crossed === true, "wallSides: the price is through both, and the call wall is under the put wall", JSON.stringify(s)); }
    // an ordinary book: nothing to tell apart
    { const g2 = GEX.computeGEX(C, Pt, 722.5), g3 = GEX.computeGEX([row(735, 0.05, 9000), row(725, 0.02, 100)], [row(720, 0.05, 9000), row(730, 0.02, 100)], 727), s3 = GEX.wallSides(g3, 727);
      H.ok(g3.callWall === 735 && g3.callWallUp === 735 && g3.putWall === 720 && g3.putWallDn === 720 && s3.call === "above" && s3.put === "below" && s3.crossed === false, "call wall above the price and put wall below it: the near-side walls are the same strikes", JSON.stringify([g3.callWallUp, g3.putWallDn, s3]));
      H.ok(g2.callWallUp === 725 && g2.putWallDn === 720 && g2.callWall === 725 && g2.putWall === 730, "they follow the price: at 722.5 the heaviest call strike above is 725 itself", JSON.stringify([g2.callWallUp, g2.putWallDn])); }
    // a strike exactly at the price counts on both sides; no strike on a side gives null, not a guess
    { const a = GEX.computeGEX(C, Pt, 725), b = GEX.computeGEX(C, Pt, 745), c = GEX.computeGEX(C, Pt, 710), sA = GEX.wallSides(a, 725);
      H.ok(a.callWallUp === 725 && a.distCallWallUpPct === 0 && sA.call === "at" && a.putWallDn === 720 && b.callWallUp === null && b.distCallWallUpPct === null && b.putWallDn === 730 && c.putWallDn === null && c.callWallUp === 725,
        "a strike exactly at the price is on the near side; with no strike on a side the near-side wall is null", JSON.stringify([a.callWallUp, a.putWallDn, b.callWallUp, b.putWallDn, c.callWallUp, c.putWallDn])); }
    // 0DTE rows stay out of all four, as before
    { const z = GEX.computeGEX(C.concat([row(728, 0.5, 90000, { z0: true })]), Pt.concat([row(726, 0.5, 90000, { z0: true })]), 727);
      H.ok(z.callWall === 725 && z.putWall === 730 && z.callWallUp === 735 && z.putWallDn === 720, "same-day rows are left out of the walls and of the near-side walls", JSON.stringify([z.callWall, z.putWall, z.callWallUp, z.putWallDn])); }
    // nothing else in the reading moved
    { const keys = ["netGEX", "netGexM", "regime", "netGexNearM", "regimeNear", "nExpiries", "net0dteM", "regimeEx0", "n0dte", "flipLevel", "distFlipPct", "flipNote", "nStrikes"];
      H.ok(keys.every(k => k in g) && g.regime === (g.netGEX >= 0 ? "pos" : "neg") && g.nStrikes === 10, "the rest of the reading is as it was (regime, net gamma, flip, counts)");
      H.ok(GEX.wallSides(null, 727).call === null && GEX.wallSides(g, 0).crossed === false && GEX.wallSides({ callWall: null, putWall: 730 }, 727).call === null && GEX.wallSides({ callWall: null, putWall: 730 }, 727).crossed === false, "wallSides: no reading, no price or a missing wall gives nulls, never a throw"); }
    // the hysteresis still holds only the walls in use, and leaves the near-side strikes alone
    { const st = {}, h = GEX.applyWallHysteresis(st, "SPY", GEX.computeGEX(C, Pt, 727), 727, 6);
      H.ok(h.callWall === 725 && h.callWallRaw === 725 && h.callWallUp === 735 && h.putWallDn === 720, "wall hysteresis passes the near-side strikes through untouched"); }

    // =============== the fade rule reads none of it ===============
    const call = { rsi: 22, vwapPct: -0.6, cvdSlope: 5 }, put = { rsi: 70, vwapPct: 0.6, cvdSlope: -5 };
    const gx = (o) => Object.assign({ regime: "pos", putWall: 730, callWall: 725 }, o);
    const dist = (w, px) => (w - px) / px * 100;
    { const px = 727.5, base = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px) });
      const a = evaluateMRFade({ ...call }, base, px), b = evaluateMRFade({ ...call }, Object.assign({}, base, { putWallDn: 727, callWallUp: 728, distPutWallDnPct: dist(727, px), distCallWallUpPct: dist(728, px) }), px);
      H.ok(!a.fire && JSON.stringify(a) === JSON.stringify(b), "evaluateMRFade gives the same answer with and without the near-side walls on the reading: no rule reads them", a.reason); }

    // =============== the shadow ===============
    // (1) the rule's put wall is 0.34% above the price: no wall near. The heaviest put strike below is 727, 0.07% under the price.
    { const px = 727.5, gg = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px), putWallDn: 727, callWallUp: 735 }), sig = { ...call };
      const real = evaluateMRFade({ ...call }, gg, px), sh = sideWallShadow(sig, gg, px);
      H.ok(!real.fire && sh && sh.side === "call" && sh.wall === 727 && sh.ruleWall === 730 && near(sh.distPct, dist(727, px)) && sh.declined === "no-wall-near" && sh.neg === false,
        "declined because its put wall is on the far side and out of reach: it would have fired at the heaviest put strike below the price, and the shadow says so", JSON.stringify([real.reason, sh]));
      H.ok(!("cvdExhaust" in sig) && gg.putWall === 730 && gg.callWall === 725, "the shadow changes neither the signals nor the reading it was given"); }
    // (2) the price is just through the rule's put wall: "wall already broken"
    { const px = 729.5, gg = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px), putWallDn: 729, callWallUp: 735 });
      const real = evaluateMRFade({ ...call }, gg, px), sh = sideWallShadow({ ...call }, gg, px);
      H.ok(/wall already broken/.test(real.reason) && sh && sh.declined === "wall-broken" && sh.wall === 729 && sh.ruleWall === 730, "declined as a broken wall: marked as such, with the near-side strike it would have used", JSON.stringify(sh)); }
    // (3) the mirror: a put fade with the call wall under the price
    { const px = 727.5, gg = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px), putWallDn: 720, callWallUp: 728 });
      const sh = sideWallShadow({ ...put }, gg, px);
      H.ok(sh && sh.side === "put" && sh.wall === 728 && sh.ruleWall === 725 && sh.distPct > 0 && sh.declined === "no-wall-near", "a put fade: the heaviest call strike above the price (728) where the rule's call wall (725) is underneath", JSON.stringify(sh)); }
    // (4) nothing to record
    { const px = 727.5, far = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px), putWallDn: 720, callWallUp: 735 });
      const same = { regime: "pos", putWall: 727, callWall: 735, distPutWallPct: dist(727, px), distCallWallPct: dist(735, px), putWallDn: 727, callWallUp: 735 };
      const okg = gx({ distPutWallPct: dist(730, px), distCallWallPct: dist(725, px), putWallDn: 727, callWallUp: 735 });
      H.ok(sideWallShadow({ ...call }, far, px) === null, "the near-side strike is out of reach too: nothing");
      H.ok(evaluateMRFade({ ...call }, same, px).fire && sideWallShadow({ ...call }, same, px) === null, "the rule fired: nothing");
      H.ok(sideWallShadow({ rsi: 45, vwapPct: -0.6 }, okg, px) === null && sideWallShadow({ rsi: 22, vwapPct: -0.05 }, okg, px) === null, "no extreme, or not stretched from VWAP: nothing (the other gates are the rule's own)");
      H.ok(sideWallShadow({ ...call }, Object.assign({}, okg, { regime: "neg" }), px) === null, "negative gamma (fades off there): nothing");
      H.ok(sideWallShadow({ ...call }, null, px) === null && sideWallShadow({ ...call }, okg, 0) === null && sideWallShadow({ ...call }, gx({ distPutWallPct: 0.3, distCallWallPct: -0.3 }), px) === null && sideWallShadow({ rsi: null, vwapPct: null }, okg, px) === null, "no reading, no price, no near-side strikes or no signals: nothing, never a throw");
      const NEG = { ...MR, NEG_GAMMA_FADE: true }, ng = Object.assign({}, okg, { regime: "neg" });
      const n1 = sideWallShadow({ ...call }, ng, px, NEG), n2 = sideWallShadow({ ...call, cvdSlope: -5 }, ng, px, NEG);
      H.ok(n1 && n1.neg === true && n2 === null, "with negative-gamma fades switched on, the shadow keeps that path's own condition (flow exhausted) and marks the row", JSON.stringify([n1, n2])); }

    // =============== where it is wired ===============
    { const sc = fs.readFileSync(H.R("scanner.js"), "utf8"), i = sc.indexOf('recordGateShadow("mr-fade-side-wall"'), blk = sc.slice(sc.lastIndexOf("recordStandDown(\"mrf\", _mrDec.reason)", i), sc.indexOf("} catch (_swErr)", i));
      H.ok(i > 0 && /MRSTRAT\.sideWallShadow/.test(blk) && !/executeTrade|_mrFade\s*=/.test(blk) && /measure-only — no trade/.test(blk), "scanner: a declined fade that would fire at a near-side wall goes to the gate-shadow ledger; the block places no order and tags no trade");
      H.ok(/\| walls call \$\{_g\.callWall \?\? "n\/a"\}/.test(sc) && /price is THROUGH it; heaviest call strike above/.test(sc) && /price is THROUGH it; heaviest put strike below/.test(sc) && /call wall under put wall/.test(sc) && /_gxPrev\.side !== _gxSide && \(Date\.now\(\) - _gxPrev\.at\) >= 60000/.test(sc),
        "scanner: the [GEX] line prints both walls and says when the price is through one; a change of side is logged at most once a minute");
      const ms = fs.readFileSync(H.R("mrStrategy.js"), "utf8"), ev = ms.slice(ms.indexOf("function evaluateMRFade"), ms.indexOf("function sideWallShadow"));
      H.ok(!/callWallUp|putWallDn/.test(ev) && !/callWallUp|putWallDn/.test(fs.readFileSync(H.R("exitEngine.js"), "utf8")), "evaluateMRFade and the exit engine do not mention the near-side walls"); }

    // =============== what the agent is told ===============
    { const A = require(H.R("agentSleeve.js")); A.CFG._pollMs = 0; A.CFG.OPT_TEST = null;
      const DAY = "2026-12-11", { world } = require("./agentworld")(A, DAY);
      const hold = { orders: [], options_open: [], option_exits: [], options_close: [], triggers: [], option_triggers: [], exits: [], triggers_keep: true, reason: "wait", passed: [], overnight: [], alarms: [], notebook: "" };
      const dg = async (gex) => { A._reset(); const w = world({ script: () => hold }); w.preBars = true; w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] }; w.state._gexNow = { SPY: gex }; await w.run(540, 581); const c = w.modelCalls.find(x => x.packet && x.packet.time_et === "9:40"); return c && c.packet.dealer_gamma; };
      const a = await dg({ regime: "pos", netGexM: 3137, callWall: 715, putWall: 725, flipLevel: 716, distCallWallPct: -0.694, distPutWallPct: 0.694, callWallUp: 722, putWallDn: 718 });
      H.ok(a && a.call_wall === 715 && a.put_wall === 725 && /the price is 0\.69% ABOVE the call wall: it is not resistance overhead; the heaviest call strike above the price is 722/.test(a.call_wall_note) && /the price is 0\.69% BELOW the put wall: it is not support underneath; the heaviest put strike below the price is 718/.test(a.put_wall_note),
        "the agent: both walls on the far side of the price, as on 12/22: each number now comes with a note saying so and naming the heaviest strike on the near side", JSON.stringify(a));
      const b = await dg({ regime: "pos", netGexM: 3137, callWall: 725, putWall: 715, flipLevel: 716, distCallWallPct: 0.694, distPutWallPct: -0.694, callWallUp: 725, putWallDn: 715 });
      H.ok(b && b.call_wall === 725 && b.put_wall === 715 && !("call_wall_note" in b) && !("put_wall_note" in b) && Object.keys(b).join() === "apex_regime,net_gamma_usd_m,call_wall,put_wall,flip_level", "the agent: walls on their usual sides: the reading is exactly as it was", JSON.stringify(b));
      const c = await dg({ regime: "neg", netGexM: -3210.4 }), d = await dg({ regime: "pos", netGexM: 10, callWall: 715, putWall: 700, distCallWallPct: -0.7, distPutWallPct: -2.8, callWallUp: null, putWallDn: 700 });
      H.ok(c && c.apex_regime === "neg" && c.net_gamma_usd_m === -3210 && !("call_wall_note" in c) && d && /ABOVE the call wall: it is not resistance overhead$/.test(d.call_wall_note) && !("put_wall_note" in d), "the agent: a reading without walls or distances gets no note; no strike above the price is not invented", JSON.stringify([c, d])); }
  } catch (e) { H.ok(false, "no exception", e && e.stack); }
  H.done();
})();
