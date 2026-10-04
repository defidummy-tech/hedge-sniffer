import { createPublicClient, http, formatUnits } from "viem";
import { mainnet, base, arbitrum, bsc } from "viem/chains";
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";
import { classify } from "../spam.mjs";
import { stakedInfo, lpInfo } from "../staked-assets.mjs";

export var CHAINS = {
  ethereum: { chain: mainnet,  rpc: "https://ethereum-rpc.publicnode.com", scan: "https://eth.blockscout.com",      llama: "ethereum",    native: "ETH",  nativeKey: "coingecko:ethereum" },
  base:     { chain: base,     rpc: "https://mainnet.base.org",            scan: "https://base.blockscout.com",     llama: "base",        native: "ETH",  nativeKey: "coingecko:ethereum" },
  arbitrum: { chain: arbitrum, rpc: "https://arb1.arbitrum.io/rpc",        scan: "https://arbitrum.blockscout.com", llama: "arbitrum",    native: "ETH",  nativeKey: "coingecko:ethereum" },
  hyperevm: { chain: null,     rpc: "https://rpc.hyperliquid.xyz/evm",     scan: null,                              llama: "hyperliquid", native: "HYPE", nativeKey: "coingecko:hyperliquid" },
  // BNB Chain has no keyless token-balance explorer, so discovery relies on the
  // configured `chainTokens` list (or an ETHERSCAN_API_KEY, see discoverViaEtherscan).
  bsc:      { chain: bsc,      rpc: "https://bsc-dataseed.binance.org",   scan: null, etherscanChainId: 56,        llama: "bsc",         native: "BNB",  nativeKey: "coingecko:binancecoin" },
};

// Venice.ai StakingV2 (proxy 0x321b7ff7…). Staking VVV mints sVVV 1:1 and accrues
// rewards in VVV. NOT the thirdweb StakingWithUnbonding contract that sits nearby on
// Base — that one belongs to Crestal Nation and stakes NATION.
var STAKING_V2_ABI = [
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "balanceOfUnlocked", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "pendingRewards", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
];

// thirdweb StakingWithUnbonding, used by Crestal Nation for NATION.
var STAKE_UNBONDING_ABI = [
  {
    name: "getStakeInfo", type: "function", stateMutability: "view",
    inputs: [{ name: "_staker", type: "address" }],
    outputs: [
      { name: "_tokensStaked", type: "uint256" }, { name: "_rewards", type: "uint256" },
      { name: "_unbondingAmount", type: "uint256" }, { name: "_timeUntilUnbondingComplete", type: "uint256" },
      { name: "_firstStakeTime", type: "uint128" },
    ],
  },
  { name: "STAKING_TOKEN", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
];

function clientFor(key) {
  var c = CHAINS[key];
  return createPublicClient({ chain: c.chain || undefined, transport: http(c.rpc) });
}

async function nativeBalance(key, addr) {
  var bal = await clientFor(key).getBalance({ address: addr });
  return Number(formatUnits(bal, 18));
}

var BALANCE_OF = [{
  name: "balanceOf", type: "function", stateMutability: "view",
  inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }],
}];
var TOKEN_META = [
  { name: "decimals", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { name: "symbol", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "name", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
];

/**
 * Discover tokens via the explorer index, then RE-READ every balance on-chain.
 *
 * The indexer is good at answering "which tokens has this address ever touched" but its
 * cached balances go stale — a token migration (MKR -> SKY) can leave the old balance
 * showing indefinitely, which silently inflates the portfolio by a real amount. The
 * index is treated as a candidate list only; `balanceOf` is the source of truth.
 */
/**
 * Etherscan V2 multichain token discovery. Only used when ETHERSCAN_API_KEY is set;
 * it is the one way to auto-discover tokens on chains with no free explorer API
 * (BNB Chain in particular).
 */
async function discoverViaEtherscan(key, addr) {
  var c = CHAINS[key];
  var apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey || !c.etherscanChainId) return [];
  var url = "https://api.etherscan.io/v2/api?chainid=" + c.etherscanChainId +
    "&module=account&action=addresstokenbalance&address=" + addr +
    "&page=1&offset=200&apikey=" + apiKey;
  var r = await fetch(url);
  if (!r.ok) throw new Error("etherscan v2 HTTP " + r.status);
  var j = await r.json();
  if (j.status !== "1" || !Array.isArray(j.result)) return [];
  return j.result.map(function (t) {
    var dec = parseInt(t.TokenDivisor ? String(t.TokenDivisor).length - 1 : (t.TokenDecimal || 18), 10);
    return {
      contract: String(t.TokenAddress || "").toLowerCase(),
      symbol: t.TokenSymbol || "?",
      name: t.TokenName || null,
      decimals: dec,
      indexedQuantity: Number(t.TokenQuantity || 0) / Math.pow(10, dec),
    };
  }).filter(function (t) { return t.contract; });
}

async function discoverTokens(key, addr, extraContracts) {
  var c = CHAINS[key];
  var candidates = [];

  if (c.scan) {
    var r = await fetch(c.scan + "/api/v2/addresses/" + addr + "/token-balances");
    if (!r.ok) throw new Error(key + " token discovery HTTP " + r.status);
    var j = await r.json();
    candidates = (j || [])
    .filter(function (t) { return t.token && t.token.type === "ERC-20"; })
    .map(function (t) {
      return {
        contract: String(t.token.address_hash || t.token.address || "").toLowerCase(),
        symbol: t.token.symbol || "?",
        name: t.token.name || null,
        decimals: parseInt(t.token.decimals || "18", 10),
        indexedQuantity: Number(t.value) / Math.pow(10, parseInt(t.token.decimals || "18", 10)),
      };
    })
      .filter(function (t) { return t.indexedQuantity > 0 && t.contract; });
  } else {
    try { candidates = await discoverViaEtherscan(key, addr); }
    catch (e) { /* fall through to the configured list */ }
  }

  // Tokens named explicitly in config. A wrong address is self-correcting: balanceOf
  // returns 0 below and the row is dropped, so a bad guess cannot invent a holding.
  var seen = {};
  candidates.forEach(function (t) { seen[t.contract] = true; });
  (extraContracts || []).forEach(function (a) {
    var lc = String(a).toLowerCase();
    if (!seen[lc]) { seen[lc] = true; candidates.push({ contract: lc, symbol: "?", name: null, decimals: 18, indexedQuantity: null, fromConfig: true }); }
  });

  if (!candidates.length) return [];

  var client = clientFor(key);
  var verified = [];
  try {
    // Config-sourced entries have no trustworthy symbol/decimals, so read those from
    // the token itself rather than assuming 18 decimals and mis-scaling the balance.
    var meta = candidates.map(function (t) { return !!t.fromConfig; });
    var calls = [];
    candidates.forEach(function (t) {
      calls.push({ address: t.contract, abi: BALANCE_OF, functionName: "balanceOf", args: [addr] });
      if (t.fromConfig) {
        calls.push({ address: t.contract, abi: TOKEN_META, functionName: "decimals" });
        calls.push({ address: t.contract, abi: TOKEN_META, functionName: "symbol" });
        calls.push({ address: t.contract, abi: TOKEN_META, functionName: "name" });
      }
    });
    var raw = await client.multicall({ allowFailure: true, contracts: calls });
    var results = [];
    var ptr = 0;
    candidates.forEach(function (t, idx) {
      results.push(raw[ptr++]);
      if (meta[idx]) {
        var d = raw[ptr++], sy = raw[ptr++], nm = raw[ptr++];
        if (d.status === "success") t.decimals = Number(d.result);
        if (sy.status === "success") t.symbol = sy.result;
        if (nm.status === "success") t.name = nm.result;
      }
    });
    results.forEach(function (res, i) {
      var t = candidates[i];
      if (res.status !== "success") { if (!t.fromConfig) verified.push(t); return; }
      var live = Number(formatUnits(res.result, t.decimals));
      if (live <= 0) return; // migrated away or spent; index was stale
      t.quantity = live;
      if (t.indexedQuantity && Math.abs(live - t.indexedQuantity) / t.indexedQuantity > 0.01) {
        t.staleIndex = t.indexedQuantity;
      }
      verified.push(t);
    });
  } catch (e) {
    // No multicall on this chain - fall back to indexed values rather than dropping all.
    candidates.forEach(function (t) { t.quantity = t.indexedQuantity; t.unverified = true; });
    return candidates;
  }

  verified.forEach(function (t) { if (t.quantity == null) t.quantity = t.indexedQuantity; });
  return verified.filter(function (t) { return t.quantity > 0; });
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
      var toks = await discoverTokens(key, addr, (wallet.chainTokens || {})[key]);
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
    if (t.staleIndex) flags.push("explorer index showed " + t.staleIndex + "; on-chain balanceOf used instead");
    if (t.unverified) flags.push("balance from explorer index, not verified on-chain");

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
 * Venice.ai VVV staking — StakingV2 behind proxy 0x321b7ff7….
 *
 * Staked VVV is represented by sVVV (1:1), and rewards accrue in VVV. Read via
 * `balanceOf` / `pendingRewards` on the proxy.
 */
export async function collectVeniceStaking(proto, wallet) {
  var positions = [];
  var warnings = [];
  try {
    var client = clientFor(proto.chain);
    var reads = await client.multicall({
      allowFailure: true,
      contracts: ["balanceOf", "balanceOfUnlocked", "pendingRewards"].map(function (fn) {
        return { address: proto.contract, abi: STAKING_V2_ABI, functionName: fn, args: [wallet.address] };
      }),
    });
    var val = function (i) { return reads[i].status === "success" ? Number(formatUnits(reads[i].result, 18)) : null; };
    var staked = val(0), unlocked = val(1), rewards = val(2);
    if (staked == null) throw new Error("balanceOf failed");

    var pk = "base:" + String(proto.stakedToken).toLowerCase();
    var prices = await llamaPrices([pk]);
    var pr = prices[pk];
    var price = pr ? pr.price : null;

    if (staked > 0) {
      var lockedAmt = unlocked == null ? null : staked - unlocked;
      positions.push(mkPosition({
        id: "venice:staked", source: "evm:base", venue: "Venice.ai (staked)", kind: "staked",
        symbol: "sVVV", name: "VVV staked on Venice.ai",
        quantity: staked, price: price, usdValue: price == null ? null : staked * price,
        priceSource: pr ? pr.source : null,
        flags: lockedAmt && lockedAmt > 1e-9 ? [lockedAmt.toFixed(4) + " locked"] : [],
        meta: { contract: proto.contract, unlocked: unlocked, locked: lockedAmt },
      }));
    }
    if (rewards && rewards > 0) {
      positions.push(mkPosition({
        id: "venice:rewards", source: "evm:base", venue: "Venice.ai (rewards)", kind: "claimable",
        symbol: "VVV", name: "Unclaimed Venice staking rewards",
        quantity: rewards, price: price, usdValue: price == null ? null : rewards * price,
        priceSource: pr ? pr.source : null,
        meta: { contract: proto.contract },
      }));
    }
  } catch (e) {
    warnings.push("Venice staking read failed: " + e.message);
  }
  return { positions: positions, warnings: warnings };
}

/**
 * Generic thirdweb StakingWithUnbonding reader (Crestal Nation / NATION, and any other
 * deployment of the same contract). `getStakeInfo` returns staked, rewards and unbonding
 * in the staking token's units; the token itself comes from `STAKING_TOKEN`.
 */
export async function collectUnbondingStaking(proto, wallet) {
  var positions = [];
  var warnings = [];
  try {
    var client = clientFor(proto.chain);
    var si = await client.readContract({
      address: proto.contract, abi: STAKE_UNBONDING_ABI,
      functionName: "getStakeInfo", args: [wallet.address],
    });
    var dec = proto.decimals == null ? 18 : proto.decimals;
    var staked = Number(formatUnits(si[0], dec));
    var rewards = Number(formatUnits(si[1], dec));
    var unbonding = Number(formatUnits(si[2], dec));

    var price = null, src = null;
    if (proto.stakedToken) {
      var pk = proto.chain + ":" + String(proto.stakedToken).toLowerCase();
      var prices = await llamaPrices([pk]);
      if (prices[pk]) { price = prices[pk].price; src = prices[pk].source; }
    }
    var sym = proto.stakedTokenSymbol || "?";
    var label = proto.label || "Staking";

    function add(id, kind, venue, name, amt, extraFlags) {
      if (!(amt > 0)) return;
      positions.push(mkPosition({
        id: id, source: "evm:" + proto.chain, venue: venue, kind: kind,
        symbol: sym, name: name, quantity: amt,
        price: price, usdValue: price == null ? null : amt * price,
        bucket: price == null ? "unpriced" : "ok",
        priceSource: src, flags: extraFlags || [],
        meta: { contract: proto.contract },
      }));
    }
    add(proto.id + ":staked", "staked", label + " (staked)", sym + " staked", staked);
    add(proto.id + ":rewards", "claimable", label + " (rewards)", "Unclaimed " + sym + " rewards", rewards);
    add(proto.id + ":unbonding", "unbonding", label + " (unbonding)", sym + " unbonding", unbonding,
        ["unbonding completes in " + Number(si[3]) + "s"]);
  } catch (e) {
    warnings.push((proto.label || proto.id) + " read failed: " + e.message);
  }
  return { positions: positions, warnings: warnings };
}
