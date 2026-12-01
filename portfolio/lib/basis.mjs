// What was paid for what is held.
//
// The ledger in ledger.mjs recovers cost exactly, but only for Hyperliquid, which is
// about 8% of this portfolio. The other 92% - on-chain spot, Bitcoin, brokerage shares -
// publishes no feed that says what anything cost. A chain can prove a token arrived in
// a wallet; it cannot say whether it was bought, earned, airdropped or moved from
// another wallet of your own, and the dollar price at that moment is not on the chain
// either. So for those, cost has to be stated rather than derived.
//
// That makes this file's job mostly about honesty rather than arithmetic. A cost basis
// covering part of a portfolio looks exactly like one covering all of it, and a return
// figure computed from it reads like the answer to "how am I doing" when it is the
// answer to "how am I doing on the third of this that I happened to write down". Every
// total here therefore travels with the share of value it actually speaks for, and
// positions with no lots are reported as uncovered rather than silently treated as
// free.
//
// Method is average cost, not FIFO. For "what is this worth against what I paid" that
// is the right choice - it is order-independent, it survives partial sales without a
// disposal record, and it does not pretend to a precision the input does not have.
// It is NOT a tax computation and must not be used as one.

/** Normalise a lot's match key: symbol, optionally narrowed by source. */
function keyOf(symbol, source) {
  return String(symbol || "").trim().toUpperCase() + "|" + (source ? String(source).trim().toLowerCase() : "");
}

/**
 * Build the cost-basis view.
 *
 * @param {Array} positions  the collected positions
 * @param {Object} lots      parsed lots.json, or null when the file is absent
 */
export function buildBasis(positions, lots) {
  var entries = (lots && lots.lots) || [];
  var notes = [];

  // Index the stated lots. A lot may target one position by id, or - far easier to
  // maintain by hand - every position with a symbol, optionally narrowed to one source
  // when the same ticker is held in two places at different prices.
  var byId = {};
  var byKey = {};
  entries.forEach(function (l, i) {
    var qty = Number(l.quantity);
    var cost = Number(l.costUsd);
    if (!isFinite(qty) || qty <= 0 || !isFinite(cost)) {
      notes.push("lot " + (i + 1) + " (" + (l.symbol || l.positionId || "?") + ") ignored: quantity and costUsd must both be numbers, quantity above zero");
      return;
    }
    var rec = { quantity: qty, costUsd: cost, date: l.date || null, note: l.note || null, used: false };
    if (l.positionId) {
      (byId[l.positionId] = byId[l.positionId] || []).push(rec);
    } else if (l.symbol) {
      (byKey[keyOf(l.symbol, l.source)] = byKey[keyOf(l.symbol, l.source)] || []).push(rec);
    } else {
      notes.push("lot " + (i + 1) + " ignored: needs either positionId or symbol");
    }
  });

  function lotsFor(p) {
    if (byId[p.id]) return byId[p.id];
    // Prefer the source-qualified key, so "BTC on Hyperliquid" can carry a different
    // basis from "BTC in cold storage" without the generic entry stealing it.
    var narrow = byKey[keyOf(p.symbol, p.source)];
    if (narrow) return narrow;
    return byKey[keyOf(p.symbol, null)] || null;
  }

  var rows = [];
  var coveredValue = 0, coveredBasis = 0, totalValue = 0, uncoveredValue = 0;

  (positions || []).forEach(function (p) {
    if (p.bucket !== "ok" || p.usdValue == null) return;
    totalValue += p.usdValue;

    var ls = lotsFor(p);
    if (!ls || !ls.length) { uncoveredValue += p.usdValue; return; }

    var qty = 0, cost = 0;
    ls.forEach(function (l) { l.used = true; qty += l.quantity; cost += l.costUsd; });
    if (qty <= 0) { uncoveredValue += p.usdValue; return; }

    var avg = cost / qty;
    var held = Math.abs(p.quantity);
    var basisUsd = avg * held;

    // A recorded quantity that does not match what is actually held is the single most
    // likely error in a hand-maintained file, and it silently scales the basis. Say so
    // rather than quietly reporting a number built on a stale share count.
    var drift = qty > 0 ? (held - qty) / qty : 0;
    var flags = [];
    if (Math.abs(drift) > 0.02) {
      flags.push("holding " + held.toLocaleString(undefined, { maximumFractionDigits: 6 }) +
                 " against " + qty.toLocaleString(undefined, { maximumFractionDigits: 6 }) +
                 " recorded (" + (drift > 0 ? "+" : "") + (drift * 100).toFixed(1) + "%) — " +
                 "basis scaled to what is held, which is right for a top-up and wrong for a stale entry");
    }

    coveredValue += p.usdValue;
    coveredBasis += basisUsd;

    rows.push({
      id: p.id,
      symbol: p.symbol,
      name: p.name,
      venue: p.venue,
      source: p.source,
      quantity: p.quantity,
      valueUsd: p.usdValue,
      basisUsd: basisUsd,
      avgCost: avg,
      price: p.price,
      unrealisedUsd: p.usdValue - basisUsd,
      unrealisedPct: basisUsd !== 0 ? (p.usdValue - basisUsd) / Math.abs(basisUsd) * 100 : null,
      lots: ls.length,
      flags: flags,
    });
  });

  // Lots that matched nothing are usually a sold position or a typo in the symbol.
  // Either way the user wants to know, because the file is the only input here.
  var orphans = [];
  Object.keys(byId).forEach(function (id) {
    byId[id].forEach(function (l) { if (!l.used) orphans.push({ match: id, quantity: l.quantity, costUsd: l.costUsd }); });
  });
  Object.keys(byKey).forEach(function (k) {
    byKey[k].forEach(function (l) { if (!l.used) orphans.push({ match: k.replace(/\|$/, ""), quantity: l.quantity, costUsd: l.costUsd }); });
  });

  rows.sort(function (a, b) { return b.unrealisedUsd - a.unrealisedUsd; });

  return {
    rows: rows,
    totals: {
      valueUsd: coveredValue,
      basisUsd: coveredBasis,
      unrealisedUsd: coveredValue - coveredBasis,
      unrealisedPct: coveredBasis !== 0 ? (coveredValue - coveredBasis) / Math.abs(coveredBasis) * 100 : null,
    },
    coverage: {
      coveredUsd: coveredValue,
      uncoveredUsd: uncoveredValue,
      totalUsd: totalValue,
      pct: totalValue > 0 ? coveredValue / totalValue * 100 : 0,
      positionsCovered: rows.length,
    },
    orphanLots: orphans,
    notes: notes,
    method: "average cost per unit, scaled to the quantity currently held. Not FIFO, " +
            "and not a tax computation: there is no disposal record here, so this " +
            "answers \"what is it worth against what I paid\" and nothing more.",
    configured: entries.length > 0,
  };
}
