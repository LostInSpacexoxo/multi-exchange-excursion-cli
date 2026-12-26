import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "excursion-pack-"));
const name = "multi-exchange-excursion-cli";
const checks = [
  /(?<!\.)[/](?:workspace|home|Users|private|tmp|root|var[/]tmp|mnt|opt)(?:[/]|\b)/i,
  /[a-z]:\\(?:users|documents and settings)\\/i,
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|(?:npm_|gh[pousr]_|github_pat_)[a-zA-Z0-9_]{20,}|AKIA[A-Z\d]{16}/,
  /(?:api[_-]?key|secret|password|passphrase|private[_-]?key|token)\s*["']?\s*[:=]\s*["'][^"'\n]{6,}["']/i,
  /(?:https?|ssh):\/\/[^/\s]+:[^/\s]+@|Bearer\s+[A-Za-z0-9._-]{16,}/i,
];
let scanned = 0;
function scan(folder) {
  for (const file of readdirSync(folder)) {
    const path = join(folder, file);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      scan(path);
      continue;
    }
    assert.ok(stat.isFile());
    const text = readFileSync(path, "utf8");
    for (const pattern of checks)
      if (pattern.test(text)) throw new Error(`sensitive content detected in ${file}`);
    scanned++;
  }
}
function run(cmd, ...args) {
  return execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
}
try {
  execFileSync("npm", ["pack", "--silent", "--pack-destination", dir], { stdio: "inherit" });
  const archive = readdirSync(dir).find((f) => f.endsWith(".tgz"));
  run("tar", "-xzf", archive);
  scan(join(dir, "package"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "excursion-consumer", private: true, type: "module" }),
  );
  run("npm", "install", "--no-audit", "--ignore-scripts", "--no-fund", join(dir, archive));
  assert.match(run(join(dir, "node_modules", ".bin", name), "--help"), /cancel-owned/);
  const consumer = `import { parseTrades, analyzeTrade, summarize, execute } from '${name}'
const {trades}=parseTrades('[]','json')
const results=trades.map(t=>analyzeTrade(t,[]))
if(summarize(results).length||typeof execute!=='function')throw new Error('ESM export failure')
`;
  writeFileSync(join(dir, "check.mjs"), consumer);
  run(process.execPath, "check.mjs");
  writeFileSync(
    join(dir, "check.mts"),
    `${consumer}const net: number | undefined = results.at(0)?.netPnl\n`,
  );
  run(
    resolve("node_modules/.bin/tsc"),
    "--strict",
    "--target",
    "ES2024",
    "--module",
    "NodeNext",
    "--noEmit",
    "check.mts",
  );
  console.log(`Scanned ${scanned} files. Isolated CLI, ESM and strict TypeScript checks passed.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
