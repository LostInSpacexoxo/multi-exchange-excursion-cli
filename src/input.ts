import { parse } from "csv-parse/sync";
export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export interface Trade {
  id: string;
  exchange: Exchange;
  symbol: string;
  side: "long" | "short";
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  quantity: number;
  fees?: number;
}
export function exchange(value: unknown): Exchange {
  const name = exchanges.find((x) => x === value);
  if (!name) throw new Error("unknown exchange");
  return name;
}
export function symbolName(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/.test(value))
    throw new Error("invalid symbol");
  return value;
}
function timestamp(v: unknown, field: string) {
  if (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))) {
    const ms = Number(v);
    if (Number.isSafeInteger(ms) && ms >= 0 && ms < 8640000000000000) return ms;
  }
  if (
    typeof v === "string" &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v)
  ) {
    const ms = Date.parse(v);
    const day = v.slice(0, 10);
    if (
      Number.isFinite(ms) &&
      ms >= 0 &&
      Date.parse(day) >= 0 &&
      new Date(day).toISOString().startsWith(day)
    )
      return ms;
  }
  throw new Error(`invalid ${field}`);
}
export function amount(v: unknown, field: string, zero = false) {
  if (
    (typeof v !== "number" &&
      !(typeof v === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v))) ||
    !Number.isFinite(Number(v)) ||
    Number(v) < 0 ||
    (!zero && Number(v) === 0)
  )
    throw new Error(`invalid ${field}`);
  return Number(v);
}
function decode(row: Record<string, unknown>): Trade {
  const { id, side } = row;
  if (typeof id !== "string" || !id.trim()) throw new Error("invalid id");
  if (side !== "long" && side !== "short") throw new Error("invalid side");
  const entryTime = timestamp(row.entryTime, "entryTime"),
    exitTime = timestamp(row.exitTime, "exitTime");
  if (exitTime <= entryTime) throw new Error("exitTime must follow entryTime");
  return {
    id: id.trim(),
    side,
    entryTime,
    exitTime,
    exchange: exchange(row.exchange),
    symbol: symbolName(row.symbol),
    entryPrice: amount(row.entryPrice, "entryPrice"),
    exitPrice: amount(row.exitPrice, "exitPrice"),
    quantity: amount(row.quantity, "quantity"),
    fees: row.fees === undefined || row.fees === "" ? 0 : amount(row.fees, "fees", true),
  };
}
export function parseTrades(text: string, format: "csv" | "json") {
  const trades: Trade[] = [],
    errors: { row: number; message: string }[] = [];
  const seen = new Set<string>();
  try {
    const rows: unknown =
      format === "json"
        ? JSON.parse(text)
        : parse(text, {
            bom: true,
            skip_empty_lines: true,
            trim: true,
            relax_column_count: true,
            columns: (headers: string[]) => {
              if (new Set(headers).size !== headers.length) throw new Error();
              return headers;
            },
            on_record: (record: unknown, ctx: { error?: Error }) => (ctx.error ? false : record),
          });
    if (!Array.isArray(rows) || !rows.length) throw new Error();
    rows.forEach((value, i) => {
      try {
        if (!value || typeof value !== "object") throw new Error("invalid row");
        const trade = decode(value);
        if (seen.has(trade.id)) throw new Error("duplicate id");
        seen.add(trade.id);
        trades.push(trade);
      } catch (e) {
        errors.push({ row: i + (format === "csv" ? 2 : 1), message: (e as Error).message });
      }
    });
  } catch (e) {
    errors.push({
      row: Number((e as { lines?: number }).lines) || 1,
      message: `invalid or empty ${format}`,
    });
  }
  return { trades, errors };
}
