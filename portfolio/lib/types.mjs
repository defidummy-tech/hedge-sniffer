// The one shape everything normalizes into. Staked / LP / perp are first-class `kind`s
// rather than being flattened into "spot", which is the specific thing most trackers
// get wrong about this portfolio.

/**
 * @typedef {"spot"|"staked"|"unbonding"|"lp"|"perp"|"equity"|"claimable"} PositionKind
 * @typedef {"ok"|"spam"|"dust"|"unpriced"|"unverified"} Bucket
 *
 * @typedef {Object} Position
 * @property {string}  id           stable key, e.g. "sol:spl:mSoL..."
 * @property {string}  source       "hyperliquid" | "evm:base" | "solana" | "bitcoin" | "broker-1"
 * @property {string}  venue        human label shown in the UI
 * @property {PositionKind} kind
 * @property {string}  symbol
 * @property {string|null} name
 * @property {number}  quantity
 * @property {number|null} price     unit price in USD
 * @property {number|null} usdValue
 * @property {Bucket}  bucket
 * @property {string[]} flags        why it was bucketed / what needs review
 * @property {string|null} priceSource  provenance for `price`
 * @property {Object} [meta]
 */

export function mkPosition(p) {
  return {
    id: p.id,
    source: p.source,
    venue: p.venue,
    kind: p.kind,
    symbol: p.symbol,
    name: p.name == null ? null : p.name,
    quantity: p.quantity,
    price: p.price == null ? null : p.price,
    usdValue: p.usdValue == null ? null : p.usdValue,
    bucket: p.bucket || "ok",
    flags: p.flags || [],
    priceSource: p.priceSource || null,
    meta: p.meta || {},
  };
}
