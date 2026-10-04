#!/usr/bin/env node
// Unified portfolio snapshot.
//   node scripts/portfolio.mjs            # summary + holdings
//   node scripts/portfolio.mjs --all      # include dust / spam / unpriced rows
//   node scripts/portfolio.mjs --json     # machine-readable
//   SOLANA_RPC_URL=... node scripts/portfolio.mjs   # avoid public-RPC 429s

// Next.js loads .env.local for the dashboard; plain Node does not, so without this the
// CLI would silently run without the API keys the dashboard has. Loaded before the
// collectors are imported — a static import would be hoisted above this and could read
// process.env at module scope before the file had been applied.
try { process.loadEnvFile(new URL("../.env.local", import.meta.url)); }
catch (e) { /* no .env.local, or Node < 20.6 — env can still come from the shell */ }

var { collectAll } = await import("../portfolio/lib/collect.mjs");

var argv = process.argv.slice(2);
var showAll = argv.indexOf("--all") !== -1;
var asJson = argv.indexOf("--json") !== -1;

function usd(n) {
  if (n == null) return "—";
  var s = Math.abs(n) >= 1000 ? Math.round(n).toLocaleString("en-US")
        : n.toFixed(Math.abs(n) < 1 ? 4 : 2);
  return "$" + s;
}
function qty(n) {
  if (n == null) return "—";
  var a = Math.abs(n);
  if (a >= 1e6) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return n.toPrecision(4);
}
function pad(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n); }
function padL(s, n) { s = String(s); return s.length > n ? s.slice(0, n) : s.padStart(n); }

var snap = await collectAll({ solanaRpc: process.env.SOLANA_RPC_URL });

if (asJson) {
  console.log(JSON.stringify(snap, null, 2));
  process.exit(0);
}

var LINE = "─".repeat(104);

console.log("\n" + LINE);
console.log("  UNIFIED PORTFOLIO".padEnd(72) + padL(snap.generatedAt.replace("T", " ").slice(0, 19) + " UTC", 32));
console.log(LINE);
console.log("\n  NET WORTH (priced & verified):  " + usd(snap.totalUsd) + "\n");

console.log("  By asset type");
Object.entries(snap.byKind).sort(function (a, b) { return b[1] - a[1]; }).forEach(function (e) {
  var pct = snap.totalUsd ? (e[1] / snap.totalUsd * 100) : 0;
  console.log("    " + pad(e[0], 12) + padL(usd(e[1]), 14) + padL(pct.toFixed(1) + "%", 9) +
    "  " + "█".repeat(Math.max(0, Math.round(pct / 2))));
});

console.log("\n  By venue");
Object.entries(snap.byVenue).sort(function (a, b) { return b[1] - a[1]; }).forEach(function (e) {
  console.log("    " + pad(e[0], 30) + padL(usd(e[1]), 14));
});

function table(title, rows) {
  if (!rows.length) return;
  console.log("\n" + LINE);
  console.log("  " + title + "  (" + rows.length + ")");
  console.log(LINE);
  console.log("  " + pad("ASSET", 14) + pad("KIND", 10) + padL("QUANTITY", 18) + padL("PRICE", 13) + padL("VALUE", 14) + "  " + "VENUE");
  console.log("  " + "-".repeat(100));
  rows.forEach(function (p) {
    console.log("  " + pad(p.symbol, 14) + pad(p.kind, 10) + padL(qty(p.quantity), 18) +
      padL(p.price == null ? "—" : usd(p.price), 13) + padL(usd(p.usdValue), 14) + "  " + p.venue);
    p.flags.forEach(function (f) { console.log("      ! " + f); });
  });
}

table("HOLDINGS", snap.positions.filter(function (p) { return p.bucket === "ok"; }));

var unverified = snap.positions.filter(function (p) { return p.bucket === "unverified"; });
if (unverified.length) {
  console.log("\n" + LINE);
  console.log("  NOT COUNTED - needs your confirmation  (" + unverified.length + ")");
  console.log(LINE);
  unverified.forEach(function (p) {
    console.log("  " + pad(p.symbol, 14) + padL(qty(p.quantity), 18) + "  " + p.venue);
    p.flags.forEach(function (f) { console.log("      ! " + f); });
  });
}

if (showAll) {
  table("DUST (below threshold)", snap.positions.filter(function (p) { return p.bucket === "dust"; }));
  table("UNPRICED (no price source)", snap.positions.filter(function (p) { return p.bucket === "unpriced"; }));
  table("QUARANTINED - airdrop spam / phishing", snap.positions.filter(function (p) { return p.bucket === "spam"; }));
} else {
  var d = snap.positions.filter(function (p) { return p.bucket === "dust"; }).length;
  var u = snap.positions.filter(function (p) { return p.bucket === "unpriced"; }).length;
  var s = snap.positions.filter(function (p) { return p.bucket === "spam"; }).length;
  console.log("\n  Hidden: " + d + " dust (" + usd(snap.subtotals.dust) + "), " +
    u + " unpriced, " + s + " quarantined spam.  Run with --all to see them.");
}

console.log("\n" + LINE);
console.log("  SOURCES");
console.log(LINE);
snap.sources.forEach(function (s) {
  var mark = s.ok ? (s.partial ? "~" : "✓") : "✗";
  console.log("  " + mark + " " + pad(s.name, 20) + padL(s.count + " positions", 16) + (s.error ? "  " + s.error : ""));
});

if (snap.warnings.length) {
  console.log("\n  WARNINGS");
  snap.warnings.forEach(function (w) { console.log("    - " + w); });
}
console.log("");
