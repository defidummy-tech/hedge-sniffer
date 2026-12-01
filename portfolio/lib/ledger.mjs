// What holding these positions actually cost.
//
// The rest of this tracker answers "what do I own and how risky is it". It cannot
// answer "how am I doing", because a snapshot of holdings contains no record of what
// was paid for them or what has leaked out since. Two things leak continuously on a
// perp venue and appear in no balance:
//
//   funding  - paid or received every hour against the position's notional. It is
//              invisible because it never shows up as a trade; it just makes the
//              account smaller. The positioning table in the dashboard shows the
//              current RATE, which is a forecast of an hour. This records the money.
//   fees     - paid per fill. Small per trade, and the only cost that scales directly
//              with how often the bot decides to rebalance.
//
// Both are recoverable exactly from Hyperliquid, so neither is estimated here. Fills
// additionally carry `closedPnl`, which is realised P&L per closing fill - the one
// number in this whole project that is a fact about the past rather than a measurement
// of the present.
//
// This covers Hyperliquid only. On-chain spot and brokerage holdings have no equivalent
// feed, and the summary says so rather than quietly reporting a total that covers part
// of the portfolio. See `coverage` on the returned object.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

var HERE = path.dirname(fileURLToPath(import.meta.url));
var DIR = path.join(HERE, "..", "ledger");
var API = "https://api.hyperliquid.xyz/info";

// Hyperliquid returns at most this many rows per query, ascending from startTime.
// Hitting it exactly is the signal that there is another page, not that history ended.
var PAGE = 500;

async function info(body) {
  var r = await fetch(API, {
    cache: "no-store",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error("hyperliquid " + body.type + " HTTP " + r.status);
  return r.json();
}

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); return true; }
  catch (e) { return false; }
}

function file(kind, walletId) {
  return path.join(DIR, kind + "-" + walletId.replace(/[^a-z0-9_-]/gi, "_") + ".json");
}

function readFile(kind, walletId) {
  var f = file(kind, walletId);
  if (!fs.existsSync(f)) return [];
  try { return JSON.parse(fs.readFileSync(f, "utf8")); }
  catch (e) { return []; }
}

/**
 * Page through a time-ordered endpoint until it stops filling a page.
 *
 * Two details that are easy to get wrong and silently lose money from the total:
 *
 *  - The next page starts at the last row's timestamp, NOT one millisecond after it.
 *    Several funding rows share a timestamp when several positions are open, and
 *    advancing past it drops every row but the first. The overlap is removed by
 *    `key` deduplication instead, which cannot lose a row.
 *  - Because each page therefore repeats at least one row, progress is measured by
 *    whether anything NEW arrived. A page that is entirely duplicates ends the walk;
 *    without that check the overlap makes the loop immortal.
 */
async function paginate(type, address, sinceMs, key, extra) {
  var seen = Object.create(null);
  var rows = [];
  var cursor = sinceMs;
  var pages = 0;
  var truncated = false;

  for (;;) {
    var body = Object.assign({ type: type, user: address, startTime: cursor }, extra || {});
    var batch = await info(body);
    pages++;
    if (!Array.isArray(batch) || !batch.length) break;

    var fresh = 0;
    for (var i = 0; i < batch.length; i++) {
      var k = key(batch[i]);
      if (seen[k]) continue;
      seen[k] = 1;
      rows.push(batch[i]);
      fresh++;
    }

    if (batch.length < PAGE) break;   // partial page = end of history
    if (fresh === 0) break;           // nothing new despite a full page

    var last = batch[batch.length - 1].time;
    if (last <= cursor && fresh === 0) break;
    cursor = last;

    // A runaway guard. 200 pages is 100k rows; anything beyond that is a bug in this
    // loop rather than a real history, and spinning forever against the API is worse
    // than returning what we have and saying it is short.
    if (pages >= 200) { truncated = true; break; }
  }

  return { rows: rows, pages: pages, truncated: truncated };
}

function fundingKey(r) { return r.time + "|" + (r.delta && r.delta.coin) + "|" + r.hash; }
function fillKey(f) { return f.tid != null ? "tid:" + f.tid : f.time + "|" + f.coin + "|" + f.hash + "|" + f.px + "|" + f.sz; }

function mergeById(existing, incoming, key) {
  var seen = Object.create(null);
  var out = [];
  existing.concat(incoming).forEach(function (r) {
    var k = key(r);
    if (seen[k]) return;
    seen[k] = 1;
    out.push(r);
  });
  out.sort(function (a, b) { return a.time - b.time; });
  return out;
}

/**
 * Bring the on-disk ledger up to date for one wallet.
 *
 * Re-fetches from a little before the newest row already held rather than from the
 * exact boundary: a feed that is a second behind at the moment of a sync would
 * otherwise leave a permanent hole, and holes in an append-only ledger never heal
 * because the next sync starts after them.
 */
async function syncWallet(wallet, opts) {
  var o = opts || {};
  var overlapMs = o.overlapMs == null ? 36e5 : o.overlapMs;  // one hour
  var result = { walletId: wallet.id, warnings: [], funding: 0, fills: 0 };

  var haveFunding = readFile("funding", wallet.id);
  var haveFills = readFile("fills", wallet.id);

  var fundingFrom = haveFunding.length ? haveFunding[haveFunding.length - 1].time - overlapMs : 0;
  var fillsFrom = haveFills.length ? haveFills[haveFills.length - 1].time - overlapMs : 0;

  try {
    var f = await paginate("userFunding", wallet.address, fundingFrom, fundingKey);
    if (f.truncated) result.warnings.push(wallet.id + ": funding walk hit the page guard, history may be short");
    var mergedFunding = mergeById(haveFunding, f.rows, fundingKey);
    result.funding = mergedFunding.length - haveFunding.length;
    if (ensureDir()) fs.writeFileSync(file("funding", wallet.id), JSON.stringify(mergedFunding));
    else result.warnings.push("ledger dir not writable, funding not persisted");
  } catch (e) {
    result.warnings.push(wallet.id + ": funding sync failed: " + e.message);
  }

  try {
    var x = await paginate("userFillsByTime", wallet.address, fillsFrom, fillKey);
    if (x.truncated) result.warnings.push(wallet.id + ": fills walk hit the page guard, history may be short");
    var mergedFills = mergeById(haveFills, x.rows, fillKey);
    result.fills = mergedFills.length - haveFills.length;
    if (ensureDir()) fs.writeFileSync(file("fills", wallet.id), JSON.stringify(mergedFills));
    else result.warnings.push("ledger dir not writable, fills not persisted");
  } catch (e) {
    result.warnings.push(wallet.id + ": fills sync failed: " + e.message);
  }

  return result;
}

/** Sync every Hyperliquid wallet in the config. */
export async function syncLedgers(wallets, opts) {
  var hl = (wallets.wallets || []).filter(function (w) { return w.kind === "hyperliquid"; });
  var results = [];
  for (var i = 0; i < hl.length; i++) {
    results.push(await syncWallet(hl[i], opts));
  }
  return results;
}

function bucketPeriods(now) {
  return [
    { id: "7d", label: "7 days", from: now - 7 * 864e5 },
    { id: "30d", label: "30 days", from: now - 30 * 864e5 },
    { id: "90d", label: "90 days", from: now - 90 * 864e5 },
    { id: "all", label: "all recorded", from: 0 },
  ];
}

/**
 * Read every wallet's ledger back and reduce it to what the dashboard needs.
 *
 * `coverage` is deliberately prominent. These totals are complete for Hyperliquid and
 * absent everywhere else, and a carry figure that silently covered 40% of the portfolio
 * would be worse than none: it reads like a whole-portfolio number.
 */
export function summarise(wallets, positions, now) {
  var t = now || Date.now();
  var hl = (wallets.wallets || []).filter(function (w) { return w.kind === "hyperliquid"; });
  var periods = bucketPeriods(t);

  var funding = [];
  var fills = [];
  hl.forEach(function (w) {
    readFile("funding", w.id).forEach(function (r) {
      funding.push({
        time: r.time,
        walletId: w.id,
        coin: (r.delta && r.delta.coin) || "?",
        usdc: parseFloat((r.delta && r.delta.usdc) || "0"),
        rate: parseFloat((r.delta && r.delta.fundingRate) || "0"),
        szi: parseFloat((r.delta && r.delta.szi) || "0"),
      });
    });
    readFile("fills", w.id).forEach(function (f) {
      fills.push({
        time: f.time,
        walletId: w.id,
        coin: f.coin,
        fee: parseFloat(f.fee || "0"),
        closedPnl: parseFloat(f.closedPnl || "0"),
        dir: f.dir || null,
      });
    });
  });

  function totals(from) {
    var fund = 0, fee = 0, realised = 0, nFills = 0;
    funding.forEach(function (r) { if (r.time >= from) fund += r.usdc; });
    fills.forEach(function (f) {
      if (f.time < from) return;
      fee += f.fee;
      realised += f.closedPnl;
      nFills++;
    });
    return {
      funding: fund,            // negative = paid out
      fees: -fee,               // stored positive on the wire; negative = paid out
      realisedPnl: realised,
      net: fund - fee + realised,
      fills: nFills,
    };
  }

  // Per coin, over the longest window, so the dashboard can rank what costs most.
  var byCoin = {};
  funding.forEach(function (r) {
    var e = byCoin[r.coin] || (byCoin[r.coin] = { coin: r.coin, funding: 0, fees: 0, realisedPnl: 0 });
    e.funding += r.usdc;
  });
  fills.forEach(function (f) {
    var e = byCoin[f.coin] || (byCoin[f.coin] = { coin: f.coin, funding: 0, fees: 0, realisedPnl: 0 });
    e.fees -= f.fee;
    e.realisedPnl += f.closedPnl;
  });
  var coins = Object.keys(byCoin).map(function (k) {
    var e = byCoin[k];
    e.net = e.funding + e.fees + e.realisedPnl;
    return e;
  }).sort(function (a, b) { return a.net - b.net; });

  // Daily series, for the carry chart.
  var daily = {};
  function day(ts) { return new Date(ts).toISOString().slice(0, 10); }
  funding.forEach(function (r) {
    var d = daily[day(r.time)] || (daily[day(r.time)] = { date: day(r.time), funding: 0, fees: 0, realisedPnl: 0 });
    d.funding += r.usdc;
  });
  fills.forEach(function (f) {
    var d = daily[day(f.time)] || (daily[day(f.time)] = { date: day(f.time), funding: 0, fees: 0, realisedPnl: 0 });
    d.fees -= f.fee;
    d.realisedPnl += f.closedPnl;
  });
  var series = Object.keys(daily).sort().map(function (k) {
    var d = daily[k];
    d.net = d.funding + d.fees + d.realisedPnl;
    return d;
  });
  var running = 0;
  series.forEach(function (d) { running += d.net; d.cumulative = running; });

  // How much of the portfolio these figures actually speak for.
  //
  // `positions` is optional because the carry endpoint must not trigger a full
  // collection just to compute a percentage - the dashboard already holds the
  // positions and can work it out for nothing. When they are not supplied the
  // fractions are null rather than zero: an unknown coverage must not render as
  // "0% covered", which reads like a finding instead of a missing input.
  var covered = null, total = null;
  if (positions) {
    covered = 0; total = 0;
    positions.forEach(function (p) {
      if (p.bucket !== "ok" || p.usdValue == null) return;
      total += p.usdValue;
      if (p.source === "hyperliquid") covered += p.usdValue;
    });
  }

  var times = funding.map(function (r) { return r.time; }).concat(fills.map(function (f) { return f.time; }));
  var since = times.length ? new Date(Math.min.apply(null, times)).toISOString().slice(0, 10) : null;

  var out = {
    periods: periods.map(function (p) {
      return Object.assign({ id: p.id, label: p.label }, totals(p.from));
    }),
    byCoin: coins,
    series: series,
    since: since,
    records: { funding: funding.length, fills: fills.length },
    coverage: {
      venue: "Hyperliquid only",
      coveredUsd: covered,
      totalUsd: total,
      pct: total != null && total > 0 ? covered / total * 100 : null,
      note: "On-chain spot and brokerage holdings publish no funding or fee feed, so " +
            "they contribute nothing to these figures. Treat them as the cost of the " +
            "Hyperliquid book, not of the whole portfolio.",
    },
  };

  // Annualised run-rate from the most recent full window that has data in it.
  var ninety = out.periods.filter(function (p) { return p.id === "90d"; })[0];
  if (ninety && (ninety.funding !== 0 || ninety.fees !== 0)) {
    out.carryRunRateUsd = (ninety.funding + ninety.fees) * (365 / 90);
  }

  return out;
}

export { readFile as readLedgerFile };
