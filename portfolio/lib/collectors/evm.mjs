// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { createPublicClient, http, fallback, formatUnits } from "viem";
import { mainnet, base, arbitrum, bsc } from "viem/chains";
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";
import { classify } from "../spam.mjs";
import { stakedInfo, lpInfo } from "../staked-assets.mjs";

export var CHAINS = {
  ethereum: {
    label: "Ethereum",
    chain: mainnet, llama: "ethereum", native: "ETH", nativeKey: "coingecko:ethereum",
    scan: "https://eth.blockscout.com", etherscanChainId: 1,
    tokenList: "https://tokens.coingecko.com/ethereum/all.json",
    rpcs: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://rpc.flashbots.net"],
  },
  base: {
    label: "Base",
    chain: base, llama: "base", native: "ETH", nativeKey: "coingecko:ethereum",
    scan: "https://base.blockscout.com", etherscanChainId: 8453,
    tokenList: "https://tokens.coingecko.com/base/all.json",
    rpcs: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org"],
  },
  arbitrum: {
    label: "Arbitrum",
    chain: arbitrum, llama: "arbitrum", native: "ETH", nativeKey: "coingecko:ethereum",
    scan: "https://arbitrum.blockscout.com", etherscanChainId: 42161,
    tokenList: "https://tokens.coingecko.com/arbitrum-one/all.json",
    rpcs: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org"],
  },
  hyperevm: {
    label: "HyperEVM",
    chain: null, llama: "hyperliquid", native: "HYPE", nativeKey: "coingecko:hyperliquid",
    scan: null, rpcs: ["https://rpc.hyperliquid.xyz/evm"],
  },
  // BNB Chain has no keyless token-balance explorer, so discovery relies on the
  // configured `chainTokens` list unless ETHERSCAN_API_KEY is set.
  bsc: {
    label: "BNB Chain",
    chain: bsc, llama: "bsc", native: "BNB", nativeKey: "coingecko:binancecoin",
    scan: null, etherscanChainId: 56,
    // Etherscan's free tier excludes BSC entirely, so discovery works off a public
    // token list instead: every entry gets a balanceOf and only real holdings survive.
    tokenList: "https://tokens.pancakeswap.finance/pancakeswap-extended.json",
    rpcs: ["https://bsc-dataseed.binance.org", "https://bsc-rpc.publicnode.com", "https://bsc-dataseed1.defibit.io"],
  },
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

// One client per chain, with a fallback transport. Public RPCs rate-limit under the
// burst of multicalls a full collection makes, and a rate-limited read silently drops
// a position — exactly the kind of quiet disagreement with reality this tracker exists
// to avoid. viem rotates to the next endpoint on failure.
var clientCache = {};
function clientFor(key) {
  if (clientCache[key]) return clientCache[key];
  var c = CHAINS[key];
  var urls = c.rpcs || [c.rpc];
  clientCache[key] = createPublicClient({
    chain: c.chain || undefined,
    transport: fallback(urls.map(function (u) { return http(u, { retryCount: 2, retryDelay: 250, timeout: 20000,
        fetchOptions: { cache: "no-store" } }); }),
                        { rank: false }),
    batch: { multicall: true },
  });
  return clientCache[key];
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
 * Etherscan V2 multichain token discovery, used when ETHERSCAN_API_KEY is set. This is
 * the only way to auto-discover tokens on chains with no free explorer API — BNB Chain
 * in particular.
 *
 * Derived from ERC-20 transfer history (`tokentx`) rather than `addresstokenbalance`,
 * which is a paid PRO endpoint and fails on a free key. Transfers only identify which
 * contracts the address has touched; the balance of each is then read on-chain, so a
 * token that was fully sold or migrated away simply drops out.
 */
async function discoverViaEtherscan(key, addr) {
  var c = CHAINS[key];
  var apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey || !c.etherscanChainId) return [];

  var seen = {};
  var out = [];
  // Transfers are paged newest-first; a few pages cover any realistic history.
  for (var page = 1; page <= 5; page++) {
    var url = "https://api.etherscan.io/v2/api?chainid=" + c.etherscanChainId +
      "&module=account&action=tokentx&address=" + addr +
      "&page=" + page + "&offset=1000&sort=desc&apikey=" + apiKey;
    var r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("etherscan v2 HTTP " + r.status);
    var j = await r.json();
    // "No transactions found" comes back as status 0 and is not an error.
    if (j.status !== "1" || !Array.isArray(j.result)) {
      if (j.message && /rate limit|Max .* rate/i.test(j.message)) throw new Error("etherscan: " + j.message);
      if (j.result && typeof j.result === "string" && /Invalid API Key/i.test(j.result)) {
        throw new Error("etherscan: invalid API key");
      }
      break;
    }
    j.result.forEach(function (t) {
      var contract = String(t.contractAddress || "").toLowerCase();
      if (!contract || seen[contract]) return;
      seen[contract] = true;
      out.push({
        contract: contract,
        symbol: t.tokenSymbol || "?",
        name: t.tokenName || null,
        decimals: parseInt(t.tokenDecimal || "18", 10),
        indexedQuantity: null, // transfers say nothing about the current balance
      });
    });
    if (j.result.length < 1000) break;
  }
  return out;
}

/**
 * Candidate tokens from a public token list. The list says nothing about what this
 * address owns — it is purely a set of contracts worth checking. Every candidate is
 * priced out by the balanceOf pass below, so a list of a thousand tokens costs a few
 * batched multicalls and yields only genuine holdings.
 */
var tokenListCache = {};
async function discoverViaTokenList(key) {
  var c = CHAINS[key];
  if (!c.tokenList) return [];
  if (tokenListCache[key]) return tokenListCache[key];
  var r = await fetch(c.tokenList, { cache: "no-store" });
  if (!r.ok) throw new Error("token list HTTP " + r.status);
  var j = await r.json();
  var chainId = c.chain && c.chain.id;
  var out = (j.tokens || [])
    .filter(function (t) { return !chainId || t.chainId === chainId; })
    .map(function (t) {
      return {
        contract: String(t.address || "").toLowerCase(),
        symbol: t.symbol || "?",
        name: t.name || null,
        decimals: typeof t.decimals === "number" ? t.decimals : 18,
        indexedQuantity: null,
      };
    })
    .filter(function (t) { return t.contract; });
  tokenListCache[key] = out;
  return out;
}

async function discoverBlockscout(key, addr) {
  var c = CHAINS[key];
  if (!c.scan) return [];
  var r = await fetch(c.scan + "/api/v2/addresses/" + addr + "/token-balances", { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  var j = await r.json();
  return (j || [])
    .filter(function (t) { return t.token && t.token.type === "ERC-20"; })
    .map(function (t) {
      var dec = parseInt(t.token.decimals || "18", 10);
      return {
        contract: String(t.token.address_hash || t.token.address || "").toLowerCase(),
        symbol: t.token.symbol || "?",
        name: t.token.name || null,
        decimals: dec,
        indexedQuantity: Number(t.value) / Math.pow(10, dec),
      };
    })
    .filter(function (t) { return t.indexedQuantity > 0 && t.contract; });
}

/**
 * Discovery is a chain of strategies, each tried until one yields candidates.
 *
 * Any single source can refuse: Blockscout's Base and Arbitrum instances began
 * returning 403 to this client, which previously meant those chains contributed no
 * ERC-20s at all — a silently smaller net worth behind one warning line. Whichever
 * source answers, every balance is still confirmed on-chain below, so a strategy can
 * only ever propose contracts to check, never assert a holding.
 */
async function discoverTokens(key, addr, extraContracts, warnings) {
  var c = CHAINS[key];
  var candidates = [];
  var tried = [];

  var strategies = [
    { name: "explorer",   available: !!c.scan,
      run: function () { return discoverBlockscout(key, addr); } },
    { name: "etherscan",  available: !!(c.etherscanChainId && process.env.ETHERSCAN_API_KEY),
      run: function () { return discoverViaEtherscan(key, addr); } },
    { name: "token-list", available: !!c.tokenList,
      run: function () { return discoverViaTokenList(key); } },
  ];

  var broke = false;
  for (var i = 0; i < strategies.length; i++) {
    var st = strategies[i];
    if (!st.available) continue;
    try {
      var got = await st.run();
      tried.push(st.name + "=" + got.length);
      if (got.length) { candidates = got; break; }
    } catch (e) {
      broke = true;
      tried.push(st.name + "=failed(" + e.message + ")");
    }
  }

  // Warn only when something is actually wrong — a source erroring, or nothing found.
  // A clean fall-through to the next strategy is normal operation on chains with no
  // explorer, and reporting it every run would train the reader to ignore warnings.
  if (warnings) {
    if (!candidates.length && strategies.some(function (x) { return x.available; })) {
      lostData = true; warnings.push(key + " token discovery found nothing [" + tried.join(", ") +
        "] - only the configured chainTokens will be checked");
    } else if (broke) {
      var usedList = /token-list=\d/.test(tried[tried.length - 1] || "");
      warnings.push(key + " token discovery fell back [" + tried.join(", ") + "]" +
        (usedList
          ? " - a token list only finds LISTED tokens, so anything obscure on this chain is invisible unless named in chainTokens"
          : ""));
    }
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
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var o = opts || {};
  var addr = wallet.address;
  var chains = wallet.chains || Object.keys(CHAINS);
  var positions = [];
  var warnings = [];
  var priceKeys = [];
  var pending = [];

  // Chains are independent, so walk them concurrently. Sequentially this was the
  // single largest contributor to collection time, and it grew with every chain and
  // every wallet added.
  var perChain = await Promise.all(chains.map(async function (key) {
    if (!CHAINS[key]) return { key: key, warn: ["unknown chain: " + key], rows: [] };
    var c = CHAINS[key];
    var rows = [];
    var warn = [];

    var both = await Promise.allSettled([
      nativeBalance(key, addr),
      discoverTokens(key, addr, (wallet.chainTokens || {})[key], warn),
    ]);

    if (both[0].status === "fulfilled") {
      if (both[0].value > 0) {
        rows.push({ chainKey: key, isNative: true, symbol: c.native, name: c.native + " (native)",
                    quantity: both[0].value, priceKey: c.nativeKey });
      }
    } else {
      warn.push("native balance failed: " + both[0].reason.message);
    }

    if (both[1].status === "fulfilled") {
      both[1].value.forEach(function (t) {
        rows.push({ chainKey: key, isNative: false, contract: t.contract, symbol: t.symbol,
                    name: t.name, quantity: t.quantity, priceKey: c.llama + ":" + t.contract,
                    staleIndex: t.staleIndex, unverified: t.unverified });
      });
    } else {
      warn.push("token discovery failed: " + both[1].reason.message);
    }

    return { key: key, warn: warn, rows: rows };
  }));

  perChain.forEach(function (r) {
    // discoverTokens already prefixes its warnings with the chain, so only the ones
    // raised here need it.
    r.warn.forEach(function (w) {
      // "fell back" means another strategy answered; anything else lost data.
      if (!/fell back/.test(w)) lostData = true;
      warnings.push(w.indexOf(r.key + " ") === 0 ? w : r.key + " " + w);
    });
    r.rows.forEach(function (row) { pending.push(row); priceKeys.push(row.priceKey); });
  });

  var prices = {};
  try { prices = await llamaPrices(priceKeys); }
  catch (e) { lostData = true; warnings.push("EVM price lookup failed: " + e.message); }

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

    var venueBase = (CHAINS[t.chainKey] && CHAINS[t.chainKey].label) || t.chainKey;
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

  return { positions: positions, warnings: warnings, lostData: lostData };
}


/**
 * Venice.ai VVV staking — StakingV2 behind proxy 0x321b7ff7….
 *
 * Staked VVV is represented by sVVV (1:1), and rewards accrue in VVV. Read via
 * `balanceOf` / `pendingRewards` on the proxy.
 */
export async function collectVeniceStaking(proto, wallet) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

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
    lostData = true; warnings.push("Venice staking read failed: " + e.message);
  }
  return { positions: positions, warnings: warnings, lostData: lostData };
}

/**
 * Generic thirdweb StakingWithUnbonding reader (Crestal Nation / NATION, and any other
 * deployment of the same contract). `getStakeInfo` returns staked, rewards and unbonding
 * in the staking token's units; the token itself comes from `STAKING_TOKEN`.
 */
export async function collectUnbondingStaking(proto, wallet) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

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
    lostData = true; warnings.push((proto.label || proto.id) + " read failed: " + e.message);
  }
  return { positions: positions, warnings: warnings, lostData: lostData };
}
