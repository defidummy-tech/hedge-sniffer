import { mkPosition } from "../types.mjs";
import { hlMids } from "../prices.mjs";

var API = "https://api.hyperliquid.xyz/info";

async function info(body) {
  var r = await fetch(API, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error("hyperliquid " + body.type + " HTTP " + r.status);
  return r.json();
}

export async function collectHyperliquid(wallet) {
  var addr = wallet.address;
  var out = [];
  var warnings = [];

  var results = await Promise.allSettled([
    info({ type: "clearinghouseState", user: addr }),
    info({ type: "spotClearinghouseState", user: addr }),
    info({ type: "delegations", user: addr }),
    info({ type: "delegatorSummary", user: addr }),
    hlMids(),
  ]);
  var perps = results[0].status === "fulfilled" ? results[0].value : null;
  var spot = results[1].status === "fulfilled" ? results[1].value : null;
  var dels = results[2].status === "fulfilled" ? results[2].value : null;
  var dsum = results[3].status === "fulfilled" ? results[3].value : null;
  var mids = results[4].status === "fulfilled" ? results[4].value : {};
  results.forEach(function (r, i) {
    if (r.status === "rejected") warnings.push("hyperliquid call " + i + " failed: " + r.reason.message);
  });

  // --- Perps. Value = unrealized PnL + margin, NOT notional. Notional would wildly
  // overstate the portfolio, which is the classic perp-tracking bug. ---
  if (perps) {
    (perps.assetPositions || []).forEach(function (ap) {
      var p = ap.position;
      var szi = parseFloat(p.szi || "0");
      if (!szi) return;
      var mark = parseFloat(mids[p.coin] || "0") || null;
      out.push(mkPosition({
        id: "hl:perp:" + p.coin,
        source: "hyperliquid", venue: "Hyperliquid (perp)", kind: "perp",
        symbol: p.coin, name: p.coin + " perpetual",
        quantity: szi, price: mark,
        usdValue: parseFloat(p.marginUsed || "0") + parseFloat(p.unrealizedPnl || "0"),
        priceSource: "hyperliquid:allMids",
        flags: ["value = margin + unrealized PnL, not notional"],
        meta: {
          side: szi > 0 ? "long" : "short",
          entryPx: parseFloat(p.entryPx || "0"),
          notionalUsd: parseFloat(p.positionValue || "0"),
          unrealizedPnl: parseFloat(p.unrealizedPnl || "0"),
          marginUsed: parseFloat(p.marginUsed || "0"),
          liquidationPx: p.liquidationPx ? parseFloat(p.liquidationPx) : null,
          leverage: p.leverage ? p.leverage.value : null,
        },
      }));
    });
    var withdrawable = parseFloat(perps.withdrawable || "0");
    if (withdrawable > 0) {
      out.push(mkPosition({
        id: "hl:perp:freecollateral", source: "hyperliquid",
        venue: "Hyperliquid (perp)", kind: "spot", symbol: "USDC",
        name: "Free collateral", quantity: withdrawable, price: 1,
        usdValue: withdrawable, priceSource: "hyperliquid:clearinghouseState",
      }));
    }
  }

  // --- Spot balances ---
  if (spot) {
    (spot.balances || []).forEach(function (b) {
      var total = parseFloat(b.total || "0");
      if (total <= 0) return;
      var px = /^USD/.test(b.coin) ? 1 : parseFloat(mids[b.coin] || mids["@" + b.coin] || "0") || null;
      out.push(mkPosition({
        id: "hl:spot:" + b.coin,
        source: "hyperliquid", venue: "Hyperliquid (spot)", kind: "spot",
        symbol: b.coin, name: null, quantity: total,
        price: px, usdValue: px == null ? null : total * px,
        bucket: px == null ? "unpriced" : "ok",
        priceSource: px == null ? null : (/^USD/.test(b.coin) ? "assumed-stablecoin-1usd" : "hyperliquid:allMids"),
        flags: parseFloat(b.hold || "0") > 0
          ? ["" + b.hold + " held as open-order margin"] : [],
        meta: { hold: parseFloat(b.hold || "0") },
      }));
    });
  }

  // --- Staking (delegations). The part generic trackers drop entirely. ---
  if (dels && dels.length) {
    var hypePx = parseFloat(mids.HYPE || "0") || null;
    dels.forEach(function (d, i) {
      var amt = parseFloat(d.amount || "0");
      if (amt <= 0) return;
      var locked = d.lockedUntilTimestamp && d.lockedUntilTimestamp > Date.now();
      out.push(mkPosition({
        id: "hl:stake:" + d.validator,
        source: "hyperliquid", venue: "Hyperliquid (staked)", kind: "staked",
        symbol: "HYPE", name: "HYPE delegated to validator " + d.validator.slice(0, 10) + "…",
        quantity: amt, price: hypePx,
        usdValue: hypePx == null ? null : amt * hypePx,
        priceSource: hypePx == null ? null : "hyperliquid:allMids",
        flags: locked ? ["locked until " + new Date(d.lockedUntilTimestamp).toISOString().slice(0, 10)] : [],
        meta: { validator: d.validator, lockedUntil: d.lockedUntilTimestamp, locked: !!locked },
      }));
    });
  }
  if (dsum && parseFloat(dsum.totalPendingWithdrawal || "0") > 0) {
    var hp = parseFloat(mids.HYPE || "0") || null;
    var amt2 = parseFloat(dsum.totalPendingWithdrawal);
    out.push(mkPosition({
      id: "hl:unstaking", source: "hyperliquid", venue: "Hyperliquid (unstaking)",
      kind: "unbonding", symbol: "HYPE", name: "HYPE pending withdrawal",
      quantity: amt2, price: hp, usdValue: hp == null ? null : amt2 * hp,
      priceSource: hp == null ? null : "hyperliquid:allMids",
      flags: ["" + dsum.nPendingWithdrawals + " pending withdrawal(s)"],
    }));
  }

  return { positions: out, warnings: warnings };
}
