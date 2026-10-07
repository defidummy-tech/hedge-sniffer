// NOTE: every outbound fetch here passes cache:"no-store". Next.js patches the
// global fetch and will otherwise serve the first response forever inside a
// long-running server, freezing prices while the page still looks live.
import { mkPosition } from "../types.mjs";

/**
 * Kamino Finance lending positions (Solana).
 *
 * A Kamino deposit is an "obligation" account owned by the lending program — it is not
 * a token in the wallet, so a balance scan sees nothing. Positions are typically
 * leveraged (a deposit plus a borrow against it), so both legs must be counted or the
 * portfolio overstates what is actually owned.
 *
 * Amounts come back as Kamino "scaled fraction" (Sf) integers, fixed-point with a 2^60
 * denominator. Deposits are denominated in collateral tokens (cTokens) whose exchange
 * rate to the underlying drifts upward as interest accrues, so the cToken amount is NOT
 * the underlying amount — `marketValueSf` is the authoritative figure and is what gets
 * used here.
 */
var API = "https://api.kamino.finance";
var SF = Math.pow(2, 60);

function sfToNumber(v) {
  if (v == null) return 0;
  try {
    // Scale inside BigInt to keep precision, then convert once.
    var scaled = (BigInt(v) * 1000000n) / BigInt(Math.pow(2, 60));
    return Number(scaled) / 1e6;
  } catch (e) {
    return Number(v) / SF;
  }
}

async function jget(url) {
  var r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(url.replace(API, "") + " HTTP " + r.status);
  return r.json();
}

export async function collectKamino(wallet) {
  // Set wherever a fetch failure costs us positions. A collector that catches its
  // own errors and returns an empty list is indistinguishable from "you own
  // nothing here", which is how a total can silently shrink while reporting
  // itself complete.
  var lostData = false;

  var positions = [];
  var warnings = [];

  var markets;
  try { markets = await jget(API + "/kamino-market"); }
  catch (e) { return { positions: positions, warnings: ["Kamino market list failed: " + e.message], lostData: true }; }

  for (var m = 0; m < markets.length; m++) {
    var market = markets[m];
    var obligations, reserveSymbol = {};

    try {
      var both = await Promise.all([
        jget(API + "/kamino-market/" + market.lendingMarket + "/users/" + wallet.address + "/obligations"),
        jget(API + "/kamino-market/" + market.lendingMarket + "/reserves/metrics").catch(function () { return []; }),
      ]);
      obligations = both[0];
      (both[1] || []).forEach(function (r) {
        if (r.reserve) reserveSymbol[r.reserve] = r.liquidityToken || null;
      });
    } catch (e) {
      lostData = true; warnings.push("Kamino " + market.name + " failed: " + e.message);
      continue;
    }

    (obligations || []).forEach(function (ob) {
      var st = ob.state || {};
      var tag = ob.obligationAddress.slice(0, 8);

      (st.deposits || []).forEach(function (d) {
        if (!d.depositedAmount || d.depositedAmount === "0") return;
        var usd = sfToNumber(d.marketValueSf);
        if (usd <= 0.01) return;
        var sym = reserveSymbol[d.depositReserve] || "?";
        positions.push(mkPosition({
          id: "kamino:dep:" + ob.obligationAddress + ":" + d.depositReserve,
          source: "solana", venue: "Kamino (supplied)", kind: "staked",
          symbol: sym, name: sym + " supplied to Kamino",
          // Underlying units implied by Kamino's own valuation; the raw figure is a
          // cToken balance and would understate the position if shown directly.
          quantity: usd, price: 1, usdValue: usd,
          priceSource: "kamino:marketValueSf",
          flags: ["quantity shown in USD - deposit is held as cTokens", "obligation " + tag + "…"],
          meta: { obligation: ob.obligationAddress, reserve: d.depositReserve, market: market.lendingMarket, cTokenAmount: d.depositedAmount, valuation: "ratio" },
        }));
      });

      (st.borrows || []).forEach(function (b) {
        if (!b.borrowedAmountSf || b.borrowedAmountSf === "0") return;
        var usd = sfToNumber(b.marketValueSf);
        if (usd <= 0.01) return;
        var sym = reserveSymbol[b.borrowReserve] || "?";
        // A borrow is a liability: negative value, so leveraged positions net out
        // instead of double-counting the borrowed asset as something owned.
        positions.push(mkPosition({
          id: "kamino:bor:" + ob.obligationAddress + ":" + b.borrowReserve,
          source: "solana", venue: "Kamino (borrowed)", kind: "debt",
          symbol: sym, name: sym + " borrowed from Kamino",
          quantity: -usd, price: 1, usdValue: -usd,
          priceSource: "kamino:marketValueSf",
          flags: ["liability - subtracted from net worth", "obligation " + tag + "…"],
          meta: { obligation: ob.obligationAddress, reserve: b.borrowReserve, market: market.lendingMarket, valuation: "ratio" },
        }));
      });
    });
  }

  return { positions: positions, warnings: warnings, lostData: lostData };
}
