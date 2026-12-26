#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  analyzeTrades,
  cancelOwned,
  disclaimer,
  disclosure,
  exchange,
  exchanges,
  execute,
  exportCsv,
  type OrderRequest,
  parseTrades,
  planOrder,
  summarize,
  symbolName,
} from "./index.js";

const help = `multi-exchange-excursion-cli 0.1.0

  validate FILE
  analyze FILE [--window MINUTES] [--inclusive]
  summary FILE [--window MINUTES] [--inclusive]
  export FILE [--window MINUTES] [--inclusive]  (CSV on stdout)
  plan-order --exchange VENUE --symbol PAIR --side buy|sell --price N --quantity N [--trades FILE]
  execute    --exchange VENUE --symbol PAIR --side buy|sell --price N --quantity N [--trades FILE] [--live --confirm]
  cancel-owned JOURNAL_ID [--live --confirm]

Use --json for JSON output. FILE is a CSV or JSON trade file. Default window is 15 minutes.
Venues: ${exchanges.join(", ")}
Dry run by default. Live requests require environment credentials. ${disclosure}
${disclaimer}`;
const bool = { type: "boolean" } as const;
const str = { type: "string" } as const;
function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      strict: true,
      tokens: true,
      options: {
        help: { ...bool, short: "h" },
        json: bool,
        window: str,
        inclusive: bool,
        exchange: str,
        symbol: str,
        side: str,
        price: str,
        quantity: str,
        trades: str,
        live: bool,
        confirm: bool,
      },
    });
  } catch {
    throw new Error("invalid arguments, see --help");
  }
}
function read(file: string) {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error("cannot read trade file");
  }
  if (!/\.(csv|json)$/i.test(file)) throw new Error("expected .csv or .json");
  return parseTrades(text, /\.json$/i.test(file) ? "json" : "csv");
}
function output(value: object, json: boolean) {
  if (json) console.log(JSON.stringify(value));
  else if (Array.isArray(value)) console.table(value);
  else
    console.table(
      Object.entries(value).map(([field, v]) => ({
        field,
        value: typeof v === "object" ? JSON.stringify(v) : v,
      })),
    );
}
const analysisFlags = ["window", "inclusive"];
const orderFlags = ["exchange", "symbol", "side", "price", "quantity", "trades", ...analysisFlags];
const liveFlags = ["live", "confirm"];
const flags = new Map([
  ["validate", []],
  ["analyze", analysisFlags],
  ["summary", analysisFlags],
  ["export", analysisFlags],
  ["plan-order", orderFlags],
  ["execute", [...orderFlags, ...liveFlags]],
  ["cancel-owned", liveFlags],
]);
async function main() {
  const {
    values: f,
    positionals: [cmd, file, ...extra],
    tokens,
  } = parse();
  if (f.live) console.error(disclosure);
  if (f.help || !cmd) {
    console.log(help);
    return;
  }
  const json = f.json === true;
  const allowed = flags.get(cmd);
  const options = tokens.filter((t) => t.kind === "option").map((t) => t.name);
  if (
    !allowed ||
    extra.length ||
    new Set(options).size !== options.length ||
    options.some((k) => k !== "json" && !allowed.includes(k))
  )
    throw new Error("invalid command or options, see --help");
  if (f.live && !f.confirm) throw new Error("live requires --confirm");
  if (cmd === "cancel-owned") {
    if (!file) throw new Error("expected journal id");
    const result = await cancelOwned(file, f);
    output(result, json);
    if (result.state === "cancel-unknown") process.exitCode = 1;
    return;
  }
  const ordering = cmd === "plan-order" || cmd === "execute";
  if (ordering ? file !== undefined : !file) throw new Error("check file arguments, see --help");
  const window = f.window === undefined ? 15 : Number(f.window);
  if (!Number.isInteger(window) || window < 0 || window > 1440 || f.window === "")
    throw new Error("window must be 0 to 1440 minutes");
  const input = ordering ? f.trades : file;
  const { trades, errors } = input ? read(input) : { trades: [], errors: [] };
  if (cmd === "validate" || errors.length) {
    if (errors.length) process.exitCode = 1;
    if (cmd === "export" && !json) console.error(JSON.stringify(errors));
    else if (json) output({ valid: !errors.length, count: trades.length, errors }, true);
    else if (errors.length) console.table(errors);
    else console.log(`Validated ${trades.length} trades`);
    return;
  }
  let request: OrderRequest | undefined;
  if (ordering) {
    if (!f.price || !f.quantity || (f.side !== "buy" && f.side !== "sell"))
      throw new Error("expected price, quantity and buy or sell");
    request = {
      exchange: exchange(f.exchange),
      symbol: symbolName(f.symbol),
      side: f.side,
      price: f.price,
      quantity: f.quantity,
    };
  }
  const rows = await analyzeTrades(trades, { window, inclusive: f.inclusive });
  const issues = rows
    .filter((r) => r.errors.length || Object.values(r.coverage).some((c) => c.missing))
    .map((r) => ({ id: r.trade.id, errors: r.errors, coverage: r.coverage }));
  if (issues.length && !json) console.error(JSON.stringify(issues));
  if (request) {
    const { exchange: v, symbol, side } = request;
    const group = summarize(rows).find(
      (g) =>
        g.exchange === v && g.symbol === symbol && g.side === (side === "buy" ? "long" : "short"),
    );
    request.references = group?.references ?? undefined;
    const result = cmd === "execute" ? await execute(request, f) : await planOrder(request);
    output({ ...result, issues }, json);
    if ("state" in result && result.state === "unknown") process.exitCode = 1;
    return;
  }
  if (cmd === "export" && !json) {
    process.stdout.write(exportCsv(rows));
    return;
  }
  if (!json) console.log(disclaimer);
  if (cmd === "summary") {
    const groups = summarize(rows);
    if (json) output({ groups, issues }, true);
    else
      console.table(
        groups.map((g) => ({
          exchange: g.exchange,
          symbol: g.symbol,
          side: g.side,
          count: g.count,
          complete: g.complete,
          winRate: g.winRate,
          mfeBpsP50: g.mfeBps.p50,
          maeBpsP50: g.maeBps.p50,
          capture: g.averageCapture,
          stopBps: g.references?.stopBps,
          targetBps: g.references?.targetBps,
        })),
      );
  } else if (json) output(rows, true);
  else
    console.table(
      rows.map((r) => ({
        id: r.trade.id,
        exchange: r.trade.exchange,
        symbol: r.trade.symbol,
        side: r.trade.side,
        mfeBps: r.mfe?.bps ?? null,
        maeBps: r.mae?.bps ?? null,
        missing: r.coverage.holding.missing,
        net: r.netPnl,
        capture: r.captureRatio,
        beforePct: r.timing.beforeEntry?.percentile,
        afterPct: r.timing.afterEntry?.percentile,
        continuation: r.timing.afterExit?.directionalMove,
        last: r.last,
      })),
    );
}
main().catch((e) => {
  console.error(e instanceof Error && !("code" in e) ? e.message : "command failed");
  process.exitCode = 1;
});
