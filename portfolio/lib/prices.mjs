// Price layer. Every price carries its source so a number on the dashboard can always
// be traced back to who said it. Cached in-process; TTL keeps a dashboard refresh from
// hammering four upstreams.
// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.

var cache = new Map();
function memo(key, ttlMs, fn) {
  var hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.p;
  var p = fn().catch(function (e) { cache.delete(key); throw e; });
  cache.set(key, { t: Date.now(), p: p });
  return p;
}

async function jget(url, opts) {
  var r = await fetch(url, Object.assign(
    { headers: { "User-Agent": "Mozilla/5.0" } }, opts || {}, { cache: "no-store" }));
  if (!r.ok) throw new Error(url.split("?")[0] + " -> HTTP " + r.status);
  return r.json();
}

/** Equities + FX + BTC-USD via Yahoo's keyless chart endpoint. */
export function yahooQuote(symbol) {
  return memo("y:" + symbol, 60000, async function () {
    var j = await jget("https://query1.finance.yahoo.com/v8/finance/chart/" +
      encodeURIComponent(symbol) + "?range=1d&interval=1d",
      { headers: { "User-Agent": "Mozilla/5.0" } });
    var m = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
    if (!m || m.regularMarketPrice == null) throw new Error("no price for " + symbol);
    return {
      price: m.regularMarketPrice,
      currency: m.currency,
      name: m.longName || m.shortName || null,
      prevClose: m.chartPreviousClose != null ? m.chartPreviousClose : m.previousClose,
      source: "yahoo:" + symbol,
    };
  });
}

/** FX -> USD. Returns 1 for USD. */
export async function fxToUsd(ccy) {
  if (!ccy || ccy === "USD") return 1;
  // Yahoo quirk: GBp (pence) is quoted as 1/100 GBP.
  if (ccy === "GBp") return (await fxToUsd("GBP")) / 100;
  var q = await yahooQuote(ccy + "USD=X");
  return q.price;
}

/** Solana SPL token price + metadata, one call per mint, via Jupiter. */
export function jupToken(mint) {
  return memo("j:" + mint, 60000, async function () {
    var j = await jget("https://lite-api.jup.ag/tokens/v2/search?query=" + mint);
    var t = Array.isArray(j) ? j.find(function (x) { return x.id === mint; }) || j[0] : null;
    if (!t) return null;
    return {
      symbol: t.symbol || null,
      name: t.name || null,
      decimals: t.decimals,
      price: t.usdPrice != null ? t.usdPrice : null,
      // Liquidity and organic score separate real tokens from airdropped noise.
      liquidity: t.liquidity != null ? t.liquidity : null,
      organicScore: t.organicScore != null ? t.organicScore : null,
      source: "jupiter:" + mint,
    };
  });
}

/**
 * EVM ERC-20 prices via DefiLlama. Batched: one request for many tokens.
 * keys look like "ethereum:0xabc...", "base:0xdef...", or "coingecko:bitcoin".
 */
export function llamaPrices(keys) {
  var uniq = Array.from(new Set(keys));
  if (!uniq.length) return Promise.resolve({});
  return memo("l:" + uniq.slice().sort().join(","), 60000, async function () {
    var out = {};
    // DefiLlama caps URL length; chunk to stay well under it.
    for (var i = 0; i < uniq.length; i += 60) {
      var chunk = uniq.slice(i, i + 60);
      var j = await jget("https://coins.llama.fi/prices/current/" + chunk.join(","));
      var coins = (j && j.coins) || {};
      Object.keys(coins).forEach(function (k) {
        out[k.toLowerCase()] = {
          price: coins[k].price,
          symbol: coins[k].symbol || null,
          decimals: coins[k].decimals,
          confidence: coins[k].confidence,
          source: "defillama:" + k,
        };
      });
    }
    return out;
  });
}

/** Hyperliquid mark prices for every perp + spot pair, one call. */
export function hlMids() {
  return memo("hl:mids", 30000, async function () {
    var r = await fetch("https://api.hyperliquid.xyz/info", { cache: "no-store", 
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "allMids" }),
    });
    if (!r.ok) throw new Error("hl allMids HTTP " + r.status);
    return r.json();
  });
}
