// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";

export async function collectBitcoin(wallet) {
  var positions = [];
  var warnings = [];
  try {
    var r = await fetch("https://blockstream.info/api/address/" + wallet.address, { cache: "no-store" });
    if (!r.ok) throw new Error("blockstream HTTP " + r.status);
    var j = await r.json();
    var cs = j.chain_stats || {};
    var ms = j.mempool_stats || {};
    var confirmed = (cs.funded_txo_sum || 0) - (cs.spent_txo_sum || 0);
    var unconfirmed = (ms.funded_txo_sum || 0) - (ms.spent_txo_sum || 0);
    var btc = (confirmed + unconfirmed) / 1e8;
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
        flags: unconfirmed !== 0 ? ["includes " + (unconfirmed / 1e8) + " BTC unconfirmed"] : [],
        meta: { address: wallet.address, txCount: cs.tx_count, confirmedSats: confirmed, unconfirmedSats: unconfirmed },
      }));
    }
  } catch (e) {
    warnings.push("Bitcoin balance failed: " + e.message);
  }
  return { positions: positions, warnings: warnings };
}
