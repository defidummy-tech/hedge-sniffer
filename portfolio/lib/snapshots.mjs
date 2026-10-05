// Measured history. Unlike the reconstructed curve in history.mjs, these are actual
// recorded totals — they include the effect of trades, deposits and withdrawals,
// because each one is what the portfolio really was at that moment.
//
// One file per day (last write of the day wins), so a dashboard left refreshing does
// not grow an unbounded log. Gitignored: it is a record of real balances.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

var DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "snapshots");

function ensure() {
  try { fs.mkdirSync(DIR, { recursive: true }); return true; }
  catch (e) { return false; }
}

export function record(snap) {
  if (!ensure()) return { ok: false, reason: "snapshot dir not writable" };
  var day = new Date(snap.generatedAt).toISOString().slice(0, 10);
  var row = {
    date: day,
    at: snap.generatedAt,
    totalUsd: snap.totalUsd,
    byKind: snap.byKind,
    byVenue: snap.byVenue,
    subtotals: snap.subtotals,
    positionCount: (snap.positions || []).filter(function (p) { return p.bucket === "ok"; }).length,
  };
  try {
    fs.writeFileSync(path.join(DIR, day + ".json"), JSON.stringify(row, null, 2));
    return { ok: true, date: day };
  } catch (e) { return { ok: false, reason: e.message }; }
}

export function readAll() {
  if (!fs.existsSync(DIR)) return [];
  var out = [];
  fs.readdirSync(DIR).forEach(function (f) {
    if (!/\.json$/.test(f)) return;
    try { out.push(JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))); }
    catch (e) { /* skip a corrupt file rather than losing the whole series */ }
  });
  return out.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

/** Measured series plus the deltas the reconstruction cannot see. */
export function measuredSeries() {
  var rows = readAll();
  return {
    points: rows.map(function (r) { return { t: Date.parse(r.at), value: r.totalUsd, date: r.date }; }),
    firstDate: rows.length ? rows[0].date : null,
    days: rows.length,
  };
}
