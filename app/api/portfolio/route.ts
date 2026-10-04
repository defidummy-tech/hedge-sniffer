// ═══ Unified portfolio snapshot ═══
// Aggregates on-chain wallets (EVM / Solana / Bitcoin), Hyperliquid (perps + spot +
// staking), protocol staking positions, and broker equities into one normalized list.
//
// Cached server-side: collection fans out to ~6 upstreams and the dashboard polls.

// @ts-ignore - plain ESM module shared with scripts/portfolio.mjs
import { collectAll } from "../../../portfolio/lib/collect.mjs";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

var CACHE_MS = 60_000;
var cached: { data: any; timestamp: number } | null = null;
var inflight: Promise<any> | null = null;

async function getSnapshot() {
  if (cached && Date.now() - cached.timestamp < CACHE_MS) return cached.data;
  // Collapse concurrent refreshes onto one collection run.
  if (inflight) return inflight;

  inflight = collectAll({ solanaRpc: process.env.SOLANA_RPC_URL })
    .then(function (snap: any) {
      cached = { data: snap, timestamp: Date.now() };
      return snap;
    })
    .finally(function () { inflight = null; });

  return inflight;
}

export async function GET(req: Request) {
  try {
    var url = new URL(req.url);
    if (url.searchParams.get("refresh") === "1") cached = null;

    var snap = await getSnapshot();
    return Response.json(snap, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: any) {
    // Never return a partial total as if it were complete — the caller must be able to
    // tell "collection failed" apart from "you own nothing".
    return Response.json(
      { error: err?.message || "portfolio collection failed", generatedAt: new Date().toISOString() },
      { status: 500 }
    );
  }
}
