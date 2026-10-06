#!/usr/bin/env node
// Price the unpriced tail — on demand, against real market depth.
//
//   node scripts/check-unpriced.mjs
//
// The tracker excludes positions it cannot price. That is the safe default, but it
// leaves a pile of holdings in limbo: are they dead, or is the price merely missing?
// This answers that by asking what each one could actually be SOLD for, which is a
// different question from what a quote says it is worth.
//
// It matters more than it sounds. A Hyperliquid spot token here quotes a mark of
// $11.59 against a real best bid of $0.0000002 — a factor of 58 million. Taking the
// mark at face value would have added over three million dollars of value that cannot
// be sold for the price of a coffee. Quoted price is an opinion; the bid is a fact.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

try { process.loadEnvFile(new URL("../.env.local", import.meta.url)); } catch (e) { /* optional */ }
var { collectAll } = await import("../portfolio/lib/collect.mjs");

function usd(n) {
  if (n == null) return "—";
  if (n >= 1000) return "$" + Math.round(n).toLocaleString();
  if (n >= 0.01) return "$" + n.toFixed(2);
  if (n > 0) return "$" + n.toExponential(1);
  return "$0";
}

async function hl(body) {
  var r = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store",
  });
  return r.json();
}

/** What selling `qty` into the live bid book would actually realise. */
async function hlRealisable(pairName, qty) {
  var book = await hl({ type: "l2Book", coin: pairName });
  var bids = (book.levels && book.levels[0]) || [];
  var rem = qty, got = 0;
  for (var i = 0; i < bids.length; i++) {
    var px = parseFloat(bids[i].px), sz = parseFloat(bids[i].sz);
    var take = Math.min(rem, sz);
    got += take * px; rem -= take;
    if (rem <= 0) break;
  }
  return { realisable: got, bestBid: bids.length ? parseFloat(bids[0].px) : 0, depth: bids.length };
}

console.log("Collecting…");
var snap = await collectAll({ analytics: false, recordSnapshot: false });
var unpriced = snap.positions.filter(function (p) { return p.bucket === "unpriced" && p.quantity > 0; });
console.log("unpriced positions with a balance: " + unpriced.length + "\n");

var findings = [];

// ── Hyperliquid spot: compare the quoted mark against the book that would fill you ──
var hlRows = unpriced.filter(function (p) { return p.source === "hyperliquid"; });
if (hlRows.length) {
  console.log("── HYPERLIQUID SPOT ──");
  var pair = await hl({ type: "spotMetaAndAssetCtxs" });
  var meta = pair[0], ctxs = pair[1];
  var tokens = {};
  (meta.tokens || []).forEach(function (t) { tokens[t.index] = t; });
  var marketOf = {};
  (meta.universe || []).forEach(function (u, i) {
    var base = tokens[u.tokens[0]], quote = tokens[u.tokens[1]];
    if (base && quote && quote.name === "USDC") marketOf[base.name] = { name: u.name, ctx: ctxs[i] };
  });

  for (var h = 0; h < hlRows.length; h++) {
    var p = hlRows[h];
    var m = marketOf[p.symbol];
    if (!m) { console.log("  " + p.symbol.padEnd(8) + "no USDC market"); continue; }
    var mark = parseFloat(m.ctx.markPx || "0");
    var quoted = p.quantity * mark;
    var book = await hlRealisable(m.name, p.quantity);
    var ratio = book.realisable > 0 ? quoted / book.realisable : Infinity;
    console.log("  " + p.symbol.padEnd(8) +
      "quoted " + usd(quoted).padStart(12) +
      "   actually sellable for " + usd(book.realisable).padStart(10) +
      (isFinite(ratio) && ratio > 10 ? "   quote overstates by " + Math.round(ratio).toLocaleString() + "x" : ""));
    findings.push({ symbol: p.symbol, venue: p.venue, quoted: quoted, realisable: book.realisable });
  }
  console.log("");
}

// ── On-chain: any DEX pair at all, and how deep ──
var CHAINS = { ethereum: [], arbitrum: [], base: [], bsc: [], solana: [] };
unpriced.forEach(function (p) {
  var chain = (p.meta && p.meta.chain) || (p.meta && p.meta.mint ? "solana" : null);
  var addr = p.meta && (p.meta.contract || p.meta.mint);
  if (chain && addr && CHAINS[chain]) CHAINS[chain].push({ sym: p.symbol, qty: p.quantity, addr: addr, venue: p.venue });
});

for (var ci = 0; ci < Object.keys(CHAINS).length; ci++) {
  var chain = Object.keys(CHAINS)[ci];
  var rows = CHAINS[chain];
  if (!rows.length) continue;
  console.log("── " + chain.toUpperCase() + " (" + rows.length + ") ──");
  var uniq = Array.from(new Map(rows.map(function (r) { return [r.addr.toLowerCase(), r]; })).values());
  var best = {};
  for (var i = 0; i < uniq.length; i += 25) {
    var batch = uniq.slice(i, i + 25);
    try {
      var res = await fetch("https://api.dexscreener.com/tokens/v1/" + chain + "/" +
        batch.map(function (b) { return b.addr; }).join(","),
        { cache: "no-store", signal: AbortSignal.timeout(25000) }).then(function (x) { return x.json(); });
      (res || []).forEach(function (pr) {
        var a = ((pr.baseToken && pr.baseToken.address) || "").toLowerCase();
        if (!best[a] || Number((pr.liquidity || {}).usd || 0) > Number((best[a].liquidity || {}).usd || 0)) best[a] = pr;
      });
    } catch (e) { console.log("   lookup failed: " + e.message.slice(0, 50)); }
  }
  var chainTotal = 0;
  rows.forEach(function (r) {
    var pr = best[r.addr.toLowerCase()];
    if (!pr) { console.log("  " + r.sym.slice(0, 16).padEnd(18) + "no market anywhere"); return; }
    var px = parseFloat(pr.priceUsd || 0);
    var liq = Number((pr.liquidity || {}).usd || 0);
    var val = r.qty * px;
    chainTotal += val;
    // A position larger than the pool backing it cannot be exited at the quoted price.
    var thin = liq > 0 && val > liq * 0.1;
    console.log("  " + r.sym.slice(0, 16).padEnd(18) + usd(val).padStart(11) +
      "   pool liquidity " + usd(liq).padStart(10) + (thin ? "   << position exceeds 10% of the pool" : ""));
    findings.push({ symbol: r.sym, venue: r.venue, quoted: val, realisable: thin ? null : val });
  });
  if (chainTotal > 0) console.log("  " + "chain total".padEnd(18) + usd(chainTotal).padStart(11));
  console.log("");
}

var quotedSum = findings.reduce(function (a, f) { return a + (f.quoted || 0); }, 0);
var realSum = findings.reduce(function (a, f) { return a + (f.realisable == null ? 0 : f.realisable); }, 0);
console.log("─".repeat(70));
console.log("  quoted value of the unpriced tail      : " + usd(quotedSum));
console.log("  realistically sellable                 : " + usd(realSum));
console.log("");
console.log("  Anything the tracker leaves unpriced stays out of net worth. On this");
console.log("  evidence that is the right call — but re-run after any migration, since");
console.log("  a token moving to a new contract looks identical to one going to zero.");
