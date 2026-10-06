"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  Card, Stat, Bars, Composition, ValueChart, Segmented,
  SERIES, MAG, GOOD, BAD, INK, INK2, INK3, SURFACE, LINE,
  usd, compact, pct, qty,
} from "./viz";

type Position = {
  id: string; source: string; venue: string; kind: string;
  symbol: string; name: string | null;
  quantity: number; price: number | null; usdValue: number | null;
  bucket: string; flags: string[]; priceSource: string | null;
  meta: Record<string, any>;
  assetClass: string; liquidity: string; sector: string; region: string; underlying: string;
  account: string;
  change24hPct: number | null; change24hUsd: number | null;
};
type Snapshot = {
  generatedAt: string; totalUsd: number;
  incomplete?: boolean; failedSources?: string[];
  subtotals: Record<string, number>;
  byKind: Record<string, number>; byVenue: Record<string, number>;
  byAssetClass: Record<string, number>; byLiquidity: Record<string, number>;
  bySector: Record<string, number>; byRegion: Record<string, number>;
  byUnderlying: Record<string, number>;
  byAccount: Record<string, number>;
  concentration: { hhi: number; effectiveHoldings: number; top1Pct: number; top5Pct: number };
  change24hUsd?: number; change24hPct?: number; change24hCoveragePct?: number;
  history?: { basis: string; note: string; days: number; series: { t: number; value: number }[];
              coverage: { trackedUsd: number; untrackedUsd: number; pct: number; untrackedPositions: any[] } } | null;
  measured?: { points: { t: number; value: number; date: string }[]; firstDate: string | null; days: number };
  positions: Position[]; warnings: string[];
  sources: { name: string; ok: boolean; count: number; partial?: boolean; error?: string }[];
  error?: string;
};

function ageLabel(iso: string) {
  var secs = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (secs < 60) return "updated " + secs + "s ago";
  var m = Math.floor(secs / 60);
  if (m < 60) return "updated " + m + "m ago";
  return "updated " + Math.floor(m / 60) + "h ago";
}

function entries(o: Record<string, number> | undefined) {
  return Object.entries(o || {}).map(function (e) { return { label: e[0], value: e[1] }; })
    .sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); });
}

export default function PortfolioPage() {
  var [snap, setSnap] = useState<Snapshot | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [loading, setLoading] = useState(true);
  var [bucket, setBucket] = useState("ok");
  var [sortKey, setSortKey] = useState("usdValue");
  var [groupMode, setGroupMode] = useState("none");
  var [breakdown, setBreakdown] = useState("underlying");
  var [autoRefresh, setAutoRefresh] = useState(true);
  var [, setTick] = useState(0);

  // A background poll must not blank the page or disable the controls, so a quiet
  // refresh leaves `loading` alone and only swaps the data in when it arrives.
  function load(refresh?: boolean, quiet?: boolean) {
    if (!quiet) { setLoading(true); setErr(null); }
    return fetch("/api/portfolio" + (refresh ? "?refresh=1" : ""))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.error) { if (!quiet) { setErr(j.error); setSnap(null); } }
        else { setSnap(j); setErr(null); }
      })
      .catch(function (e) { if (!quiet) setErr(String(e.message || e)); })
      .finally(function () { if (!quiet) setLoading(false); });
  }
  useEffect(function () {
    // Honour ?refresh=1 on the page URL too — it reads as "force a re-collect",
    // and silently serving the cache instead is a trap worth not leaving in.
    var force = typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("refresh") === "1";
    load(force);
  }, []);

  // Live polling. Paused while the tab is hidden — a dashboard sitting in a background
  // tab should not keep nine upstreams busy — and resumed on return if data is stale.
  useEffect(function () {
    if (!autoRefresh) return;
    var INTERVAL = 60000;
    var timer = window.setInterval(function () {
      // Read the cache, do NOT force. Forcing on a timer means the server never
      // serves a cached result and collects back-to-back forever; with several
      // tabs open that compounds until every request takes minutes.
      if (document.visibilityState === "visible") load(false, true);
    }, INTERVAL);
    function onVisible() {
      if (document.visibilityState !== "visible") return;
      var age = snap ? Date.now() - Date.parse(snap.generatedAt) : Infinity;
      if (age > INTERVAL) load(false, true);
    }
    document.addEventListener("visibilitychange", onVisible);
    return function () {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [autoRefresh, snap]);

  // Re-render once a second so the "updated Ns ago" label actually counts.
  useEffect(function () {
    var t = window.setInterval(function () { setTick(function (n) { return n + 1; }); }, 1000);
    return function () { window.clearInterval(t); };
  }, []);

  var buckets = useMemo(function () {
    var g: Record<string, Position[]> = {};
    (snap ? snap.positions : []).forEach(function (p) { (g[p.bucket] = g[p.bucket] || []).push(p); });
    return g;
  }, [snap]);

  var rows = useMemo(function () {
    var r = (buckets[bucket] || []).slice();
    r.sort(function (a, b) {
      if (sortKey === "change") return (b.change24hPct || -999) - (a.change24hPct || -999);
      if (sortKey === "symbol") return a.symbol.localeCompare(b.symbol);
      if (sortKey === "venue") return a.venue.localeCompare(b.venue);
      return Math.abs(b.usdValue || 0) - Math.abs(a.usdValue || 0);
    });
    return r;
  }, [buckets, bucket, sortKey]);

  var grouped = useMemo(function () {
    if (groupMode === "none") return [{ key: "", rows: rows }];
    var g: Record<string, Position[]> = {};
    rows.forEach(function (p) {
      var k = groupMode === "venue" ? p.venue
            : groupMode === "class" ? p.assetClass
            : groupMode === "account" ? p.account : p.liquidity;
      (g[k] = g[k] || []).push(p);
    });
    return Object.entries(g).map(function (e) { return { key: e[0], rows: e[1] }; })
      .sort(function (a, b) {
        var av = a.rows.reduce(function (s, p) { return s + Math.abs(p.usdValue || 0); }, 0);
        var bv = b.rows.reduce(function (s, p) { return s + Math.abs(p.usdValue || 0); }, 0);
        return bv - av;
      });
  }, [rows, groupMode]);

  var perps = useMemo(function () {
    return (snap ? snap.positions : []).filter(function (p) { return p.kind === "perp"; })
      .sort(function (a, b) { return (b.meta.notionalUsd || 0) - (a.meta.notionalUsd || 0); });
  }, [snap]);

  var attention = useMemo(function () {
    return (snap ? snap.positions : []).filter(function (p) {
      return p.bucket === "unverified" || p.flags.some(function (f) { return /^REVIEW/.test(f); });
    });
  }, [snap]);

  var totals = useMemo(function () {
    if (!snap) return null;
    var ok = snap.positions.filter(function (p) { return p.bucket === "ok" && p.usdValue != null; });
    var gross = ok.filter(function (p) { return (p.usdValue as number) > 0; }).reduce(function (a, b) { return a + (b.usdValue as number); }, 0);
    var debt = ok.filter(function (p) { return (p.usdValue as number) < 0; }).reduce(function (a, b) { return a + (b.usdValue as number); }, 0);
    var notional = perps.reduce(function (a, b) { return a + (b.meta.notionalUsd || 0); }, 0);
    var liquid = (snap.byLiquidity || {})["Liquid"] || 0;
    var h = snap.history;
    var hist = h && h.series.length > 1
      ? (h.series[h.series.length - 1].value / h.series[0].value - 1) * 100 : null;
    return { gross: gross, debt: debt, notional: notional, liquid: liquid, hist: hist };
  }, [snap, perps]);

  var BG = "#06090f";

  return (
    <main style={{ padding: "22px 18px 70px", maxWidth: 1480, margin: "0 auto", background: BG, color: INK }}>
      <header style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", marginBottom: 20 }}>
        <h1 style={{ fontSize: 19, fontWeight: 650, letterSpacing: .2 }}>Portfolio</h1>
        <a href="/portfolio/analysis" style={{ fontSize: 12, color: "#00e5ff", textDecoration: "none" }}>Analysis →</a>
        <span style={{ color: INK3, fontSize: 11.5, fontFamily: "ui-monospace, monospace" }}>
          {snap ? new Date(snap.generatedAt).toLocaleString() : "—"}
        </span>
        {snap && (
          <span style={{ fontSize: 11, color: INK3, display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{
              width: 7, height: 7, borderRadius: "50%",
              background: autoRefresh ? GOOD : INK3,
              boxShadow: autoRefresh ? "0 0 0 3px rgba(25,158,112,.15)" : "none",
            }} />
            {ageLabel(snap.generatedAt)}
          </span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          {snap && (
            <span style={{ fontSize: 11, color: INK3 }}>
              {snap.sources.filter(function (s) { return s.ok; }).length}/{snap.sources.length} sources
            </span>
          )}
          <button onClick={function () { setAutoRefresh(!autoRefresh); }}
            title={autoRefresh ? "Live updates on — polling every 60s while this tab is visible" : "Live updates paused"}
            style={{
              background: "transparent", color: autoRefresh ? GOOD : INK3,
              border: "1px solid " + LINE, borderRadius: 8, padding: "7px 12px",
              fontSize: 11.5, cursor: "pointer",
            }}>
            {autoRefresh ? "Live" : "Paused"}
          </button>
          <button onClick={function () { load(true); }} disabled={loading}
            style={{
              background: "transparent", color: loading ? INK3 : "#00e5ff",
              border: "1px solid " + (loading ? LINE : "rgba(0,229,255,.35)"),
              borderRadius: 8, padding: "7px 15px", fontSize: 12, cursor: loading ? "wait" : "pointer",
            }}>
            {loading ? "Collecting…" : "Refresh"}
          </button>
        </div>
      </header>

      {err && (
        <div style={{ background: "rgba(230,103,103,.1)", border: "1px solid rgba(230,103,103,.4)", borderRadius: 11, padding: 16, color: "#ff9b9b", fontSize: 13 }}>
          Collection failed: {err}
        </div>
      )}
      {loading && !snap && <p style={{ color: INK3, fontSize: 13 }}>Reading wallets, contracts, lending protocols and price feeds…</p>}

      {snap && totals && (
        <>
          {/* ── Hero + value chart ───────────────────────────────────── */}
          <div style={{ display: "grid", gridTemplateColumns: "minmax(260px,1fr) minmax(420px,2.3fr)", gap: 14, marginBottom: 14, alignItems: "stretch" }}>
            <Card pad={20}>
              <div style={{ fontSize: 10.5, color: INK3, textTransform: "uppercase", letterSpacing: 1, marginBottom: 7 }}>Net worth</div>
              <div style={{ fontSize: 38, fontWeight: 680, letterSpacing: -1, fontFamily: "ui-monospace, monospace", lineHeight: 1,
                             color: snap.incomplete ? "#e6a23c" : INK }}>
                {usd(snap.totalUsd, 0)}
              </div>
              {snap.incomplete && (
                <div style={{ marginTop: 9, background: "rgba(230,162,60,.12)", border: "1px solid rgba(230,162,60,.45)",
                              borderRadius: 8, padding: "8px 11px", fontSize: 11.5, color: "#e6a23c", lineHeight: 1.5 }}>
                  <strong>Incomplete.</strong> {(snap.failedSources || []).join(", ")} did not report, so
                  whatever they hold is missing from this figure — it is too low, not merely uncertain.
                </div>
              )}
              {snap.change24hUsd != null && (
                <div style={{ marginTop: 10, fontSize: 13.5, color: snap.change24hUsd >= 0 ? GOOD : BAD, fontFamily: "ui-monospace, monospace" }}>
                  {snap.change24hUsd >= 0 ? "▲" : "▼"} {usd(Math.abs(snap.change24hUsd), 0)} ({pct(snap.change24hPct)}) <span style={{ color: INK3 }}>24h</span>
                </div>
              )}
              <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid " + LINE, display: "grid", gap: 8, fontSize: 12 }}>
                <div style={{ display: "flex" }}><span style={{ color: INK2 }}>Gross assets</span>
                  <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace" }}>{usd(totals.gross, 0)}</span></div>
                {totals.debt < 0 && (
                  <div style={{ display: "flex" }}><span style={{ color: INK2 }}>Borrowed</span>
                    <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace", color: BAD }}>{usd(totals.debt, 0)}</span></div>
                )}
                <div style={{ display: "flex" }}><span style={{ color: INK2 }}>Perp notional</span>
                  <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace" }}>{usd(totals.notional, 0)}</span></div>
                <div style={{ display: "flex" }}><span style={{ color: INK2 }}>Positions</span>
                  <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace" }}>{(buckets.ok || []).length}</span></div>
              </div>
            </Card>

            <Card
              title="Portfolio value"
              subtitle={snap.history ? snap.history.note : undefined}
              right={snap.history ? <span style={{ fontSize: 11, color: INK3 }}>
                {snap.history.coverage.pct.toFixed(0)}% of value tracked
              </span> : null}>
              {snap.history
                ? <ValueChart series={snap.history.series}
                    measured={snap.measured && snap.measured.points.length > 1 ? snap.measured.points : undefined} />
                : <div style={{ color: INK3, fontSize: 12.5, padding: "50px 0", textAlign: "center" }}>History unavailable.</div>}
              {snap.measured && snap.measured.days > 0 && (
                <div style={{ marginTop: 10, fontSize: 11, color: INK3, display: "flex", gap: 16, flexWrap: "wrap" }}>
                  <span><span style={{ display: "inline-block", width: 9, height: 2, background: GOOD, verticalAlign: "middle", marginRight: 6 }} />reconstructed from price history</span>
                  {snap.measured.days > 1 && <span><span style={{ display: "inline-block", width: 9, height: 2, background: SERIES[3], verticalAlign: "middle", marginRight: 6 }} />actually recorded ({snap.measured.days} days)</span>}
                  {snap.measured.days <= 1 && <span>Recording started today — the measured line appears once there are two days.</span>}
                </div>
              )}
            </Card>
          </div>

          {/* ── Metric tiles ─────────────────────────────────────────── */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(152px,1fr))", gap: 12, marginBottom: 14 }}>
            <Stat label={(snap.history ? snap.history.days : 90) + "-day change"}
              value={totals.hist == null ? "—" : pct(totals.hist, 1)}
              tone={totals.hist == null ? "flat" : totals.hist >= 0 ? "good" : "bad"}
              sub="constant holdings" hint="What today's positions would have been worth then" />
            <Stat label="Liquid now" value={usd(totals.liquid, 0)}
              sub={(totals.liquid / snap.totalUsd * 100).toFixed(0) + "% of net worth"}
              hint="Excludes staked, locked, LP and margin" />
            <Stat label="Effective holdings" value={snap.concentration.effectiveHoldings.toFixed(1)}
              sub={"HHI " + snap.concentration.hhi.toFixed(3)}
              hint="1/HHI — how many equally-sized positions this is equivalent to" />
            <Stat label="Largest position" value={snap.concentration.top1Pct.toFixed(1) + "%"}
              sub={"top 5 = " + snap.concentration.top5Pct.toFixed(0) + "%"} />
            <Stat label="Perp leverage" value={totals.notional ? (totals.notional / (snap.byKind.perp || 1)).toFixed(2) + "×" : "—"}
              sub={compact(totals.notional) + " notional"} hint="Notional divided by margin + unrealised PnL" />
            <Stat label="Borrowed" value={usd(Math.abs(totals.debt), 0)}
              tone={totals.debt < 0 ? "bad" : "flat"}
              sub={totals.debt < 0 ? (Math.abs(totals.debt) / totals.gross * 100).toFixed(1) + "% of gross" : "none"} />
          </div>

          {/* ── Composition + breakdowns ─────────────────────────────── */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(390px,1fr))", gap: 14, marginBottom: 14, alignItems: "start" }}>
            <Card title="What you own" subtitle="By economic exposure, not by where it is held — tokenised equity counts as equity.">
              <Composition data={entries(snap.byAssetClass).filter(function (d) { return d.value > 0; })} />
            </Card>

            <Card title="Exposure breakdown"
              right={<Segmented value={breakdown} onChange={setBreakdown} options={[
                { k: "underlying", label: "Underlying" }, { k: "account", label: "Account" },
                { k: "venue", label: "Venue" }, { k: "sector", label: "Sector" },
              ]} />}
              subtitle={breakdown === "underlying"
                ? "The same bet can sit in three places at once — a broker, a token and a perp. Grouped here, it reads as one."
                : breakdown === "account"
                ? "Which wallet or brokerage each holding sits in."
                : undefined}>
              <Bars limit={11} data={entries(
                breakdown === "underlying" ? snap.byUnderlying :
                breakdown === "account" ? snap.byAccount :
                breakdown === "venue" ? snap.byVenue : snap.bySector
              )} />
            </Card>
          </div>

          {/* ── Perps ────────────────────────────────────────────────── */}
          {perps.length > 0 && (
            <Card title="Open perpetuals"
              subtitle="Value is margin + unrealised PnL. Notional is the exposure that moves with price — it is far larger, and it is what liquidation is measured against."
              pad={18}>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 760 }}>
                  <thead>
                    <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
                      <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Market</th>
                      <th style={{ textAlign: "left", padding: "0 10px 9px" }}>Side</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Size</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Entry</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Mark</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Notional</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Unreal. PnL</th>
                      <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Liq. price</th>
                      <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>To liq.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {perps.map(function (p) {
                      var m = p.meta;
                      var liq = m.liquidationPx;
                      var toLiq = liq && p.price ? Math.abs(p.price - liq) / p.price * 100 : null;
                      var pnl = m.unrealizedPnl || 0;
                      return (
                        <tr key={p.id} style={{ borderTop: "1px solid " + LINE }}>
                          <td style={{ padding: "9px 10px 9px 0" }}>
                            <span style={{ fontWeight: 600 }}>{p.symbol}</span>
                            <span style={{ color: INK3, fontSize: 10.5, marginLeft: 7 }}>{m.dex}</span>
                          </td>
                          <td style={{ padding: "9px 10px" }}>
                            <span style={{ color: m.side === "long" ? GOOD : BAD, fontSize: 11.5 }}>
                              {m.side} {m.leverage}×
                            </span>
                          </td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{qty(p.quantity)}</td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>{usd(m.entryPx)}</td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>{usd(p.price)}</td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{usd(m.notionalUsd, 0)}</td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: pnl >= 0 ? GOOD : BAD }}>
                            {usd(pnl, 0)}
                          </td>
                          <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>{liq ? usd(liq) : "—"}</td>
                          <td style={{ padding: "9px 0 9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: toLiq == null ? INK3 : toLiq < 15 ? BAD : toLiq < 30 ? SERIES[3] : INK2 }}>
                            {toLiq == null ? "—" : toLiq.toFixed(0) + "%"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* ── Attention ────────────────────────────────────────────── */}
          {attention.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <Card title="Needs your eyes"
                subtitle="Excluded from the total, or priced against an instrument worth confirming.">
                {attention.map(function (p) {
                  return (
                    <div key={p.id} style={{ marginBottom: 11, paddingBottom: 11, borderBottom: "1px solid " + LINE }}>
                      <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 13 }}>
                        {qty(p.quantity)} {p.symbol}
                        <span style={{ color: INK3, fontWeight: 400 }}> · {p.venue}</span>
                        {p.bucket === "unverified" && <span style={{ color: BAD, fontSize: 11, marginLeft: 9 }}>not counted</span>}
                      </div>
                      {p.flags.map(function (f, i) {
                        return <div key={i} style={{ color: INK2, fontSize: 11.5, marginTop: 3, lineHeight: 1.5 }}>— {f}</div>;
                      })}
                    </div>
                  );
                })}
              </Card>
            </div>
          )}

          {/* ── Holdings table (also the accessible table view) ───────── */}
          <div style={{ marginTop: 14 }}>
            <Card pad={0}>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", padding: "15px 18px", borderBottom: "1px solid " + LINE }}>
                <Segmented value={bucket} onChange={setBucket} options={[
                  { k: "ok", label: "Holdings " + ((buckets.ok || []).length) },
                  { k: "dust", label: "Dust " + ((buckets.dust || []).length) },
                  { k: "unpriced", label: "Unpriced " + ((buckets.unpriced || []).length) },
                  { k: "spam", label: "Quarantined " + ((buckets.spam || []).length) },
                ]} />
                <div style={{ marginLeft: "auto", display: "flex", gap: 10, alignItems: "center" }}>
                  <span style={{ fontSize: 11, color: INK3 }}>group</span>
                  <Segmented value={groupMode} onChange={setGroupMode} options={[
                    { k: "none", label: "Flat" }, { k: "account", label: "Account" },
                    { k: "class", label: "Class" }, { k: "venue", label: "Venue" },
                  ]} />
                  <span style={{ fontSize: 11, color: INK3 }}>sort</span>
                  <Segmented value={sortKey} onChange={setSortKey} options={[
                    { k: "usdValue", label: "Value" }, { k: "change", label: "24h" }, { k: "symbol", label: "A–Z" },
                  ]} />
                </div>
              </div>

              {bucket === "spam" && (
                <p style={{ color: INK2, fontSize: 12, padding: "13px 18px 0", lineHeight: 1.6, margin: 0 }}>
                  Unsolicited airdrops imitating real tokens, plus contracts you flagged. Several spell their
                  ticker with Cyrillic lookalikes and carry a &ldquo;claim&rdquo; URL. <strong style={{ color: "#ff9b9b" }}>Do not
                  interact with these</strong> — approving one is how wallets get drained. Never counted.
                </p>
              )}

              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 880 }}>
                  <thead>
                    <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7, background: "rgba(255,255,255,.02)" }}>
                      <th style={{ textAlign: "left", padding: "9px 14px" }}>Asset</th>
                      <th style={{ textAlign: "left", padding: "9px 8px" }}>Class</th>
                      <th style={{ textAlign: "left", padding: "9px 8px" }}>Liquidity</th>
                      <th style={{ textAlign: "right", padding: "9px 8px" }}>Quantity</th>
                      <th style={{ textAlign: "right", padding: "9px 8px" }}>Price</th>
                      <th style={{ textAlign: "right", padding: "9px 8px" }}>24h</th>
                      <th style={{ textAlign: "right", padding: "9px 8px" }}>Value</th>
                      <th style={{ textAlign: "right", padding: "9px 8px" }}>Weight</th>
                      <th style={{ textAlign: "left", padding: "9px 14px" }}>Venue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouped.map(function (g) {
                      var sub = g.rows.reduce(function (a, b) { return a + (b.usdValue || 0); }, 0);
                      return (
                        <Fragment key={"g-" + (g.key || "flat")}>
                          {g.key && (
                            <tr key={"h-" + g.key}>
                              <td colSpan={9} style={{ padding: "11px 14px 7px", background: "rgba(255,255,255,.025)", borderTop: "1px solid " + LINE }}>
                                <span style={{ fontSize: 11, color: INK2, textTransform: "uppercase", letterSpacing: .8, fontWeight: 600 }}>{g.key}</span>
                                <span style={{ fontSize: 11.5, color: INK3, marginLeft: 11, fontFamily: "ui-monospace, monospace" }}>
                                  {usd(sub, 0)} · {g.rows.length}
                                </span>
                              </td>
                            </tr>
                          )}
                          {g.rows.map(function (p) {
                            var w = snap.totalUsd ? (p.usdValue || 0) / snap.totalUsd * 100 : 0;
                            return (
                              <tr key={p.id} style={{ borderTop: "1px solid " + LINE }}>
                                <td style={{ padding: "9px 14px", maxWidth: 290 }}>
                                  <div style={{ fontWeight: 600 }}>{p.symbol}</div>
                                  {p.name && <div style={{ color: INK3, fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>}
                                  {p.flags.map(function (f, i) {
                                    return <div key={i} style={{ color: /^REVIEW|NOT valued|denylisted|homoglyph|url-in-name|promises/.test(f) ? "#e6a23c" : INK3, fontSize: 10.5, marginTop: 2, lineHeight: 1.45 }}>— {f}</div>;
                                  })}
                                </td>
                                <td style={{ padding: "9px 8px", color: INK2, fontSize: 11.5 }}>{p.assetClass}</td>
                                <td style={{ padding: "9px 8px", color: INK3, fontSize: 11.5 }}>{p.liquidity}</td>
                                <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{qty(p.quantity)}</td>
                                <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>{p.price == null ? "—" : usd(p.price)}</td>
                                <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: p.change24hPct == null ? INK3 : p.change24hPct >= 0 ? GOOD : BAD }}>
                                  {p.change24hPct == null ? "—" : pct(p.change24hPct, 1)}
                                </td>
                                <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>{usd(p.usdValue)}</td>
                                <td style={{ padding: "9px 8px", textAlign: "right", color: INK3, fontFamily: "ui-monospace, monospace" }}>{w ? w.toFixed(1) + "%" : "—"}</td>
                                <td style={{ padding: "9px 14px", color: INK3, fontSize: 11.5 }}>
                                  {p.venue}
                                  {p.priceSource && <div style={{ color: "#44506a", fontSize: 10 }}>{p.priceSource}</div>}
                                </td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                    {!rows.length && <tr><td colSpan={9} style={{ padding: 26, textAlign: "center", color: INK3 }}>Nothing in this bucket.</td></tr>}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>

          {/* ── Provenance ───────────────────────────────────────────── */}
          <div style={{ marginTop: 14 }}>
            <Card title="Sources"
              subtitle="Every figure traces to the feed that produced it. A source that fails is reported as failed, never as zero.">
              <div style={{ display: "flex", gap: 9, flexWrap: "wrap" }}>
                {snap.sources.map(function (s) {
                  var c = s.ok ? (s.partial ? SERIES[3] : GOOD) : BAD;
                  return (
                    <div key={s.name} title={s.error || ""}
                      style={{ border: "1px solid " + LINE, borderRadius: 8, padding: "6px 11px", fontSize: 11.5 }}>
                      <span style={{ color: c, marginRight: 7 }}>●</span>
                      <span style={{ color: INK2 }}>{s.name}</span>
                      <span style={{ color: INK3, marginLeft: 8 }}>{s.count}</span>
                    </div>
                  );
                })}
              </div>
              {snap.history && snap.history.coverage.untrackedPositions.length > 0 && (
                <p style={{ fontSize: 11.5, color: INK3, marginTop: 12, lineHeight: 1.6 }}>
                  {compact(snap.history.coverage.untrackedUsd)} of value has no usable price history and is excluded from the chart.
                </p>
              )}
              {snap.warnings.length > 0 && (
                <ul style={{ marginTop: 12, paddingLeft: 18, color: "#e6a23c", fontSize: 11.5, lineHeight: 1.7 }}>
                  {snap.warnings.map(function (w, i) { return <li key={i}>{w}</li>; })}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </main>
  );
}
