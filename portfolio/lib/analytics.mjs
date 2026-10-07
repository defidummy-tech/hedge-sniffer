// Portfolio statistics computed from the reconstructed per-exposure value series.
//
// Everything here inherits that series' caveat: it is today's holdings valued at past
// prices, so these are the risk characteristics of the portfolio AS IT STANDS, not a
// record of how it actually behaved. That is the more useful question most of the time
// — "what am I exposed to now" — but it is not performance, and nothing here should be
// read as a track record.

var TRADING_DAYS = 365; // crypto trades every day; equities carry forward over weekends

/** Daily log-ish simple returns from a value series, skipping gaps. */
function returnsOf(series) {
  var out = [];
  for (var i = 1; i < series.length; i++) {
    var a = series[i - 1].value, b = series[i].value;
    if (a == null || b == null || a <= 0 || b <= 0) { out.push(null); continue; }
    out.push(b / a - 1);
  }
  return out;
}

function mean(xs) {
  var n = 0, s = 0;
  xs.forEach(function (x) { if (x != null) { s += x; n++; } });
  return n ? s / n : 0;
}

function stdev(xs) {
  var m = mean(xs), n = 0, s = 0;
  xs.forEach(function (x) { if (x != null) { s += (x - m) * (x - m); n++; } });
  return n > 1 ? Math.sqrt(s / (n - 1)) : 0;
}

/** Pearson correlation over the days where both series have a value. */
function correlation(a, b) {
  var xs = [], ys = [];
  for (var i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] == null || b[i] == null) continue;
    xs.push(a[i]); ys.push(b[i]);
  }
  if (xs.length < 10) return null;          // too few overlapping days to mean anything
  var mx = mean(xs), my = mean(ys);
  var num = 0, dx = 0, dy = 0;
  for (var k = 0; k < xs.length; k++) {
    var u = xs[k] - mx, v = ys[k] - my;
    num += u * v; dx += u * u; dy += v * v;
  }
  if (dx === 0 || dy === 0) return null;    // a flat series has no correlation to give
  var r = num / Math.sqrt(dx * dy);
  return Math.max(-1, Math.min(1, r));
}

/** Peak-to-trough path of a value series. */
function drawdown(series) {
  var peak = -Infinity, out = [], maxDd = 0, maxAt = null, peakAt = null, troughAt = null;
  var curPeakAt = null;
  series.forEach(function (p) {
    if (p.value == null) return;
    if (p.value > peak) { peak = p.value; curPeakAt = p.t; }
    var dd = peak > 0 ? p.value / peak - 1 : 0;
    out.push({ t: p.t, dd: dd * 100 });
    if (dd < maxDd) { maxDd = dd; maxAt = p.t; peakAt = curPeakAt; troughAt = p.t; }
  });
  return { series: out, maxDrawdownPct: maxDd * 100, peakAt: peakAt, troughAt: troughAt };
}

/**
 * Classical multidimensional scaling on a correlation distance.
 *
 * Correlation is turned into a distance (uncorrelated assets sit far apart, tightly
 * correlated ones cluster) and embedded in 3 dimensions. The result is genuinely
 * three-dimensional — there is no "correct" 2D view of it — which is the one case
 * where rotating a chart earns its keep rather than just distorting the magnitudes.
 *
 * Power iteration on the doubly-centred matrix; small n, so this is cheap and avoids
 * pulling in a linear-algebra dependency.
 */
function mdsEmbed(labels, corr, dims) {
  var n = labels.length;
  if (n < 3) return labels.map(function (l) { return { label: l, x: 0, y: 0, z: 0 }; });
  dims = dims || 3;

  // distance = sqrt(2(1-r)); unknown correlations are treated as uncorrelated
  var D2 = [];
  for (var i = 0; i < n; i++) {
    D2.push([]);
    for (var j = 0; j < n; j++) {
      var r = i === j ? 1 : (corr[i][j] == null ? 0 : corr[i][j]);
      var d = Math.sqrt(Math.max(0, 2 * (1 - r)));
      D2[i].push(d * d);
    }
  }
  // double centring: B = -1/2 J D2 J
  var rowM = D2.map(function (row) { return mean(row); });
  var grand = mean(rowM);
  var B = [];
  for (var a = 0; a < n; a++) {
    B.push([]);
    for (var b = 0; b < n; b++) B[a].push(-0.5 * (D2[a][b] - rowM[a] - rowM[b] + grand));
  }

  var coords = [];
  for (var d = 0; d < dims; d++) {
    // power iteration for the leading eigenpair
    var v = [];
    for (var s = 0; s < n; s++) v.push(Math.sin((s + 1) * (d + 1) * 1.7) + 0.1); // deterministic seed
    var lambda = 0;
    for (var it = 0; it < 220; it++) {
      var w = new Array(n).fill(0);
      for (var p = 0; p < n; p++) for (var q = 0; q < n; q++) w[p] += B[p][q] * v[q];
      var norm = Math.sqrt(w.reduce(function (acc, x) { return acc + x * x; }, 0));
      if (!norm || !isFinite(norm)) break;
      for (var z = 0; z < n; z++) v[z] = w[z] / norm;
      lambda = norm;
    }
    var scale = Math.sqrt(Math.max(0, lambda));
    coords.push(v.map(function (x) { return x * scale; }));
    // deflate so the next pass finds the next axis
    for (var y1 = 0; y1 < n; y1++) for (var y2 = 0; y2 < n; y2++) B[y1][y2] -= lambda * v[y1] * v[y2];
  }

  return labels.map(function (l, i) {
    return { label: l, x: coords[0][i] || 0, y: coords[1][i] || 0, z: (coords[2] && coords[2][i]) || 0 };
  });
}

export function buildAnalytics(snap, opts) {
  var o = opts || {};
  var hist = snap.history;
  if (!hist || !hist.underlyingSeries) return null;

  var ok = snap.positions.filter(function (p) { return p.bucket === "ok" && p.usdValue != null; });
  var weightOf = {};
  ok.forEach(function (p) {
    var u = p.underlying || p.symbol;
    weightOf[u] = (weightOf[u] || 0) + p.usdValue;
  });

  // Ranked by absolute exposure. A cap is unavoidable — a correlation matrix of sixty
  // names is unreadable — but it was set tight enough to hide a fifth of the portfolio
  // without saying so. Raised, and the coverage it achieves is now reported alongside
  // the numbers rather than left for the reader to notice.
  var MAX_NAMES = o.maxNames || 24;
  var ranked = Object.keys(hist.underlyingSeries)
    .filter(function (u) { return Math.abs(weightOf[u] || 0) > 50; })
    .sort(function (a, b) { return Math.abs(weightOf[b] || 0) - Math.abs(weightOf[a] || 0); });
  var names = ranked.slice(0, MAX_NAMES);

  var totalExposure = Object.keys(weightOf).reduce(function (a, u) { return a + Math.abs(weightOf[u]); }, 0) || 1;
  var shownExposure = names.reduce(function (a, u) { return a + Math.abs(weightOf[u] || 0); }, 0);
  var omitted = ranked.slice(MAX_NAMES).concat(
    Object.keys(weightOf).filter(function (u) { return !hist.underlyingSeries[u]; }))
    .map(function (u) { return { label: u, weightUsd: weightOf[u] || 0 }; })
    .filter(function (x) { return Math.abs(x.weightUsd) > 0; })
    .sort(function (a, b) { return Math.abs(b.weightUsd) - Math.abs(a.weightUsd); });

  var rets = {};
  names.forEach(function (u) { rets[u] = returnsOf(hist.underlyingSeries[u]); });

  // --- correlation matrix ---
  var matrix = names.map(function (a) {
    return names.map(function (b) { return a === b ? 1 : correlation(rets[a], rets[b]); });
  });

  // --- per-exposure risk/return ---
  var assets = names.map(function (u, i) {
    var r = rets[u];
    var vol = stdev(r) * Math.sqrt(TRADING_DAYS) * 100;
    var ser = hist.underlyingSeries[u].filter(function (x) { return x.value != null; });
    var total = ser.length > 1 ? (ser[ser.length - 1].value / ser[0].value - 1) * 100 : null;
    var dd = drawdown(hist.underlyingSeries[u]);
    return {
      label: u,
      weightUsd: weightOf[u] || 0,
      weightPct: snap.totalUsd ? (weightOf[u] || 0) / snap.totalUsd * 100 : 0,
      volPct: vol,
      periodReturnPct: total,
      maxDrawdownPct: dd.maxDrawdownPct,
      // Mean correlation to everything else: a rough read on how much diversification
      // this exposure is actually buying.
      avgCorr: (function () {
        var vals = matrix[i].filter(function (x, j) { return j !== i && x != null; });
        return vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null;
      })(),
    };
  });

  // --- portfolio level ---
  var pSeries = hist.series;
  var pRets = returnsOf(pSeries);
  var pVol = stdev(pRets) * Math.sqrt(TRADING_DAYS) * 100;
  var pDd = drawdown(pSeries);
  var periodReturn = pSeries.length > 1
    ? (pSeries[pSeries.length - 1].value / pSeries[0].value - 1) * 100 : null;

  // Weighted-average volatility vs the portfolio's own: the gap IS the diversification.
  var grossW = assets.reduce(function (a, x) { return a + Math.abs(x.weightUsd); }, 0) || 1;
  var waVol = assets.reduce(function (a, x) { return a + Math.abs(x.weightUsd) / grossW * x.volPct; }, 0);
  var diversificationRatio = pVol > 0 ? waVol / pVol : null;

  var best = assets.slice().sort(function (a, b) { return (b.periodReturnPct || -1e9) - (a.periodReturnPct || -1e9); });

  return {
    basis: "constant-holdings",
    note: "Risk characteristics of the portfolio as it stands today, measured over the window. Not a record of realised performance.",
    days: o.days || 90,
    names: names,
    coverage: {
      shownCount: names.length,
      totalCount: Object.keys(weightOf).length,
      shownPct: shownExposure / totalExposure * 100,
      omitted: omitted.slice(0, 40),
      omittedUsd: omitted.reduce(function (a, x) { return a + x.weightUsd; }, 0),
    },
    matrix: matrix,
    assets: assets,
    embedding: mdsEmbed(names, matrix, 3),
    portfolio: {
      volPct: pVol,
      periodReturnPct: periodReturn,
      maxDrawdownPct: pDd.maxDrawdownPct,
      drawdownSeries: pDd.series,
      weightedAvgVolPct: waVol,
      diversificationRatio: diversificationRatio,
      // Return per unit of risk. No risk-free rate subtracted, so it is not a Sharpe
      // ratio and is not labelled as one.
      returnOverVol: pVol > 0 && periodReturn != null
        ? (periodReturn * (365 / (o.days || 90))) / pVol : null,
    },
    bestPerformer: best[0] || null,
    worstPerformer: best[best.length - 1] || null,
  };
}
