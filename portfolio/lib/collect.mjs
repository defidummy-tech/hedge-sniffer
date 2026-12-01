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
import { enrich, groupBy, concentration } from "./categories.mjs";
import { buildAnalytics } from "./analytics.mjs";
import { buildForecast } from "./forecast.mjs";
import { buildSignals } from "./signals.mjs";
import { buildHistory, build24hChange, attachChange } from "./history.mjs";
import { record as recordSnapshot, measuredSeries } from "./snapshots.mjs";
import { buildBasis } from "./basis.mjs";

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

/** Same, for a config whose absence is a valid state rather than a misconfiguration. */
function readJsonOptional(name) {
  var real = path.join(CONFIG_DIR, name);
  if (!fs.existsSync(real)) return null;
  try { return JSON.parse(fs.readFileSync(real, "utf8")); }
  catch (e) { return { _parseError: name + ": " + e.message }; }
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
  // Optional, unlike the three above: a portfolio is perfectly usable with no cost
  // basis recorded, and demanding the file would break every existing install for a
  // feature nobody has opted into yet. Absent simply means nothing is covered.
  var lots = o.lots || readJsonOptional("lots.json");

  var copts = {
    dustUsd: overrides.dustUsd,
    denylist: (overrides.denylist || []).map(function (s) { return String(s).toLowerCase(); }),
    allowlist: (overrides.allowlist || []).map(function (s) { return String(s).toLowerCase(); }),
    solanaRpc: o.solanaRpc,
  };

  var jobs = [];
  (wallets.wallets || []).forEach(function (w) {
    if (w.kind === "hyperliquid") jobs.push({ name: w.id, account: w, run: function () { return collectHyperliquid(w, copts); } });
    else if (w.kind === "evm")    jobs.push({ name: w.id, account: w, run: function () { return collectEvm(w, copts); } });
    else if (w.kind === "bitcoin")jobs.push({ name: w.id, account: w, run: function () { return collectBitcoin(w, copts); } });
    else if (w.kind === "solana") {
      jobs.push({ name: w.id, account: w, run: function () { return collectSolana(w, copts); } });
      // Farm deposits live in program accounts, not token accounts, so they need
      // their own scan — staked RAY is invisible to a wallet balance read.
      if (w.scanRaydium) jobs.push({ name: w.id + ":raydium", account: w, run: function () { return collectRaydium(w, copts); } });
      // Kamino obligations are program accounts, not tokens — another separate scan.
      if (w.scanKamino) jobs.push({ name: w.id + ":kamino", account: w, run: function () { return collectKamino(w, copts); } });
    }
  });
  (wallets.protocols || []).forEach(function (p) {
    var w = (wallets.wallets || []).find(function (x) { return x.id === p.wallet; });
    if (!w) { return; }
    if (p.kind === "venice-staking-v2") {
      jobs.push({ name: p.id, account: w, run: function () { return collectVeniceStaking(p, w); } });
    } else if (p.kind === "thirdweb-unbonding-staking") {
      jobs.push({ name: p.id, account: w, run: function () { return collectUnbondingStaking(p, w); } });
    }
  });
  jobs.push({ name: "equities", run: function () { return collectEquities(equities); } });  // account comes from each broker

  var settled = await Promise.allSettled(jobs.map(function (j) { return j.run(); }));

  var positions = [];
  var warnings = [];
  var sources = [];
  settled.forEach(function (res, i) {
    var name = jobs[i].name;
    if (res.status === "fulfilled") {
      // Namespace ids per account and record which one a row came from. Without this
      // two wallets holding the same asset on the same venue produce identical ids —
      // the rows still sum correctly, but nothing can tell them apart afterwards.
      var acct = jobs[i].account;
      var rows = res.value.positions.map(function (p) {
        // Broker holdings already name their account in the venue; reusing it keeps
        // each brokerage separate rather than collapsing them into one bucket.
        if (!acct) return Object.assign({}, p, { account: p.venue });
        return Object.assign({}, p, {
          id: acct.id + "/" + p.id,
          account: acct.label || acct.id,
          meta: Object.assign({}, p.meta, { walletId: acct.id, walletAddress: acct.address }),
        });
      });
      positions = positions.concat(rows);
      (res.value.warnings || []).forEach(function (w) { warnings.push(name + ": " + w); });
      // `ok` means the collector ran. `lostData` means it ran but could not fetch
      // something it needed, so its contribution is short by an unknown amount — which
      // matters far more to the total than whether it threw.
      sources.push({
        name: name, ok: true, count: rows.length,
        partial: (res.value.warnings || []).length > 0,
        lostData: !!res.value.lostData,
      });
    } else {
      warnings.push(name + ": COLLECTOR FAILED - " + res.reason.message);
      sources.push({ name: name, ok: false, count: 0, error: res.reason.message });
    }
  });

  var snap = summarize(positions, warnings, sources);

  // Classify first. History groups its per-exposure series by `underlying`, which is
  // assigned here — running it afterwards would silently fall back to raw symbols and
  // split one exposure across the instruments that express it.
  snap.positions = enrich(snap.positions);

  // Analytics are opt-out: they add a few seconds of upstream calls, and a failure in
  // any of them must not take the balances down with it.
  if (o.analytics !== false) {
    try {
      var changes = await build24hChange(snap.positions);
      snap.positions = attachChange(snap.positions, changes);  // preserves enriched fields
      var moved = snap.positions.filter(function (p) { return p.bucket === "ok" && p.change24hUsd != null; });
      snap.change24hUsd = moved.reduce(function (a, b) { return a + b.change24hUsd; }, 0);
      snap.change24hPct = snap.totalUsd ? (snap.change24hUsd / (snap.totalUsd - snap.change24hUsd)) * 100 : 0;
      snap.change24hCoveragePct = snap.totalUsd
        ? moved.reduce(function (a, b) { return a + b.usdValue; }, 0) / snap.totalUsd * 100 : 0;
    } catch (e) { warnings.push("24h change failed: " + e.message); }

    try { snap.history = await buildHistory(snap.positions, { days: o.historyDays || 90 }); }
    catch (e) { warnings.push("history failed: " + e.message); snap.history = null; }

    try {
      snap.analytics = buildAnalytics(snap, { days: o.historyDays || 90 });
    } catch (e) { warnings.push("analytics failed: " + e.message); snap.analytics = null; }

    // Signals before the forecast: the forecast reads volScale from them to look
    // forward rather than only back.
    try {
      snap.signals = await buildSignals(snap);
      (snap.signals.warnings || []).forEach(function (w) { warnings.push("signals: " + w); });
    } catch (e) { warnings.push("signals failed: " + e.message); snap.signals = null; }

    try {
      snap.forecast = buildForecast(snap, { sims: o.sims });
    } catch (e) { warnings.push("forecast failed: " + e.message); snap.forecast = null; }
  }

  var ok = snap.positions.filter(function (p) { return p.bucket === "ok" && p.usdValue != null; });
  snap.byAssetClass = groupBy(ok, function (p) { return p.assetClass; });
  snap.byLiquidity  = groupBy(ok, function (p) { return p.liquidity; });
  snap.bySector     = groupBy(ok.filter(function (p) { return p.kind !== "debt"; }), function (p) { return p.sector; });
  snap.byRegion     = groupBy(ok, function (p) { return p.region; });
  snap.byUnderlying = groupBy(ok, function (p) { return p.underlying; });
  snap.byAccount    = groupBy(ok, function (p) { return p.account || "Unassigned"; });
  snap.concentration = concentration(ok);

  if (o.recordSnapshot !== false) {
    snap.snapshotWrite = recordSnapshot(snap);
  }
  snap.measured = measuredSeries();

  // Cost basis last: it reads the finished position list, and a bad lots file must
  // degrade to "nothing covered" rather than take the whole snapshot down with it.
  try {
    if (lots && lots._parseError) {
      warnings.push("lots.json could not be parsed, cost basis skipped: " + lots._parseError);
      snap.basis = buildBasis(snap.positions, null);
    } else {
      snap.basis = buildBasis(snap.positions, lots);
      (snap.basis.notes || []).forEach(function (n) { warnings.push("lots: " + n); });
    }
  } catch (e) {
    warnings.push("cost basis failed: " + e.message);
    snap.basis = null;
  }

  return snap;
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

  // A failed collector contributes no positions, which silently SUBTRACTS whatever it
  // was holding from the total. A warning at the foot of the page is not enough when
  // the headline number is the thing that is wrong, so incompleteness is reported as a
  // first-class property of the snapshot and shown next to the total itself.
  var failed = (sources || []).filter(function (s) { return !s.ok; });
  var degraded = (sources || []).filter(function (s) { return s.ok && s.lostData; });

  return {
    generatedAt: new Date().toISOString(),
    // Either condition makes the total too low by an unknown amount: a collector that
    // threw contributed nothing, and one that lost a fetch contributed less than it
    // should have. Both must discredit the headline figure.
    incomplete: failed.length > 0 || degraded.length > 0,
    failedSources: failed.map(function (s) { return s.name; })
      .concat(degraded.map(function (s) { return s.name + " (partial)"; })),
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
