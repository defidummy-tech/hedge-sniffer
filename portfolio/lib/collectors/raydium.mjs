// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";

/**
 * Raydium farm staking.
 *
 * Staked RAY does not appear as a token balance anywhere — the wallet's RAY token
 * account can read ~0 while a large position sits in a farm. The deposit lives in a
 * "ledger" account owned by the farm program, so it is only visible via
 * getProgramAccounts filtered on the owner pubkey.
 *
 * Ledger layout (farm V3/V5):
 *   [0..8)   state (u64)
 *   [8..40)  farm/pool id (Pubkey)
 *   [40..72) owner (Pubkey)      <- the memcmp filter
 *   [72..80) deposited (u64, in the staked token's base units)
 */
var FARMS = [
  { program: "EhhTKczWMGQt46ynNeRX1WfeagwwJd7ufHvCDjRxjo5Q", label: "Raydium Farm V3" },
  { program: "9KEPoZmtHUrBbhWN1v1KWLMkkvwY6WLtAVUCPRtRjP4z", label: "Raydium Farm V5" },
  { program: "FarmqiPv5eAj3j1GMdMCMUGXqPUvmquZtMy86QH6rzhG", label: "Raydium Farm V6" },
];

var RAY_MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
var RAY_DECIMALS = 6;

// The RAY single-sided staking pool. Deposits here are plain RAY, so they can be
// priced directly. Other farms stake LP tokens, which need pool reserves to value.
var RAY_STAKING_POOLS = {
  "4EwbZo8BZXP5313z5A2H11MRBP15M5n6YxfmkjXESKAW": { symbol: "RAY", mint: RAY_MINT, decimals: RAY_DECIMALS },
  "5DFbcYNLLy5SJiBpCCDzNSs7cWCsUbYnCkLXzcPQiKnR": { symbol: "RAY", mint: RAY_MINT, decimals: RAY_DECIMALS },
};

async function rpc(endpoint, method, params) {
  var r = await fetch(endpoint, { cache: "no-store", 
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }),
  });
  if (!r.ok) throw new Error(method + " HTTP " + r.status);
  var j = await r.json();
  if (j.error) throw new Error(method + ": " + j.error.message);
  return j.result;
}

function b58(buf) {
  var A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  var digits = [0];
  for (var i = 0; i < buf.length; i++) {
    var carry = buf[i];
    for (var j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  var out = "";
  for (var k = 0; k < buf.length && buf[k] === 0; k++) out += "1";
  for (var m = digits.length - 1; m >= 0; m--) out += A[digits[m]];
  return out;
}

export async function collectRaydium(wallet, opts) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var o = opts || {};
  var endpoint = o.solanaRpc || process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  var positions = [];
  var warnings = [];
  var found = [];

  for (var i = 0; i < FARMS.length; i++) {
    var farm = FARMS[i];
    try {
      var accs = await rpc(endpoint, "getProgramAccounts", [
        farm.program,
        { encoding: "base64", filters: [{ memcmp: { offset: 40, bytes: wallet.address } }] },
      ]);
      (accs || []).forEach(function (a) {
        var data = Buffer.from(a.account.data[0], "base64");
        if (data.length < 80) return;
        var poolId = b58(data.subarray(8, 40));
        var raw = data.readBigUInt64LE(72);
        if (raw === 0n) return;
        found.push({ farm: farm.label, ledger: a.pubkey, poolId: poolId, raw: raw });
      });
    } catch (e) {
      lostData = true; warnings.push(farm.label + " scan failed: " + e.message);
    }
  }

  if (!found.length) return { positions: positions, warnings: warnings, lostData: lostData };

  var prices = {};
  try { prices = await llamaPrices(["solana:" + RAY_MINT]); }
  catch (e) { lostData = true; warnings.push("RAY price lookup failed: " + e.message); }
  var rayPr = prices["solana:" + RAY_MINT.toLowerCase()] || prices["solana:" + RAY_MINT];

  found.forEach(function (f) {
    var known = RAY_STAKING_POOLS[f.poolId];
    if (known) {
      var amt = Number(f.raw) / Math.pow(10, known.decimals);
      var price = rayPr ? rayPr.price : null;
      positions.push(mkPosition({
        id: "raydium:" + f.ledger,
        source: "solana", venue: "Raydium (staked)", kind: "staked",
        symbol: known.symbol, name: "RAY staked on Raydium",
        quantity: amt, price: price, usdValue: price == null ? null : amt * price,
        bucket: price == null ? "unpriced" : "ok",
        priceSource: rayPr ? rayPr.source : null,
        meta: { farm: f.farm, ledger: f.ledger, poolId: f.poolId },
      }));
    } else {
      // An LP farm: the deposit is an LP token whose value needs the pool's reserves.
      positions.push(mkPosition({
        id: "raydium:" + f.ledger,
        source: "solana", venue: "Raydium (farm)", kind: "lp",
        symbol: "LP", name: "Raydium farm deposit",
        quantity: Number(f.raw) / 1e6, price: null, usdValue: null, bucket: "unpriced",
        flags: ["LP farm deposit - valuing it needs the pool reserves", "pool " + f.poolId],
        meta: { farm: f.farm, ledger: f.ledger, poolId: f.poolId, rawAmount: String(f.raw) },
      }));
    }
  });

  return { positions: positions, warnings: warnings, lostData: lostData };
}
