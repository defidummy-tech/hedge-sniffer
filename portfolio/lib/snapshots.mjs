// Measured history. Unlike the reconstructed curve in history.mjs, these are actual
// recorded totals — they include the effect of trades, deposits and withdrawals,
// because each one is what the portfolio really was at that moment.
//
// Provided the run that produced them was complete. A partial collection produces a
// total that is too low by an unknown amount, and written to disk it is indistinguishable
// from a real crash. Doing exactly that put an apparent 67% drawdown in this record
// which never happened; the real figure was 29%. So completeness is recorded alongside
// the total, a partial run never overwrites a good one for the same day, and the
// measured series excludes anything not known to be sound.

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
  var file = path.join(DIR, day + ".json");

  var sources = (snap.sources || []);
  var healthy = sources.filter(function (s) { return s.ok && !s.lostData; }).length;

  var row = {
    date: day,
    at: snap.generatedAt,
    totalUsd: snap.totalUsd,
    // The three fields that decide whether this total can be believed later.
    incomplete: !!snap.incomplete,
    failedSources: snap.failedSources || [],
    sourceHealth: { healthy: healthy, total: sources.length },
    byKind: snap.byKind,
    byVenue: snap.byVenue,
    subtotals: snap.subtotals,
    positionCount: (snap.positions || []).filter(function (p) { return p.bucket === "ok"; }).length,
  };

  // Never let a partial run overwrite a complete one for the same day. The scheduled
  // task plus a logon trigger means several runs per day, and one bad network moment
  // should not destroy a good reading already on disk.
  if (row.incomplete && fs.existsSync(file)) {
    try {
      var existing = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!existing.incomplete) {
        return { ok: false, reason: "kept the earlier complete snapshot for " + day };
      }
    } catch (e) { /* unreadable, fall through and replace it */ }
  }

  try {
    fs.writeFileSync(file, JSON.stringify(row, null, 2));
    return { ok: true, date: day, incomplete: row.incomplete };
  } catch (e) { return { ok: false, reason: e.message }; }
}

export function readAll() {
  if (!fs.existsSync(DIR)) return [];
  var out = [];
  fs.readdirSync(DIR).forEach(function (f) {
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) return;
    try { out.push(JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))); }
    catch (e) { /* skip a corrupt file rather than losing the whole series */ }
  });
  return out.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

/**
 * Decide whether a recorded day can be trusted.
 *
 * Snapshots written before completeness was recorded have no flag to read, so they are
 * judged on shape instead: a run that collected far fewer positions or venues than the
 * typical run lost a source, whatever it claimed at the time.
 */
function soundness(rows) {
  var counts = rows.map(function (r) { return r.positionCount || 0; }).sort(function (a, b) { return a - b; });
  var venues = rows.map(function (r) { return Object.keys(r.byVenue || {}).length; }).sort(function (a, b) { return a - b; });
  var medPos = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  var medVen = venues.length ? venues[Math.floor(venues.length / 2)] : 0;
  return function (r) {
    if (r.incomplete === true) return { sound: false, why: "collection reported itself incomplete" };
    var p = r.positionCount || 0;
    var v = Object.keys(r.byVenue || {}).length;
    if (medPos && p < medPos * 0.9) return { sound: false, why: "only " + p + " positions against a typical " + medPos };
    if (medVen && v < medVen - 1) return { sound: false, why: "only " + v + " venues against a typical " + medVen };
    return { sound: true };
  };
}

/** Measured series, with unsound days excluded and reported rather than dropped quietly. */
export function measuredSeries() {
  var rows = readAll();
  if (!rows.length) return { points: [], firstDate: null, days: 0, excluded: [] };

  var judge = soundness(rows);
  var points = [];
  var excluded = [];
  rows.forEach(function (r) {
    var s = judge(r);
    if (s.sound) points.push({ t: Date.parse(r.at), value: r.totalUsd, date: r.date });
    else excluded.push({ date: r.date, totalUsd: r.totalUsd, why: s.why });
  });

  // Drawdown measured on the sound points only.
  var peak = -Infinity, maxDd = 0, peakDate = null, troughDate = null;
  points.forEach(function (p) {
    if (p.value > peak) { peak = p.value; peakDate = p.date; }
    var dd = peak > 0 ? p.value / peak - 1 : 0;
    if (dd < maxDd) { maxDd = dd; troughDate = p.date; }
  });

  return {
    points: points,
    firstDate: points.length ? points[0].date : null,
    days: points.length,
    excluded: excluded,
    maxDrawdownPct: maxDd * 100,
    peakDate: peakDate,
    troughDate: troughDate,
  };
}
