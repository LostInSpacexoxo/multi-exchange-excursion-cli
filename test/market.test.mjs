import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTrades, exchanges, fetchCandles, fetchTicker, instrument } from "../dist/index.js";
import { loopback, metadata, symbols } from "./mock.mjs";

const time = Date.UTC(2025, 0, 1),
  sec = time / 1000;
const row = [time, 100, "110", "90", "104", 1];
const okx = (data) => ({ code: "0", msg: "", data });
const kucoin = (data) => ({ code: "200000", data });
const htx = (data) => ({ status: "ok", data });
const bybit = (list) => ({ retCode: 0, retMsg: "OK", result: { list } });
const bitget = (data) => ({ code: "00000", msg: "success", data });
const kraken = (value) => ({ error: [], result: { XXBTZUSD: value } });
const fixtures = {
  binance: [
    [row],
    { price: "104" },
    {
      symbols: [
        {
          symbol: "BTCUSDT",
          quoteAsset: "USDT",
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
            { filterType: "LOT_SIZE", stepSize: "0.01" },
          ],
        },
      ],
    },
  ],
  bybit: [
    bybit([row]),
    bybit([{ lastPrice: "104" }]),
    bybit([
      {
        symbol: "BTCUSDT",
        quoteCoin: "USDT",
        priceFilter: { tickSize: "0.1" },
        lotSizeFilter: { basePrecision: "0.01" },
      },
    ]),
  ],
  gateio: [
    [[sec, 1, 104, 110, 90, 100, 1, true]],
    [{ last: "104" }],
    { id: "BTC_USDT", quote: "USDT", precision: 1, amount_precision: 2 },
  ],
  kucoin: [
    kucoin([[sec, 100, 104, 110, 90, 1, 1]]),
    kucoin({ price: "104" }),
    kucoin({
      symbol: "BTC-USDT",
      quoteCurrency: "USDT",
      priceIncrement: "0.1",
      baseIncrement: "0.01",
    }),
  ],
  coinbase: [
    { candles: [{ start: sec, high: 110, low: 90, close: 104 }] },
    { trades: [{ price: "104" }] },
    {
      product_id: "BTC-USD",
      product_type: "SPOT",
      quote_currency_id: "USD",
      price_increment: "0.1",
      base_increment: "0.01",
    },
  ],
  hyperliquid: [
    [{ t: time, h: 110, l: 90, c: 104 }],
    { BTC: "104" },
    { universe: [{ name: "BTC", szDecimals: 2 }] },
  ],
  kraken: [
    kraken([[sec, 100, 110, 90, 104]]),
    kraken({ c: ["104"] }),
    kraken({ altname: "XBTUSD", quote: "ZUSD", tick_size: "0.1", lot_decimals: 2 }),
  ],
  htx: [
    htx([{ id: sec, high: 110, low: 90, close: 104 }]),
    { status: "ok", tick: { close: 104 } },
    htx([{ symbol: "btcusdt", qc: "usdt", pp: 1, ap: 2 }]),
  ],
  okx: [
    okx([row]),
    okx([{ last: "104" }]),
    okx([{ instId: "BTC-USDT", quoteCcy: "USDT", tickSz: "0.1", lotSz: "0.01" }]),
  ],
  bitget: [
    bitget([row]),
    bitget([{ lastPr: "104" }]),
    bitget([{ symbol: "BTCUSDT", quoteCoin: "USDT", pricePrecision: "1", quantityPrecision: "2" }]),
  ],
};
test("keyless SDK candles, tickers and grids", async (t) => {
  let queue;
  await loopback(t, ({ body }) => metadata[body.type] ?? queue.shift());
  for (const v of exchanges)
    await t.test(v, async () => {
      queue = [...fixtures[v]];
      const s = symbols[v];
      assert.deepEqual(await fetchCandles(v, s, time, time + 60000), [
        { time, high: 110, low: 90, close: 104 },
      ]);
      assert.equal(await fetchTicker(v, s), 104);
      const i = await instrument(v, s, "1234");
      assert.equal(i.tick, "0.1");
      assert.equal(i.lot, "0.01");
      assert.match(i.quote, /^USD/);
    });
});
test("pagination, duplicate bars and isolated venue failures", async (t) => {
  const starts = [];
  await loopback(t, ({ url }) => {
    if (url.pathname.includes("klines")) {
      const start = Number(url.searchParams.get("startTime"));
      starts.push(start);
      return [
        [start, ...row.slice(1)],
        [start, ...row.slice(1)],
      ];
    }
    if (url.pathname.includes("ticker/price")) return { price: 104 };
  });
  const trade = {
    symbol: "BTCUSDT",
    entryTime: time,
    exitTime: time + 91 * 60000,
    entryPrice: 100,
    exitPrice: 102,
    quantity: 1,
    side: "long",
    fees: 0,
  };
  const [bad, good] = await analyzeTrades(
    [
      { ...trade, exchange: "bybit" },
      { ...trade, exchange: "binance" },
    ],
    { window: 0 },
  );
  assert.equal(bad.errors.length, 2);
  assert.equal(good.coverage.holding.missing, 89);
  assert.equal(good.last, 104);
  assert.deepEqual(starts, [time, time + 90 * 60000]);
});
