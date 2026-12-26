import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const library = await import("multi-exchange-excursion-cli");

test("ESM exports the guarded public surface", () => {
  for (const method of [
    "parseTrades",
    "analyzeTrade",
    "analyzeTrades",
    "summarize",
    "exportCsv",
    "planOrder",
    "execute",
    "cancelOwned",
  ])
    assert.equal(typeof library[method], "function");
  for (const method of ["submit", "cancel", "clients", "account"]) assert.ok(!(method in library));
});
test("CLI validates files, analyzes, summarizes, exports and defaults to dry runs", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "excursion-cli-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const preload = join(dir, "offline.mjs");
  writeFileSync(
    preload,
    `
globalThis.fetch=async (url,init)=>{
 if(init.method!=='GET')process.exit(99)
 const {pathname,searchParams}=new URL(url)
 const t=Number(searchParams.get('startTime'))
 const replies={
 exchangeInfo:{symbols:[{symbol:'BTCUSDT',quoteAsset:'USDT',filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'LOT_SIZE',stepSize:'0.01'}]}]},
 klines:[[t,100,110,95,101,1]],price:{price:101}
 }
 const reply=replies[pathname.split('/').pop()]
 if(!reply)process.exit(98)
 return Response.json(reply)
}
`,
  );
  function run(...args) {
    return spawnSync(process.execPath, ["--import", preload, "dist/cli.js", ...args], {
      env: { HOME: dir },
      encoding: "utf8",
      timeout: 12000,
    });
  }
  const file = join(dir, "input.json");
  writeFileSync(
    file,
    JSON.stringify(
      Array.from({ length: 10 }, (_, i) => ({
        id: String(i),
        exchange: "binance",
        symbol: "BTCUSDT",
        entryTime: Date.UTC(2025, 0, 1),
        entryPrice: 100,
        exitTime: Date.UTC(2025, 0, 1, 0, 1),
        exitPrice: 102,
        quantity: 1,
        side: "long",
      })),
    ),
  );
  const parse = (...args) => {
    const r = run(...args, "--json");
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(parse("validate", "examples/sample.csv"), { valid: true, count: 2, errors: [] });
  const order = [
    "--exchange",
    "binance",
    "--symbol",
    "BTCUSDT",
    "--side",
    "buy",
    "--price",
    "100",
    "--quantity",
    "0.199",
  ];
  assert.equal(parse("execute", ...order).plan.notional, "19");
  const live = run("execute", ...order, "--live");
  assert.equal(live.status, 1);
  assert.match(live.stderr, /0.1% builder fee/);
  const bad = run("execute", "--api-key", "forbidden-value");
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr, /forbidden-value/);
  const flags = ["--window", "0"];
  assert.equal(
    parse("plan-order", ...order, "--trades", file, ...flags).plan.references.target,
    "110",
  );
  const single = JSON.parse(readFileSync(file, "utf8"))[0];
  writeFileSync(file, JSON.stringify([single]));
  assert.equal(parse("analyze", file, ...flags)[0].mfe.price, 10);
  assert.equal(parse("summary", file, ...flags).groups[0].winRate, 1);
  assert.match(run("export", file, ...flags).stdout, /mfePrice/);
  assert.match(run("analyze", file, ...flags).stdout, /mfeBps/);
  assert.equal(run("cancel-owned", "unknown").status, 1);
  writeFileSync(file, "[{}]");
  const invalid = run("validate", file, "--json");
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stdout).errors[0].row, 1);
});
