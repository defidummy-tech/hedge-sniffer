// ═══ Cross-Sectional Momentum Backtest ═══
// Ranks the Hyperliquid perp universe by trailing return, goes LONG the top
// names and SHORT the bottom names (dollar-neutral), inverse-vol weighted,
// with trailing-realised-vol position sizing. Sweeps lookback / rebalance /
// basket size / weighting and reports full-sample + in-sample vs out-of-sample.
//
// Usage:
//   node backtest-momentum.js [--days 730] [--vol-target 0.25]
//        [--funding-drag 0.10] [--min-dollar-vol 2000000] [--max-universe 120]
//        [--quick]
//
// Data source: Hyperliquid info API (metaAndAssetCtxs + candleSnapshot 1d).
//
// KNOWN BIASES (read before trusting absolute numbers):
//   * Survivorship: the universe is TODAY's listed perps. Delisted coins are
//     gone, which flatters the short leg.
//   * Funding: modelled as a flat annual drag on gross exposure, NOT measured
//     per-name. Momentum tends to be on the wrong side of funding, so the real
//     drag is probably worse. Tune with --funding-drag.
//   * Slippage: flat 8bps one-way. Thin alts are worse.
//   Treat absolute CAGR as optimistic. Focus on RELATIVE ranking of params and
//   on whether OOS Sharpe holds up vs in-sample.

const API_URL = "https://api.hyperliquid.xyz/info";
const DAY_MS = 86400000;
const YD = 365; // days per year for annualisation

// ── CLI args ──
const args = process.argv.slice(2);
const flag = (n) => args.includes("--" + n);
const opt = (n, d) => {
  const i = args.indexOf("--" + n);
  return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : d;
};

const HISTORY_DAYS = opt("days", 730);
const VOL_TARGET = opt("vol-target", 0.25); // annualised portfolio vol target
const FUNDING_DRAG = opt("funding-drag", 0.1); // annual % of gross exposure
const MIN_DOLLAR_VOL = opt("min-dollar-vol", 2_000_000); // 24h notional screen
const MAX_UNIVERSE = opt("max-universe", 120);
const QUICK = flag("quick");

// ── Fixed model constants ──
const FEE_BPS = 4.5; // Hyperliquid taker fee, one way
const SLIP_BPS = 8; // assumed avg slippage, one way
const VOL_LB = 30; // days for per-coin vol (inverse-vol weighting)
const STRAT_VOL_LB = 60; // days of strategy returns for position sizing
const MOM_GAP = 2; // skip the most recent N days (short-term reversal)
const K_MIN = 0.25; // min vol-target leverage multiplier
const K_MAX = 2.0; // max vol-target leverage multiplier (=> max gross 4x)
const OOS_SPLIT = 0.6; // first 60% in-sample, last 40% out-of-sample

// ── Helpers ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const std = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pct = (x, d = 1) => (x * 100).toFixed(d) + "%";
const pad = (s, n) => {
  s = String(s);
  return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length);
};

function maxDrawdown(curve) {
  let peak = -Infinity;
  let mdd = 0;
  for (const v of curve) {
    if (v > peak) peak = v;
    const dd = (peak - v) / peak;
    if (dd > mdd) mdd = dd;
  }
  return mdd;
}

async function api(body, tries = 3) {
  let err;
  for (let a = 1; a <= tries; a++) {
    try {
      const r = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) {
      err = e;
      if (a < tries) await sleep(400 * a);
    }
  }
  throw err;
}

// ── Data loading ──
async function loadData() {
  console.log("Fetching universe...");
  const [meta, ctxs] = await api({ type: "metaAndAssetCtxs" });

  let uni = meta.universe
    .map((u, i) => ({
      name: u.name,
      ntlVlm: parseFloat((ctxs[i] && ctxs[i].dayNtlVlm) || "0"),
      delisted: !!u.isDelisted,
    }))
    .filter(
      (u) =>
        !u.delisted &&
        !u.name.startsWith("@") &&
        Number.isFinite(u.ntlVlm) &&
        u.ntlVlm >= MIN_DOLLAR_VOL
    );
  uni.sort((a, b) => b.ntlVlm - a.ntlVlm);
  uni = uni.slice(0, MAX_UNIVERSE);

  console.log(
    `Universe: ${uni.length} coins with >= $${(MIN_DOLLAR_VOL / 1e6).toFixed(
      1
    )}M/day notional`
  );
  console.log(`Fetching ${HISTORY_DAYS}d of 1d candles...\n`);

  const startTime = Date.now() - HISTORY_DAYS * DAY_MS;
  const coins = {};
  for (let i = 0; i < uni.length; i++) {
    const name = uni[i].name;
    process.stdout.write(`  [${i + 1}/${uni.length}] ${pad(name, 12)} `);
    let candles;
    try {
      candles = await api({
        type: "candleSnapshot",
        req: { coin: name, interval: "1d", startTime, endTime: Date.now() },
      });
    } catch (e) {
      console.log("fetch failed — skip");
      continue;
    }
    if (!Array.isArray(candles) || candles.length < VOL_LB + 5) {
      console.log(`only ${candles ? candles.length : 0}d — skip`);
      continue;
    }
    const close = new Map();
    for (const c of candles) {
      const day = Math.floor(c.t / DAY_MS) * DAY_MS;
      close.set(day, parseFloat(c.c));
    }
    const days = [...close.keys()].sort((a, b) => a - b);
    coins[name] = { close, days };
    console.log(`${days.length}d`);
    await sleep(70);
  }

  return coins;
}

// ── Build the aligned grid + per-coin return series ──
function buildGrid(coins) {
  const names = Object.keys(coins);
  const gridSet = new Set();
  for (const n of names) for (const d of coins[n].days) gridSet.add(d);
  const grid = [...gridSet].sort((a, b) => a - b);

  for (const n of names) {
    const c = coins[n];
    c.ret = new Array(grid.length).fill(null);
    for (let k = 1; k < grid.length; k++) {
      const c1 = c.close.get(grid[k]);
      const c0 = c.close.get(grid[k - 1]);
      if (c1 != null && c0 != null && c0 > 0) c.ret[k] = c1 / c0 - 1;
    }
  }
  return { names, grid };
}

// price at-or-before a target timestamp (tolerance: not older than ~4 days)
function priceAsOf(coin, ts) {
  const days = coin.days;
  const lim = ts + 1.5 * DAY_MS;
  let lo = 0;
  let hi = days.length - 1;
  let res = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (days[m] <= lim) {
      res = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  if (res < 0 || days[res] < ts - 4 * DAY_MS) return null;
  return coin.close.get(days[res]);
}

// trailing realised vol of a coin's daily returns, as of grid index kIdx
function coinVol(coin, kIdx) {
  const r = [];
  for (let k = kIdx; k > 0 && r.length < VOL_LB; k--) {
    const v = coin.ret[k];
    if (v != null) r.push(v);
  }
  return r.length >= 10 ? std(r) : null;
}

// ── Core simulation for one parameter set ──
function simulate(coins, names, grid, P) {
  const { lookback, rebalance, basket, weighting } = P;
  const warm = lookback + MOM_GAP + Math.max(VOL_LB, 5) + 2;
  if (warm >= grid.length - 40) return null;

  let weights = new Map(); // coin -> signed weight (already vol-scaled)
  let equity = 1;
  const rets = []; // daily strategy returns
  const grossHist = [];
  const turnoverHist = [];
  const daily = []; // { ts, equity } once positioned

  for (let k = warm; k < grid.length; k++) {
    const ts = grid[k];

    // 1. accrue P&L: yesterday's weights over today's return
    if (weights.size) {
      let r = 0;
      let gross = 0;
      for (const [n, w] of weights) {
        gross += Math.abs(w);
        const rr = coins[n].ret[k];
        if (rr != null) r += w * rr;
      }
      r -= (gross * FUNDING_DRAG) / YD;
      equity *= 1 + r;
      rets.push(r);
      grossHist.push(gross);
      daily.push({ ts, equity });
    }

    // 2. rebalance at today's close
    if ((k - warm) % rebalance !== 0) continue;

    const scored = [];
    for (const n of names) {
      const coin = coins[n];
      const pNow = priceAsOf(coin, ts - MOM_GAP * DAY_MS);
      const pThen = priceAsOf(coin, ts - (MOM_GAP + lookback) * DAY_MS);
      if (pNow == null || pThen == null || pThen <= 0) continue;
      const vol = coinVol(coin, k);
      if (vol == null || vol <= 0) continue;
      scored.push({ n, s: pNow / pThen - 1, vol });
    }
    if (scored.length < basket * 2 + 2) continue; // not enough breadth — hold

    scored.sort((a, b) => b.s - a.s);
    const longs = scored.slice(0, basket);
    const shorts = scored.slice(-basket);

    const tw = new Map();
    const legWeights = (arr, sign) => {
      if (weighting === "invvol") {
        const inv = arr.map((x) => 1 / x.vol);
        const tot = inv.reduce((s, x) => s + x, 0);
        arr.forEach((x, j) => tw.set(x.n, (sign * inv[j]) / tot));
      } else {
        arr.forEach((x) => tw.set(x.n, sign / arr.length));
      }
    };
    legWeights(longs, 1);
    legWeights(shorts, -1);

    // vol-target scaling from trailing strategy vol
    let kmul = 1;
    if (rets.length >= STRAT_VOL_LB) {
      const rv = std(rets.slice(-STRAT_VOL_LB)) * Math.sqrt(YD);
      if (rv > 0) kmul = clamp(VOL_TARGET / rv, K_MIN, K_MAX);
    }
    for (const [n, w] of tw) tw.set(n, w * kmul);

    // turnover + transaction cost
    let turnover = 0;
    const union = new Set([...tw.keys(), ...weights.keys()]);
    for (const n of union)
      turnover += Math.abs((tw.get(n) || 0) - (weights.get(n) || 0));
    equity *= 1 - (turnover * (FEE_BPS + SLIP_BPS)) / 1e4;
    turnoverHist.push(turnover);

    weights = tw;
  }

  return { daily, rets, grossHist, turnoverHist, rebalance };
}

// ── Stats over a slice of the daily return series ──
function statsOf(rets) {
  if (rets.length < 20) return null;
  let e = 1;
  const curve = [];
  for (const r of rets) {
    e *= 1 + r;
    curve.push(e);
  }
  const days = rets.length;
  const cagr = Math.pow(e, YD / days) - 1;
  const sd = std(rets);
  const vol = sd * Math.sqrt(YD);
  const sharpe = sd > 0 ? (mean(rets) / sd) * Math.sqrt(YD) : 0;
  const dn = rets.filter((x) => x < 0);
  const dd = std(dn);
  const sortino = dd > 0 ? (mean(rets) / dd) * Math.sqrt(YD) : 0;
  const mdd = maxDrawdown(curve);
  const calmar = mdd > 0 ? cagr / mdd : 0;
  const pctPos = rets.filter((x) => x > 0).length / days;
  return { days, totRet: e - 1, cagr, vol, sharpe, sortino, mdd, calmar, pctPos };
}

// equal-weight, daily-rebalanced long-only benchmark over the same window
function benchmark(coins, names, grid, fromIdx) {
  const rets = [];
  for (let k = fromIdx; k < grid.length; k++) {
    const day = [];
    for (const n of names) {
      const rr = coins[n].ret[k];
      if (rr != null) day.push(rr);
    }
    if (day.length) rets.push(mean(day));
  }
  return statsOf(rets);
}

// ── Main ──
async function main() {
  console.log("=".repeat(78));
  console.log("CROSS-SECTIONAL MOMENTUM BACKTEST");
  console.log(
    `history=${HISTORY_DAYS}d  volTarget=${pct(VOL_TARGET, 0)}  ` +
      `fundingDrag=${pct(FUNDING_DRAG, 0)}/yr  fees=${FEE_BPS + SLIP_BPS}bps/side`
  );
  console.log("=".repeat(78) + "\n");

  const coins = await loadData();
  const { names, grid } = buildGrid(coins);
  if (names.length < 12 || grid.length < 150) {
    console.error(
      `\nNot enough data (${names.length} coins, ${grid.length} days). ` +
        `Lower --min-dollar-vol or --days.`
    );
    process.exit(1);
  }
  console.log(
    `\nGrid: ${grid.length} trading days, ` +
      `${new Date(grid[0]).toISOString().slice(0, 10)} -> ` +
      `${new Date(grid[grid.length - 1]).toISOString().slice(0, 10)}\n`
  );

  const G = QUICK
    ? {
        lookback: [30, 90],
        rebalance: [7],
        basket: [5],
        weighting: ["invvol"],
      }
    : {
        lookback: [14, 21, 42, 90, 180],
        rebalance: [1, 3, 7],
        basket: [3, 5, 10],
        weighting: ["equal", "invvol"],
      };

  const combos = [];
  for (const lookback of G.lookback)
    for (const rebalance of G.rebalance)
      for (const basket of G.basket)
        for (const weighting of G.weighting)
          combos.push({ lookback, rebalance, basket, weighting });

  console.log(`Running ${combos.length} parameter combos...\n`);

  const rows = [];
  for (const P of combos) {
    const sim = simulate(coins, names, grid, P);
    if (!sim || sim.rets.length < 60) continue;
    const n = sim.rets.length;
    const cut = Math.floor(n * OOS_SPLIT);
    const full = statsOf(sim.rets);
    const is = statsOf(sim.rets.slice(0, cut));
    const oos = statsOf(sim.rets.slice(cut));
    if (!full) continue;
    rows.push({
      P,
      full,
      is,
      oos,
      turnPerYr: mean(sim.turnoverHist) * (YD / P.rebalance),
      avgGross: mean(sim.grossHist),
      sim,
    });
  }

  if (!rows.length) {
    console.error("No combo produced enough data to score.");
    process.exit(1);
  }

  // ── Full-sample table, sorted by Sharpe ──
  rows.sort((a, b) => b.full.sharpe - a.full.sharpe);
  console.log("=".repeat(96));
  console.log("FULL SAMPLE  (sorted by Sharpe)");
  console.log("=".repeat(96));
  console.log(
    pad("Look", 6) +
      pad("Reb", 5) +
      pad("Bkt", 5) +
      pad("Wgt", 8) +
      pad("Sharpe", 8) +
      pad("CAGR", 9) +
      pad("Vol", 8) +
      pad("MaxDD", 8) +
      pad("Calmar", 8) +
      pad("OOS-Shp", 9) +
      pad("Turn/yr", 8)
  );
  console.log("-".repeat(96));
  for (const r of rows) {
    console.log(
      pad(r.P.lookback, 6) +
        pad(r.P.rebalance, 5) +
        pad(r.P.basket, 5) +
        pad(r.P.weighting, 8) +
        pad(r.full.sharpe.toFixed(2), 8) +
        pad(pct(r.full.cagr), 9) +
        pad(pct(r.full.vol), 8) +
        pad(pct(r.full.mdd), 8) +
        pad(r.full.calmar.toFixed(2), 8) +
        pad(r.oos ? r.oos.sharpe.toFixed(2) : "-", 9) +
        pad((r.turnPerYr).toFixed(1) + "x", 8)
    );
  }

  // ── Honest pick: best by IN-SAMPLE Sharpe, then look at its OOS ──
  const byIS = [...rows]
    .filter((r) => r.is && r.oos)
    .sort((a, b) => b.is.sharpe - a.is.sharpe);
  const pick = byIS[0];

  console.log("\n" + "=".repeat(78));
  console.log("WALK-FORWARD CHECK  (choose on in-sample, judge on out-of-sample)");
  console.log("=".repeat(78));
  if (pick) {
    const p = pick.P;
    console.log(
      `Best in-sample params: lookback=${p.lookback}d  rebalance=${p.rebalance}d  ` +
        `basket=${p.basket}/side  weighting=${p.weighting}\n`
    );
    const show = (label, s) =>
      s &&
      console.log(
        `  ${pad(label, 12)} Sharpe ${pad(s.sharpe.toFixed(2), 6)} ` +
          `CAGR ${pad(pct(s.cagr), 8)} Vol ${pad(pct(s.vol), 7)} ` +
          `MaxDD ${pad(pct(s.mdd), 7)} Calmar ${s.calmar.toFixed(2)}`
      );
    show("in-sample", pick.is);
    show("out-sample", pick.oos);
    show("full", pick.full);
    const decay = pick.is.sharpe
      ? (1 - pick.oos.sharpe / pick.is.sharpe) * 100
      : 0;
    console.log(
      `\n  OOS Sharpe is ${decay.toFixed(0)}% ${
        decay >= 0 ? "below" : "above"
      } in-sample. ` +
        (pick.oos.sharpe > 0.5 && decay < 60
          ? "Edge is plausibly real — worth a paper-trading stage."
          : "Edge is weak or overfit — do NOT deploy capital on this.")
    );
  }

  // ── Benchmarks ──
  const benchFrom = Math.max(0, grid.length - (pick ? pick.sim.rets.length : 300));
  const alt = benchmark(coins, names, grid, benchFrom);
  const btc =
    coins.BTC &&
    statsOf(coins.BTC.ret.slice(benchFrom).filter((x) => x != null));
  console.log("\n" + "=".repeat(78));
  console.log("BENCHMARKS  (same window as strategy)");
  console.log("=".repeat(78));
  if (alt)
    console.log(
      `  ${pad("alt-market EW", 14)} Sharpe ${pad(alt.sharpe.toFixed(2), 6)} ` +
        `CAGR ${pad(pct(alt.cagr), 8)} MaxDD ${pct(alt.mdd)}`
    );
  if (btc)
    console.log(
      `  ${pad("BTC hold", 14)} Sharpe ${pad(btc.sharpe.toFixed(2), 6)} ` +
        `CAGR ${pad(pct(btc.cagr), 8)} MaxDD ${pct(btc.mdd)}`
    );

  // ── Per-year for the best full-sample combo ──
  const best = rows[0];
  console.log("\n" + "=".repeat(78));
  console.log(
    `PER-YEAR — best full-sample combo (lookback=${best.P.lookback} ` +
      `reb=${best.P.rebalance} basket=${best.P.basket} ${best.P.weighting})`
  );
  console.log("=".repeat(78));
  const years = {};
  best.sim.daily.forEach((d, i) => {
    const y = new Date(d.ts).getUTCFullYear();
    (years[y] = years[y] || []).push(best.sim.rets[i]);
  });
  for (const y of Object.keys(years).sort()) {
    const s = statsOf(years[y]) || {};
    const tot = years[y].reduce((a, r) => a * (1 + r), 1) - 1;
    console.log(
      `  ${y}: return ${pad(pct(tot), 9)} ` +
        `Sharpe ${pad((s.sharpe || 0).toFixed(2), 6)} ` +
        `MaxDD ${pct(s.mdd || 0)}  (${years[y].length}d)`
    );
  }

  // ── Dump JSON for charting ──
  try {
    const fs = require("fs");
    const path = require("path");
    const outDir =
      process.env.CLAUDE_SCRATCH ||
      "C:\\Users\\marcu\\AppData\\Local\\Temp\\claude\\C--Users-marcu-hedge-sniffer\\bd4504be-d4cb-4628-9e1f-156f99d6b23e\\scratchpad";
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, "momentum-backtest.json");
    const top = rows.slice(0, 5).map((r) => ({
      params: r.P,
      full: r.full,
      is: r.is,
      oos: r.oos,
      turnPerYr: r.turnPerYr,
      curve: r.sim.daily.map((d) => [
        new Date(d.ts).toISOString().slice(0, 10),
        +d.equity.toFixed(4),
      ]),
    }));
    fs.writeFileSync(
      outFile,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          config: {
            HISTORY_DAYS,
            VOL_TARGET,
            FUNDING_DRAG,
            MIN_DOLLAR_VOL,
            MAX_UNIVERSE,
            FEE_BPS,
            SLIP_BPS,
          },
          universe: names,
          gridDays: grid.length,
          rows: rows.map((r) => ({
            params: r.P,
            full: r.full,
            is: r.is,
            oos: r.oos,
            turnPerYr: r.turnPerYr,
          })),
          top,
        },
        null,
        2
      )
    );
    console.log(`\nWrote ${outFile}`);
  } catch (e) {
    console.log("\n(could not write JSON dump: " + e.message + ")");
  }

  console.log("\nDone.\n");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
