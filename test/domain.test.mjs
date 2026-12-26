import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTrade, exportCsv, parseTrades, summarize } from "../dist/index.js";

const at = (m) => Date.UTC(2025, 0, 1, 0, m);
const trade = {
  id: "a",
  exchange: "binance",
  symbol: "BTCUSDT",
  side: "long",
  entryTime: at(1),
  entryPrice: 100,
  exitTime: at(3),
  exitPrice: 102,
  quantity: 2,
  fees: 1,
};
const bars = [
  [105, 95, 101],
  [110, 98, 103],
  [104, 96, 98],
  [110, 100, 106],
].map(([high, low, close], i) => ({ high, low, close, time: at(i) }));
const analyze = (changes = {}, candles = bars, inclusive = false) =>
  analyzeTrade({ ...trade, ...changes }, candles, { window: 1, inclusive });
test("CSV and JSON validation collects row errors", () => {
  const { trades, errors } = parseTrades(
    JSON.stringify([trade, trade, { ...trade, id: "b", entryTime: "2025-02-30T00:00:00Z" }, null]),
    "json",
  );
  assert.deepEqual(trades, [trade]);
  assert.deepEqual(
    errors.map((e) => e.row),
    [2, 3, 4],
  );
  assert.match(errors[0].message, /duplicate/);
  assert.equal(
    parseTrades(`${Object.keys(trade).join(",")}\n${Object.values(trade).join(",")}`, "csv").trades
      .length,
    1,
  );
});
test("extremes, time, net return, diagnostic windows", () => {
  const r = analyze({}, [...bars, bars[0]].reverse());
  assert.deepEqual(r.mfe, { price: 10, bps: 1000, quote: 20, timeMs: 0 });
  assert.deepEqual(r.mae, { price: 4, bps: 400, quote: 8, timeMs: 60000 });
  assert.equal(r.grossPnl, 4);
  assert.equal(r.netPnl, 3);
  assert.equal(r.captureRatio, 0.2);
  assert.equal(r.timing.beforeEntry.percentile, 50);
  assert.equal(r.timing.afterExit.directionalMove, 4);
  const s = analyze({ side: "short" });
  assert.equal(s.mae.price, 10);
  assert.equal(s.captureRatio, -0.5);
  assert.equal(s.netPnl, -5);
});
test("exclude partial bars, include actual fills and floor extremes", () => {
  const changes = { entryTime: at(1) + 1, exitTime: at(3) - 1, side: "short" };
  assert.equal(analyze(changes).captureRatio, null);
  assert.equal(analyze(changes).mae.price, 2);
  assert.equal(analyze(changes).mfe.price, 0);
  assert.equal(analyze(changes, bars, true).mfe.price, 4);
});
test("gaps are explicit, omitted from distributions, CSV safe", () => {
  const r = analyze({}, []);
  assert.equal(r.mfe, null);
  assert.equal(r.coverage.holding.missing, 2);
  assert.equal(r.timing.beforeEntry, null);
  const [g] = summarize([r, analyze()]);
  assert.equal(g.complete, 1);
  assert.equal(g.references, null);
  assert.equal(g.winners.mfeBps.p50, 1000);
  assert.ok(summarize(Array(10).fill(analyze()))[0].references);
  assert.match(exportCsv([r]), /missing/);
});
test("malformed CSV rows do not disappear", () => {
  const header = Object.keys(trade).join(",");
  const valid = Object.values(trade).join(",");
  const result = parseTrades(`${header}\nshort,row\n${valid}\n${valid},extra\n`, "csv");
  assert.deepEqual(
    result.errors.map((e) => e.row),
    [2, 4],
  );
  assert.equal(result.trades.length, 1);
});
test("endpoint wins, optional fees, post-exit reversal and missing window isolation", () => {
  const r = analyze({ exitPrice: 112, fees: undefined }, bars.slice(1));
  assert.equal(r.mfe.timeMs, 120000);
  assert.equal(r.captureRatio, 1);
  assert.equal(r.timing.beforeEntry, null);
  assert.equal(r.timing.afterExit.directionalMove, -6);
  assert.equal(r.timing.afterExit.entryPercentile, 0);
  assert.equal(r.netPnl, 24);
  const groups = summarize([r, analyze({ fees: 9 }), analyze({ side: "short" })]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].winRate, 0.5);
  assert.equal(groups[0].mfeBps.p50, 1100);
  assert.equal(groups[0].losers.mfeBps.p50, 1000);
});
