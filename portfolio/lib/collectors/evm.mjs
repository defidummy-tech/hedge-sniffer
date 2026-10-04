import { createPublicClient, http, formatUnits } from "viem";
import { mainnet, base, arbitrum } from "viem/chains";
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";
import { classify } from "../spam.mjs";
import { stakedInfo, lpInfo } from "../staked-assets.mjs";

export var CHAINS = {
  ethereum: { chain: mainnet,  rpc: "https://ethereum-rpc.publicnode.com", scan: "https://eth.blockscout.com",      llama: "ethereum",    native: "ETH",  nativeKey: "coingecko:ethereum" },
  base:     { chain: base,     rpc: "https://mainnet.base.org",            scan: "https://base.blockscout.com",     llama: "base",        native: "ETH",  nativeKey: "coingecko:ethereum" },
  arbitrum: { chain: arbitrum, rpc: "https://arb1.arbitrum.io/rpc",        scan: "https://arbitrum.blockscout.com", llama: "arbitrum",    native: "ETH",  nativeKey: "coingecko:ethereum" },
  hyperevm: { chain: null,     rpc: "https://rpc.hyperliquid.xyz/evm",     scan: null,                              llama: "hyperliquid", native: "HYPE", nativeKey: "coingecko:hyperliquid" },
};

var VENICE_STAKE_ABI = [{
  name: "getStakeInfo", type: "function", stateMutability: "view",
  inputs: [{ name: "_staker", type: "address" }],
  outputs: [
    { name: "_tokensStaked", type: "uint256" }, { name: "_rewards", type: "uint256" },
    { name: "_unbondingAmount", type: "uint256" }, { name: "_timeUntilUnbondingComplete", type: "uint256" },
    { name: "_firstStakeTime", type: "uint128" },
  ],
}];

function clientFor(key) {
  var c = CHAINS[key];
  return createPublicClient({ chain: c.chain || undefined, transport: http(c.rpc) });
}

async function nativeBalance(key, addr) {
  var bal = await clientFor(key).getBalance({ address: addr });
  return Number(formatUnits(bal, 18));
}

async function discoverTokens(key, addr) {
  var c = CHAINS[key];
  if (!c.scan) return [];
  var r = await fetch(c.scan + "/api/v2/addresses/" + addr + "/token-balances");
  if (!r.ok) throw new Error(key + " token discovery HTTP " + r.status);
  var j = await r.json();
  return (j || [])
    .filter(function (t) { return t.token && t.token.type === "ERC-20"; })
    .map(function (t) {
      var dec = parseInt(t.token.decimals || "18", 10);
      return {
        contract: String(t.token.address_hash || t.token.address || "").toLowerCase(),
        symbol: t.token.symbol || "?",
        name: t.token.name || null,
        quantity: Number(t.value) / Math.pow(10, dec),
        decimals: dec,
      };
    })
    .filter(function (t) { return t.quantity > 0 && t.contract; });
}

export async function collectEvm(wallet, opts) {
  var o = opts || {};
  var addr = wallet.address;
  var chains = wallet.chains || Object.keys(CHAINS);
  var positions = [];
  var warnings = [];
  var priceKeys = [];
  var pending = [];

  for (var i = 0; i < chains.length; i++) {
    var key = chains[i];
    if (!CHAINS[key]) { warnings.push("unknown chain: " + key); continue; }
    var c = CHAINS[key];

    try {
      var nat = await nativeBalance(key, addr);
      if (nat > 0) {
        pending.push({ chainKey: key, isNative: true, symbol: c.native, name: c.native + " (native)", quantity: nat, priceKey: c.nativeKey });
        priceKeys.push(c.nativeKey);
      }
    } catch (e) { warnings.push(key + " native balance failed: " + e.message); }

    try {
      var toks = await discoverTokens(key, addr);
      /* eslint-disable no-loop-func */
      toks.forEach(function (t) {
        var pk = c.llama + ":" + t.contract;
        pending.push({ chainKey: key, isNative: false, contract: t.contract, symbol: t.symbol, name: t.name, quantity: t.quantity, priceKey: pk });
        priceKeys.push(pk);
      });
    } catch (e) { warnings.push(key + " token discovery failed: " + e.message); }
  }

  var prices = {};
  try { prices = await llamaPrices(priceKeys); }
  catch (e) { warnings.push("EVM price lookup failed: " + e.message); }

  pending.forEach(function (t) {
    var pr = prices[t.priceKey.toLowerCase()];
    var price = pr ? pr.price : null;
    var usd = price == null ? null : t.quantity * price;
    var cls = classify({ contract: t.contract, symbol: t.symbol, name: t.name, usdValue: usd },
      { dustUsd: o.dustUsd, denylist: o.denylist, allowlist: o.allowlist });

    // Staking derivatives (stkAAVE, stETH, stkATOM, ...) sit in the wallet looking like
    // ordinary ERC-20s. Reclassify them so they land under "staked" rather than "spot".
    var key = String(t.contract || "").toLowerCase();
    var sInfo = key ? stakedInfo(key) : null;
    var lInfo = key ? lpInfo(key) : null;
    var kind = sInfo ? sInfo.kind : (lInfo ? "lp" : "spot");

    var flags = cls.reasons.slice();
    if (sInfo) flags.push(sInfo.note + " (via " + sInfo.via + ")");
    if (lInfo) flags.push(lInfo.protocol + " - " + lInfo.note);

    var venueBase = t.chainKey.charAt(0).toUpperCase() + t.chainKey.slice(1);
    positions.push(mkPosition({
      id: "evm:" + t.chainKey + ":" + (t.contract || "native"),
      source: "evm:" + t.chainKey,
      venue: sInfo ? venueBase + " (staked)" : venueBase,
      kind: kind,
      symbol: (t.symbol || "?").toUpperCase(), name: t.name,
      quantity: t.quantity, price: price, usdValue: usd,
      bucket: cls.bucket, flags: flags,
      priceSource: pr ? pr.source : null,
      meta: {
        chain: t.chainKey, contract: t.contract || null, native: !!t.isNative,
        underlying: sInfo ? sInfo.underlying : null,
        priceConfidence: pr ? pr.confidence : null,
      },
    }));
  });

  return { positions: positions, warnings: warnings };
}

/**
 * Venice.ai VVV staking (thirdweb StakingWithUnbonding on Base).
 *
 * The contract's `_rewards` is deliberately NOT valued. Venice pays staking yield as
 * VCU inference credits rather than VVV tokens, so multiplying that figure by the VVV
 * market price would invent a large amount of money that cannot be sold. It is surfaced
 * as a separate unvalued row instead.
 */
export async function collectVeniceStaking(proto, wallet) {
  var positions = [];
  var warnings = [];
  try {
    var client = clientFor(proto.chain);
    var si = await client.readContract({
      address: proto.contract, abi: VENICE_STAKE_ABI,
      functionName: "getStakeInfo", args: [wallet.address],
    });
    var staked = Number(formatUnits(si[0], 18));
    var rewards = Number(formatUnits(si[1], 18));
    var unbonding = Number(formatUnits(si[2], 18));
    var firstStake = Number(si[4]);

    var pk = "base:" + String(proto.stakedToken).toLowerCase();
    var prices = await llamaPrices([pk]);
    var pr = prices[pk];
    var price = pr ? pr.price : null;

    if (staked > 0) {
      positions.push(mkPosition({
        id: "venice:staked", source: "evm:base", venue: "Venice.ai (staked)", kind: "staked",
        symbol: proto.stakedTokenSymbol, name: "VVV staked on Venice.ai",
        quantity: staked, price: price, usdValue: price == null ? null : staked * price,
        priceSource: pr ? pr.source : null,
        meta: { contract: proto.contract, firstStakeAt: firstStake ? new Date(firstStake * 1000).toISOString() : null },
      }));
    }
    if (unbonding > 0) {
      positions.push(mkPosition({
        id: "venice:unbonding", source: "evm:base", venue: "Venice.ai (unbonding)", kind: "unbonding",
        symbol: proto.stakedTokenSymbol, name: "VVV unbonding",
        quantity: unbonding, price: price, usdValue: price == null ? null : unbonding * price,
        priceSource: pr ? pr.source : null,
        flags: ["unbonding completes in " + Number(si[3]) + "s"],
      }));
    }
    if (rewards > 0) {
      positions.push(mkPosition({
        id: "venice:rewards", source: "evm:base", venue: "Venice.ai (rewards)", kind: "claimable",
        symbol: proto.stakedTokenSymbol + "?", name: "Unclaimed Venice staking rewards",
        quantity: rewards, price: null, usdValue: null, bucket: "unverified",
        flags: [
          "NOT valued: reward unit unconfirmed",
          "Venice pays staking yield as VCU inference credits, not VVV",
          "at the VVV price this would read as ~$" + Math.round(rewards * (price || 0)).toLocaleString() + " of likely-fictional value",
          "confirm on venice.ai before trusting this",
        ],
        meta: { rawRewards: rewards, vvvPriceIfItWereVVV: price },
      }));
    }
  } catch (e) {
    warnings.push("Venice staking read failed: " + e.message);
  }
  return { positions: positions, warnings: warnings };
}
