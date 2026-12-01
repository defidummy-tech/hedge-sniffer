#!/usr/bin/env node
// Every moving-average pair, scored twice.
//
//   node scripts/ma-grid.mjs                 build from the default source
//   node scripts/ma-grid.mjs --max 200       largest period to test (default 200)
//   node scripts/ma-grid.mjs --cost 10       one-way cost in bps (default 10)
//   node scripts/ma-grid.mjs --coin ETH      something other than BTC
//
// Scanning a grid of moving-average pairs and trading the best cell is one of the most
// reliably wrong things you can do with a backtest, and the reason is not subtle: with
// ~20,000 cells, the best one is by construction the cell where luck ran hottest. The
// usual defence is that its neighbours are green too, but 2/120 and 2/121 are nearly
// the same strategy tested on the same days - they agree because they are the same bet,
// not because the result replicated.
//
// The honest test is cheap, so this does it. The history is cut in half; every pair is
// scored on the first half and then, separately, on the second. The in-sample winner is
// located in the out-of-sample grid and told where it actually placed. Both grids are
// written out, because the interesting artefact is the pair of pictures, not either one
// alone: a result that is real looks similar in both, and a result that is fitted does
// not.
//
// Writes portfolio/cache/ma-grid.json, which /api/ma-grid serves.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

var HERE = path.dirname(fileURLToPath(import.meta.url));
var ROOT = path.join(HERE, "..");
var OUT = path.join(ROOT, "portfolio", "cache", "ma-grid.json");
// The trend bot keeps years of daily candles already. Using them when they are there
// means this agrees exactly with the research the bot's parameters came from.
var BOT_DB = path.join(ROOT, "hl-rs-bot", "data_cache", "binance-spot.db");

function arg(flag, dflt) {
  var i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
var MAXP = parseInt(arg("--max", "200"), 10);
var COST_BPS = parseFloat(arg("--cost", "10"));
var COIN = arg("--coin", "BTC");

// ─────────────────────────────── data ───────────────────────────────

// node:sqlite is built in from Node 22. The import is dynamic so that an older runtime
// falls through to the network source instead of failing to load this file at all.
async function fromBotDb() {
  if (!fs.existsSync(BOT_DB)) return null;
  var sqlite;
  try { sqlite = await import("node:sqlite"); }
  catch (e) { return null; }
  try {
    var db = new sqlite.DatabaseSync(BOT_DB, { readOnly: true });
    var rows = db.prepare(
      "SELECT ts, c FROM candles WHERE coin = ? AND interval = '1d' ORDER BY ts"
    ).all(COIN);
    db.close();
    if (!rows.length) return null;
    return {
      source: "hl-rs-bot/data_cache/binance-spot.db",
      ts: rows.map(function (r) { return Number(r.ts); }),
      close: rows.map(function (r) { return Number(r.c); }),
    };
  } catch (e) { return null; }
}

async function fromBinance() {
  var out = { ts: [], close: [] };
  var cursor = Date.UTC(2015, 0, 1);
  var sym = COIN + "USDT";
  for (var page = 0; page < 20; page++) {
    var url = "https://api.binance.com/api/v3/klines?symbol=" + sym +
              "&interval=1d&limit=1000&startTime=" + cursor;
    var r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("binance HTTP " + r.status);
    var k = await r.json();
    if (!k.length) break;
    k.forEach(function (row) {
      if (out.ts.length && row[0] <= out.ts[out.ts.length - 1]) return;
      out.ts.push(row[0]);
      out.close.push(parseFloat(row[4]));
    });
    if (k.length < 1000) break;
    cursor = k[k.length - 1][0] + 1;
  }
  if (!out.close.length) throw new Error("binance returned no candles for " + sym);
  out.source = "api.binance.com klines";
  return out;
}

// ──────────────────────────── the backtest ───────────────────────────

/**
 * Simple moving averages for every window in one pass per window.
 * Returns a flat Float64Array of (MAXP+1) * n, so a window's series is a view offset.
 */
function allSmas(close, maxp) {
  var n = close.length;
  var buf = new Float64Array((maxp + 1) * n);
  for (var w = 1; w <= maxp; w++) {
    var base = w * n;
    var sum = 0;
    for (var i = 0; i < n; i++) {
      sum += close[i];
      if (i >= w) sum -= close[i - w];
      buf[base + i] = i >= w - 1 ? sum / w : NaN;
    }
  }
  return buf;
}

/**
 * Score one pair over [lo, hi).
 *
 * Long while the fast average is above the slow one, flat otherwise - the same rule
 * the trend bot runs, so the grid is about the parameters rather than about a
 * different strategy. Costs are charged on every change of position, which is what
 * makes the fastest cells stop looking free.
 */
function score(close, smas, n, f, s, lo, hi, costBps) {
  var fb = f * n, sb = s * n;
  var cost = costBps / 10000;
  var pos = 0, prev = 0;
  var sum = 0, sumsq = 0, days = 0, trades = 0;
  var eq = 1, peak = 1, maxdd = 0;

  for (var t = lo; t < hi; t++) {
    // Yesterday's signal decides today's position: acting on a close you could not
    // have known at the time is the most common way a grid like this manufactures
    // returns that never existed.
    var a = smas[fb + t - 1], b = smas[sb + t - 1];
    pos = (a === a && b === b && a > b) ? 1 : 0;

    var r = close[t] / close[t - 1] - 1;
    var pnl = pos * r;
    if (pos !== prev) { pnl -= cost; trades++; }
    prev = pos;

    sum += pnl; sumsq += pnl * pnl; days++;
    eq *= (1 + pnl);
    if (eq > peak) peak = eq;
    var dd = eq / peak - 1;
    if (dd < maxdd) maxdd = dd;
  }

  if (days < 30) return null;
  var mean = sum / days;
  var varr = sumsq / days - mean * mean;
  var sd = varr > 0 ? Math.sqrt(varr) : 0;
  return {
    sharpe: sd > 0 ? mean / sd * Math.sqrt(365) : 0,
    cagr: (Math.pow(eq, 365 / days) - 1) * 100,
    maxdd: maxdd * 100,
    trades: trades,
  };
}

function buildGrid(close, smas, n, lo, hi, maxp, costBps) {
  var sharpe = new Array(maxp * maxp).fill(null);
  var cagr = new Array(maxp * maxp).fill(null);
  var cells = [];
  for (var s = 2; s <= maxp; s++) {
    for (var f = 1; f < s; f++) {
      var m = score(close, smas, n, f, s, Math.max(lo, s), hi, costBps);
      if (!m) continue;
      var idx = (f - 1) * maxp + (s - 1);
      sharpe[idx] = Math.round(m.sharpe * 1000) / 1000;
      cagr[idx] = Math.round(m.cagr * 10) / 10;
      cells.push({ f: f, s: s, sharpe: m.sharpe, cagr: m.cagr, maxdd: m.maxdd, trades: m.trades });
    }
  }
  return { sharpe: sharpe, cagr: cagr, cells: cells };
}

/** Buy and hold over the same window, as the thing every cell has to beat. */
function holdScore(close, lo, hi) {
  var sum = 0, sumsq = 0, days = 0, eq = 1, peak = 1, maxdd = 0;
  for (var t = lo; t < hi; t++) {
    var r = close[t] / close[t - 1] - 1;
    sum += r; sumsq += r * r; days++;
    eq *= (1 + r);
    if (eq > peak) peak = eq;
    if (eq / peak - 1 < maxdd) maxdd = eq / peak - 1;
  }
  var mean = sum / days, sd = Math.sqrt(sumsq / days - mean * mean);
  return {
    sharpe: sd > 0 ? mean / sd * Math.sqrt(365) : 0,
    cagr: (Math.pow(eq, 365 / days) - 1) * 100,
    maxdd: maxdd * 100,
  };
}

function median(xs) {
  var a = xs.slice().sort(function (p, q) { return p - q; });
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
}

// ───────────────────────────────  run  ───────────────────────────────

var data = null;
try { data = await fromBotDb(); } catch (e) { data = null; }
if (!data) {
  process.stderr.write("local candle DB unavailable, fetching from Binance… ");
  data = await fromBinance();
  process.stderr.write("ok\n");
}

var close = Float64Array.from(data.close);
var n = close.length;
if (n < 400) throw new Error("only " + n + " candles; need several years for a split test");

var day = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
var mid = Math.floor(n / 2);

process.stderr.write(
  COIN + ": " + n + " daily candles, " + day(data.ts[0]) + " → " + day(data.ts[n - 1]) +
  "  (source: " + data.source + ")\n"
);
process.stderr.write("scoring " + (MAXP * (MAXP - 1) / 2).toLocaleString() + " pairs twice, " +
  COST_BPS + "bps per switch…\n");

var t0 = Date.now();
var smas = allSmas(close, MAXP);
var inS = buildGrid(close, smas, n, 1, mid, MAXP, COST_BPS);
var outS = buildGrid(close, smas, n, mid, n, MAXP, COST_BPS);
process.stderr.write("done in " + ((Date.now() - t0) / 1000).toFixed(1) + "s\n");

// The in-sample winner, and where it actually landed out of sample.
var bestIn = inS.cells.slice().sort(function (a, b) { return b.sharpe - a.sharpe; })[0];
var outByKey = {};
outS.cells.forEach(function (c) { outByKey[c.f + ":" + c.s] = c; });
var bestInOut = outByKey[bestIn.f + ":" + bestIn.s] || null;

var outRanked = outS.cells.slice().sort(function (a, b) { return b.sharpe - a.sharpe; });
var rank = bestInOut ? outRanked.findIndex(function (c) { return c.f === bestIn.f && c.s === bestIn.s; }) + 1 : null;
var bestOut = outRanked[0];

var medianOutSharpe = median(outS.cells.map(function (c) { return c.sharpe; }));
var medianOutCagr = median(outS.cells.map(function (c) { return c.cagr; }));

var payload = {
  coin: COIN,
  maxPeriod: MAXP,
  costBps: COST_BPS,
  source: data.source,
  candles: n,
  generatedAt: new Date().toISOString(),
  inSample: { from: day(data.ts[0]), to: day(data.ts[mid - 1]), days: mid,
              sharpe: inS.sharpe, cagr: inS.cagr, hold: holdScore(close, 1, mid) },
  outSample: { from: day(data.ts[mid]), to: day(data.ts[n - 1]), days: n - mid,
               sharpe: outS.sharpe, cagr: outS.cagr, hold: holdScore(close, mid, n) },
  verdict: {
    bestInSample: { fast: bestIn.f, slow: bestIn.s, sharpe: bestIn.sharpe, cagr: bestIn.cagr, trades: bestIn.trades },
    sameCellOutOfSample: bestInOut ? { sharpe: bestInOut.sharpe, cagr: bestInOut.cagr, maxdd: bestInOut.maxdd } : null,
    outOfSampleRank: rank,
    outOfSampleCells: outS.cells.length,
    bestOutOfSample: { fast: bestOut.f, slow: bestOut.s, sharpe: bestOut.sharpe, cagr: bestOut.cagr },
    medianOutOfSampleSharpe: medianOutSharpe,
    medianOutOfSampleCagr: medianOutCagr,
  },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(payload));

var v = payload.verdict;
console.log("");
console.log("  in-sample  " + payload.inSample.from + " → " + payload.inSample.to);
console.log("  out-sample " + payload.outSample.from + " → " + payload.outSample.to);
console.log("");
console.log("  best in sample:      " + v.bestInSample.fast + "/" + v.bestInSample.slow +
            "   Sharpe " + v.bestInSample.sharpe.toFixed(2) + ", CAGR " + v.bestInSample.cagr.toFixed(1) + "%");
console.log("  that cell, out:      Sharpe " + (v.sameCellOutOfSample ? v.sameCellOutOfSample.sharpe.toFixed(2) : "—") +
            ", CAGR " + (v.sameCellOutOfSample ? v.sameCellOutOfSample.cagr.toFixed(1) + "%" : "—"));
console.log("  it ranked:           " + v.outOfSampleRank + " of " + v.outOfSampleCells.toLocaleString() + " out of sample");
console.log("  median cell, out:    Sharpe " + v.medianOutOfSampleSharpe.toFixed(2) +
            ", CAGR " + v.medianOutOfSampleCagr.toFixed(1) + "%");
console.log("  buy and hold, out:   Sharpe " + payload.outSample.hold.sharpe.toFixed(2) +
            ", CAGR " + payload.outSample.hold.cagr.toFixed(1) + "%");
console.log("");
console.log("  wrote " + path.relative(ROOT, OUT) + " (" + (fs.statSync(OUT).size / 1024).toFixed(0) + " kB)");
console.log("");
