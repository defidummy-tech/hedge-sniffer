#!/usr/bin/env node
// What the Hyperliquid book has cost to hold.
//
//   node scripts/carry.mjs              sync the ledger, then report
//   node scripts/carry.mjs --no-sync    report from what is already on disk
//   node scripts/carry.mjs --json       machine-readable
//
// Funding and fees are recorded, never estimated: both come straight from the venue.
// The ledger is append-only on disk, so this stays correct across the gaps in snapshot
// history - unlike anything derived from daily totals, it does not care that the
// machine was off for eight days in November.

try { process.loadEnvFile(new URL("../.env.local", import.meta.url)); }
catch (e) { /* env may come from the shell instead */ }

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

var { syncLedgers, summarise } = await import("../portfolio/lib/ledger.mjs");

var HERE = path.dirname(fileURLToPath(import.meta.url));
var CONFIG = path.join(HERE, "..", "portfolio", "config", "wallets.json");

var argv = process.argv.slice(2);
var noSync = argv.indexOf("--no-sync") !== -1;
var asJson = argv.indexOf("--json") !== -1;

if (!fs.existsSync(CONFIG)) {
  console.error("portfolio/config/wallets.json is missing. Copy wallets.example.json to it first.");
  process.exit(1);
}
var wallets = JSON.parse(fs.readFileSync(CONFIG, "utf8"));

function usd(n) {
  if (n == null) return "—";
  var s = Math.abs(n) >= 1000 ? Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 })
                              : Math.abs(n).toFixed(2);
  return (n < 0 ? "-$" : "$") + s;
}
function padL(s, n) { s = String(s); return s.length > n ? s.slice(0, n) : s.padStart(n); }
function pad(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n); }

if (!noSync) {
  if (!asJson) process.stderr.write("syncing ledger… ");
  var results = await syncLedgers(wallets);
  if (!asJson) {
    var added = results.reduce(function (a, r) { return a + r.funding + r.fills; }, 0);
    console.error(added ? added + " new records" : "already up to date");
  }
  results.forEach(function (r) {
    r.warnings.forEach(function (w) { console.error("  ! " + w); });
  });
}

var sum = summarise(wallets, null, Date.now());

if (asJson) {
  console.log(JSON.stringify(sum, null, 2));
  process.exit(0);
}

var LINE = "─".repeat(78);
console.log("\n" + LINE);
console.log("  COST OF CARRY — Hyperliquid");
console.log(LINE);

if (!sum.records.funding && !sum.records.fills) {
  console.log("\n  No ledger yet. Run without --no-sync to fetch it.\n");
  process.exit(0);
}

console.log("  " + sum.records.funding + " funding records, " + sum.records.fills +
            " fills, since " + sum.since + "\n");

console.log("  " + pad("WINDOW", 14) + padL("FUNDING", 12) + padL("FEES", 11) +
            padL("REALISED", 13) + padL("NET", 13));
console.log("  " + "-".repeat(74));
sum.periods.forEach(function (p) {
  console.log("  " + pad(p.label, 14) + padL(usd(p.funding), 12) + padL(usd(p.fees), 11) +
              padL(usd(p.realisedPnl), 13) + padL(usd(p.net), 13));
});

if (sum.carryRunRateUsd != null) {
  console.log("\n  Carry run-rate: " + usd(sum.carryRunRateUsd) + "/year" +
              "  (funding + fees over 90d, annualised — excludes realised P&L,");
  console.log("                  which is a trading result rather than a cost of holding)");
}

console.log("\n" + LINE);
console.log("  BY MARKET — worst first");
console.log(LINE);
console.log("  " + pad("MARKET", 18) + padL("FUNDING", 12) + padL("FEES", 11) +
            padL("REALISED", 13) + padL("NET", 13));
console.log("  " + "-".repeat(74));
sum.byCoin.slice(0, 20).forEach(function (c) {
  console.log("  " + pad(c.coin, 18) + padL(usd(c.funding), 12) + padL(usd(c.fees), 11) +
              padL(usd(c.realisedPnl), 13) + padL(usd(c.net), 13));
});

console.log("\n  " + sum.coverage.venue + ". " + sum.coverage.note + "\n");
