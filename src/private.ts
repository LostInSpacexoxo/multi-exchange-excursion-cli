import { createHmac } from "node:crypto";
import { Decimal } from "decimal.js";
import { clients } from "./clients.js";
import type { Exchange } from "./input.js";
import type { Plan } from "./orders.js";

const tracing = ["GATE", "KUCOIN", "CB", "KRAKEN", "HTX", "BYBIT", "BITGET"].some(
  (prefix) => process.env[`${prefix}TRACE`],
);
export function account(v: Exchange) {
  if (tracing) throw new Error("disable SDK trace logging before trading");
  const read = (suffix: string) => {
    const name = `${v.toUpperCase()}_${suffix}`;
    const value = process.env[name];
    if (!value?.trim()) throw new Error(`missing ${name}`);
    return value;
  };
  const secret = read(v === "hyperliquid" ? "PRIVATE_KEY" : "API_SECRET");
  const key = v === "hyperliquid" ? undefined : read("API_KEY");
  const pass = ["kucoin", "okx", "bitget"].includes(v) ? read("PASSPHRASE") : undefined;
  const accountId = v === "htx" ? read("ACCOUNT_ID") : "";
  const sdk = clients(key, secret, pass);
  return {
    sdk,
    accountId,
    proof: (id: string, symbol: string, orderId: string) =>
      createHmac("sha256", secret)
        .update(JSON.stringify([v, key, pass, accountId, id, symbol, orderId]))
        .digest("hex"),
  };
}
type Account = ReturnType<typeof account>;
function receipt(id: unknown, state: "open" | "partial" | "filled" = "open") {
  if (
    (typeof id !== "string" && !Number.isSafeInteger(id)) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(String(id))
  )
    throw new Error("invalid order id");
  return { orderId: String(id), state };
}
export async function submit(
  { sdk, accountId }: Account,
  { exchange, symbol, side, price, quantity: size }: Plan,
) {
  const upper = side === "buy" ? "BUY" : "SELL";
  switch (exchange) {
    case "gateio": {
      const r = await sdk.gateio().submitSpotOrder({
        currency_pair: symbol,
        account: "spot",
        side,
        type: "limit",
        amount: size,
        price,
      });
      return receipt(
        r.id,
        r.finish_as === "filled" ? "filled" : Number(r.left) < Number(size) ? "partial" : "open",
      );
    }
    case "kucoin": {
      const r = await sdk.kucoin().submitHFOrder({ symbol, side, type: "limit", size, price });
      if (r.code === "200000") return receipt(r.data.orderId);
      break;
    }
    case "coinbase": {
      const r = await sdk.coinbase().submitOrder({
        product_id: symbol,
        side: upper,
        order_configuration: {
          limit_limit_gtc: { base_size: size, limit_price: price, post_only: false },
        },
      });
      if (r.success) return receipt(r.success_response?.order_id);
      break;
    }
    case "hyperliquid": {
      const r = await sdk
        .hyperliquid()
        .submitLimitOrder({ symbol, side, price, size, timeInForce: "Gtc" });
      if (r.status === "ok") {
        const s = r.response.data.statuses[0];
        if ("resting" in s) return receipt(s.resting.oid);
        if ("filled" in s)
          return receipt(
            s.filled.oid,
            new Decimal(s.filled.totalSz).eq(size) ? "filled" : "partial",
          );
      }
      break;
    }
    case "kraken": {
      const r = await sdk
        .kraken()
        .submitOrder({ pair: symbol, type: side, ordertype: "limit", volume: size, price });
      if (!r.error.length) return receipt(r.result.txid[0]);
      break;
    }
    case "htx": {
      const r = await sdk.htx().submitOrder({
        "account-id": accountId,
        symbol,
        type: side === "buy" ? "buy-limit" : "sell-limit",
        price,
        amount: size,
      });
      if (r.status === "ok") return receipt(r.data);
      break;
    }
    case "binance": {
      const r = await sdk.binance().submitNewOrder({
        symbol,
        type: "LIMIT",
        timeInForce: "GTC",
        side: upper,
        price,
        quantity: size,
        newOrderRespType: "FULL",
      });
      return receipt(
        r.orderId,
        r.status === "FILLED" ? "filled" : r.status === "PARTIALLY_FILLED" ? "partial" : "open",
      );
    }
    case "bybit": {
      const r = await sdk.bybit().submitOrder({
        category: "spot",
        symbol,
        side: side === "buy" ? "Buy" : "Sell",
        orderType: "Limit",
        qty: size,
        price,
      });
      if (r.retCode === 0) return receipt(r.result.orderId);
      break;
    }
    case "okx": {
      const [r] = await sdk.okx().submitOrder({
        instId: symbol,
        tdMode: "cash",
        side,
        ordType: "limit",
        px: price,
        sz: size,
      });
      if (r.sCode === "0") return receipt(r.ordId);
      break;
    }
    case "bitget": {
      const r = await sdk
        .bitget()
        .spotSubmitOrder({ symbol, side, orderType: "limit", force: "gtc", price, size });
      if (r.code === "00000") return receipt(r.data.orderId);
      break;
    }
  }
  throw new Error("unconfirmed submission");
}

// An accepted cancel can still be pending. Require a terminal result before freeing a slot.
export async function cancel({ sdk }: Account, v: Exchange, symbol: string, orderId: string) {
  switch (v) {
    case "gateio": {
      const r = await sdk.gateio().cancelSpotOrder({ currency_pair: symbol, order_id: orderId });
      return r.id === orderId && r.status === "cancelled";
    }
    case "kucoin": {
      const r = await sdk.kucoin().cancelHFOrderSync({ symbol, orderId });
      return r.code === "200000" && r.data.orderId === orderId && r.data.status === "done";
    }
    case "coinbase": {
      const c = sdk.coinbase();
      const {
        results: [r],
      } = await c.cancelOrders({ order_ids: [orderId] });
      if (!r.success || r.order_id !== orderId) return false;
      const { order } = await c.getOrder({ order_id: orderId });
      return order.order_id === orderId && order.status === "CANCELLED";
    }
    case "hyperliquid": {
      if (!Number.isSafeInteger(+orderId) || String(+orderId) !== orderId) return false;
      const r = await sdk.hyperliquid().cancelOrders({ cancels: [{ a: symbol, o: +orderId }] });
      return r.status === "ok" && r.response.data.statuses[0] === "success";
    }
    case "kraken": {
      const r = await sdk.kraken().cancelOrder({ txid: orderId });
      return !r.error.length && r.result.count === 1 && !r.result.pending;
    }
    case "htx": {
      const c = sdk.htx();
      const r = await c.cancelOrderById({ orderId, symbol });
      if (r.status !== "ok" || r.data !== orderId) return false;
      const { data } = await c.getOrder({ orderId });
      return String(data.id) === orderId && ["canceled", "partial-canceled"].includes(data.state);
    }
    case "binance": {
      const r = await sdk.binance().cancelOrder({ symbol, orderId });
      return String(r.orderId) === orderId && r.status === "CANCELED";
    }
    case "bybit": {
      const c = sdk.bybit();
      const params = { category: "spot" as const, symbol, orderId };
      const r = await c.cancelOrder(params);
      if (r.retCode !== 0 || r.result.orderId !== orderId) return false;
      const history = await c.getHistoricOrders(params);
      return (
        history.retCode === 0 &&
        history.result.list.some(
          (o) =>
            o.orderId === orderId &&
            ["Cancelled", "PartiallyFilledCanceled"].includes(o.orderStatus),
        )
      );
    }
    case "okx": {
      const c = sdk.okx();
      const params = { instId: symbol, ordId: orderId };
      const [r] = await c.cancelOrder(params);
      if (r.sCode !== "0" || r.ordId !== orderId) return false;
      const [o] = await c.getOrderDetails(params);
      return o.ordId === orderId && o.state === "canceled";
    }
    case "bitget": {
      const c = sdk.bitget();
      const r = await c.spotCancelOrder({ symbol, orderId });
      if (r.code !== "00000" || r.data.orderId !== orderId) return false;
      const result = await c.getSpotOrder({ orderId });
      return (
        result.code === "00000" &&
        result.data.some((o) => o.orderId === orderId && o.status === "cancelled")
      );
    }
  }
}
