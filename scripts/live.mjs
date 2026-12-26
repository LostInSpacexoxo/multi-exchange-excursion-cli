if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Set RUN_LIVE_TESTS=1 to enable public network calls");
  process.exit(1);
}
const { fetchCandles, fetchTicker, exchanges, minute } = await import("../dist/index.js");
const symbols = {
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  gateio: "BTC_USDT",
  kucoin: "BTC-USDT",
  coinbase: "BTC-USD",
  hyperliquid: "BTC",
  kraken: "XBTUSD",
  htx: "btcusdt",
  okx: "BTC-USDT",
  bitget: "BTCUSDT",
};
const end = Math.floor(Date.now() / minute) * minute - minute;
await Promise.all(
  exchanges.map(async (v) => {
    const s = symbols[v];
    try {
      const bars = await fetchCandles(v, s, end - 5 * minute, end);
      const last = await fetchTicker(v, s);
      if (!bars.length) throw new Error();
      console.log(v, "PASS", bars.length, "candles, ticker", last);
    } catch {
      console.log(v, "FAIL");
      process.exitCode = 1;
    }
  }),
);
