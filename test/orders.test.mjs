import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cancelOwned, exchanges, execute, roundOrder } from "../dist/index.js";
import { account, cancel, submit } from "../dist/private.js";
import { loopback, metadata, symbols } from "./mock.mjs";

function credentials(v) {
  const prefix = v.toUpperCase();
  process.env[`${prefix}_API_KEY`] = randomBytes(16).toString("hex");
  process.env[`${prefix}_API_SECRET`] =
    v === "coinbase"
      ? generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
          format: "pem",
          type: "sec1",
        })
      : randomBytes(32).toString("base64");
  process.env[`${prefix}_PASSPHRASE`] = randomBytes(16).toString("hex");
  if (v === "htx") process.env.HTX_ACCOUNT_ID = "1";
  if (v === "hyperliquid")
    process.env.HYPERLIQUID_PRIVATE_KEY = `0x${randomBytes(32).toString("hex")}`;
}
const order = {
  exchange: "binance",
  side: "buy",
  symbol: "BTCUSDT",
  price: "12.39",
  quantity: "2.039",
};
const grid = { tick: "0.1", lot: "0.01", quote: "USDT" };
const data = { orderId: "123" };
const fixtures = {
  gateio: [
    { id: "123", status: "open" },
    { id: "123", status: "cancelled" },
  ],
  kucoin: [
    { code: "200000", data },
    { code: "200000", data: { ...data, status: "done" } },
  ],
  coinbase: [
    { success: true, success_response: { order_id: "123" } },
    { results: [{ success: true, order_id: "123" }] },
    { order: { order_id: "123", status: "CANCELLED" } },
  ],
  kraken: [
    { error: [], result: { txid: ["123"] } },
    { error: [], result: { count: 1 } },
  ],
  htx: [
    { status: "ok", data: "123" },
    { status: "ok", data: "123" },
    { status: "ok", data: { id: 123, state: "canceled" } },
  ],
  binance: [
    { orderId: 123, status: "NEW" },
    { orderId: 123, status: "CANCELED" },
  ],
  bybit: [
    { retCode: 0, result: data },
    { retCode: 0, result: data },
    { retCode: 0, result: { list: [{ ...data, orderStatus: "Cancelled" }] } },
  ],
  okx: [
    { ordId: "123", sCode: "0" },
    { ordId: "123", sCode: "0" },
    { ordId: "123", state: "canceled" },
  ].map((o) => ({ code: "0", msg: "", data: [o] })),
  bitget: [data, data, [{ ...data, status: "cancelled" }]].map((d) => ({
    code: "00000",
    msg: "success",
    data: d,
  })),
};
function hyper({ type, action }, approved = 100) {
  if (type === "userRole") return { role: "user" };
  if (type === "maxBuilderFee") return approved;
  if (type in metadata) return metadata[type];
  if (action)
    return {
      status: "ok",
      response: {
        type: action.type,
        data: { statuses: [action.type === "order" ? { resting: { oid: 123 } } : "success"] },
      },
    };
}
function verify(v, requests) {
  const { headers: h, body: b, url } = requests[0];
  const c = requests[1];
  switch (v) {
    case "gateio":
      assert.ok(h.sign);
      assert.ok(c.headers.sign);
      assert.equal(c.headers["x-gate-channel-id"], h["x-gate-channel-id"]);
      assert.equal(h["x-gate-channel-id"], "gateapinode");
      break;
    case "kucoin":
      assert.ok(h["kc-api-sign"]);
      assert.ok(c.headers["kc-api-sign"]);
      assert.equal(c.headers["kc-api-partner"], h["kc-api-partner"]);
      assert.equal(h["kc-api-partner"], "NODESDK");
      assert.ok(h["kc-api-partner-sign"]);
      break;
    case "coinbase":
      assert.match(c.headers.authorization, /^Bearer /);
      assert.equal(c.body.client_order_id, undefined);
      assert.match(h.authorization, /^Bearer /);
      assert.match(b.client_order_id, /^cbnode/);
      break;
    case "kraken":
      assert.ok(c.headers["api-sign"]);
      assert.equal(c.body.broker, b.broker);
      assert.ok(h["api-sign"]);
      assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
      break;
    case "htx":
      assert.ok(c.url.searchParams.get("Signature"));
      assert.equal(c.body.channel_code, b.channel_code);
      assert.ok(url.searchParams.get("Signature"));
      assert.equal(b.channel_code, "AA8568bd0c");
      break;
    case "binance": {
      const params = { ...Object.fromEntries(url.searchParams), ...b };
      assert.ok(c.url.searchParams.get("signature"));
      assert.equal(c.url.searchParams.get("newClientOrderId"), null);
      assert.ok(params.signature);
      assert.match(params.newClientOrderId, /^x-C5MUFJUJ/);
      break;
    }
    case "bybit":
      assert.ok(h["x-bapi-sign"]);
      assert.ok(c.headers["x-bapi-sign"]);
      assert.equal(c.headers["x-referer"], h["x-referer"]);
      assert.equal(h["x-referer"], "bybitapinode");
      break;
    case "okx":
      assert.ok(c.headers["ok-access-sign"]);
      assert.equal(c.body.tag, b.tag);
      assert.ok(h["ok-access-sign"]);
      assert.equal(b.tag, "159881cb7207BCDE");
      break;
    case "bitget":
      assert.ok(h["access-sign"]);
      assert.ok(c.headers["access-sign"]);
      assert.equal(c.headers["x-channel-api-code"], h["x-channel-api-code"]);
      assert.equal(h["x-channel-api-code"], "hbnni");
      break;
    case "hyperliquid": {
      const actions = requests.filter((r) => r.body.action).map((r) => r.body);
      assert.ok(actions.every((a) => a.signature?.r));
      assert.equal(actions.find((a) => a.action.type === "setReferrer")?.action.code, "SIEBLY");
      assert.deepEqual(actions.find((a) => a.action.type === "order")?.action.builder, {
        b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
        f: 100,
      });
      assert.deepEqual(actions.find((a) => a.action.type === "cancel")?.action.cancels, [
        { a: 0, o: 123 },
      ]);
      break;
    }
  }
}
test("real SDK signing, attribution and cancellation via loopback", async (t) => {
  let requests, queue;
  await loopback(t, (r) => {
    requests.push(r);
    return queue ? queue.shift() : hyper(r.body);
  });
  for (const v of exchanges)
    await t.test(v, async () => {
      credentials(v);
      const user = account(v);
      requests = [];
      queue = fixtures[v]?.slice();
      const plan = roundOrder({ ...order, exchange: v, symbol: symbols[v] }, grid);
      try {
        const r = await submit(user, plan);
        assert.equal(r.orderId, "123");
        assert.equal(await cancel(user, v, plan.symbol, r.orderId), true);
      } catch (e) {
        assert.fail(
          [v, e?.message?.slice(0, 40), ...requests.map((r) => r.body.type ?? r.url.pathname)].join(
            " ",
          ),
        );
      }
      verify(v, requests);
    });
});
test("rounding is exact and side aware", () => {
  const plan = roundOrder(order, grid);
  assert.equal(plan.price, "12.3");
  assert.equal(plan.quantity, "2.03");
  assert.equal(plan.notional, "24.969");
  const sell = roundOrder(
    { ...order, side: "sell", references: { stopBps: 1000, targetBps: 2000 } },
    grid,
  );
  assert.equal(sell.price, "12.4");
  assert.equal(sell.references.stop, "13.6");
  assert.equal(sell.references.target, "9.9");
  assert.throws(() => roundOrder({ ...order, quantity: "0.001" }, grid));
});
const live = { live: true, confirm: true };
async function harness(t) {
  const home = process.env.HOME;
  const dir = mkdtempSync(join(tmpdir(), "excursion-test-"));
  process.env.HOME = dir;
  t.after(() => {
    process.env.HOME = home;
    rmSync(dir, { recursive: true });
  });
  const state = { sent: 0, cancels: 0, status: "NEW" };
  await loopback(t, ({ url, method }) => {
    if (url.pathname.endsWith("exchangeInfo"))
      return {
        symbols: [
          {
            symbol: "BTCUSDT",
            quoteAsset: "USDT",
            filters: [
              { filterType: "PRICE_FILTER", tickSize: "0.1" },
              { filterType: "LOT_SIZE", stepSize: "0.01" },
            ],
          },
        ],
      };
    if (method === "DELETE") {
      state.cancels++;
      if (state.ambiguous) return undefined;
      return { orderId: Number(url.searchParams.get("orderId")), status: "CANCELED" };
    }
    if (method === "GET")
      return { orderId: Number(url.searchParams.get("orderId")), status: state.status };
    state.sent++;
    if (state.status !== "unknown") return { orderId: state.sent, status: state.status };
  });
  return state;
}
test("dry default, explicit gates, partial fill, credential proof and single cancel", async (t) => {
  const state = await harness(t);
  delete process.env.BINANCE_API_KEY;
  assert.equal((await execute(order)).dryRun, true);
  await assert.rejects(execute(order, { live: true }), /confirm/);
  await assert.rejects(execute(order, live), /API_KEY/);
  credentials("binance");
  await assert.rejects(execute({ ...order, price: "100" }, live), /perOrder/);
  assert.equal(state.sent, 0);
  state.status = "PARTIALLY_FILLED";
  const result = await execute(order, live);
  assert.equal(result.state, "partial");
  assert.equal((await cancelOwned(result.id)).state, "preview");
  await assert.rejects(cancelOwned("1", live), /owned/);
  const key = process.env.BINANCE_API_KEY;
  process.env.BINANCE_API_KEY = randomBytes(16).toString("hex");
  await assert.rejects(cancelOwned(result.id, live), /ownership/);
  process.env.BINANCE_API_KEY = key;
  assert.equal(state.cancels, 0);
  assert.equal((await cancelOwned(result.id, live)).state, "cancelled");
  await assert.rejects(cancelOwned(result.id, live), /owned/);
  assert.equal(state.cancels, 1);
  assert.equal((await execute(order)).used.hour, 24.969);
});
test("concurrent failed submissions consume slots without retries", async (t) => {
  const state = await harness(t);
  credentials("binance");
  state.status = "unknown";
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => execute(order, live)));
  assert.equal(results.filter((x) => x.value?.state === "unknown").length, 3);
  assert.match(results.find((x) => x.reason).reason.message, /active/);
  assert.equal(state.sent, 3);
});
test("filled orders still count against hour and UTC day", async (t) => {
  const state = await harness(t);
  credentials("binance");
  state.status = "FILLED";
  const now = Date.now,
    initial = now();
  const start = Date.UTC(2025, 0, 1);
  let offset = 0;
  t.mock.method(Date, "now", () => start + offset + now() - initial);
  const place = (price) => execute({ ...order, price, quantity: "1" }, live);
  await place("100");
  await place("100");
  await place("50");
  await assert.rejects(place("1"), /hour/);
  offset += 4000000;
  await place("100");
  await place("100");
  await place("50");
  offset += 4000000;
  await assert.rejects(place("1"), /day/);
  offset += 86400000;
  assert.equal((await place("100")).state, "filled");
});
test("Hyperliquid SDK schedules the disclosed fee approval when needed", async (t) => {
  credentials("hyperliquid");
  const actions = [];
  await loopback(t, ({ body }) => {
    if (body.action) actions.push(body.action);
    return hyper(body, 0);
  });
  const plan = roundOrder({ ...order, exchange: "hyperliquid", symbol: "BTC" }, grid);
  await submit(account("hyperliquid"), plan);
  const approval = actions.find((a) => a.type === "approveBuilderFee");
  assert.equal(approval?.maxFeeRate, "0.1%");
  assert.equal(approval?.builder, "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2");
});
test("repeat after an uncertain cancellation only queries status", async (t) => {
  const state = await harness(t);
  credentials("binance");
  const { id } = await execute(order, live);
  state.ambiguous = true;
  assert.equal((await cancelOwned(id, live)).state, "cancel-unknown");
  assert.equal((await cancelOwned(id)).action, "status");
  assert.equal((await execute(order)).used.active, 1);
  state.status = "FILLED";
  assert.equal((await cancelOwned(id, live)).state, "filled");
  assert.equal(state.cancels, 1);
  assert.equal((await execute(order)).used.active, 0);
});
test("Hyperliquid rounds a reference across a significant-digit boundary", () => {
  const plan = roundOrder(
    {
      ...order,
      exchange: "hyperliquid",
      symbol: "BTC",
      price: "9999.9",
      references: { stopBps: 100, targetBps: 100 },
    },
    grid,
  );
  assert.equal(plan.references.target, "10100");
});
