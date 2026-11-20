// Forward-looking risk for the portfolio as it stands.
//
// WHAT THIS IS NOT: a prediction of returns. Nothing here forecasts direction, and the
// simulation is deliberately centred on the historical drift of the sample rather than
// on any view. It answers "how badly could this plausibly go in the next N days, and
// what would it take", which is estimable — volatility clusters and correlations
// persist — and leaves "which way will it go", which is not.
//
// METHOD: vector bootstrap. Each simulated day is a whole historical day resampled at
// random, with every asset's return from that same day kept together. That preserves
// the real correlation structure and the real fat tails without assuming a normal
// distribution, which would badly understate the tails for a book this crypto-heavy.
//
// THE LIMIT THAT MATTERS: a bootstrap can only recombine days it has seen. With ~90
// days of history the worst simulated outcome is bounded by combinations of the worst
// observed days, so the extreme tail is understated by construction. Every figure here
// is reported alongside the sample size for that reason.

var SIMS = 20000;

function pct(sorted, p) {
  if (!sorted.length) return null;
  var i = (sorted.length - 1) * p;
  var lo = Math.floor(i), hi = Math.ceil(i);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/** Build an aligned returns matrix: rows are days, columns are exposures. */
function returnsMatrix(names, underlyingSeries) {
  var cols = names.map(function (n) {
    return (underlyingSeries[n] || []).map(function (p) { return p.value; });
  });
  var len = cols.length ? cols[0].length : 0;
  var rows = [];
  for (var i = 1; i < len; i++) {
    var row = [];
    var usable = true;
    for (var c = 0; c < cols.length; c++) {
      var a = cols[c][i - 1], b = cols[c][i];
      if (a == null || b == null || a <= 0) { usable = false; break; }
      row.push(b / a - 1);
    }
    if (usable) rows.push(row);
  }
  return rows;
}

/**
 * Simulate the portfolio forward by resampling whole days.
 * Returns the distribution of TOTAL portfolio value change in dollars.
 */
function simulate(rows, weights, horizonDays, sims) {
  var out = [];
  var nDays = rows.length;
  if (!nDays) return out;
  for (var s = 0; s < sims; s++) {
    // Track each exposure's cumulative multiplier so compounding is correct.
    var mult = new Array(weights.length).fill(1);
    for (var d = 0; d < horizonDays; d++) {
      var row = rows[(Math.random() * nDays) | 0];
      for (var k = 0; k < weights.length; k++) mult[k] *= (1 + row[k]);
    }
    var delta = 0;
    for (var k2 = 0; k2 < weights.length; k2++) delta += weights[k2] * (mult[k2] - 1);
    out.push(delta);
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

function summarise(dist, base, label, days, sampleDays) {
  if (!dist.length) return null;
  var var95 = pct(dist, 0.05), var99 = pct(dist, 0.01);
  // Expected shortfall: the average outcome in the worst 5%, which is the number that
  // says how bad a bad day actually gets rather than merely where the threshold sits.
  var tailN = Math.max(1, Math.floor(dist.length * 0.05));
  var es = dist.slice(0, tailN).reduce(function (a, b) { return a + b; }, 0) / tailN;
  return {
    label: label, days: days, sampleDays: sampleDays,
    median: pct(dist, 0.5),
    p05: var95, p01: var99,
    p25: pct(dist, 0.25), p75: pct(dist, 0.75), p95: pct(dist, 0.95),
    expectedShortfall: es,
    var95Pct: base ? (var95 / base) * 100 : null,
    var99Pct: base ? (var99 / base) * 100 : null,
    esPct: base ? (es / base) * 100 : null,
    probLoss: dist.filter(function (x) { return x < 0; }).length / dist.length * 100,
    worstSimulated: dist[0],
  };
}

/**
 * Deterministic shock propagated by each exposure's beta to the shocked factor.
 * Beta comes from the same historical window, so it carries that window's assumptions:
 * a relationship that held for 90 days need not hold in the move being modelled, and
 * correlations famously converge towards 1 in a crash.
 */
function betaTo(rows, targetIdx, assetIdx) {
  var n = rows.length;
  if (!n) return null;
  var mx = 0, my = 0;
  for (var i = 0; i < n; i++) { mx += rows[i][targetIdx]; my += rows[i][assetIdx]; }
  mx /= n; my /= n;
  var cov = 0, varx = 0;
  for (var k = 0; k < n; k++) {
    var dx = rows[k][targetIdx] - mx;
    cov += dx * (rows[k][assetIdx] - my);
    varx += dx * dx;
  }
  return varx > 0 ? cov / varx : 0;
}

function stressTest(rows, names, weights, factorName, shockPct) {
  var ti = names.indexOf(factorName);
  if (ti < 0) return null;
  var impact = 0;
  var lines = [];
  for (var i = 0; i < names.length; i++) {
    var b = i === ti ? 1 : betaTo(rows, ti, i);
    var move = (b || 0) * shockPct;
    var d = weights[i] * (move / 100);
    impact += d;
    lines.push({ label: names[i], beta: i === ti ? 1 : b, movePct: move, deltaUsd: d });
  }
  lines.sort(function (a, b) { return a.deltaUsd - b.deltaUsd; });
  return { factor: factorName, shockPct: shockPct, totalUsd: impact, worst: lines.slice(0, 6) };
}

/**
 * Probability a perp touches its liquidation price within the horizon, by walking the
 * same bootstrapped days for that position's underlying. A path counts as liquidated
 * the first time it crosses, not merely if it ends beyond — which is the difference
 * between a real liquidation and a round trip.
 */
function liquidationRisk(rows, names, perps, horizonDays, sims) {
  return perps.map(function (p) {
    var idx = names.indexOf(p.underlying);
    var liq = p.meta && p.meta.liquidationPx;
    if (idx < 0 || !liq || !p.price) return { symbol: p.symbol, probability: null, reason: "no price history for this market" };
    var isLong = (p.meta.side || "long") === "long";
    var threshold = liq / p.price - 1;      // negative for a long, positive for a short
    var hits = 0;
    for (var s = 0; s < sims; s++) {
      var cum = 1;
      for (var d = 0; d < horizonDays; d++) {
        cum *= (1 + rows[(Math.random() * rows.length) | 0][idx]);
        var move = cum - 1;
        if (isLong ? move <= threshold : move >= threshold) { hits++; break; }
      }
    }
    return {
      symbol: p.symbol, dex: p.meta.dex, side: p.meta.side,
      distancePct: Math.abs(threshold) * 100,
      notionalUsd: p.meta.notionalUsd,
      marginUsd: p.usdValue,
      probability: hits / sims * 100,
    };
  }).sort(function (a, b) { return (b.probability || -1) - (a.probability || -1); });
}

/**
 * Rescale each exposure's historical returns so the simulation carries FORWARD risk
 * rather than the risk that happened to occur in the sample window.
 *
 * This is filtered historical simulation: the shape of the distribution and the
 * correlation between assets are kept exactly as observed, and only the magnitude is
 * stretched to match what the options market is currently charging. It matters because
 * a backward-looking window is always stale by construction — it measured a calm
 * stretch right up until it wasn't.
 */
function rescale(rows, names, classOf, scale) {
  if (!scale || (scale.crypto === 1 && scale.equity === 1)) return rows;
  var f = names.map(function (n) {
    var c = classOf[n] || "";
    return /Crypto/.test(c) ? scale.crypto : /Equity|Commodity/.test(c) ? scale.equity : 1;
  });
  return rows.map(function (r) { return r.map(function (v, i) { return v * f[i]; }); });
}

export function buildForecast(snap, opts) {
  var o = opts || {};
  var a = snap.analytics;
  var h = snap.history;
  if (!a || !h || !h.underlyingSeries) return null;

  // Perps need their own underlying in the matrix even when it is too small to make
  // the analytics cut — liquidation risk is precisely where coverage must not have
  // holes, and a commodity perp is no less liquidatable for being a small position.
  var perpUnderlyings = snap.positions
    .filter(function (p) { return p.kind === "perp" && p.bucket === "ok"; })
    .map(function (p) { return p.underlying || p.symbol; })
    .filter(function (u) { return h.underlyingSeries[u]; });
  var names = a.names.concat(perpUnderlyings.filter(function (u) { return a.names.indexOf(u) < 0; }));

  var rows = returnsMatrix(names, h.underlyingSeries);
  if (rows.length < 20) return null;

  // De-mean each column so the simulation carries no drift.
  //
  // Leaving the sample mean in would make every horizon inherit the direction of the
  // last 90 days — a forecast that the recent trend continues, which is exactly the
  // claim this is not entitled to make. Stripping it leaves dispersion, which is the
  // part that is actually estimable. The median outcome therefore sits near zero by
  // construction, and that is the point rather than a defect.
  var means = names.map(function (_, c) {
    return rows.reduce(function (acc, r) { return acc + r[c]; }, 0) / rows.length;
  });
  rows = rows.map(function (r) {
    return r.map(function (v, c) { return v - means[c]; });
  });

  // Current dollar exposure per tracked name, signed so borrows reduce risk.
  var w = {};
  snap.positions.forEach(function (p) {
    if (p.bucket !== "ok" || p.usdValue == null) return;
    var u = p.underlying || p.symbol;
    w[u] = (w[u] || 0) + p.usdValue;
  });
  var weights = names.map(function (n) { return w[n] || 0; });
  var base = weights.reduce(function (x, y) { return x + y; }, 0);

  var horizons = [
    { label: "1 day", days: 1 },
    { label: "1 week", days: 5 },
    { label: "1 month", days: 21 },
  ];
  var sims = o.sims || SIMS;

  var distributions = horizons.map(function (hz) {
    return summarise(simulate(rows, weights, hz.days, sims), base, hz.label, hz.days, rows.length);
  }).filter(Boolean);

  // A second set of figures scaled to implied volatility, reported alongside rather
  // than instead of the historical ones — the gap between the two is itself the
  // information, and collapsing it would hide how stale the backward-looking view is.
  var forward = null;
  var sig = snap.signals;
  if (sig && sig.volScale && (sig.volScale.crypto !== 1 || sig.volScale.equity !== 1)) {
    var classOf = {};
    snap.positions.forEach(function (p) {
      if (p.bucket !== "ok") return;
      var u = p.underlying || p.symbol;
      if (!classOf[u]) classOf[u] = p.assetClass || "";
    });
    var scaled = rescale(rows, names, classOf, sig.volScale);
    forward = {
      scale: sig.volScale,
      impliedVol: sig.impliedVol,
      realisedVol: sig.realisedVol,
      distributions: horizons.map(function (hz) {
        return summarise(simulate(scaled, weights, hz.days, sims), base, hz.label, hz.days, rows.length);
      }).filter(Boolean),
    };
  }

  // Shocks chosen to be large but not absurd for these assets, and applied to the
  // factors this book is actually concentrated in.
  var scenarios = [];
  [["Bitcoin", -30], ["Bitcoin", -50], ["NVIDIA", -25], ["Tesla", -30]].forEach(function (sc) {
    var r = stressTest(rows, names, weights, sc[0], sc[1]);
    if (r) scenarios.push(r);
  });

  var perps = snap.positions.filter(function (p) {
    return p.kind === "perp" && p.bucket === "ok";
  });

  return {
    basis: "historical vector bootstrap, drift removed",
    note: "Risk of the portfolio as it stands, from resampled historical days with the drift stripped out. It does not predict direction — only how far things could plausibly move from here, and what would have to happen. A median near zero is by construction, not a view.",
    sims: sims,
    sampleDays: rows.length,
    trackedUsd: base,
    coveragePct: snap.totalUsd ? (base / snap.totalUsd) * 100 : null,
    distributions: distributions,
    forward: forward,
    scenarios: scenarios,
    liquidation: liquidationRisk(rows, names, perps, 21, Math.min(sims, 8000)),
    caveats: [
      "A bootstrap can only recombine days it has seen, so with " + rows.length +
        " days of history the extreme tail is understated by construction.",
      "Market risk only. Smart-contract failure, a protocol being exploited, an exchange " +
        "freezing withdrawals and a venue delisting a token are all absent here, and for " +
        "this portfolio they are not small risks.",
      "Correlations are measured over the same short window and tend to converge towards " +
        "1 in a genuine crash, which makes diversification look better here than it behaves then.",
      "Broker share counts are manual, so equity exposure is only as current as the last update.",
      "The implied-volatility figures assume today's option pricing holds for the whole " +
        "horizon. Implied vol is itself volatile, and it is a price rather than a forecast.",
      "Scenario rows beyond the shocked asset itself are beta-implied: they say how each " +
        "holding USUALLY moves when that factor moves, not what it will do this time.",
    ],
  };
}
