import { mkPosition } from "../types.mjs";
import { yahooQuote, fxToUsd } from "../prices.mjs";

/**
 * Broker holdings.
 *
 * Quantities come from `portfolio/config/equities.json` (entered from screenshots) and
 * are stale the moment you trade. Prices are fetched live, so the only thing you need
 * to re-enter after a trade is the share count.
 *
 * `seenPrice` from the screenshot is compared against the live price: a large divergence
 * usually means the symbol is mapped to the wrong instrument, which is far more likely
 * than the stock actually moving that much.
 */
var DRIFT_WARN_PCT = 20;

export async function collectEquities(cfg) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var positions = [];
  var warnings = [];
  var accounts = (cfg && cfg.accounts) || [];

  for (var a = 0; a < accounts.length; a++) {
    var acct = accounts[a];
    for (var h = 0; h < acct.holdings.length; h++) {
      var hold = acct.holdings[h];
      var flags = [];
      if (hold.review) flags.push("REVIEW: " + hold.review);

      var price = null, ccy = null, usd = null, src = null, longName = null;
      try {
        var q = await yahooQuote(hold.yahoo);
        price = q.price; ccy = q.currency; longName = q.name; src = q.source;

        if (hold.seenPrice != null) {
          var drift = Math.abs(price - hold.seenPrice) / hold.seenPrice * 100;
          if (drift > DRIFT_WARN_PCT) {
            flags.push("live price " + price + " " + ccy + " differs " + drift.toFixed(0) +
              "% from screenshot (" + hold.seenPrice + " " + hold.seenCcy + ") - check symbol mapping");
          }
          if (hold.seenCcy && ccy && hold.seenCcy !== ccy) {
            flags.push("currency mismatch: screenshot showed " + hold.seenCcy + ", Yahoo quotes " + ccy);
          }
        }

        var rate = await fxToUsd(ccy);
        usd = hold.qty * price * rate;
        if (rate !== 1) flags.push("converted " + ccy + "->USD at " + rate);
      } catch (e) {
        flags.push("price lookup failed: " + e.message);
        lostData = true; warnings.push(acct.id + "/" + hold.symbol + ": " + e.message);
      }

      positions.push(mkPosition({
        id: "eq:" + acct.id + ":" + hold.symbol,
        source: acct.id, venue: acct.label,
        kind: hold.assetClass === "crypto" ? "spot" : "equity",
        symbol: hold.symbol, name: hold.name || longName,
        quantity: hold.qty, price: price, usdValue: usd,
        bucket: usd == null ? "unpriced" : "ok",
        flags: flags, priceSource: src,
        meta: {
          account: acct.id, yahoo: hold.yahoo, quoteCurrency: ccy,
          seenPrice: hold.seenPrice == null ? null : hold.seenPrice,
          seenCcy: hold.seenCcy || null,
          qtyEnteredAt: acct.seenAt || null,
          qtyIsManual: true,
        },
      }));
    }
  }
  return { positions: positions, warnings: warnings, lostData: lostData };
}
