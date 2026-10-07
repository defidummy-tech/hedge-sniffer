// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { mkPosition } from "../types.mjs";

var API = "https://api.hyperliquid.xyz/info";

async function info(body) {
  var r = await fetch(API, { cache: "no-store", 
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error("hyperliquid " + body.type + " HTTP " + r.status);
  return r.json();
}

/**
 * Builder-deployed perp dexes (HIP-3) are separate order books with their own
 * clearinghouse. A plain `clearinghouseState` call returns ONLY the main dex, so
 * positions on xyz / Ventuals / Felix / etc. are invisible unless each dex is queried
 * by name. This is the single biggest gap in naive Hyperliquid tracking.
 */
async function listDexes() {
  var dexes = await info({ type: "perpDexs" });
  var names = [""]; // "" is the main dex
  (dexes || []).forEach(function (d) {
    if (d && d.name) names.push(d.name);
  });
  return names;
}

function midsFor(dex) {
  return info(dex ? { type: "allMids", dex: dex } : { type: "allMids" })
    .catch(function () { return {}; });
}

/**
 * What a spot balance could actually be sold for, by walking the live bid book.
 *
 * HIP-1 spot tokens quote a `markPx` that is unreliable in BOTH directions: one token
 * here marks at $11.59 against a real best bid of $0.0000002 (overstating by a factor
 * of 58 million), while another marks near zero yet has genuine bids hundreds of
 * dollars deep. A quote is an opinion; the bid is what someone will actually pay, so
 * that is what gets counted.
 */
async function spotBookValue(pairName, qty) {
  try {
    var book = await info({ type: "l2Book", coin: pairName });
    var bids = (book.levels && book.levels[0]) || [];
    var rem = qty, got = 0;
    for (var i = 0; i < bids.length; i++) {
      var px = parseFloat(bids[i].px), sz = parseFloat(bids[i].sz);
      var take = Math.min(rem, sz);
      got += take * px; rem -= take;
      if (rem <= 0) break;
    }
    // rem > 0 means the book could not absorb the whole position.
    return { value: got, filled: qty - rem, bestBid: bids.length ? parseFloat(bids[0].px) : 0 };
  } catch (e) { return null; }
}

export async function collectHyperliquid(wallet) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var addr = wallet.address;
  var out = [];
  var warnings = [];

  var dexNames = [""];
  try { dexNames = await listDexes(); }
  catch (e) { lostData = true; warnings.push("perpDexs list failed, main dex only: " + e.message); }

  // --- Perps, per dex ---
  // Fanned out rather than looped: there are ~11 builder dexes and a serial walk adds
  // tens of seconds to every refresh. Each dex still fails independently.
  var dexStates = await Promise.all(dexNames.map(async function (dex) {
    try {
      var both = await Promise.all([
        info(dex ? { type: "clearinghouseState", user: addr, dex: dex }
                 : { type: "clearinghouseState", user: addr }),
        midsFor(dex),
      ]);
      return { dex: dex, state: both[0], mids: both[1] };
    } catch (e) {
      return { dex: dex, error: e.message };
    }
  }));

  // Running total of perp equity across all dexes. Needed below: perp collateral is
  // locked inside the SPOT account rather than transferred out of it, so the spot USDC
  // balance already contains the money the perp accounts are made of.
  var perpEquityTotal = 0;

  for (var i = 0; i < dexStates.length; i++) {
    var dex = dexStates[i].dex;
    if (dexStates[i].error) {
      lostData = true; warnings.push("dex " + (dex || "main") + " state failed: " + dexStates[i].error);
      continue;
    }
    var state = dexStates[i].state;
    var mids = dexStates[i].mids;
    var label = dex ? "Hyperliquid " + dex + " (perp)" : "Hyperliquid (perp)";

    (state.assetPositions || []).forEach(function (ap) {
      var p = ap.position;
      var szi = parseFloat(p.szi || "0");
      if (!szi) return;
      // Builder-dex coins come back namespaced, e.g. "xyz:NVDA".
      var bare = p.coin.indexOf(":") >= 0 ? p.coin.split(":")[1] : p.coin;
      var mark = parseFloat(mids[p.coin] || mids[bare] || "0") || null;
      out.push(mkPosition({
        id: "hl:perp:" + (dex || "main") + ":" + bare,
        source: "hyperliquid",
        venue: label,
        kind: "perp",
        symbol: bare,
        name: bare + " perpetual" + (dex ? " (" + dex + " dex)" : ""),
        quantity: szi,
        price: mark,
        // marginUsed ALREADY reflects unrealized PnL — on a cross-margin account it
        // is this position's share of account equity. Adding unrealizedPnl on top
        // counts the same profit twice, which is exactly what this used to do.
        // Reconciled against marginSummary.accountValue by the balancing row below.
        usdValue: parseFloat(p.marginUsed || "0"),
        priceSource: "hyperliquid:allMids" + (dex ? ":" + dex : ""),
        flags: ["value = margin backing this position (PnL included), not its $" +
          Math.round(parseFloat(p.positionValue || "0")).toLocaleString() + " notional"],
        meta: {
          dex: dex || "main",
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

    // Reconcile to the account's own equity figure.
    //
    // accountValue is what this clearinghouse is actually worth — what you would have
    // if you closed everything and withdrew. Per-position marginUsed does not have to
    // sum to it: the remainder is free collateral, or, when a position is underwater
    // against maintenance, a shortfall. Booking that difference explicitly means the
    // rows for a dex always add up to accountValue rather than drifting away from it.
    var accountValue = parseFloat((state.marginSummary || {}).accountValue || "0");
    perpEquityTotal += accountValue;
    var allocated = (state.assetPositions || []).reduce(function (a, ap) {
      return parseFloat(ap.position.szi || "0") ? a + parseFloat(ap.position.marginUsed || "0") : a;
    }, 0);
    var residual = accountValue - allocated;
    if (Math.abs(residual) > 0.01) {
      var isFree = residual > 0;
      out.push(mkPosition({
        id: "hl:free:" + (dex || "main"),
        source: "hyperliquid", venue: label, kind: "spot",
        symbol: "USDC",
        name: (isFree ? "Free collateral" : "Equity shortfall vs margin") + (dex ? " (" + dex + " dex)" : ""),
        quantity: residual, price: 1, usdValue: residual,
        priceSource: "hyperliquid:clearinghouseState",
        flags: isFree ? [] : ["account equity is below the margin locked in positions"],
        meta: { dex: dex || "main", accountValue: accountValue, allocatedMargin: allocated,
                withdrawable: parseFloat(state.withdrawable || "0") },
      }));
    }
  }

  // --- Spot, staking, vaults (main dex only) ---
  var rest = await Promise.allSettled([
    info({ type: "spotClearinghouseState", user: addr }),
    info({ type: "delegations", user: addr }),
    info({ type: "delegatorSummary", user: addr }),
    info({ type: "userVaultEquities", user: addr }),
    midsFor(""),
  ]);
  var spot = rest[0].status === "fulfilled" ? rest[0].value : null;
  var dels = rest[1].status === "fulfilled" ? rest[1].value : null;
  var dsum = rest[2].status === "fulfilled" ? rest[2].value : null;
  var vaults = rest[3].status === "fulfilled" ? rest[3].value : null;
  var mainMids = rest[4].status === "fulfilled" ? rest[4].value : {};
  ["spot", "delegations", "delegatorSummary", "vaultEquities"].forEach(function (n, i) {
    if (rest[i].status === "rejected") {
      lostData = true;
      warnings.push(n + " failed: " + rest[i].reason.message);
    }
  });

  // Map spot token -> its USDC pair, so unpriced balances can be valued off the book.
  var spotMarket = {};
  if (spot) {
    try {
      var sm = await info({ type: "spotMetaAndAssetCtxs" });
      var toks = {};
      (sm[0].tokens || []).forEach(function (t) { toks[t.index] = t; });
      (sm[0].universe || []).forEach(function (u) {
        var base = toks[u.tokens[0]], quote = toks[u.tokens[1]];
        if (base && quote && quote.name === "USDC") spotMarket[base.name] = u.name;
      });
    } catch (e) { lostData = true; warnings.push("spot market list failed: " + e.message); }
  }

  var spotRows = [];
  if (spot) {
    (spot.balances || []).forEach(function (b) {
      var total = parseFloat(b.total || "0");
      if (total <= 0) return;
      var hold = parseFloat(b.hold || "0");
      var px = /^USD/.test(b.coin) ? 1 : parseFloat(mainMids[b.coin] || mainMids["@" + b.coin] || "0") || null;

      // Perp collateral never leaves the spot account on this venue — it is held
      // there, so spot USDC "total" already contains the money each perp
      // clearinghouse is made of. Counting the full spot balance alongside the perp
      // accountValues books the same dollars twice. The portion of the hold that the
      // perp accounts explain is therefore netted out here; any remainder is a
      // genuine order reservation and still belongs in the total, since USDC resting
      // in an unfilled order is still yours and is counted nowhere else.
      var qty = total;
      var collateral = 0;
      if (b.coin === "USDC" && hold > 0 && perpEquityTotal > 0) {
        collateral = Math.min(hold, perpEquityTotal);
        qty = total - collateral;
      }
      var orderHold = hold - collateral;

      var flags = [];
      if (collateral > 0) {
        flags.push(collateral.toFixed(2) + " is perp collateral, counted under the perp accounts instead");
      }
      if (orderHold > 0.01) flags.push(orderHold.toFixed(2) + " reserved by open spot orders");

      spotRows.push({ coin: b.coin, qty: qty, px: px, flags: flags,
        meta: { hold: hold, spotTotal: total, perpCollateral: collateral, orderHold: orderHold } });
    });

    // Anything allMids could not price gets valued off its own order book.
    for (var si = 0; si < spotRows.length; si++) {
      var row = spotRows[si];
      if (row.px != null || row.qty <= 0 || !spotMarket[row.coin]) continue;
      var bk = await spotBookValue(spotMarket[row.coin], row.qty);
      if (!bk || bk.value <= 0) continue;
      row.bookValue = bk.value;
      row.px = bk.value / row.qty;
      row.flags = row.flags.concat([
        "valued at what the bid book would actually pay, not the quoted mark",
      ]);
      if (bk.filled < row.qty * 0.999) {
        row.flags.push("book could only absorb " + (bk.filled / row.qty * 100).toFixed(0) + "% of the position");
      }
    }

    spotRows.forEach(function (row) {
      out.push(mkPosition({
        id: "hl:spot:" + row.coin,
        source: "hyperliquid", venue: "Hyperliquid (spot)", kind: "spot",
        symbol: row.coin, name: null, quantity: row.qty,
        price: row.px, usdValue: row.px == null ? null : row.qty * row.px,
        bucket: row.px == null ? "unpriced" : "ok",
        priceSource: row.px == null ? null
          : row.bookValue != null ? "hyperliquid:l2Book"
          : (/^USD/.test(row.coin) ? "assumed-stablecoin-1usd" : "hyperliquid:allMids"),
        flags: row.flags,
        meta: row.meta,
      }));
    });
  }

  // --- Vault deposits: real equity, reported by no wallet scan ---
  if (vaults && vaults.length) {
    vaults.forEach(function (v) {
      var eq = parseFloat(v.equity || "0");
      if (eq <= 0.01) return;
      var locked = v.lockedUntilTimestamp && v.lockedUntilTimestamp > Date.now();
      out.push(mkPosition({
        id: "hl:vault:" + v.vaultAddress,
        source: "hyperliquid", venue: "Hyperliquid (vault)", kind: "staked",
        symbol: "USDC", name: "Vault deposit " + v.vaultAddress.slice(0, 10) + "…",
        quantity: eq, price: 1, usdValue: eq,
        priceSource: "hyperliquid:userVaultEquities",
        flags: locked ? ["locked until " + new Date(v.lockedUntilTimestamp).toISOString().slice(0, 10)] : [],
        meta: { vaultAddress: v.vaultAddress, lockedUntil: v.lockedUntilTimestamp, locked: !!locked },
      }));
    });
  }

  // --- Validator delegations ---
  if (dels && dels.length) {
    var hypePx = parseFloat(mainMids.HYPE || "0") || null;
    dels.forEach(function (d) {
      var amt = parseFloat(d.amount || "0");
      if (amt <= 0) return;
      var locked = d.lockedUntilTimestamp && d.lockedUntilTimestamp > Date.now();
      out.push(mkPosition({
        id: "hl:stake:" + d.validator,
        source: "hyperliquid", venue: "Hyperliquid (staked)", kind: "staked",
        symbol: "HYPE", name: "HYPE delegated to " + d.validator.slice(0, 10) + "…",
        quantity: amt, price: hypePx, usdValue: hypePx == null ? null : amt * hypePx,
        priceSource: hypePx == null ? null : "hyperliquid:allMids",
        flags: locked ? ["locked until " + new Date(d.lockedUntilTimestamp).toISOString().slice(0, 10)] : [],
        meta: { validator: d.validator, lockedUntil: d.lockedUntilTimestamp, locked: !!locked },
      }));
    });
  }
  if (dsum && parseFloat(dsum.totalPendingWithdrawal || "0") > 0) {
    var hp = parseFloat(mainMids.HYPE || "0") || null;
    var amt2 = parseFloat(dsum.totalPendingWithdrawal);
    out.push(mkPosition({
      id: "hl:unstaking", source: "hyperliquid", venue: "Hyperliquid (unstaking)",
      kind: "unbonding", symbol: "HYPE", name: "HYPE pending withdrawal",
      quantity: amt2, price: hp, usdValue: hp == null ? null : amt2 * hp,
      priceSource: hp == null ? null : "hyperliquid:allMids",
      flags: [dsum.nPendingWithdrawals + " pending withdrawal(s)"],
    }));
  }

  return { positions: out, warnings: warnings, lostData: lostData };
}
