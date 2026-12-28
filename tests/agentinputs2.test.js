// 12/28 (L67, Harrison: "lets get started on these first then lets started on optimizing").
//   1. Earnings. The agent's list of who reports today was read from a daily roundup article in the news feed. The feed no
//      longer carries it, and the agent was told "none on today's published list" every day. Now: NOT KNOWN unless a list
//      was actually found, and an earnings calendar (Finnhub, behind FINNHUB_API_KEY) when a key is set.
//   2. The peer view: each stock's last 30 minutes less its sector fund's, one column in the stocks table.
//   3. The request log: what each decision request is made of, for sizing the cost changes. Nothing the model sees changes.
"use strict";
const H = require("./helpers"); H.quiet();
const fs = require("fs");
const A = require(H.R("agentSleeve.js")), C = require(H.R("constants.js"));
const DAY = "2026-12-11";
const { world, at } = require("./agentworld")(A, DAY);
const S = (w) => w.state._agentSleeve, M = (w) => w.state._agentSleeveMem;
const byTime = (map) => (pk) => map[pk.time_et] || {};
const near = (a, b, e = 0.011) => Math.abs(a - b) <= e;

(async () => {
  try {
    // =============== 1. earnings ===============
    // (a) no calendar connected, the feed answers, no list in it: NOT KNOWN (it used to say "none on today's published list")
    let w = world({ script: byTime({}) }); w.news = () => [{ id: 1, headline: "Broadcom raises its dividend", created_at: "2026-12-11T13:00:00Z", source: "fiscal.ai", symbols: ["AVGO"] }];
    await w.run(540, 576);
    H.ok(S(w).earn.known === false && /no earnings calendar is connected, and the news feed no longer carries the daily list/.test(S(w).earn.why) && /^NOT KNOWN today/.test(w.planCalls[0].packet.calendar.earnings_among_your_stocks) && /^NOT KNOWN today \(no earnings calendar could be read\): any of your stocks may be reporting$/.test(w.modelCalls[0].packet.events.earnings),
      "the feed answers but carries no daily list: the plan and every decision are told earnings are NOT KNOWN today (they were told 'none on today's published list')");
    H.ok(w.logs.some(l => /earnings among 12 stock\(s\): NOT KNOWN: no earnings calendar is connected, and the news feed no longer carries the daily list/.test(l)) && !w.logs.some(l => /none on today's published list/.test(l)), "and the log says so, as a warning");
    const dj0 = JSON.parse(A.eodFiles(S(w), M(w)).find(x => /agent-day/.test(x.filename)).text);
    H.ok(dj0.events.earnings_list_read === false && /^none: no earnings calendar is connected/.test(dj0.events.earnings_source), "the day file names the source: none");
    // (b) the calendar: rows for today and for last night, with the numbers
    const CAL = { earningsCalendar: [
      { date: DAY, symbol: "LLY", hour: "bmo", epsActual: 5.31, epsEstimate: 5.0, quarter: 4, year: 2026 },
      { date: DAY, symbol: "AVGO", hour: "amc", epsActual: null, epsEstimate: 1.42 },
      { date: DAY, symbol: "JPM", hour: "", epsActual: null, epsEstimate: null },
      { date: DAY, symbol: "MSFT", hour: "dmh", epsEstimate: 3.1 },
      { date: "2026-12-10", symbol: "AMD", hour: "amc", epsActual: 0.92, epsEstimate: 0.95 },
      { date: "2026-12-10", symbol: "XOM", hour: "bmo", epsActual: 2.0, epsEstimate: 1.9 },          // yesterday before the open: old news, not shown
      { date: DAY, symbol: "ZZZZ", hour: "amc", epsEstimate: 1 }, null, { date: DAY } ] };
    w = world({ script: byTime({}) }); const calls = []; w.io.earn = async (from, to) => { calls.push([from, to]); return { status: 200, body: CAL }; };
    await w.run(540, 576);
    const eb = S(w).earn.by, pe = w.planCalls[0].packet.calendar.earnings_among_your_stocks, de = w.modelCalls[0].packet.events.earnings;
    H.ok(S(w).earn.known === true && S(w).earn.src === "calendar" && calls.length === 1 && calls[0][0] === "2026-12-10" && calls[0][1] === DAY, "with a calendar connected it is read once in the morning, for yesterday and today");
    H.ok(eb.LLY === "reports today before the open (it is out: today's move is the reaction); EPS 5.31 against 5 expected" && eb.AVGO === "reports today after the close; EPS expected 1.42" && eb.JPM === "reports today (time not given)" && eb.MSFT === "reports today during market hours; EPS expected 3.1"
      && eb.AMD === "reported last night after the close (today's move is the reaction); EPS 0.92 against 0.95 expected" && !("XOM" in eb) && !("ZZZZ" in eb) && Object.keys(eb).length === 5,
      "each of its stocks on the calendar: before the open, after the close, during the day or untimed, with reported and expected EPS when the calendar has them; last night's report is shown, yesterday morning's is not; other tickers and broken rows are passed over", JSON.stringify(eb));
    H.ok(pe.LLY === eb.LLY && de.AVGO === eb.AVGO && w.logs.some(l => /earnings among 12 stock\(s\): .*LLY reports today before the open; EPS 5\.31 against 5 expected/.test(l)) && JSON.parse(A.eodFiles(S(w), M(w)).find(x => /agent-day/.test(x.filename)).text).events.earnings_source === "earnings calendar (Finnhub)",
      "the plan, the decisions, the log and the day file carry it");
    // (c) a calendar that answers with nothing for its stocks: known, and nobody reports
    w = world({ script: byTime({}) }); w.io.earn = async () => ({ status: 200, body: { earningsCalendar: [{ date: DAY, symbol: "ZZZZ", hour: "amc" }] } });
    await w.run(540, 576);
    H.ok(S(w).earn.known === true && Object.keys(S(w).earn.by).length === 0 && w.planCalls[0].packet.calendar.earnings_among_your_stocks === "none today or last night" && !(w.modelCalls[0].packet.events && w.modelCalls[0].packet.events.earnings) && w.logs.some(l => /none today or last night \(earnings calendar\)/.test(l)),
      "a calendar that lists none of its stocks: the plan is told none today or last night, and a decision is shown nothing");
    // (d) the calendar fails: fall back to the feed's list; with neither, NOT KNOWN and the reason is the calendar's
    for (const bad of [async () => ({ status: 429, body: { error: "limit" } }), async () => ({ status: 200, body: { nope: true } }), async () => { throw new Error("timeout"); }]) {
      w = world({ script: byTime({}) }); w.io.earn = bad; w.news = () => [];
      await w.run(540, 576);
      H.ok(S(w).earn.known === false && S(w).earn.why === "the earnings calendar did not answer" && /^NOT KNOWN today/.test(w.modelCalls[0].packet.events.earnings) && !S(w).halt, "a calendar that refuses, answers in another shape or does not answer: NOT KNOWN, the reason is recorded, the day goes on");
    }
    w = world({ script: byTime({}) }); w.io.earn = async () => ({ status: 200, body: { earningsCalendar: [] } }); w.news = () => [];
    await w.run(540, 576);
    H.ok(S(w).earn.known === false && S(w).earn.why === "the earnings calendar came back empty for these two days" && /^NOT KNOWN today/.test(w.modelCalls[0].packet.events.earnings), "a calendar that comes back with no company at all is not read as 'nobody reports': NOT KNOWN");
    { const art = { id: "e1", headline: "Earnings Scheduled For December 11, 2026", created_at: "2026-12-11T09:00:00Z", source: "x", symbols: ["LLY"], content: "<p>Companies Reporting Before The Bell</p><p>• Eli Lilly (NYSE:LLY)</p>" };
      w = world({ script: byTime({}) }); w.io.earn = async () => ({ status: 500, body: {} }); w.news = () => [art];
      await w.run(540, 576);
      H.ok(S(w).earn.known === true && S(w).earn.src === "news" && /^reports today before the open/.test(S(w).earn.by.LLY), "if the calendar fails and the feed does carry the daily list, the list is used"); }
    const src = fs.readFileSync(H.R("agentSleeve.js"), "utf8"), csrc = fs.readFileSync(H.R("constants.js"), "utf8");
    H.ok(/"X-Finnhub-Token": C\.FINNHUB_API_KEY/.test(src) && !/token=\$\{?C\.FINNHUB/.test(src) && !/finnhub\.io[^`"']*token=/.test(src) && /FINNHUB_API_KEY\s*=\s*process\.env\.FINNHUB_API_KEY \|\| ''/.test(csrc) && C.FINNHUB_API_KEY === "",
      "the key is read from the environment and sent in a header, never in the address; with no key set (as here) no calendar request can be made");
    const sys = A.SYSTEM.decide.replace(/\s+/g, " ");
    H.ok(/If it says NOT KNOWN, no calendar could be read today/.test(sys) && /with the reported and expected earnings per share when the calendar has them/.test(sys), "the instructions say what NOT KNOWN means");

    // =============== 2. the peer view ===============
    const bars = (c30, cNow) => ({ bars: [{ m: 570, c: c30 }, { m: 600, c: cNow }] });
    H.ok(A.CFG.SECTOR_OF.NVDA === "SMH" && A.CFG.SECTOR_OF.AAPL === "XLK" && A.CFG.SECTOR_OF.JPM === "XLF" && Object.keys(A.CFG.SECTOR_OF).length === 12 && Object.values(A.CFG.SECTOR_OF).every(f => A.CFG.WATCH.includes(f)), "each of the twelve stocks has a sector fund that is already on the screen (the chip names against SMH)");
    H.ok(near(A.vsSector({ SMH: bars(100, 100.5) }, "NVDA", 600, 1.2), 0.7) && near(A.vsSector({ SMH: bars(100, 101) }, "NVDA", 600, -0.5), -1.5) && A.vsSector({ SMH: bars(100, 101) }, "NVDA", 600, null) === null && A.vsSector({}, "NVDA", 600, 1) === null
      && A.vsSector({ SMH: { bars: [{ m: 600, c: 101 }] } }, "NVDA", 600, 1) === null && A.vsSector({ XLK: bars(100, 101) }, "PLAYA", 600, 1) === null,
      "the column: the stock's last 30 minutes less its sector fund's (+1.2 against +0.5 is +0.7; -0.5 against +1.0 is -1.5); nothing when the stock has no sector fund, the fund has no bar, or there is no bar from 30 minutes ago");
    w = world({ script: byTime({}) }); w.state._sip = { day: DAY, scanned: true, cands: [], carry: [] };
    await w.run(540, 640);
    { const pk = w.modelCalls[w.modelCalls.length - 1].packet, st = pk.stocks_you_can_hold, i = st.columns.indexOf(A.PEER_COL), j = st.columns.indexOf("last_30min_pct"), sm = pk.sectors_and_macro, fj = sm.columns.indexOf("last_30min_pct");
      const row = st.rows.find(r => r[0] === "NVDA"), fund = sm.rows.find(r => r[0] === "SMH");
      H.ok(i === st.columns.length - 1 && st.rows.length === 12 && row && fund && row[j] != null && fund[fj] != null && near(row[i], row[j] - fund[fj], 0.006) && st.rows.every(r => r.length === st.columns.length),
        "in a decision's packet the column is the last of the stocks table and equals the two numbers the agent already had", JSON.stringify([st.columns.slice(-2), row && [row[j], row[i]], fund && fund[fj]])); }
    H.ok(new RegExp("`" + A.PEER_COL + "` in the stocks table is the stock's last 30 minutes less its sector fund's \\(AAPL, MSFT: XLK; NVDA, AVGO, AMD: SMH; AMZN, TSLA: XLY; GOOGL, META: XLC; JPM: XLF; XOM: XLE; LLY: XLV\\)").test(sys) && /A description of the last half hour, not a forecast\./.test(sys), "the instructions name each stock's sector fund once and say what the number is");

    // =============== 3. the request log ===============
    w = world({ script: byTime({}) });
    await w.run(540, 640);
    const rows = A.reqRows(S(w)), csvText = A.eodRequestsCSV(S(w)), lines = csvText.split("\n"), head = lines[0].split(",");
    const dec = rows.filter(r => r[1] === "decide"), col = (n) => A.REQ_COLS.indexOf(n);
    H.ok(rows.length === w.modelCalls.length + w.planCalls.length && dec.length === w.modelCalls.length && head[0] === "day" && head.length === A.REQ_COLS.length + 1 && lines.length === rows.length + 1,
      "one row per call the model answered (the plan and each decision), and the file has a row for each", `${rows.length} rows`);
    { const r = dec[3], b = w.modelCalls[3].body, ct = b.messages[0].content;
      H.ok(r[0] === w.modelCalls[3].packet.time_et && r[col("model")] === "claude-opus-5-5" && r[col("round")] === 1 && r[col("toolsChars")] === JSON.stringify(b.tools).length && r[col("systemChars")] === b.system.reduce((a, x) => a + x.text.length, 0)
        && r[col("fixedBlockChars")] === ct[0].text.length && r[col("freshBlockChars")] === ct[1].text.length && r[col("laterTurnsChars")] === 0,
        "a row measures the request that was sent: the tools, the instructions, the fixed block and the fresh block, in characters");
      H.ok(r[col("tokensFresh")] === 2000 && r[col("tokensCacheRead")] === 0 && r[col("tokensWrite1h")] === 0 && r[col("tokensWrite5m")] === 0 && r[col("tokensOut")] === 150 && near(r[col("costUsd")], (2000 * 4 + 150 * 20) / 1e6, 1e-6),
        "and the token counts the API billed, each kind apart (the stand-in bills 2,000 fresh and 150 out)");
      const parts = String(r[col("freshFields(name:chars:fingerprint)")]).split("|").map(p => p.split(":")), names = parts.map(p => p[0]), now = JSON.parse(ct[1].text);
      H.ok(parts.length > 10 && parts.every(p => p.length === 3 && +p[1] > 0 && /^[0-9a-f]{4}$/.test(p[2])) && names.includes("funds") && names.includes("today.last_decisions") && names.includes("SPY.last") && !names.includes("today") && +parts[0][1] >= +parts[1][1]
        && +parts.find(p => p[0] === "funds")[1] === JSON.stringify(now.funds).length, "every field of the fresh block is listed with its size and a fingerprint, largest first, one level into the nested blocks", names.slice(0, 6).join(","));
      const f3 = (n) => (String(dec[n][col("freshFields(name:chars:fingerprint)")]).split("|").map(p => p.split(":")).find(p => p[0] === "funds") || [])[2], ms = (n) => (String(dec[n][col("freshFields(name:chars:fingerprint)")]).split("|").map(p => p.split(":")).find(p => p[0] === "market_state") || [])[2];
      H.ok(f3(3) !== f3(4) && ms(3) && ms(3) === ms(4), "a fingerprint changes when the field does (the fund prices, every call) and stays when it does not (the market state)"); }
    H.ok(!("reqLog" in S(w)) && !JSON.stringify(S(w)).includes("fingerprint") && A.eodFiles(S(w), M(w), { requests: true }).some(x => x.filename === `argo-agent-requests-${DAY}.csv` && x.text === csvText) && A.eodFiles(S(w), M(w), { requests: true }).slice(-1)[0].filename === `argo-agent-requests-${DAY}.csv` && !A.eodFiles(S(w), M(w)).some(x => /requests/.test(x.filename))
      && /argo-agent-requests-/.test(A.eodSection(S(w), M(w))) && /eodFiles\(_eodSnap\.agentSleeve, _eodSnap\.agentSleeveMem, \{ requests: true \}\)/.test(fs.readFileSync(H.R("reporting.js"), "utf8")), "the log is kept out of the saved state; the end-of-day e-mail adds it as the last file and lists it");
    { const sent = w.modelCalls[3].body; H.ok(!JSON.stringify(sent).includes("reqLog") && sent.messages[0].content.length === 3 && sent.tools.length === 2, "nothing about the log is in what the model is sent"); }
    A._reset(); H.ok(A.reqRows(S(w)).length === 0, "the log starts empty after a restart");
  } catch (e) { H.ok(false, "agentinputs2.test crashed: " + (e && e.stack || e)); }
  H.done();
})();
