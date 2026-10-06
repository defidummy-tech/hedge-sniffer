// Classification layer. Turns a flat position list into something analysable:
// what KIND of risk each holding is, how liquid it is, and what it is exposure to.
//
// Deliberately explicit rather than inferred — a wrong auto-guess about whether
// something is a stablecoin or an equity quietly distorts every allocation number.

var EQUITY_META = {
  // ticker: [sector, region, "the underlying company"]
  ABBN:  ["Industrials",      "Europe", "ABB Ltd"],
  NOVN:  ["Healthcare",       "Europe", "Novartis"],
  ROG:   ["Healthcare",       "Europe", "Roche"],
  DOCM:  ["Healthcare",       "Europe", "DocMorris"],
  NSRGY: ["Consumer Staples", "Europe", "Nestlé"],
  RIO:   ["Materials",        "Global", "Rio Tinto"],
  LLY:   ["Healthcare",       "US",     "Eli Lilly"],
  TSLA:  ["Consumer Disc.",   "US",     "Tesla"],
  NVDA:  ["Semiconductors",   "US",     "NVIDIA"],
  AMD:   ["Semiconductors",   "US",     "AMD"],
  QCOM:  ["Semiconductors",   "US",     "Qualcomm"],
  MRVL:  ["Semiconductors",   "US",     "Marvell"],
  TER:   ["Semiconductors",   "US",     "Teradyne"],
  ALAB:  ["Semiconductors",   "US",     "Astera Labs"],
  CBRS:  ["Semiconductors",   "US",     "Cerebras"],
  CBRSB: ["Semiconductors",   "US",     "Cerebras"],
  MU:    ["Semiconductors",   "US",     "Micron"],
  MUB:   ["Semiconductors",   "US",     "Micron"],
  SNDK:  ["Semiconductors",   "US",     "SanDisk"],
  SNDKB: ["Semiconductors",   "US",     "SanDisk"],
  ASMLON:["Semiconductors",   "Europe", "ASML"],
  NVDAB: ["Semiconductors",   "US",     "NVIDIA"],
  TSLAB: ["Consumer Disc.",   "US",     "Tesla"],
  GOOGL: ["Technology",       "US",     "Alphabet"],
  IONQ:  ["Technology",       "US",     "IonQ"],
  HOODB: ["Financials",       "US",     "Robinhood"],
  OVTZ:  ["Technology",       "US",     "Oculus VisionTech"],
  SPCX:  ["Aerospace",        "US",     "SpaceX (private)"],
  SPCXB: ["Aerospace",        "US",     "SpaceX (private)"],
  METAX: ["Technology",       "US",     "Meta"],
  SILVER:["Commodity",        "Global", "Silver"],
  COPPER:["Commodity",        "Global", "Copper"],
  BRENTOIL:["Commodity",      "Global", "Brent crude"],
  XAUT0: ["Commodity",        "Global", "Gold"],
};

var STABLECOINS = ["USDC", "USDT", "USDT0", "BUSD", "DAI", "USDE", "FDUSD", "TUSD", "USDC.E"];

// Tokens that track a real-world asset rather than a crypto protocol.
var RWA_SYMBOLS = ["TSLAB", "NVDAB", "MUB", "SPCXB", "HOODB", "SNDKB", "CBRSB", "ASMLON", "METAX", "NVDAX", "XAUT0"];

/**
 * What economic thing is this exposure to? Independent of where it is held —
 * tokenised NVIDIA on BNB Chain is equity risk, not crypto risk, and grouping it
 * as "crypto" because it lives in a wallet would misstate the portfolio.
 */
export function assetClass(p) {
  var sym = String(p.symbol || "").toUpperCase();
  if (p.kind === "debt") return "Debt";
  if (p.kind === "perp") {
    var m = EQUITY_META[sym];
    if (m && m[0] === "Commodity") return "Commodity (synthetic)";
    if (m) return "Equity (synthetic)";
    return "Crypto (synthetic)";
  }
  if (STABLECOINS.indexOf(sym) !== -1) return "Stablecoin";
  if (p.kind === "equity") {
    var e = EQUITY_META[sym];
    return e && e[0] === "Commodity" ? "Commodity" : "Equity";
  }
  if (RWA_SYMBOLS.indexOf(sym) !== -1) {
    var r = EQUITY_META[sym];
    return r && r[0] === "Commodity" ? "Commodity (tokenised)" : "Equity (tokenised)";
  }
  return "Crypto";
}

/** How quickly could this be turned into cash, if at all? */
export function liquidity(p) {
  if (p.kind === "debt") return "Liability";
  if (p.kind === "unbonding") return "Unbonding";
  if (p.kind === "claimable") return "Claimable";
  var lockedFlag = (p.flags || []).some(function (f) { return /locked until|cooldown/i.test(f); });
  if (lockedFlag) return "Locked";
  if (p.kind === "staked") return "Staked (withdrawable)";
  if (p.kind === "perp") return "Margin";
  if (p.kind === "lp") return "LP";
  if (p.meta && p.meta.hold > 0) return "Order margin";
  return "Liquid";
}

export function sector(p) {
  var m = EQUITY_META[String(p.symbol || "").toUpperCase()];
  if (m) return m[0];
  if (p.kind === "debt") return "Debt";
  if (STABLECOINS.indexOf(String(p.symbol || "").toUpperCase()) !== -1) return "Cash equivalent";
  return "Crypto";
}

export function region(p) {
  var m = EQUITY_META[String(p.symbol || "").toUpperCase()];
  return m ? m[1] : "Crypto / global";
}

/**
 * The real-world thing behind a position, so exposure can be aggregated across the
 * venues that hold it. Tesla shares at a broker, tokenised TSLAB on BNB Chain and a
 * TSLA perp on Hyperliquid are all one bet on Tesla, and only look like three
 * unrelated lines until they are grouped.
 */
export function underlying(p) {
  var sym = String(p.symbol || "").toUpperCase();
  var m = EQUITY_META[sym];
  if (m) return m[2];
  if (STABLECOINS.indexOf(sym) !== -1) return "US Dollar";
  var base = sym.replace(/^(W|ST|STK|M|JITO|B|V)(?=[A-Z]{2,})/, "");
  var alias = { WBNB: "BNB", VBNB: "BNB", BNB: "BNB", WETH: "Ethereum", ETH: "Ethereum",
                STETH: "Ethereum", WSTETH: "Ethereum", RETH: "Ethereum", CBETH: "Ethereum",
                MSOL: "Solana", JITOSOL: "Solana", SOL: "Solana", BSOL: "Solana",
                BTC: "Bitcoin", WBTC: "Bitcoin", BTCB: "Bitcoin",
                STKAAVE: "Aave", AAVE: "Aave", STKATOM: "Cosmos", PATOM: "Cosmos",
                SVVV: "Venice", VVV: "Venice", HYPE: "Hyperliquid", WNXM: "Nexus Mutual",
                SKY: "Sky (ex-Maker)", MKR: "Sky (ex-Maker)" };
  return alias[sym] || alias[base] || sym;
}

export function enrich(positions) {
  return positions.map(function (p) {
    return Object.assign({}, p, {
      assetClass: assetClass(p),
      liquidity: liquidity(p),
      sector: sector(p),
      region: region(p),
      underlying: underlying(p),
    });
  });
}

/** Sum a numeric field into buckets, dropping empty ones. */
export function groupBy(positions, keyFn, valFn) {
  var out = {};
  positions.forEach(function (p) {
    var v = valFn ? valFn(p) : p.usdValue;
    if (v == null) return;
    var k = keyFn(p);
    out[k] = (out[k] || 0) + v;
  });
  return out;
}

/**
 * Herfindahl-Hirschman index over position weights, 0..1. Near 0 is well spread;
 * 1 is everything in a single holding. Computed on absolute values so a large
 * borrow registers as concentration rather than cancelling it out.
 */
export function concentration(positions) {
  var vals = positions.map(function (p) { return Math.abs(p.usdValue || 0); }).filter(function (v) { return v > 0; });
  var total = vals.reduce(function (a, b) { return a + b; }, 0);
  if (!total) return { hhi: 0, effectiveHoldings: 0, top1Pct: 0, top5Pct: 0 };
  var w = vals.map(function (v) { return v / total; }).sort(function (a, b) { return b - a; });
  var hhi = w.reduce(function (a, x) { return a + x * x; }, 0);
  return {
    hhi: hhi,
    effectiveHoldings: 1 / hhi,
    top1Pct: w[0] * 100,
    top5Pct: w.slice(0, 5).reduce(function (a, b) { return a + b; }, 0) * 100,
  };
}
