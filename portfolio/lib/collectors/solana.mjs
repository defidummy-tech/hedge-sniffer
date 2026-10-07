// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { mkPosition } from "../types.mjs";
import { llamaPrices } from "../prices.mjs";
import { classify } from "../spam.mjs";
import { stakedInfo } from "../staked-assets.mjs";

var TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
var TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
var STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";

async function rpc(endpoint, method, params) {
  var r = await fetch(endpoint, { cache: "no-store", 
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }),
  });
  if (!r.ok) throw new Error("solana " + method + " HTTP " + r.status);
  var j = await r.json();
  if (j.error) throw new Error("solana " + method + ": " + j.error.message);
  return j.result;
}

export async function collectSolana(wallet, opts) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var o = opts || {};
  // A paid RPC avoids the 429s the public endpoint returns under any real load.
  var endpoint = o.solanaRpc || process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  var addr = wallet.address;
  var positions = [];
  var warnings = [];
  var priceKeys = ["coingecko:solana"];
  var pending = [];

  // --- Native SOL ---
  try {
    var lamports = await rpc(endpoint, "getBalance", [addr]);
    var sol = (lamports && lamports.value != null ? lamports.value : 0) / 1e9;
    if (sol > 0) pending.push({ mint: null, symbol: "SOL", name: "Solana (native)", quantity: sol, priceKey: "coingecko:solana" });
  } catch (e) { lostData = true; warnings.push("SOL native balance failed: " + e.message); }

  // --- SPL + Token-2022 fungibles ---
  for (var pi = 0; pi < 2; pi++) {
    var program = pi === 0 ? TOKEN_PROGRAM : TOKEN_2022;
    try {
      var res = await rpc(endpoint, "getTokenAccountsByOwner",
        [addr, { programId: program }, { encoding: "jsonParsed" }]);
      (res.value || []).forEach(function (a) {
        var info = a.account.data.parsed.info;
        var amt = parseFloat(info.tokenAmount.uiAmountString || "0");
        if (amt <= 0) return;
        // decimals === 0 && amount === 1 is the NFT signature; handled separately.
        if (info.tokenAmount.decimals === 0 && amt === 1) {
          pending.push({ mint: info.mint, symbol: "NFT", name: null, quantity: 1, priceKey: null, isNft: true });
          return;
        }
        var pk = "solana:" + info.mint;
        pending.push({ mint: info.mint, symbol: null, name: null, quantity: amt, priceKey: pk });
        priceKeys.push(pk);
      });
    } catch (e) { lostData = true; warnings.push((pi === 0 ? "SPL" : "Token-2022") + " discovery failed: " + e.message); }
  }

  // --- Native stake accounts (delegated SOL - invisible to most trackers) ---
  // Stake account layout: [0..4) state, [4..12) rent reserve, [12..44) staker,
  // [44..76) withdrawer. Filtering on the withdraw authority is the ownership test.
  try {
    var stakeAccts = await rpc(endpoint, "getProgramAccounts", [
      STAKE_PROGRAM,
      { encoding: "jsonParsed", filters: [{ memcmp: { offset: 44, bytes: addr } }] },
    ]);
    (stakeAccts || []).forEach(function (sa) {
      var lam = sa.account.lamports || 0;
      if (lam <= 0) return;
      var del = sa.account.data && sa.account.data.parsed && sa.account.data.parsed.info
        && sa.account.data.parsed.info.stake && sa.account.data.parsed.info.stake.delegation;
      pending.push({
        mint: null, symbol: "SOL", name: "SOL staked (native stake account)",
        quantity: lam / 1e9, priceKey: "coingecko:solana",
        forceKind: "staked",
        meta: { stakeAccount: sa.pubkey, validator: del ? del.voter : null },
      });
    });
  } catch (e) { lostData = true; warnings.push("native stake account scan failed: " + e.message); }

  // --- Price everything in one batched call ---
  var prices = {};
  try { prices = await llamaPrices(priceKeys); }
  catch (e) { lostData = true; warnings.push("Solana price lookup failed: " + e.message); }

  pending.forEach(function (t) {
    var pr = t.priceKey ? prices[t.priceKey.toLowerCase()] : null;
    var price = pr ? pr.price : null;
    var symbol = String(t.symbol || (pr && pr.symbol) || (t.mint ? t.mint.slice(0, 6) + "…" : "?")).toUpperCase();
    var usd = price == null ? null : t.quantity * price;

    var sInfo = t.mint ? stakedInfo(t.mint.toLowerCase()) : null;
    var kind = t.forceKind || (sInfo ? sInfo.kind : "spot");

    var cls = t.isNft
      ? { bucket: "unpriced", reasons: ["NFT - not valued"] }
      : classify({ mint: t.mint, symbol: symbol, name: t.name, usdValue: usd },
          { dustUsd: o.dustUsd, denylist: o.denylist, allowlist: o.allowlist });

    var flags = cls.reasons.slice();
    if (sInfo) flags.push(sInfo.note + " (via " + sInfo.via + ")");

    positions.push(mkPosition({
      id: "sol:" + (t.mint || "native") + (t.meta && t.meta.stakeAccount ? ":" + t.meta.stakeAccount : ""),
      source: "solana",
      venue: kind === "staked" ? "Solana (staked)" : "Solana",
      kind: kind, symbol: symbol, name: t.name || (pr && pr.symbol && pr.symbol.toUpperCase() !== symbol ? pr.symbol : null),
      quantity: t.quantity, price: price, usdValue: usd,
      bucket: cls.bucket, flags: flags,
      priceSource: pr ? pr.source : null,
      meta: Object.assign({ mint: t.mint, underlying: sInfo ? sInfo.underlying : null }, t.meta || {}),
    }));
  });

  return { positions: positions, warnings: warnings, lostData: lostData };
}
