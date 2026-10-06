// Portfolio value over time.
//
// IMPORTANT, and stated on the chart itself: this is a CONSTANT-HOLDINGS valuation,
// not your actual historical performance. It answers "what would the positions I hold
// today have been worth on each past day", using today's quantities against each
// asset's real price history. It cannot know what you actually held back then, so it
// does not reflect trades, deposits or withdrawals — a position opened yesterday is
// projected backwards as if it had always been there.
//
// True history requires recording snapshots over time, which `snapshots.mjs` starts
// doing from first run. The two are reported separately and never mixed: one is
// reconstructed, the other is measured.

var DAY = 86400;

// ROUND, do not floor. DefiLlama returns a daily point at either 00:00:01 or
// 23:59:56, so flooring drops those two into different UTC buckets and two assets
// sampled a few seconds apart end up on different days. Correlations computed from
// such series are not merely noisy — they are between mismatched dates. Rounding
// snaps both forms to the same day.
function dayStamp(ts) { return Math.round(ts / DAY) * DAY; }

async function jget(url, opts) {
  var r = await fetch(url, Object.assign(
    { headers: { "User-Agent": "Mozilla/5.0" } }, opts || {}, { cache: "no-store" }));
  if (!r.ok) throw new Error(url.split("?")[0].slice(0, 60) + " HTTP " + r.status);
  return r.json();
}

/**
 * Work out how to get a price series for a position from the source that priced it.
 * Returns null when no series is obtainable — those positions are excluded from the
 * curve and counted in `coverage` so the gap is visible rather than silent.
 */
/**
 * Fallback series by symbol, for positions whose price source has no history of its
 * own: builder-dex perps (priced off that dex's order book) and Kamino deposits
 * (valued by Kamino's API). The underlying asset still has a public price series, so
 * the shape of its history is knowable even when the venue's own number is not.
 */
var SYMBOL_SERIES = {
  MSOL:   { kind: "llama", key: "solana:mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So" },
  SOL:    { kind: "llama", key: "coingecko:solana" },
  USDC:   { kind: "const" },
  USDT:   { kind: "const" },
  NVDA:   { kind: "yahoo", sym: "NVDA",  ccy: "USD" },
  MU:     { kind: "yahoo", sym: "MU",    ccy: "USD" },
  SNDK:   { kind: "yahoo", sym: "SNDK",  ccy: "USD" },
  CBRS:   { kind: "yahoo", sym: "CBRS",  ccy: "USD" },
  SPCX:   { kind: "yahoo", sym: "SPCX",  ccy: "USD" },
  TSLA:   { kind: "yahoo", sym: "TSLA",  ccy: "USD" },
  SILVER: { kind: "yahoo", sym: "SI=F",  ccy: "USD" },
  COPPER: { kind: "yahoo", sym: "HG=F",  ccy: "USD" },
  BRENTOIL: { kind: "yahoo", sym: "BZ=F", ccy: "USD" },
  BTC:    { kind: "llama", key: "coingecko:bitcoin" },
  ETH:    { kind: "llama", key: "coingecko:ethereum" },
  HYPE:   { kind: "llama", key: "coingecko:hyperliquid" },
};

function symbolFallback(p) {
  return SYMBOL_SERIES[String(p.symbol || "").toUpperCase()] || null;
}

function seriesRef(p) {
  var src = p.priceSource || "";
  if (/^defillama:/.test(src)) return { kind: "llama", key: src.replace(/^defillama:/, "") };
  if (/^yahoo:/.test(src)) return { kind: "yahoo", sym: src.replace(/^yahoo:/, ""), ccy: (p.meta && p.meta.quoteCurrency) || "USD" };
  if (src === "assumed-stablecoin-1usd") return { kind: "const" };
  if (/^hyperliquid:/.test(src)) {
    var map = { HYPE: "coingecko:hyperliquid", BTC: "coingecko:bitcoin", ETH: "coingecko:ethereum",
                SOL: "coingecko:solana", USDC: null, USDT: null };
    var k = map[String(p.symbol || "").toUpperCase()];
    if (k) return { kind: "llama", key: k };
    if (k === null) return { kind: "const" };
    return symbolFallback(p);
  }
  return symbolFallback(p);
}

/**
 * DefiLlama caps a /chart request at 500 TOTAL data points — coins x span, not coins.
 * At daily granularity over 90 days that is only 5 coins per request, so the batch
 * size has to be derived from the span rather than fixed. Getting this wrong fails
 * the whole request with a 400 and, if the error is swallowed, silently removes those
 * assets from the curve.
 */
var LLAMA_MAX_POINTS = 500;

async function llamaSeries(keys, days, problems) {
  var out = {};
  if (!keys.length) return out;
  // Weekly granularity beyond ~3 months keeps the request count sane; priceAt() steps
  // the sparser series across the daily grid.
  var period = days <= 90 ? "1d" : "1w";
  var span = period === "1d" ? days : Math.ceil(days / 7);
  var perReq = Math.max(1, Math.floor(LLAMA_MAX_POINTS / span));
  var start = dayStamp(Date.now() / 1000 - days * DAY);

  for (var i = 0; i < keys.length; i += perReq) {
    var chunk = keys.slice(i, i + perReq);
    try {
      var j = await jget("https://coins.llama.fi/chart/" + chunk.join(",") +
        "?start=" + start + "&span=" + span + "&period=" + period);
      var got = {};
      Object.keys(j.coins || {}).forEach(function (k) {
        var m = {};
        (j.coins[k].prices || []).forEach(function (pt) { m[dayStamp(pt.timestamp)] = pt.price; });
        if (Object.keys(m).length) { out[k.toLowerCase()] = m; got[k.toLowerCase()] = true; }
      });
      chunk.forEach(function (k) {
        if (!got[k.toLowerCase()] && problems) problems.push(k + ": no series returned");
      });
    } catch (e) {
      if (problems) chunk.forEach(function (k) { problems.push(k + ": " + e.message); });
    }
  }
  return out;
}

async function yahooSeries(sym, days) {
  var range = days <= 35 ? "1mo" : days <= 95 ? "3mo" : days <= 200 ? "6mo" : "1y";
  var j = await jget("https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(sym) + "?range=" + range + "&interval=1d");
  var res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error("no series for " + sym);
  var ts = res.timestamp || [];
  var close = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
  var m = {};
  var last = null;
  for (var i = 0; i < ts.length; i++) {
    var c = close[i];
    if (c == null) c = last;      // markets close; carry the last print forward
    if (c == null) continue;
    last = c;
    m[dayStamp(ts[i])] = c;
  }
  return m;
}

/** Nearest available price at or before a day, so weekends and gaps don't punch holes. */
function priceAt(map, day, keys) {
  if (map[day] != null) return map[day];
  for (var i = keys.length - 1; i >= 0; i--) {
    if (keys[i] <= day) return map[keys[i]];
  }
  return null;
}

export async function buildHistory(positions, opts) {
  var o = opts || {};
  var days = o.days || 90;
  var live = positions.filter(function (p) {
    return p.bucket === "ok" && p.usdValue != null && p.quantity != null;
  });

  var refs = live.map(seriesRef);

  // --- gather every series we need, batched ---
  var llamaKeys = [];
  var yahooSyms = [];
  var fxNeeded = {};
  refs.forEach(function (r) {
    if (!r) return;
    if (r.kind === "llama") llamaKeys.push(r.key);
    if (r.kind === "yahoo") {
      yahooSyms.push(r.sym);
      if (r.ccy && r.ccy !== "USD") fxNeeded[r.ccy] = true;
    }
  });

  var problems = [];
  var llama = await llamaSeries(Array.from(new Set(llamaKeys)), days, problems);

  var yahoo = {};
  var uniqSyms = Array.from(new Set(yahooSyms));
  var fxSyms = Object.keys(fxNeeded).map(function (c) { return c + "USD=X"; });
  var allY = uniqSyms.concat(fxSyms);
  var settled = await Promise.allSettled(allY.map(function (s) { return yahooSeries(s, days); }));
  settled.forEach(function (r, i) { if (r.status === "fulfilled") yahoo[allY[i]] = r.value; });

  // --- build the day grid ---
  var today = dayStamp(Date.now() / 1000);
  var grid = [];
  for (var d = today - (days - 1) * DAY; d <= today; d += DAY) grid.push(d);

  var sortedKeys = {};
  function keysFor(store, id) {
    var kk = store[id];
    if (!kk) return [];
    if (!sortedKeys[id]) sortedKeys[id] = Object.keys(kk).map(Number).sort(function (a, b) { return a - b; });
    return sortedKeys[id];
  }

  var tracked = 0, untracked = 0;
  var untrackedPositions = [];
  var contributors = [];

  live.forEach(function (p, i) {
    var r = refs[i];
    if (!r) { untracked += p.usdValue; untrackedPositions.push({ symbol: p.symbol, venue: p.venue, usdValue: p.usdValue, why: "no price history for " + (p.priceSource || "unknown source") }); return; }
    if (r.kind === "const") { tracked += p.usdValue; contributors.push({ p: p, const: true, underlying: p.underlying || p.symbol }); return; }
    if (r.kind === "llama") {
      var m = llama[r.key.toLowerCase()];
      if (!m || !Object.keys(m).length) { untracked += p.usdValue; untrackedPositions.push({ symbol: p.symbol, venue: p.venue, usdValue: p.usdValue, why: "no DefiLlama history" }); return; }
      tracked += p.usdValue; contributors.push({ p: p, store: llama, id: r.key.toLowerCase(), underlying: p.underlying || p.symbol });
      return;
    }
    if (r.kind === "yahoo") {
      var ym = yahoo[r.sym];
      if (!ym) { untracked += p.usdValue; untrackedPositions.push({ symbol: p.symbol, venue: p.venue, usdValue: p.usdValue, why: "no Yahoo history" }); return; }
      tracked += p.usdValue; contributors.push({ p: p, store: yahoo, id: r.sym, fx: r.ccy !== "USD" ? r.ccy + "USD=X" : null, underlying: p.underlying || p.symbol });
    }
  });

  // Per-underlying daily value, not just the portfolio total. Correlation and risk
  // need each exposure's own series, and grouping by underlying rather than by
  // position is what makes it meaningful: Tesla at a broker and tokenised Tesla on
  // BNB Chain are one exposure, and correlating them with each other would only ever
  // return 1.
  var byUnderlying = {};
  function addTo(key, day, amount) {
    if (!key) return;
    (byUnderlying[key] = byUnderlying[key] || {});
    byUnderlying[key][day] = (byUnderlying[key][day] || 0) + amount;
  }

  var series = grid.map(function (day) {
    var v = 0;
    contributors.forEach(function (c) {
      var p = c.p;
      var u = c.underlying;
      if (c.const) { v += p.usdValue; addTo(u, day, p.usdValue); return; }
      var px = priceAt(c.store[c.id], day, keysFor(c.store, c.id));
      if (px == null) return;
      // Some positions are carried in USD rather than token units: a perp is margin +
      // PnL, and a Kamino row's "quantity" IS its dollar value. Multiplying those by a
      // token price produces nonsense, so scale today's value by the price ratio.
      if (p.kind === "perp" || (p.meta && p.meta.valuation === "ratio")) {
        var now = c.store[c.id][keysFor(c.store, c.id).slice(-1)[0]];
        var scaled = now ? p.usdValue * (px / now) : p.usdValue;
        v += scaled; addTo(u, day, scaled);
        return;
      }
      var amt = p.quantity * px;
      if (c.fx) {
        var fxm = yahoo[c.fx];
        var rate = fxm ? priceAt(fxm, day, keysFor(yahoo, c.fx)) : null;
        if (rate == null) return;
        amt *= rate;
      }
      v += amt; addTo(u, day, amt);
    });
    return { t: day * 1000, value: v };
  }).filter(function (pt) { return pt.value > 0; });

  // Shape the per-underlying maps into aligned arrays on the same day grid.
  var underlyingSeries = {};
  Object.keys(byUnderlying).forEach(function (u) {
    var m = byUnderlying[u];
    var arr = grid.map(function (d) { return { t: d * 1000, value: m[d] == null ? null : m[d] }; });
    // Drop exposures with too few observations to say anything about correlation.
    var filled = arr.filter(function (x) { return x.value != null && x.value !== 0; }).length;
    if (filled >= Math.max(10, grid.length * 0.6)) underlyingSeries[u] = arr;
  });

  var totalLive = tracked + untracked;
  return {
    basis: "constant-holdings",
    note: "Today's quantities valued at each day's real prices. Not actual performance — it cannot know what you held then, so trades and transfers are invisible.",
    days: days,
    series: series,
    problems: problems.slice(0, 20),
    underlyingSeries: underlyingSeries,
    coverage: {
      trackedUsd: tracked,
      untrackedUsd: untracked,
      pct: totalLive ? (tracked / totalLive) * 100 : 0,
      untrackedPositions: untrackedPositions.sort(function (a, b) { return b.usdValue - a.usdValue; }).slice(0, 12),
    },
  };
}

/** 24h move per asset, batched, from the same sources that priced them. */
export async function build24hChange(positions) {
  var out = {};
  var llamaKeys = [];
  var yahooSyms = [];
  positions.forEach(function (p) {
    var r = seriesRef(p);
    if (!r) return;
    if (r.kind === "llama") llamaKeys.push(r.key);
    if (r.kind === "yahoo") yahooSyms.push(r.sym);
  });

  var uniqL = Array.from(new Set(llamaKeys));
  for (var i = 0; i < uniqL.length; i += 40) {
    try {
      var j = await jget("https://coins.llama.fi/percentage/" + uniqL.slice(i, i + 40).join(",") + "?period=1d");
      Object.keys(j.coins || {}).forEach(function (k) { out["llama:" + k.toLowerCase()] = j.coins[k]; });
    } catch (e) { /* a missing change is rendered as "—" */ }
  }

  var uniqY = Array.from(new Set(yahooSyms));
  var res = await Promise.allSettled(uniqY.map(function (s) {
    return jget("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(s) + "?range=5d&interval=1d");
  }));
  res.forEach(function (r, i) {
    if (r.status !== "fulfilled") return;
    var meta = r.value && r.value.chart && r.value.chart.result && r.value.chart.result[0] && r.value.chart.result[0].meta;
    if (!meta || !meta.regularMarketPrice || !meta.chartPreviousClose) return;
    out["yahoo:" + uniqY[i]] = (meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose * 100;
  });
  return out;
}

export function attachChange(positions, changes) {
  return positions.map(function (p) {
    var r = seriesRef(p);
    var pct = null;
    if (r && r.kind === "llama") pct = changes["llama:" + r.key.toLowerCase()];
    else if (r && r.kind === "yahoo") pct = changes["yahoo:" + r.sym];
    else if (r && r.kind === "const") pct = 0;
    return Object.assign({}, p, {
      change24hPct: pct == null ? null : pct,
      change24hUsd: pct == null || p.usdValue == null ? null : p.usdValue * (pct / 100) / (1 + pct / 100),
    });
  });
}
