// ═══ Unified portfolio snapshot ═══
// Aggregates on-chain wallets (EVM / Solana / Bitcoin), Hyperliquid (perps + spot +
// staking), protocol staking positions, and broker equities into one normalized list.
//
// Cached server-side: collection fans out to ~6 upstreams and the dashboard polls.

// @ts-ignore - plain ESM module shared with scripts/portfolio.mjs
import { collectAll } from "../../../portfolio/lib/collect.mjs";

export const dynamic = "force-dynamic";
// Next patches the global fetch and, without this, keeps serving the first response
// it ever saw for a given URL. In a long-running server that freezes every price
// while `generatedAt` keeps advancing — the dashboard looks live and is not. The
// collectors also pass cache:"no-store" per call; both are needed, since this config
// does not reach fetches made by libraries such as viem.
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 60;

var CACHE_MS = 60_000;
// A full collection costs more than the poll interval, so an unrestricted ?refresh=1
// lets clients queue collections nose-to-tail and starve each other. A forced refresh
// is honoured at most this often; otherwise it is served from cache like any other.
var MIN_FORCED_INTERVAL_MS = 45_000;
var lastCollectionStart = 0;
var cached: { data: any; timestamp: number } | null = null;
var inflight: Promise<any> | null = null;

async function getSnapshot() {
  if (cached && Date.now() - cached.timestamp < CACHE_MS) return cached.data;
  // Collapse concurrent refreshes onto one collection run.
  if (inflight) return inflight;

  lastCollectionStart = Date.now();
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
    if (url.searchParams.get("refresh") === "1" &&
        Date.now() - lastCollectionStart > MIN_FORCED_INTERVAL_MS) {
      cached = null;
    }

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
