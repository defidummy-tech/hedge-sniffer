// ═══ Cost of carry ═══
// What the Hyperliquid book has cost to hold: funding paid, fees paid, and realised
// P&L on closed positions. All recorded from the venue, none of it estimated.
//
// Deliberately separate from /api/portfolio. That route fans out to six upstreams and
// the dashboard polls it every minute; the ledger is append-only history that changes
// once an hour at most, so pinning it to that cadence would pay for a network walk
// that cannot have produced anything new. This route reads from disk and syncs on its
// own, much slower, clock.

import fs from "node:fs";
import path from "node:path";

// @ts-ignore - plain ESM module shared with scripts/carry.mjs
import { syncLedgers, summarise } from "../../../portfolio/lib/ledger.mjs";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 60;

// Funding settles hourly, so there is nothing to find more often than that. The first
// sync of a cold ledger walks ~18 months and takes a few seconds; every later one is a
// single request that returns almost nothing.
var SYNC_EVERY_MS = 15 * 60_000;
var RESPONSE_CACHE_MS = 60_000;

var lastSync = 0;
var cached: { data: any; timestamp: number } | null = null;
var inflight: Promise<any> | null = null;

function configPath() {
  return path.join(process.cwd(), "portfolio", "config", "wallets.json");
}

async function build(force: boolean) {
  var file = configPath();
  if (!fs.existsSync(file)) {
    throw new Error("portfolio/config/wallets.json is missing. Copy wallets.example.json to it first.");
  }
  var wallets = JSON.parse(fs.readFileSync(file, "utf8"));

  var warnings: string[] = [];
  var synced = false;
  if (force || Date.now() - lastSync > SYNC_EVERY_MS) {
    lastSync = Date.now();
    synced = true;
    try {
      var results = await syncLedgers(wallets);
      results.forEach(function (r: any) { warnings = warnings.concat(r.warnings || []); });
    } catch (e: any) {
      // A failed sync is not a failed response: the ledger on disk is still valid
      // history and is worth more than an error page. Say that it is stale instead.
      warnings.push("sync failed, serving the ledger as last written: " + (e?.message || e));
    }
  }

  var sum = summarise(wallets, null, Date.now());
  sum.synced = synced;
  sum.syncedAt = new Date(lastSync).toISOString();
  sum.warnings = warnings;
  return sum;
}

export async function GET(req: Request) {
  try {
    var url = new URL(req.url);
    var force = url.searchParams.get("refresh") === "1";

    if (!force && cached && Date.now() - cached.timestamp < RESPONSE_CACHE_MS) {
      return Response.json(cached.data, { headers: { "Cache-Control": "no-store" } });
    }
    if (inflight) return Response.json(await inflight, { headers: { "Cache-Control": "no-store" } });

    inflight = build(force)
      .then(function (data: any) {
        cached = { data: data, timestamp: Date.now() };
        return data;
      })
      .finally(function () { inflight = null; });

    return Response.json(await inflight, { headers: { "Cache-Control": "no-store" } });
  } catch (err: any) {
    return Response.json(
      { error: err?.message || "carry ledger failed", generatedAt: new Date().toISOString() },
      { status: 500 }
    );
  }
}
