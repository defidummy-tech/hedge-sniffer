// External inputs to the risk picture.
//
// A deliberate hierarchy, because these are not equally worth listening to:
//
//   1. IMPLIED VOLATILITY — what the options market is charging, right now, to carry
//      risk for the next 30 days. This is the only genuinely forward-looking input
//      here: real money, continuously repriced, about the future rather than the past.
//
//   2. POSITIONING — funding rates and open interest. Sentiment expressed with capital
//      at risk and a carrying cost. Extreme funding means one side is crowded and
//      paying to stay there, which is what makes a liquidation cascade possible.
//
//   3. SENTIMENT INDICES — Fear & Greed and similar. Mostly derived FROM price and
//      volatility, so they largely restate what already happened. Carried as context,
//      never as an input to any number.
//
// Social-media sentiment is deliberately absent. Retail post-scraping is dominated by
// bots and promotion, its out-of-sample record for predicting returns is poor, and the
// reliable feeds are paid. Funding rates are the same idea done properly: they measure
// what people actually did with money rather than what they posted.

async function jget(url, opts) {
  var r = await fetch(url, Object.assign({ cache: "no-store", signal: AbortSignal.timeout(15000) }, opts || {}));
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function hlInfo(body) {
  return jget("https://api.hyperliquid.xyz/info", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Options-implied 30-day volatility for crypto and equities. */
async function impliedVol(warnings) {
  var out = { btc: null, equity: null };
  try {
    var now = Date.now();
    var j = await jget("https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=BTC" +
      "&start_timestamp=" + (now - 86400000) + "&end_timestamp=" + now + "&resolution=3600");
    var d = j.result && j.result.data;
    if (d && d.length) out.btc = d[d.length - 1][4];     // [ts, open, high, low, close]
  } catch (e) { warnings.push("Deribit DVOL unavailable: " + e.message); }

  try {
    var v = await jget("https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?range=1mo&interval=1d",
      { headers: { "User-Agent": "Mozilla/5.0" } });
    var res = v.chart.result[0];
    var closes = (res.indicators.quote[0].close || []).filter(function (x) { return x != null; });
    out.equity = res.meta.regularMarketPrice;
    out.equityMonthAgo = closes.length ? closes[0] : null;
  } catch (e) { warnings.push("VIX unavailable: " + e.message); }
  return out;
}

/**
 * Funding and open interest for the markets actually held.
 *
 * Funding is the clearest crowding signal available: persistently positive means longs
 * are paying shorts to keep the position open, which is both a cost and a queue of
 * people who can be forced out together.
 */
async function positioning(perpMarkets, warnings) {
  var rows = [];
  // One call per dex: a builder dex is a separate clearinghouse with its own book, so
  // its funding does not appear in the main universe.
  var dexes = Array.from(new Set(perpMarkets.map(function (m) { return m.dex || "main"; })));
  for (var di = 0; di < dexes.length; di++) {
    var dex = dexes[di];
    var wanted = perpMarkets.filter(function (m) { return (m.dex || "main") === dex; });
    try {
      var meta = await hlInfo(dex === "main"
        ? { type: "metaAndAssetCtxs" }
        : { type: "metaAndAssetCtxs", dex: dex });
      var uni = meta[0].universe, ctx = meta[1];
      wanted.forEach(function (m) {
        var i = uni.findIndex(function (u) {
          var bare = u.name.indexOf(":") >= 0 ? u.name.split(":")[1] : u.name;
          return bare === m.symbol;
        });
        if (i < 0) return;
        var c = ctx[i];
        if (!c) return;
        var hourly = parseFloat(c.funding || "0");
        rows.push({
          symbol: m.symbol, dex: dex, side: m.side,
          fundingHourlyPct: hourly * 100,
          fundingAnnualPct: hourly * 24 * 365 * 100,
          openInterest: parseFloat(c.openInterest || "0"),
          dayVolumeUsd: parseFloat(c.dayNtlVlm || "0"),
          markPx: parseFloat(c.markPx || "0"),
        });
      });
    } catch (e) { warnings.push("funding for dex " + dex + " unavailable: " + e.message); }
  }
  // A long paying funding is carrying a cost and sits in a crowded queue; flag the
  // ones where that cost is material.
  rows.forEach(function (r) {
    var paying = (r.side === "long" && r.fundingAnnualPct > 0) || (r.side === "short" && r.fundingAnnualPct < 0);
    r.payingFunding = paying;
    r.crowded = Math.abs(r.fundingAnnualPct) > 15;
  });
  return rows.sort(function (a, b) { return Math.abs(b.fundingAnnualPct) - Math.abs(a.fundingAnnualPct); });
}

/** Context only. Derived from price and volatility, so it mostly restates the past. */
async function sentiment(warnings) {
  try {
    var j = await jget("https://api.alternative.me/fng/?limit=8");
    var d = (j.data || []).map(function (x) {
      return { value: Number(x.value), label: x.value_classification, at: Number(x.timestamp) * 1000 };
    });
    if (!d.length) return null;
    return {
      value: d[0].value, label: d[0].label,
      weekAgo: d.length > 7 ? d[7].value : null,
      note: "Derived from volatility, momentum and volume — it describes what has already happened, not what is coming.",
    };
  } catch (e) { warnings.push("Fear & Greed unavailable: " + e.message); return null; }
}

export async function buildSignals(snap) {
  var warnings = [];
  var perpMarkets = (snap.positions || [])
    .filter(function (p) { return p.kind === "perp" && p.bucket === "ok"; })
    .map(function (p) { return { symbol: p.symbol, dex: (p.meta && p.meta.dex) || "main", side: p.meta && p.meta.side }; });

  var parts = await Promise.all([
    impliedVol(warnings),
    positioning(perpMarkets, warnings),
    sentiment(warnings),
  ]);

  var iv = parts[0];

  // Realised volatility over the same window the risk model uses, so implied and
  // historical can be compared like for like.
  var realised = { crypto: null, equity: null };
  var h = snap.history && snap.history.underlyingSeries;
  if (h) {
    var volOf = function (name) {
      var s = (h[name] || []).map(function (p) { return p.value; }).filter(function (v) { return v != null; });
      if (s.length < 20) return null;
      var r = [];
      for (var i = 1; i < s.length; i++) r.push(s[i] / s[i - 1] - 1);
      var m = r.reduce(function (a, b) { return a + b; }, 0) / r.length;
      var sd = Math.sqrt(r.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / (r.length - 1));
      return sd * Math.sqrt(365) * 100;
    };
    realised.crypto = volOf("Bitcoin");   // like-for-like: DVOL is BTC implied vol
  }

  // VIX prices the S&P 500, so the like-for-like comparison is against the INDEX's own
  // realised volatility — not against single stocks, which are always more volatile
  // than the index containing them. Comparing VIX to a basket of individual names
  // would read as "forward risk is lower" purely from that mismatch, and scale equity
  // risk DOWN exactly when it should not.
  try {
    var spx = await jget("https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=3mo&interval=1d",
      { headers: { "User-Agent": "Mozilla/5.0" } });
    var cl = (spx.chart.result[0].indicators.quote[0].close || []).filter(function (x) { return x != null; });
    if (cl.length > 20) {
      var rr = [];
      for (var q = 1; q < cl.length; q++) rr.push(cl[q] / cl[q - 1] - 1);
      var mm = rr.reduce(function (a, b) { return a + b; }, 0) / rr.length;
      // Equities trade ~252 days a year; crypto trades every day. Using 365 for both
      // would overstate equity volatility by about a fifth.
      realised.equity = Math.sqrt(rr.reduce(function (a, b) { return a + (b - mm) * (b - mm); }, 0) / (rr.length - 1)) * Math.sqrt(252) * 100;
      realised.equityBasis = "S&P 500 index, matched to what VIX prices";
    }
  } catch (e) { warnings.push("S&P realised vol unavailable: " + e.message); }

  // The scale factors the forecast uses to look forward instead of backward.
  var scale = { crypto: 1, equity: 1 };
  if (iv.btc && realised.crypto) scale.crypto = iv.btc / realised.crypto;
  if (iv.equity && realised.equity) scale.equity = iv.equity / realised.equity;
  // Clamped: these are noisy ratios and an outlier should tilt the risk estimate, not
  // dominate it.
  scale.crypto = Math.max(0.5, Math.min(2.5, scale.crypto));
  scale.equity = Math.max(0.5, Math.min(2.5, scale.equity));

  return {
    at: new Date().toISOString(),
    impliedVol: iv,
    realisedVol: realised,
    volScale: scale,
    positioning: parts[1],
    sentiment: parts[2],
    warnings: warnings,
    hierarchy: [
      "Implied volatility is the only genuinely forward-looking input here, and the only one that adjusts any number.",
      "Funding and open interest measure crowding — sentiment expressed with money at risk rather than posts.",
      "Fear & Greed is derived from price and volatility, so it restates the past; it is shown as context and feeds nothing.",
      "Social-media sentiment is deliberately excluded: bot-dominated, poor out-of-sample record, and the usable feeds are paid.",
    ],
  };
}
