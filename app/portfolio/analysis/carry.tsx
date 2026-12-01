"use client";

// What holding the book has cost.
//
// Every other panel on this page measures the portfolio as it stands. This one is the
// only backward-looking section: funding and fees are money that has already left, and
// realised P&L is money that has already been settled. None of it is estimated - it is
// read back from the venue's own record of what was charged.

import { useEffect, useMemo, useState } from "react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";
import { Card, Stat, GOOD, BAD, INK, INK2, INK3, LINE, usd, compact } from "../viz";

type Period = {
  id: string; label: string;
  funding: number; fees: number; realisedPnl: number; net: number; fills: number;
};
type Coin = { coin: string; funding: number; fees: number; realisedPnl: number; net: number };
type Day = { date: string; funding: number; fees: number; realisedPnl: number; net: number; cumulative: number };

export type Carry = {
  periods: Period[];
  byCoin: Coin[];
  series: Day[];
  since: string | null;
  records: { funding: number; fills: number };
  carryRunRateUsd?: number;
  coverage: { venue: string; note: string; pct: number | null };
  warnings?: string[];
  error?: string;
};

function CarryTip(p: any) {
  if (!p.active || !p.payload || !p.payload.length) return null;
  var d = p.payload[0].payload as Day;
  return (
    <div style={{ background: "#121a26", border: "1px solid rgba(255,255,255,.14)", borderRadius: 9, padding: "9px 12px", fontSize: 12 }}>
      <div style={{ color: INK3, fontSize: 10.5, marginBottom: 4 }}>{d.date}</div>
      <div style={{ color: d.cumulative < 0 ? BAD : GOOD, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
        {usd(d.cumulative)} cumulative
      </div>
      <div style={{ color: INK2, fontSize: 11, marginTop: 4 }}>
        funding {usd(d.funding)} · fees {usd(d.fees)}
        {d.realisedPnl !== 0 ? " · realised " + usd(d.realisedPnl) : ""}
      </div>
    </div>
  );
}

// usd() falls back to four decimals below a dollar, which is right for a token price
// and wrong for an amount of money: a 28-cent fee is not "$0.2816". Dollar amounts get
// two decimals, and none at all once cents are noise against the magnitude.
function money(n: number) {
  return usd(n, Math.abs(n) >= 1000 ? 0 : 2);
}

export type Basis = {
  rows: {
    id: string; symbol: string; name: string | null; venue: string;
    quantity: number; valueUsd: number; basisUsd: number; avgCost: number;
    price: number | null; unrealisedUsd: number; unrealisedPct: number | null;
    lots: number; flags: string[];
  }[];
  totals: { valueUsd: number; basisUsd: number; unrealisedUsd: number; unrealisedPct: number | null };
  coverage: { coveredUsd: number; uncoveredUsd: number; totalUsd: number; pct: number; positionsCovered: number };
  orphanLots: { match: string; quantity: number; costUsd: number }[];
  notes: string[];
  method: string;
  configured: boolean;
};

/**
 * What was paid, against what it is worth.
 *
 * The panel leads with coverage rather than with the P&L figure. A cost basis over
 * part of a portfolio looks identical to one over all of it, and the number it
 * produces reads like "how am I doing" when it is really "how am I doing on the part
 * I wrote down" - so the share it speaks for is stated before the result, not after.
 */
export function BasisPanel(props: { basis?: Basis | null }) {
  var b = props.basis;

  if (!b || !b.configured) {
    return (
      <Card
        title="What it cost"
        subtitle="No cost basis recorded yet, so nothing here can say how any of it has performed."
      >
        <p style={{ fontSize: 12, color: INK2, lineHeight: 1.6 }}>
          A chain can prove a token arrived in a wallet. It cannot say whether it was
          bought, earned, airdropped or moved from another wallet of your own, and the
          price at that moment is not on the chain either. So outside Hyperliquid — where
          fills are recorded and the panel above reads them back — cost has to be stated
          rather than derived.
        </p>
        <p style={{ fontSize: 12, color: INK2, lineHeight: 1.6, marginTop: 10 }}>
          Copy <code style={{ color: INK }}>portfolio/config/lots.example.json</code> to{" "}
          <code style={{ color: INK }}>lots.json</code> and add what you paid. One line per
          purchase; several lines for the same asset are averaged, so you can append rather
          than recalculate. It is gitignored, like every other real config in here.
        </p>
      </Card>
    );
  }

  var t = b.totals;
  var up = t.unrealisedUsd >= 0;

  return (
    <Card
      title="What it cost"
      subtitle={
        "Cost basis against present value, for the " + b.coverage.pct.toFixed(0) +
        "% of portfolio value that has lots recorded. " + b.method
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 16 }}>
        <Stat label="Coverage" value={b.coverage.pct.toFixed(0) + "%"} tone="flat"
              sub={b.coverage.positionsCovered + " positions"}
              hint="Everything below speaks for this share of the portfolio and no more." />
        <Stat label="Cost basis" value={money(t.basisUsd)} tone="flat" sub="total paid, covered holdings" />
        <Stat label="Value now" value={money(t.valueUsd)} tone="flat" sub="same holdings, today" />
        <Stat label="Unrealised" value={money(t.unrealisedUsd)} tone={up ? "good" : "bad"}
              sub={t.unrealisedPct == null ? "" : (t.unrealisedPct >= 0 ? "+" : "") + t.unrealisedPct.toFixed(1) + "% on cost"} />
        <Stat label="Not covered" value={money(b.coverage.uncoveredUsd)} tone="flat"
              sub="no lots recorded"
              hint="These positions contribute nothing to the figures on the left — they are not treated as free." />
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .8 }}>
              <th style={{ textAlign: "left", padding: "6px 10px 8px 0" }}>Holding</th>
              <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Avg cost</th>
              <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Basis</th>
              <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Value</th>
              <th style={{ textAlign: "right", padding: "6px 0 8px 10px" }}>Unrealised</th>
            </tr>
          </thead>
          <tbody>
            {b.rows.map(function (r) {
              return (
                <tr key={r.id} style={{ borderTop: "1px solid " + LINE }}>
                  <td style={{ padding: "7px 10px 7px 0" }}>
                    <span style={{ color: INK }}>{r.symbol}</span>
                    <span style={{ color: INK3, fontSize: 10.5, marginLeft: 7 }}>{r.venue}</span>
                    {r.flags.map(function (f, i) {
                      return <div key={i} style={{ color: BAD, fontSize: 10.5, marginTop: 3, maxWidth: 520, lineHeight: 1.45 }}>! {f}</div>;
                    })}
                  </td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: INK2, fontFamily: "ui-monospace, monospace" }}>{usd(r.avgCost)}</td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: INK2, fontFamily: "ui-monospace, monospace" }}>{money(r.basisUsd)}</td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: INK, fontFamily: "ui-monospace, monospace" }}>{money(r.valueUsd)}</td>
                  <td style={{ padding: "7px 0 7px 10px", textAlign: "right", color: r.unrealisedUsd >= 0 ? GOOD : BAD, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
                    {money(r.unrealisedUsd)}
                    {r.unrealisedPct != null && (
                      <div style={{ color: INK3, fontSize: 10.5, fontWeight: 400 }}>
                        {(r.unrealisedPct >= 0 ? "+" : "") + r.unrealisedPct.toFixed(1)}%
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {b.orphanLots.length > 0 && (
        <p style={{ fontSize: 11, color: BAD, marginTop: 12, lineHeight: 1.5 }}>
          {b.orphanLots.length} recorded lot{b.orphanLots.length > 1 ? "s" : ""} matched no
          current holding ({b.orphanLots.map(function (o) { return o.match; }).join(", ")}).
          Either the position was sold, or the symbol is a typo — this file is the only
          input here, so neither can be detected any other way.
        </p>
      )}
    </Card>
  );
}

export function CarryPanel(props: { positions?: { source?: string; bucket: string; usdValue: number | null }[] }) {
  var [carry, setCarry] = useState<Carry | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [loading, setLoading] = useState(true);

  useEffect(function () {
    var dead = false;
    fetch("/api/carry")
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (dead) return;
        if (j.error) setErr(j.error); else setCarry(j);
      })
      .catch(function (e) { if (!dead) setErr(String(e.message || e)); })
      .finally(function () { if (!dead) setLoading(false); });
    return function () { dead = true; };
  }, []);

  // Coverage is computed here rather than server-side: the page already holds every
  // position, so asking the carry endpoint for it would mean a second full collection
  // to learn a number we can derive for free.
  var coveredPct = useMemo(function () {
    var ps = props.positions || [];
    if (!ps.length) return null;
    var total = 0, covered = 0;
    ps.forEach(function (p) {
      if (p.bucket !== "ok" || p.usdValue == null) return;
      total += p.usdValue;
      if (p.source === "hyperliquid") covered += p.usdValue;
    });
    return total > 0 ? covered / total * 100 : null;
  }, [props.positions]);

  if (loading) {
    return <Card title="What it has cost to hold"><p style={{ color: INK3, fontSize: 12 }}>Reading the ledger…</p></Card>;
  }
  if (err || !carry) {
    return (
      <Card title="What it has cost to hold">
        <p style={{ color: BAD, fontSize: 12 }}>{err || "no ledger"}</p>
        <p style={{ color: INK3, fontSize: 11.5, marginTop: 6 }}>
          Run <code>node scripts/carry.mjs</code> once to build it.
        </p>
      </Card>
    );
  }
  if (!carry.records.funding && !carry.records.fills) {
    return (
      <Card title="What it has cost to hold" subtitle="No funding or fill history recorded yet.">
        <p style={{ color: INK3, fontSize: 11.5 }}>
          Run <code>node scripts/carry.mjs</code> to fetch it. The first sync walks the
          whole history; later ones are near-instant.
        </p>
      </Card>
    );
  }

  var p90 = carry.periods.filter(function (p) { return p.id === "90d"; })[0];
  var pAll = carry.periods.filter(function (p) { return p.id === "all"; })[0];
  var rate = carry.carryRunRateUsd;

  return (
    <>
      <Card
        title="What it has cost to hold"
        subtitle={
          "Funding and fees are money already gone; realised P&L is money already settled. " +
          "All of it read back from the venue rather than estimated, over " +
          carry.records.funding.toLocaleString() + " funding records and " +
          carry.records.fills.toLocaleString() + " fills since " + carry.since + ". " +
          carry.coverage.note
        }
      >
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 18 }}>
          <Stat label="Funding, 90 days" value={money(p90.funding)} tone={p90.funding < 0 ? "bad" : "good"}
                sub={p90.funding < 0 ? "paid to hold" : "received"} />
          <Stat label="Fees, 90 days" value={money(p90.fees)} tone="flat" sub={p90.fills + " fills"} />
          <Stat label="Carry run-rate" value={rate == null ? "—" : money(rate) + "/yr"}
                tone={rate != null && rate < 0 ? "bad" : "flat"}
                sub="funding + fees, annualised"
                hint="The 90-day window scaled to a year. Excludes realised P&L, which is a trading result rather than a cost of holding." />
          <Stat label="Realised, all time" value={money(pAll.realisedPnl)}
                tone={pAll.realisedPnl < 0 ? "bad" : "good"} sub="closed positions only" />
          <Stat label="Lifetime net" value={money(pAll.net)} tone={pAll.net < 0 ? "bad" : "good"}
                sub="realised − funding − fees"
                hint="What the Hyperliquid book has actually produced since the first record, after everything it cost to run." />
          {coveredPct != null && (
            <Stat label="Coverage" value={coveredPct.toFixed(0) + "%"} tone="flat"
                  sub="of portfolio value"
                  hint="Hyperliquid only. On-chain spot and brokerage holdings publish no funding or fee feed." />
          )}
        </div>

        <div style={{ height: 230 }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={carry.series} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="carryUp" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={GOOD} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={GOOD} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={LINE} vertical={false} />
              <XAxis dataKey="date" tick={{ fill: INK3, fontSize: 10 }} minTickGap={40} tickLine={false} axisLine={false} />
              <YAxis tick={{ fill: INK3, fontSize: 10 }} tickFormatter={compact} tickLine={false} axisLine={false} width={54} />
              <ReferenceLine y={0} stroke="rgba(255,255,255,.22)" />
              <Tooltip content={<CarryTip />} />
              <Area type="monotone" dataKey="cumulative" stroke={GOOD} strokeWidth={1.6} fill="url(#carryUp)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <p style={{ fontSize: 11, color: INK3, marginTop: 8, lineHeight: 1.5 }}>
          Cumulative funding, fees and realised P&L together. The slope is what matters:
          a steady decline is carry bleeding out, while the steps are positions being
          closed. Note that this is the record of the Hyperliquid book alone and says
          nothing about the rest of the portfolio.
        </p>
      </Card>

      <Card
        title="Where it went"
        subtitle="Per market, over everything recorded. Ranked by net, so the markets that
                  have cost the most sit at the top — funding and fees are certain, realised
                  P&L is the part that was a decision."
      >
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .8 }}>
                <th style={{ textAlign: "left", padding: "6px 10px 8px 0" }}>Market</th>
                <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Funding</th>
                <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Fees</th>
                <th style={{ textAlign: "right", padding: "6px 10px 8px" }}>Realised</th>
                <th style={{ textAlign: "right", padding: "6px 0 8px 10px" }}>Net</th>
              </tr>
            </thead>
            <tbody>
              {carry.byCoin.slice(0, 18).map(function (c) {
                return (
                  <tr key={c.coin} style={{ borderTop: "1px solid " + LINE }}>
                    <td style={{ padding: "7px 10px 7px 0", color: INK }}>{c.coin}</td>
                    <td style={{ padding: "7px 10px", textAlign: "right", color: c.funding < 0 ? BAD : GOOD, fontFamily: "ui-monospace, monospace" }}>{money(c.funding)}</td>
                    <td style={{ padding: "7px 10px", textAlign: "right", color: INK2, fontFamily: "ui-monospace, monospace" }}>{money(c.fees)}</td>
                    <td style={{ padding: "7px 10px", textAlign: "right", color: c.realisedPnl < 0 ? BAD : GOOD, fontFamily: "ui-monospace, monospace" }}>{money(c.realisedPnl)}</td>
                    <td style={{ padding: "7px 0 7px 10px", textAlign: "right", color: c.net < 0 ? BAD : GOOD, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>{money(c.net)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {carry.byCoin.length > 18 && (
          <p style={{ fontSize: 11, color: INK3, marginTop: 10 }}>
            Showing the 18 worst of {carry.byCoin.length} markets traded.
          </p>
        )}
        {carry.warnings && carry.warnings.length > 0 && (
          <div style={{ marginTop: 12, fontSize: 11, color: BAD }}>
            {carry.warnings.map(function (w, i) { return <div key={i}>! {w}</div>; })}
          </div>
        )}
      </Card>
    </>
  );
}
