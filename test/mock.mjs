import { once } from "node:events";
import { createServer } from "node:http";
export async function loopback(t, respond) {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = raw.startsWith("{")
      ? JSON.parse(raw)
      : Object.fromEntries(new URLSearchParams(raw));
    const response = respond({
      url: new URL(req.url, "http://localhost"),
      body,
      headers: req.headers,
      method: req.method,
    });
    res.writeHead(response === undefined ? 500 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const { pathname, search } = new URL(url);
    return original(`http://127.0.0.1:${server.address().port}${pathname}${search}`, init);
  };
  t.after(() => {
    globalThis.fetch = original;
    server.close();
  });
}
export const symbols = {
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
export const metadata = {
  allPerpMetas: [{ universe: [{ name: "BTC", szDecimals: 2 }] }],
  spotMeta: { tokens: [], universe: [] },
  perpDexs: [null],
};
