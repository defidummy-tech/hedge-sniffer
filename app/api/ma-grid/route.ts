// ═══ Moving-average parameter grid ═══
// Serves the artifact written by scripts/ma-grid.mjs.
//
// Deliberately NOT computed on request. The grid is ~20,000 backtests run twice over
// years of daily candles, and it only changes when the history or the cost assumption
// changes — neither of which happens between page loads. Computing it per request
// would also put a multi-second CPU burn behind a dashboard poll.
//
// It is also not committed: it is derived data, it is 800kB, and the file it is built
// from lives in the bot's private repo. A fresh clone gets the "run the script"
// message rather than a stale grid from somebody else's machine.

import fs from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";
export const revalidate = 0;

var cached: { data: any; mtimeMs: number } | null = null;

export async function GET() {
  try {
    var file = path.join(process.cwd(), "portfolio", "cache", "ma-grid.json");
    if (!fs.existsSync(file)) {
      return Response.json(
        { error: "No grid built yet. Run: node scripts/ma-grid.mjs" },
        { status: 404 }
      );
    }

    // Re-read only when the file actually changed, so rebuilding the grid shows up
    // without a server restart while a normal load costs one stat() call.
    var stat = fs.statSync(file);
    if (!cached || cached.mtimeMs !== stat.mtimeMs) {
      cached = { data: JSON.parse(fs.readFileSync(file, "utf8")), mtimeMs: stat.mtimeMs };
    }

    return Response.json(cached.data, { headers: { "Cache-Control": "no-store" } });
  } catch (err: any) {
    return Response.json({ error: err?.message || "ma-grid read failed" }, { status: 500 });
  }
}
