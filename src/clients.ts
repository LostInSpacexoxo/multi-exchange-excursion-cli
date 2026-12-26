import { SpotClient as Htx } from "@siebly/htx-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { MainClient as Binance } from "binance";
import { RestClientV2 as Bitget } from "bitget-api";
import { RestClientV5 as Bybit } from "bybit-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { RestClient as Okx } from "okx-api";
import type { Exchange } from "./input.js";

const transport = {
  customFetchFn: (url: string, init: RequestInit) =>
    fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) }),
};
export function clients(apiKey?: string, apiSecret?: string, pass?: string) {
  const common = { ...transport, apiKey, apiSecret };
  return {
    gateio: () => new Gate(common),
    kucoin: () => new Kucoin({ ...common, apiPassphrase: pass }),
    coinbase: () =>
      new Coinbase({
        ...transport,
        cdpApiKey: apiKey && apiSecret ? { name: apiKey, privateKey: apiSecret } : undefined,
      }),
    hyperliquid: () => new Hyperliquid({ ...transport, privateKey: apiSecret }),
    kraken: () => new Kraken(common),
    htx: () => new Htx(common),
    binance: () => new Binance({ ...transport, api_key: apiKey, api_secret: apiSecret }),
    bybit: () => new Bybit({ ...transport, key: apiKey, secret: apiSecret }),
    okx: () => new Okx({ ...common, apiPass: pass }),
    bitget: () => new Bitget({ ...common, apiPass: pass }),
  } satisfies Record<Exchange, () => unknown>;
}
