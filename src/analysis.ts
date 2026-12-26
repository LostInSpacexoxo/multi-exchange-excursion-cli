import { stringify } from "csv-stringify/sync";
import { Decimal } from "decimal.js";
import type { Trade } from "./input.js";
export interface Candle {
  time: number;
  high: number;
  low: number;
  close: number;
}
export interface Options {
  window?: number;
  inclusive?: boolean;
}
export const minute = 60000;
const floor = (ms: number) => Math.floor(ms / minute) * minute;
const ceil = (ms: number) => Math.ceil(ms / minute) * minute;
export function intervals(t: Trade, { window = 15, inclusive = false }: Options = {}) {
  if (!Number.isInteger(window) || window < 0 || window > 1440)
    throw new Error("window must be 0 to 1440 minutes");
  const span = window * minute;
  return {
    beforeEntry: [floor(t.entryTime) - span, floor(t.entryTime)],
    holding: [
      inclusive ? floor(t.entryTime) : ceil(t.entryTime),
      inclusive ? ceil(t.exitTime) : Math.max(ceil(t.entryTime), floor(t.exitTime)),
    ],
    afterEntry: [ceil(t.entryTime), ceil(t.entryTime) + span],
    afterExit: [ceil(t.exitTime), ceil(t.exitTime) + span],
  } as const;
}
export function normalize(bars: readonly Candle[]) {
  const byTime = new Map<number, Candle>();
  for (const b of bars) {
    if (
      !Number.isSafeInteger(b.time) ||
      b.time % minute ||
      ![b.low, b.high, b.close].every((n) => Number.isFinite(n) && n > 0) ||
      b.low > b.close ||
      b.high < b.close
    )
      continue;
    byTime.set(b.time, b);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
function slice(bars: Candle[], [start, end]: readonly [number, number]) {
  const data = bars.filter((b) => b.time >= start && b.time < end);
  const expected = (end - start) / minute;
  const gaps: { from: number; to: number }[] = [];
  let cursor = start;
  for (const bar of data) {
    if (bar.time > cursor) gaps.push({ from: cursor, to: bar.time });
    cursor = bar.time + minute;
  }
  if (cursor < end) gaps.push({ from: cursor, to: end });
  return { data, coverage: { expected, missing: expected - data.length, gaps } };
}
type Slice = ReturnType<typeof slice>;
function diagnostic({ data, coverage }: Slice, price: number, sign: number, entry = price) {
  if (coverage.missing || !data.length) return null;
  const low = Math.min(...data.map((b) => b.low)),
    high = Math.max(...data.map((b) => b.high));
  const close = data[data.length - 1].close;
  const percentile = (value: number) =>
    high === low ? null : Math.min(100, Math.max(0, ((value - low) * 100) / (high - low)));
  return {
    low,
    high,
    close,
    percentile: percentile(price),
    entryPercentile: percentile(entry),
    directionalMove: new Decimal(close).minus(price).times(sign).toNumber(),
  };
}
export const disclaimer =
  "Retrospective historical statistics only. These diagnostics and reference levels are not predictions or trading advice.";
export function analyzeTrade(trade: Trade, bars: readonly Candle[], options: Options = {}) {
  const ranges = intervals(trade, options),
    clean = normalize(bars);
  const holding = slice(clean, ranges.holding),
    before = slice(clean, ranges.beforeEntry),
    following = slice(clean, ranges.afterEntry),
    after = slice(clean, ranges.afterExit);
  const { entryPrice, exitPrice, quantity, entryTime, exitTime } = trade;
  const sign = trade.side === "long" ? 1 : -1;
  const move = new Decimal(exitPrice).minus(entryPrice).times(sign);
  const gross = move.times(quantity);
  function extreme(direction: number) {
    if (holding.coverage.missing) return null;
    let best = entryPrice,
      time = entryTime;
    for (const bar of holding.data) {
      const p = direction > 0 ? bar.high : bar.low;
      if ((p - best) * direction > 0) {
        best = p;
        time = Math.max(entryTime, bar.time);
      }
    }
    if ((exitPrice - best) * direction > 0) {
      best = exitPrice;
      time = exitTime;
    }
    const diff = new Decimal(best).minus(entryPrice).abs();
    return {
      price: diff.toNumber(),
      bps: diff.times(10000).div(entryPrice).toNumber(),
      quote: diff.times(quantity).toNumber(),
      timeMs: time - entryTime,
    };
  }
  const mfe = extreme(sign),
    mae = extreme(-sign);
  return {
    trade,
    mfe,
    mae,
    grossPnl: gross.toNumber(),
    netPnl: gross.minus(trade.fees ?? 0).toNumber(),
    captureRatio: mfe?.price ? move.div(mfe.price).toNumber() : null,
    coverage: {
      holding: holding.coverage,
      beforeEntry: before.coverage,
      afterEntry: following.coverage,
      afterExit: after.coverage,
    },
    timing: {
      beforeEntry: diagnostic(before, entryPrice, sign),
      afterEntry: diagnostic(following, entryPrice, sign),
      afterExit: diagnostic(after, exitPrice, sign, entryPrice),
    },
    disclaimer,
  };
}
export type Analysis = ReturnType<typeof analyzeTrade>;
function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  function p(f: number) {
    if (!values.length) return null;
    const i = (values.length - 1) * f,
      lo = values[Math.floor(i)];
    return lo + (values[Math.ceil(i)] - lo) * (i % 1);
  }
  return { p25: p(0.25), p50: p(0.5), p75: p(0.75), p90: p(0.9) };
}
function distribution(rows: Analysis[]) {
  const complete = rows.filter((r) => r.mfe);
  const captures = complete.flatMap((r) => (r.captureRatio === null ? [] : [r.captureRatio]));
  return {
    count: rows.length,
    complete: complete.length,
    mfeBps: percentiles(complete.flatMap((r) => r.mfe?.bps ?? [])),
    maeBps: percentiles(complete.flatMap((r) => r.mae?.bps ?? [])),
    averageCapture: captures.length ? captures.reduce((a, b) => a + b) / captures.length : null,
  };
}
export function summarize(rows: Analysis[]) {
  const groups = Map.groupBy(rows, ({ trade: t }) =>
    JSON.stringify([t.exchange, t.symbol, t.side]),
  );
  return Array.from(groups.values(), (items) => {
    const { exchange, symbol, side } = items[0].trade;
    const winners = distribution(items.filter((r) => r.netPnl > 0)),
      losers = distribution(items.filter((r) => r.netPnl < 0));
    const total = distribution(items);
    const stopBps = total.maeBps.p75,
      targetBps = total.mfeBps.p75;
    return {
      exchange,
      symbol,
      side,
      ...total,
      winRate: winners.count / items.length,
      winners,
      losers,
      references:
        total.complete >= 10 && stopBps !== null && targetBps !== null
          ? { stopBps, targetBps }
          : null,
      disclaimer,
    };
  });
}
export function exportCsv(rows: (Analysis & { last?: number | null; errors?: string[] })[]) {
  if (!rows.length) return "";
  return stringify(
    rows.map(
      ({ trade, mfe, mae, captureRatio, netPnl, grossPnl, coverage, timing, last, errors }) => ({
        ...trade,
        mfePrice: mfe?.price,
        mfeBps: mfe?.bps,
        mfeQuote: mfe?.quote,
        mfeTimeMs: mfe?.timeMs,
        maePrice: mae?.price,
        maeBps: mae?.bps,
        maeQuote: mae?.quote,
        maeTimeMs: mae?.timeMs,
        captureRatio,
        grossPnl,
        netPnl,
        missing: coverage.holding.missing,
        coverage: JSON.stringify(coverage),
        timing: JSON.stringify(timing),
        last,
        errors: errors?.join(" | "),
        disclaimer,
      }),
    ),
    { header: true, escape_formulas: true },
  );
}
