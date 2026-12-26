import { setTimeout as wait } from "node:timers/promises";
import { Decimal } from "decimal.js";
import {
  analyzeTrade,
  type Candle,
  intervals,
  minute,
  normalize,
  type Options,
} from "./analysis.js";
import { clients } from "./clients.js";
import { amount, type Exchange, symbolName, type Trade } from "./input.js";

const sdk = clients();
const hyperliquid = sdk.hyperliquid();
const next = new Map<Exchange, number>();
async function pace(venue: Exchange) {
  const now = Date.now(),
    start = Math.max(next.get(venue) ?? 0, now);
  next.set(venue, start + (venue === "kraken" ? 1100 : 300));
  if (start > now) await wait(start - now);
}
function bar(time: unknown, high: unknown, low: unknown, close: unknown): Candle {
  return { time: Number(time), high: Number(high), low: Number(low), close: Number(close) };
}
const standard = ([t, , h, l, c]: readonly unknown[]) => bar(t, h, l, c);
async function page(
  v: Exchange,
  symbol: string,
  startTime: number,
  endTime: number,
): Promise<Candle[]> {
  const from = startTime / 1000,
    to = Math.floor(endTime / 1000);
  switch (v) {
    case "binance":
      return (await sdk.binance().getKlines({ symbol, interval: "1m", startTime, endTime })).map(
        standard,
      );
    case "bybit":
      return (
        await sdk
          .bybit()
          .getKline({ category: "spot", symbol, interval: "1", start: startTime, end: endTime })
      ).result.list.map(standard);
    case "gateio":
      return (
        await sdk.gateio().getSpotCandles({ currency_pair: symbol, interval: "1m", from, to })
      ).map(([t, , c, h, l]) => bar(+t * 1000, h, l, c));
    case "kucoin":
      return (
        await sdk.kucoin().getKlines({ symbol, type: "1min", startAt: from, endAt: to })
      ).data.map(([t, , c, h, l]) => bar(+t * 1000, h, l, c));
    case "coinbase":
      return (
        await sdk
          .coinbase()
          .getPublicProductCandles({
            product_id: symbol,
            granularity: "ONE_MINUTE",
            start: String(from),
            end: String(to),
          })
      ).candles.map((b) => bar(+b.start * 1000, b.high, b.low, b.close));
    case "hyperliquid":
      return (
        await hyperliquid.getCandles({ coin: symbol, interval: "1m", startTime, endTime })
      ).map((b) => bar(b.t, b.h, b.l, b.c));
    case "htx":
      return (await sdk.htx().getKlines({ symbol, period: "1min", size: 2000 })).data.map((b) =>
        bar(b.id * 1000, b.high, b.low, b.close),
      );
    case "kraken": {
      const { result } = await sdk.kraken().getCandles({ pair: symbol, interval: 1, since: from });
      return Object.values(result).flatMap((rows) =>
        typeof rows === "number" ? [] : rows.map(([t, , h, l, c]) => bar(+t * 1000, h, l, c)),
      );
    }
    case "okx":
      return (
        await sdk
          .okx()
          .getHistoricCandles({
            instId: symbol,
            bar: "1m",
            after: String(endTime + 1),
            limit: "100",
          })
      ).map(standard);
    case "bitget":
      return (
        await sdk
          .bitget()
          .getSpotHistoricCandles({
            symbol,
            granularity: "1min",
            endTime: String(endTime + 1),
            limit: "100",
          })
      ).data.map(standard);
  }
}
export async function fetchCandles(v: Exchange, symbol: string, start: number, end: number) {
  symbolName(symbol);
  if (
    ![start, end].every((t) => Number.isSafeInteger(t) && t % minute === 0) ||
    end <= start ||
    end - start > 9000 * minute
  )
    throw new Error("expected 1–9000 aligned minutes");
  const data: Candle[] = [];
  const size = v === "htx" || v === "kraken" ? end - start : 90 * minute;
  for (let cursor = start; cursor < end; cursor += size) {
    const until = Math.min(cursor + size, end);
    await pace(v);
    const batch = await page(v, symbol, cursor, until - 1);
    data.push(
      ...batch.filter((b) => b.time >= cursor && b.time < until && b.time + minute <= Date.now()),
    );
  }
  return normalize(data);
}
async function ticker(v: Exchange, symbol: string) {
  switch (v) {
    case "binance": {
      const r = await sdk.binance().getSymbolPriceTicker({ symbol });
      return (Array.isArray(r) ? r[0] : r).price;
    }
    case "bybit":
      return (await sdk.bybit().getTickers({ category: "spot", symbol })).result.list[0].lastPrice;
    case "gateio":
      return (await sdk.gateio().getSpotTicker({ currency_pair: symbol }))[0].last;
    case "kucoin":
      return (await sdk.kucoin().getTicker({ symbol })).data.price;
    case "coinbase":
      return (await sdk.coinbase().getPublicMarketTrades({ product_id: symbol, limit: 1 }))
        .trades[0].price;
    case "hyperliquid":
      return (await hyperliquid.getAllMids())[symbol];
    case "htx":
      return (await sdk.htx().getTicker({ symbol })).tick.close;
    case "kraken":
      return Object.values((await sdk.kraken().getTicker({ pair: symbol })).result)[0].c[0];
    case "okx":
      return (await sdk.okx().getTicker({ instId: symbol }))[0].last;
    case "bitget":
      return (await sdk.bitget().getSpotTicker({ symbol })).data[0].lastPr;
  }
}
export async function fetchTicker(v: Exchange, symbol: string) {
  symbolName(symbol);
  await pace(v);
  return amount(await ticker(v, symbol), "ticker");
}
export interface Instrument {
  tick: string;
  lot: string;
  quote: string;
}
function step(places: unknown) {
  const n = amount(places, "precision", true);
  if (!Number.isInteger(n) || n > 20) throw new Error("unsupported precision");
  return new Decimal(10).pow(-n).toFixed();
}
function grid(tick: unknown, lot: unknown, quote: string) {
  amount(tick, "tick");
  amount(lot, "lot");
  return { tick: String(tick), lot: String(lot), quote: quote.toUpperCase() };
}
export async function instrument(v: Exchange, symbol: string, price: string): Promise<Instrument> {
  symbolName(symbol);
  await pace(v);
  switch (v) {
    case "binance": {
      const i = (await sdk.binance().getExchangeInfo({ symbol })).symbols.find(
        (i) => i.symbol === symbol,
      );
      if (i)
        return grid(
          i.filters.find((f) => f.filterType === "PRICE_FILTER")?.tickSize,
          i.filters.find((f) => f.filterType === "LOT_SIZE")?.stepSize,
          i.quoteAsset,
        );
      break;
    }
    case "bybit": {
      const i = (await sdk.bybit().getInstrumentsInfo({ category: "spot", symbol })).result.list[0];
      if (i.symbol === symbol)
        return grid(i.priceFilter.tickSize, i.lotSizeFilter.basePrecision, i.quoteCoin);
      break;
    }
    case "gateio": {
      const i = await sdk.gateio().getSpotCurrencyPair({ currency_pair: symbol });
      if (i.id === symbol && i.quote)
        return grid(step(i.precision), step(i.amount_precision), i.quote);
      break;
    }
    case "kucoin": {
      const i = (await sdk.kucoin().getSymbol({ symbol })).data;
      if (i.symbol === symbol) return grid(i.priceIncrement, i.baseIncrement, i.quoteCurrency);
      break;
    }
    case "coinbase": {
      const i = await sdk.coinbase().getPublicProduct({ product_id: symbol });
      if (i.product_id === symbol && i.product_type === "SPOT")
        return grid(i.price_increment, i.base_increment, i.quote_currency_id);
      break;
    }
    case "hyperliquid": {
      const i = (await hyperliquid.getPerpMetadata()).universe.find((i) => i.name === symbol);
      if (i)
        return grid(
          step(Math.max(0, Math.min(6 - i.szDecimals, 4 - new Decimal(price).e))),
          step(i.szDecimals),
          "USDC",
        );
      break;
    }
    case "htx": {
      const i = (await sdk.htx().getMarketSymbolsSettings()).data.find((i) => i.symbol === symbol);
      if (i?.qc) return grid(step(i.pp), step(i.ap), i.qc);
      break;
    }
    case "kraken": {
      const entries = Object.entries((await sdk.kraken().getAssetPairs({ pair: symbol })).result);
      const i = entries.find(([key, val]) => key === symbol || val.altname === symbol)?.[1];
      if (i)
        return grid(
          i.tick_size ?? step(i.pair_decimals),
          step(i.lot_decimals),
          i.quote === "ZUSD" ? "USD" : i.quote,
        );
      break;
    }
    case "okx": {
      const i = (await sdk.okx().getInstruments({ instType: "SPOT", instId: symbol }))[0];
      if (i.instId === symbol) return grid(i.tickSz, i.lotSz, i.quoteCcy);
      break;
    }
    case "bitget": {
      const i = (await sdk.bitget().getSpotSymbolInfo({ symbol })).data[0];
      if (i.symbol === symbol)
        return grid(step(i.pricePrecision), step(i.quantityPrecision), i.quoteCoin);
      break;
    }
  }
  throw new Error("unknown instrument");
}
export async function analyzeTrades(trades: Trade[], options: Options = {}) {
  const results = [];
  for (const t of trades) {
    const r = intervals(t, options);
    const errors: string[] = [];
    let bars: Candle[] = [];
    try {
      bars = await fetchCandles(t.exchange, t.symbol, r.beforeEntry[0], r.afterExit[1]);
    } catch {
      errors.push("candle request failed or exceeded history limit");
    }
    const last = await fetchTicker(t.exchange, t.symbol).catch(() => {
      errors.push("ticker request failed");
      return null;
    });
    results.push({ ...analyzeTrade(t, bars, options), last, errors });
  }
  return results;
}
