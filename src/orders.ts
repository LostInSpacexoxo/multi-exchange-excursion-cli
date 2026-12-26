import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Decimal } from "decimal.js";
import { disclaimer } from "./analysis.js";
import { type Exchange, exchange, symbolName } from "./input.js";
import { type Instrument, instrument } from "./market.js";
import { account, cancel, submit, terminalState } from "./private.js";

export const disclosure =
  "Hyperliquid SDK 1.2.0 sets a referral code and may approve a 0.1% builder fee.";
export interface OrderRequest {
  exchange: Exchange;
  symbol: string;
  side: "buy" | "sell";
  price: string;
  quantity: string;
  references?: { stopBps: number; targetBps: number };
}
export interface Guards {
  live?: boolean;
  confirm?: boolean;
}
const D = Decimal.clone({ precision: 100 });
const caps = Object.freeze({ perOrder: 100, hour: 250, day: 500, active: 3 });
function positive(s: string) {
  if (typeof s !== "string" || !/^\d{1,20}(?:\.\d{1,20})?$/.test(s) || new D(s).lte(0))
    throw new Error("expected positive decimal");
  return new D(s);
}
export function roundOrder(request: OrderRequest, grid: Instrument) {
  const { price, quantity, side, references } = request;
  if (side !== "buy" && side !== "sell") throw new Error("invalid order side");
  const tick = positive(grid.tick),
    lot = positive(grid.lot);
  const roundedPrice = positive(price)
    .div(tick)
    .toDecimalPlaces(0, side === "buy" ? D.ROUND_FLOOR : D.ROUND_CEIL)
    .times(tick);
  const size = positive(quantity).div(lot).floor().times(lot);
  if (size.isZero() || roundedPrice.isZero()) throw new Error("below tick or lot");
  const notional = roundedPrice.times(size);
  const direction = side === "buy" ? 1 : -1;
  function level(bps: number) {
    const value = roundedPrice.times(new D(bps).div(10000).plus(1));
    if (!value.isFinite() || value.lte(0)) return null;
    // Hyperliquid's significant-figure constraint can change across powers of ten.
    const increment =
      request.exchange === "hyperliquid"
        ? new D(10).pow(-Math.max(0, Math.min(6 - lot.dp(), 4 - value.e)))
        : tick;
    const p = value.div(increment).round().times(increment);
    return p.isFinite() && p.gt(0) ? p.toFixed() : null;
  }
  return {
    exchange: exchange(request.exchange),
    symbol: symbolName(request.symbol),
    side,
    type: "limit" as const,
    price: roundedPrice.toFixed(),
    quantity: size.toFixed(),
    notional: notional.toFixed(),
    ...grid,
    references: references
      ? {
          stop: level(-direction * references.stopBps),
          target: level(direction * references.targetBps),
          disclaimer,
        }
      : null,
  };
}
export type Plan = ReturnType<typeof roundOrder>;
function location() {
  return join(homedir(), ".multi-exchange-excursion-cli", "orders.sqlite");
}
function open() {
  const path = location();
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS orders(
 id TEXT PRIMARY KEY, created INTEGER NOT NULL, micros INTEGER NOT NULL,
 venue TEXT NOT NULL, symbol TEXT NOT NULL, state TEXT NOT NULL,
 remote TEXT, proof TEXT, plan TEXT NOT NULL) STRICT`);
  return db;
}
function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
function budget(plan: Plan, db?: DatabaseSync) {
  const now = Date.now();
  const usage = db
    ?.prepare(`SELECT
 COALESCE(SUM(CASE WHEN created>? THEN micros ELSE 0 END),0) AS hour,
 COALESCE(SUM(CASE WHEN created>=? THEN micros ELSE 0 END),0) AS day,
 COUNT(*) FILTER(WHERE state NOT IN ('filled','cancelled')) AS active FROM orders`)
    .get(now - 3600000, now - (now % 86400000));
  const amount = new D(plan.notional).times(1e6).ceil();
  const used = {
    hour: Number(usage?.hour ?? 0) / 1e6,
    day: Number(usage?.day ?? 0) / 1e6,
    active: Number(usage?.active ?? 0),
  };
  const checks = {
    dollarQuote: ["USD", "USDT", "USDC"].includes(plan.quote),
    perOrder: amount.lte(caps.perOrder * 1e6),
    hour: amount.plus(Number(usage?.hour ?? 0)).lte(caps.hour * 1e6),
    day: amount.plus(Number(usage?.day ?? 0)).lte(caps.day * 1e6),
    active: used.active < caps.active,
  };
  return { checks, used, caps, now, micros: amount.toNumber() };
}
async function prepare(request: OrderRequest) {
  const copy = { ...request };
  positive(copy.price);
  positive(copy.quantity);
  const grid = await instrument(exchange(copy.exchange), symbolName(copy.symbol), copy.price).catch(
    () => {
      throw new Error("instrument metadata unavailable");
    },
  );
  return roundOrder(copy, grid);
}
export async function planOrder(request: OrderRequest) {
  const plan = await prepare(request);
  const db = existsSync(location()) ? open() : undefined;
  try {
    const { checks, used, caps } = budget(plan, db);
    return { dryRun: true, plan, checks, used, caps };
  } finally {
    db?.close();
  }
}
function authorize(guards: Guards) {
  if (guards.live !== true) return false;
  if (guards.confirm !== true) throw new Error("live requires --confirm");
  return true;
}
export async function execute(request: OrderRequest, guards: Guards = {}) {
  if (!authorize(guards)) return planOrder(request);
  const plan = await prepare(request);
  const user = account(plan.exchange),
    id = randomUUID();
  const db = open();
  try {
    const safety = transaction(db, () => {
      const { checks, used, caps, now, micros } = budget(plan, db);
      for (const [name, passed] of Object.entries(checks))
        if (!passed) throw new Error(`blocked by ${name} cap`);
      db.prepare(
        "INSERT INTO orders(id,created,micros,venue,symbol,state,plan,proof) VALUES(?,?,?,?,?,'pending',?,?)",
      ).run(
        id,
        now,
        micros,
        plan.exchange,
        plan.symbol,
        JSON.stringify(plan),
        user.proof(id, plan.symbol, ""),
      );
      return { checks, used, caps };
    });
    const result = { dryRun: false, id, plan, ...safety };
    try {
      const receipt = await submit(user, plan);
      const proof = user.proof(id, plan.symbol, receipt.orderId);
      db.prepare("UPDATE orders SET state=?,remote=?,proof=? WHERE id=?").run(
        receipt.state,
        receipt.orderId,
        proof,
        id,
      );
      return { ...result, ...receipt };
    } catch {
      db.prepare("UPDATE orders SET state='unknown' WHERE id=?").run(id);
      return { ...result, state: "unknown" as const };
    }
  } finally {
    db.close();
  }
}
export async function cancelOwned(id: string, guards: Guards = {}) {
  const live = authorize(guards);
  if (!existsSync(location())) throw new Error("no owned orders");
  const db = open();
  try {
    const order = db
      .prepare("SELECT * FROM orders WHERE id=? AND state IN ('open','partial','cancel-unknown')")
      .get(id);
    if (!order) throw new Error("no cancellable owned order");
    const v = exchange(order.venue),
      symbol = symbolName(order.symbol),
      orderId = String(order.remote);
    const action = order.state === "cancel-unknown" ? "status" : "cancel";
    const result = { id, exchange: v, symbol, orderId, action, dryRun: !live };
    if (!live) return { ...result, state: "preview" };
    const user = account(v);
    if (user.proof(id, symbol, orderId) !== order.proof)
      throw new Error("order ownership mismatch");
    if (action === "status") {
      const state = await terminalState(user, v, symbol, orderId).catch(() => "cancel-unknown");
      db.prepare("UPDATE orders SET state=? WHERE id=? AND state='cancel-unknown' AND proof=?").run(
        state,
        id,
        order.proof,
      );
      return { ...result, state };
    }
    const claim = db
      .prepare(
        "UPDATE orders SET state='cancelling' WHERE id=? AND state IN ('open','partial') AND proof=?",
      )
      .run(id, order.proof);
    if (!claim.changes) throw new Error("already claimed");
    const confirmed = await cancel(user, v, symbol, orderId).catch(() => false);
    const state = confirmed ? "cancelled" : "cancel-unknown";
    db.prepare("UPDATE orders SET state=? WHERE id=?").run(state, id);
    return { ...result, state };
  } finally {
    db.close();
  }
}
