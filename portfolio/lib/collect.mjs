import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collectHyperliquid } from "./collectors/hyperliquid.mjs";
import { collectEvm, collectVeniceStaking, collectUnbondingStaking } from "./collectors/evm.mjs";
import { collectSolana } from "./collectors/solana.mjs";
import { collectRaydium } from "./collectors/raydium.mjs";
import { collectKamino } from "./collectors/kamino.mjs";
import { collectBitcoin } from "./collectors/bitcoin.mjs";
import { collectEquities } from "./collectors/equities.mjs";

var HERE = path.dirname(fileURLToPath(import.meta.url));
var CONFIG_DIR = path.join(HERE, "..", "config");

/**
 * Load a config file. The real files hold wallet addresses and share counts and are
 * gitignored because this repo is public; only the `.example.json` templates are
 * committed. A fresh clone gets a pointed error rather than a confusing crash.
 */
function readJson(name) {
  var real = path.join(CONFIG_DIR, name);
  if (fs.existsSync(real)) return JSON.parse(fs.readFileSync(real, "utf8"));

  var example = path.join(CONFIG_DIR, name.replace(/\.json$/, ".example.json"));
  if (fs.existsSync(example)) {
    throw new Error(
      "portfolio/config/" + name + " is missing. Copy " +
      path.basename(example) + " to " + name + " and fill in your own data. " +
      "(The real file is gitignored - this repo is public.)"
    );
  }
  throw new Error("portfolio/config/" + name + " not found");
}

/**
 * Run every collector and return one normalized snapshot.
 *
 * Collectors run concurrently and failures are isolated: one dead RPC degrades a single
 * source into a warning instead of blanking the whole portfolio. A source that failed is
 * reported as failed rather than as zero - a silent zero is how a tracker ends up
 * disagreeing with the exchange.
 */
export async function collectAll(opts) {
  var o = opts || {};
  var wallets = o.wallets || readJson("wallets.json");
  var equities = o.equities || readJson("equities.json");
  var overrides = o.overrides || readJson("overrides.json");

  var copts = {
    dustUsd: overrides.dustUsd,
    denylist: (overrides.denylist || []).map(function (s) { return String(s).toLowerCase(); }),
    allowlist: (overrides.allowlist || []).map(function (s) { return String(s).toLowerCase(); }),
    solanaRpc: o.solanaRpc,
  };

  var jobs = [];
  (wallets.wallets || []).forEach(function (w) {
    if (w.kind === "hyperliquid") jobs.push({ name: w.id, run: function () { return collectHyperliquid(w, copts); } });
    else if (w.kind === "evm")    jobs.push({ name: w.id, run: function () { return collectEvm(w, copts); } });
    else if (w.kind === "bitcoin")jobs.push({ name: w.id, run: function () { return collectBitcoin(w, copts); } });
    else if (w.kind === "solana") {
      jobs.push({ name: w.id, run: function () { return collectSolana(w, copts); } });
      // Farm deposits live in program accounts, not token accounts, so they need
      // their own scan — staked RAY is invisible to a wallet balance read.
      if (w.scanRaydium) jobs.push({ name: w.id + ":raydium", run: function () { return collectRaydium(w, copts); } });
      // Kamino obligations are program accounts, not tokens — another separate scan.
      if (w.scanKamino) jobs.push({ name: w.id + ":kamino", run: function () { return collectKamino(w, copts); } });
    }
  });
  (wallets.protocols || []).forEach(function (p) {
    var w = (wallets.wallets || []).find(function (x) { return x.id === p.wallet; });
    if (!w) { return; }
    if (p.kind === "venice-staking-v2") {
      jobs.push({ name: p.id, run: function () { return collectVeniceStaking(p, w); } });
    } else if (p.kind === "thirdweb-unbonding-staking") {
      jobs.push({ name: p.id, run: function () { return collectUnbondingStaking(p, w); } });
    }
  });
  jobs.push({ name: "equities", run: function () { return collectEquities(equities); } });

  var settled = await Promise.allSettled(jobs.map(function (j) { return j.run(); }));

  var positions = [];
  var warnings = [];
  var sources = [];
  settled.forEach(function (res, i) {
    var name = jobs[i].name;
    if (res.status === "fulfilled") {
      positions = positions.concat(res.value.positions);
      (res.value.warnings || []).forEach(function (w) { warnings.push(name + ": " + w); });
      sources.push({ name: name, ok: true, count: res.value.positions.length, partial: (res.value.warnings || []).length > 0 });
    } else {
      warnings.push(name + ": COLLECTOR FAILED - " + res.reason.message);
      sources.push({ name: name, ok: false, count: 0, error: res.reason.message });
    }
  });

  return summarize(positions, warnings, sources);
}

export function summarize(positions, warnings, sources) {
  var buckets = { ok: 0, dust: 0, spam: 0, unpriced: 0, unverified: 0 };
  positions.forEach(function (p) {
    if (p.usdValue != null) buckets[p.bucket] = (buckets[p.bucket] || 0) + p.usdValue;
  });

  var byKind = {};
  var byVenue = {};
  positions.forEach(function (p) {
    if (p.bucket !== "ok" || p.usdValue == null) return;
    byKind[p.kind] = (byKind[p.kind] || 0) + p.usdValue;
    byVenue[p.venue] = (byVenue[p.venue] || 0) + p.usdValue;
  });

  return {
    generatedAt: new Date().toISOString(),
    // The headline number counts ONLY `ok` positions. Dust, spam, unpriced and
    // unverified each get their own subtotal so nothing is hidden and nothing
    // questionable is smuggled into the total.
    totalUsd: buckets.ok,
    subtotals: buckets,
    byKind: byKind,
    byVenue: byVenue,
    positions: positions.sort(function (a, b) { return (b.usdValue || 0) - (a.usdValue || 0); }),
    warnings: warnings,
    sources: sources,
  };
}
