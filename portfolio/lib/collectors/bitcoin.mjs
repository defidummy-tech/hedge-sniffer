// Bitcoin balance, read from whichever explorer answers first.
//
// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
//
// This is usually the largest single holding, and a collector that fails returns no
// position at all — which quietly subtracts it from net worth. A single explorer
// having a bad minute should not do that, so three are tried in turn and only a
// failure of all three is treated as a real failure.

import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";

var PROVIDERS = [
  {
    name: "blockstream",
    url: function (a) { return "https://blockstream.info/api/address/" + a; },
    parse: function (j) {
      var cs = j.chain_stats || {}, ms = j.mempool_stats || {};
      return {
        confirmed: (cs.funded_txo_sum || 0) - (cs.spent_txo_sum || 0),
        unconfirmed: (ms.funded_txo_sum || 0) - (ms.spent_txo_sum || 0),
        txCount: cs.tx_count,
      };
    },
  },
  {
    name: "mempool.space",
    url: function (a) { return "https://mempool.space/api/address/" + a; },
    parse: function (j) {
      var cs = j.chain_stats || {}, ms = j.mempool_stats || {};
      return {
        confirmed: (cs.funded_txo_sum || 0) - (cs.spent_txo_sum || 0),
        unconfirmed: (ms.funded_txo_sum || 0) - (ms.spent_txo_sum || 0),
        txCount: cs.tx_count,
      };
    },
  },
  {
    name: "blockchain.info",
    url: function (a) { return "https://blockchain.info/rawaddr/" + a + "?limit=0"; },
    parse: function (j) {
      // This one reports a single settled figure rather than splitting out the mempool.
      return { confirmed: j.final_balance || 0, unconfirmed: 0, txCount: j.n_tx };
    },
  },
];

async function readBalance(address, warnings) {
  var tried = [];
  for (var i = 0; i < PROVIDERS.length; i++) {
    var p = PROVIDERS[i];
    try {
      var r = await fetch(p.url(address), { cache: "no-store", signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      var parsed = p.parse(await r.json());
      if (parsed.confirmed == null || isNaN(parsed.confirmed)) throw new Error("unparseable response");
      if (i > 0) warnings.push("read via " + p.name + " after " + tried.join(", ") + " failed");
      return Object.assign({ source: p.name }, parsed);
    } catch (e) {
      tried.push(p.name + " (" + e.message + ")");
    }
  }
  throw new Error("all explorers failed: " + tried.join("; "));
}

export async function collectBitcoin(wallet) {
  var positions = [];
  var warnings = [];
  try {
    var bal = await readBalance(wallet.address, warnings);
    var btc = (bal.confirmed + bal.unconfirmed) / 1e8;
    if (btc > 0) {
      var prices = await llamaPrices(["coingecko:bitcoin"]);
      var pr = prices["coingecko:bitcoin"];
      var price = pr ? pr.price : null;
      positions.push(mkPosition({
        id: "btc:" + wallet.address,
        source: "bitcoin", venue: "Bitcoin (self-custody)", kind: "spot",
        symbol: "BTC", name: "Bitcoin", quantity: btc,
        price: price, usdValue: price == null ? null : btc * price,
        priceSource: pr ? pr.source : null,
        flags: bal.unconfirmed !== 0 ? ["includes " + (bal.unconfirmed / 1e8) + " BTC unconfirmed"] : [],
        meta: {
          address: wallet.address, txCount: bal.txCount,
          confirmedSats: bal.confirmed, unconfirmedSats: bal.unconfirmed,
          explorer: bal.source,
        },
      }));
    }
  } catch (e) {
    warnings.push("Bitcoin balance failed: " + e.message);
    // Rethrow so the orchestrator marks this source FAILED rather than empty.
    // An empty result is indistinguishable from "you own no Bitcoin", and silently
    // removing the largest holding from net worth is the worst thing this can do.
    throw e;
  }
  return { positions: positions, warnings: warnings };
}
