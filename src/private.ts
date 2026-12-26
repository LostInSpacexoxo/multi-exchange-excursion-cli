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
  const secret = v === "hyperliquid" ? read("PRIVATE_KEY") : read("API_SECRET");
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
      break;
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
      break;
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
      break;
    }
    case "okx": {
      const c = sdk.okx();
      const params = { instId: symbol, ordId: orderId };
      const [r] = await c.cancelOrder(params);
      if (r.sCode !== "0" || r.ordId !== orderId) return false;
      break;
    }
    case "bitget": {
      const c = sdk.bitget();
      const r = await c.spotCancelOrder({ symbol, orderId });
      if (r.code !== "00000" || r.data.orderId !== orderId) return false;
      break;
    }
  }
  return (await terminalState({ sdk }, v, symbol, orderId)) === "cancelled";
}

// Status-only reconciliation cannot issue a second cancel.
export async function terminalState(
  { sdk }: Pick<Account, "sdk">,
  v: Exchange,
  symbol: string,
  orderId: string,
) {
  let status: string | undefined;
  switch (v) {
    case "gateio": {
      const o = await sdk.gateio().getSpotOrder({ currency_pair: symbol, order_id: orderId });
      if (o.id === orderId) status = o.status;
      break;
    }
    case "kucoin": {
      const r = await sdk.kucoin().getHFOrderDetailsByOrderId({ symbol, orderId });
      if (r.code === "200000" && r.data.id === orderId && r.data.active === false)
        status = r.data.cancelExist ? "cancelled" : "filled";
      break;
    }
    case "coinbase": {
      const { order } = await sdk.coinbase().getOrder({ order_id: orderId });
      if (order.order_id === orderId) status = order.status;
      break;
    }
    case "hyperliquid": {
      const r = await sdk.hyperliquid().getOrderStatus({ oid: orderId });
      if (r.status === "order" && String(r.order.order.oid) === orderId) status = r.order.status;
      break;
    }
    case "kraken": {
      const r = await sdk.kraken().getOrders({ txid: orderId });
      if (!r.error.length) status = r.result[orderId]?.status;
      break;
    }
    case "htx": {
      const r = await sdk.htx().getOrder({ orderId });
      if (r.status === "ok" && String(r.data.id) === orderId) status = r.data.state;
      break;
    }
    case "binance": {
      const r = await sdk.binance().getOrder({ symbol, orderId });
      if (String(r.orderId) === orderId) status = r.status;
      break;
    }
    case "bybit": {
      const history = await sdk.bybit().getHistoricOrders({ category: "spot", symbol, orderId });
      if (history.retCode === 0)
        status = history.result.list.find((o) => o.orderId === orderId)?.orderStatus;
      break;
    }
    case "okx": {
      const [o] = await sdk.okx().getOrderDetails({ instId: symbol, ordId: orderId });
      if (o.ordId === orderId) status = o.state;
      break;
    }
    case "bitget": {
      const r = await sdk.bitget().getSpotOrder({ orderId });
      if (r.code === "00000") status = r.data.find((o) => o.orderId === orderId)?.status;
      break;
    }
  }
  switch (status?.toLowerCase()) {
    case "filled":
    case "closed":
      return "filled";
    case "canceled":
    case "cancelled":
    case "partial-canceled":
    case "partiallyfilledcanceled":
      return "cancelled";
    default:
      return "cancel-unknown";
  }
}
