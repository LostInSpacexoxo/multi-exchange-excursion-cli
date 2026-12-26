# multi-exchange-excursion-cli

```sh
npm install multi-exchange-excursion-cli
npx multi-exchange-excursion-cli --help
```

**Hyperliquid disclosure** — The installed `@siebly/hyperliquid-api` **1.2.0** sets a referral code and may approve a **0.1% builder fee**. The SDK can send these signed actions during live use. Review them before confirming. Dry runs use only public market data.

Use Node.js 24 or newer. You can also install from GitHub.

```sh
npm install github:LostInSpacexoxo/multi-exchange-excursion-cli
```

This CLI and typed ESM library measure historical trade excursions across nine spot markets and Hyperliquid native perpetuals. Analysis needs no credentials. It uses the Siebly SDKs because their TypeScript request and response types, built-in request signing and exchange-specific clients make them easy to use. No telemetry or postinstall scripts.

## Try it without keys

The included [sample CSV](examples/sample.csv) contains **synthetic fills**. Run these commands after installing the package locally. In a source checkout, use `npm ci` and set `file=examples/sample.csv`.

```sh
file=node_modules/multi-exchange-excursion-cli/examples/sample.csv
npx multi-exchange-excursion-cli validate "$file" --json
```

The sample produces this output.

```json
{"valid":true,"count":2,"errors":[]}
```

The following commands fetch public data. Results depend on venue availability and retained history.

```sh
npx multi-exchange-excursion-cli analyze "$file" --window 10
npx multi-exchange-excursion-cli analyze "$file" --inclusive --json
npx multi-exchange-excursion-cli summary "$file" --json
npx multi-exchange-excursion-cli export "$file" > excursions.csv
npx multi-exchange-excursion-cli plan-order --exchange binance --symbol BTCUSDT --side buy --price 60000 --quantity 0.001 --trades "$file" --json
npx multi-exchange-excursion-cli execute --exchange binance --symbol BTCUSDT --side buy --price 60000 --quantity 0.001
```

Use `--json` for full nested results. Tables show selected fields. CSV includes timing and coverage as JSON cells. Validation errors stop the command with a nonzero exit code. Public data errors are isolated per trade and reported with coverage issues in JSON or on stderr. A ticker is current context only.

## Trade records

Supply a CSV with a header or a JSON array with the same field names. Record numbers start at 1 for JSON and 2 for CSV, counting the header. Duplicate IDs and invalid fields are errors.

| Field | Meaning |
| --- | --- |
| `id` | Unique nonempty string |
| `exchange`, `symbol` | Lowercase venue identifier and exact venue symbol from the table below |
| `side` | `long` or `short` |
| `entryTime`, `exitTime` | Epoch milliseconds or ISO 8601 with seconds and explicit UTC offset or Z. Exit must follow entry |
| `entryPrice`, `exitPrice` | Positive quote prices per base unit |
| `quantity` | Positive base units |
| `fees` | Optional total nonnegative fees in quote currency, default 0 |

## How to interpret results

- The CLI requests one-minute candles in ascending time windows, sorts by opening time and deduplicates by timestamp. It discards malformed and still-forming bars. The default holding interval includes only minutes entirely within the trade. Both fill prices always participate in a complete calculation. With no full minute between fills, the default uses just the two fills. `--inclusive` includes every overlapping bar and can attribute a high or low from outside the trade. A bar starting exactly at exit never overlaps.
- For longs, MFE is the highest price minus entry and MAE is entry minus the lowest price. Shorts reverse the directions. Both are floored at zero. Each extreme reports price distance, basis points relative to entry, distance times quantity in quote currency, and milliseconds to the first occurrence. Bar times approximate extremes by bar open, clamped to entry. Actual intrabar timing is unknown.
- The realized move is exit minus entry for longs and entry minus exit for shorts. Gross PnL multiplies that move by quantity. Net PnL subtracts fees. Capture divides the realized move by MFE before fees. It can be negative and is null for zero MFE.
- Missing holding minutes make both excursions and capture null. PnL remains computable. Coverage reports expected and missing counts and half-open gap intervals in epoch milliseconds. Each incomplete diagnostic window separately returns null.
- `--window N` chooses 0–1440 full minutes before entry, after entry and after exit, default 15. Zero disables diagnostics. The percentile is the price's position between low and high, clamped to 0–100 and null for flat ranges. Entry windows compare entry. The exit window compares exit and also reports entry position. Positive post-exit directional move means continuation in the trade direction through the last close, negative means reversal.
- Groups use the combination of exchange, symbol and side. Win rate is the fraction with positive net PnL including flat trades in the denominator. The full report separates winners and losers, interpolates p25, median, p75 and p90 of complete MFE/MAE in bps and averages defined capture ratios. After **10 complete trades** in a group, adverse and favorable p75 provide stop and target distances. These are retrospective historical statistics only. They do not predict outcomes or constitute trading advice.

Each trade requests at most 9,000 minutes including windows, in up to 100 pages of 90 minutes. Kraken returns recent OHLC history and HTX exposes the latest 2,000 bars without a historical cursor. Older data may be unavailable even for paginated venues. Public calls are paced per venue within the process, 300 ms apart or 1,100 ms on Kraken, with a 10-second network timeout per request. SDKs can make additional metadata calls. Failed requests are never automatically retried.

## Typed ESM example

This synthetic example runs offline with `node --input-type=module` on stdin or as an `.mjs` file.

```js
import { analyzeTrade } from 'multi-exchange-excursion-cli'
const entryTime = Date.UTC(2025, 0, 1)
const trade = {
  id: 'demo', exchange: 'binance', symbol: 'BTCUSDT', side: 'long',
  entryTime, exitTime: entryTime + 60000,
  entryPrice: 100, exitPrice: 102, quantity: 2, fees: 1
}
const bars = [{ time: entryTime, high: 110, low: 98, close: 102 }]
const { mfe, mae, netPnl, captureRatio } = analyzeTrade(trade, bars, { window: 0 })
console.log(JSON.stringify({ mfe, mae, netPnl, captureRatio }))
```

The example produces this output.

```json
{"mfe":{"price":10,"bps":1000,"quote":20,"timeMs":0},"mae":{"price":2,"bps":200,"quote":4,"timeMs":0},"netPnl":3,"captureRatio":0.2}
```

Use `parseTrades(text, 'csv')` or `parseTrades(text, 'json')` and check `errors` before passing `trades` to `await analyzeTrades(trades, options)`. Use `summarize(rows)` and `exportCsv(rows)` on the results. Lower-level helpers include `fetchTicker`, `fetchCandles` (aligned epoch milliseconds, exclusive end), `instrument` and `roundOrder`.

## Orders and ownership

**Every order starts as a dry run.** `plan-order` always previews one limit order. `execute` previews by default. Both fetch public instrument metadata, round buys down, sells up and quantity down, and show exact decimal values, quote notional, usage and cap checks. Supply `--trades FILE` for optional historical references from the matching long group for buys or short group for sells. The sample is too small to produce references. Only the entry limit order can be sent. **No stop or target order is placed.** Spot sells use available inventory. Hyperliquid orders can change a perpetual position.

Live execution and live cancellation each require **both** `--live` and `--confirm`. In the library, call `planOrder(request)`, `execute(request, guards)` or `cancelOwned(id, guards)`. Supply decimal strings and use `{ live: true, confirm: true }` only for intentional live actions. Private calls go through the installed SDKs. Credentials are read only from the environment. Disable SDK request tracing before live use.

- Use the uppercase venue name with `_API_KEY` and `_API_SECRET`, for example `BINANCE_API_KEY` and `BINANCE_API_SECRET`. Coinbase uses the CDP key name and PEM private key in those two variables. Kraken expects its base64 secret.
- KuCoin, OKX and Bitget also require `KUCOIN_PASSPHRASE`, `OKX_PASSPHRASE` or `BITGET_PASSPHRASE`. HTX also needs `HTX_ACCOUNT_ID`. Hyperliquid uses only `HYPERLIQUID_PRIVATE_KEY`.
- The local SQLite journal at `~/.multi-exchange-excursion-cli/orders.sqlite` shares limits across venues and credentials in one user home. Protect this directory. Other machines and user homes do not share these limits. USD, USDT and USDC each count as one dollar unit without FX conversion. Caps apply to submitted limit notional, excluding fees, with reservations rounded up to millionths. Limits are **100 per order, 250 per rolling hour, 500 per UTC day and three active or uncertain orders**.
- A transaction reserves full budget before sending. Partial fills keep the full reservation. Fills and confirmed cancellations release the active slot and still count toward time limits. No background polling runs. Use `npx multi-exchange-excursion-cli cancel-owned JOURNAL_ID` with the local `id` from execution to preview a cancellation. A live cancel verifies a credential-bound proof over the venue, symbol and recorded order IDs. Credential rotation prevents cancellation with replacement credentials.
- A timeout, rejection without a usable receipt or interrupted submission can leave a reserved slot. Check the exchange directly before any further action. There is no automatic resubmission or release of unknown placements. After `cancel-unknown`, repeating the confirmed command only checks status and can release a confirmed terminal order. A crash during a private request can require manual reconciliation. Never discard the journal to bypass caps.

## SDKs and observed order attribution

These are the pinned versions and default placement fields verified over loopback HTTP. The SDKs supply their own attribution. Cancellations retain SDK defaults, including the absence of a placement ID prefix on Coinbase and Binance cancel requests.

| Venue | Example | npm and source | Placement attribution |
| --- | --- | --- | --- |
| gateio | BTC_USDT | [gateio-api 1.9.0](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api) | X-Gate-Channel-Id |
| kucoin | BTC-USDT | [kucoin-api 2.8.1](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api) | KC-API-PARTNER and partner signature |
| coinbase | BTC-USD | [coinbase-api 1.6.0](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api) | cbnode client order ID prefix |
| hyperliquid | BTC | [@siebly/hyperliquid-api 1.2.0](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) | SIEBLY referral, possible fee approval and approved builder |
| kraken | XBTUSD | [@siebly/kraken-api 1.3.1](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api) | broker |
| htx | btcusdt | [@siebly/htx-api 1.2.1](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api) | channel_code |
| binance | BTCUSDT | [binance 3.9.0](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance) | x-C5MUFJUJ client order ID prefix |
| bybit | BTCUSDT | [bybit-api 4.10.2](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api) | x-referer |
| okx | BTC-USDT | [okx-api 3.4.0](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api) | tag |
| bitget | BTCUSDT | [bitget-api 3.4.1](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api) | X-CHANNEL-API-CODE |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests use generated credentials and loopback HTTP. Package verification requires npm registry access and tar. To opt in to public candles and tickers on all ten venues, run `RUN_LIVE_TESTS=1 npm run test:live` after building. Any failure or missing opt-in causes a nonzero exit. The live test never places orders.

[MIT license](LICENSE)
