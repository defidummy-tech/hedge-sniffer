"use client";

import { useEffect, useMemo, useState } from "react";

type Position = {
  id: string; source: string; venue: string; kind: string;
  symbol: string; name: string | null;
  quantity: number; price: number | null; usdValue: number | null;
  bucket: string; flags: string[]; priceSource: string | null;
  meta: Record<string, any>;
};
type Snapshot = {
  generatedAt: string; totalUsd: number;
  subtotals: Record<string, number>;
  byKind: Record<string, number>; byVenue: Record<string, number>;
  positions: Position[]; warnings: string[];
  sources: { name: string; ok: boolean; count: number; partial?: boolean; error?: string }[];
  error?: string;
};

var ACCENT = "#00e5ff";
var KIND_COLOR: Record<string, string> = {
  staked: "#7c5cff", equity: "#00e5ff", spot: "#2fd97b",
  perp: "#ffb020", lp: "#ff6ec7", unbonding: "#9aa5b8", claimable: "#36d6b5",
  debt: "#ff5c5c",
};

function usd(n: number | null | undefined, dp?: number) {
  if (n == null) return "—";
  return "$" + n.toLocaleString("en-US", {
    minimumFractionDigits: dp ?? (Math.abs(n) >= 1000 ? 0 : 2),
    maximumFractionDigits: dp ?? (Math.abs(n) >= 1000 ? 0 : 2),
  });
}
function qty(n: number) {
  var a = Math.abs(n);
  if (a >= 1e6) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return n.toPrecision(4);
}

export default function PortfolioPage() {
  var [snap, setSnap] = useState<Snapshot | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [loading, setLoading] = useState(true);
  var [showBucket, setShowBucket] = useState<string>("ok");

  function load(refresh?: boolean) {
    setLoading(true); setErr(null);
    fetch("/api/portfolio" + (refresh ? "?refresh=1" : ""))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.error) { setErr(j.error); setSnap(null); }
        else setSnap(j);
      })
      .catch(function (e) { setErr(String(e.message || e)); })
      .finally(function () { setLoading(false); });
  }
  useEffect(function () { load(); }, []);

  var buckets = useMemo(function () {
    if (!snap) return {} as Record<string, Position[]>;
    var g: Record<string, Position[]> = {};
    snap.positions.forEach(function (p) { (g[p.bucket] = g[p.bucket] || []).push(p); });
    return g;
  }, [snap]);

  var rows = (buckets[showBucket] || []);

  return (
    <main style={{ padding: "28px 20px 60px", maxWidth: 1180, margin: "0 auto" }}>
      <header style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", marginBottom: 22 }}>
        <h1 style={{ fontSize: 21, letterSpacing: 0.5, fontWeight: 650 }}>Unified Portfolio</h1>
        <span style={{ color: "#5d6b82", fontSize: 12, fontFamily: "ui-monospace, monospace" }}>
          {snap ? new Date(snap.generatedAt).toLocaleString() : "—"}
        </span>
        <button
          onClick={function () { load(true); }}
          disabled={loading}
          style={{
            marginLeft: "auto", background: "transparent", color: ACCENT,
            border: "1px solid rgba(0,229,255,.35)", borderRadius: 7,
            padding: "7px 15px", fontSize: 12.5, cursor: loading ? "wait" : "pointer",
            opacity: loading ? 0.5 : 1,
          }}>
          {loading ? "Collecting…" : "Refresh"}
        </button>
      </header>

      {err && (
        <div style={{ background: "rgba(255,92,92,.1)", border: "1px solid rgba(255,92,92,.4)", borderRadius: 9, padding: 16, color: "#ff8d8d", fontSize: 13.5 }}>
          Collection failed: {err}
        </div>
      )}
      {loading && !snap && <p style={{ color: "#5d6b82", fontSize: 13.5 }}>Reading wallets, contracts and price feeds…</p>}

      {snap && (
        <>
          <section style={{ marginBottom: 26 }}>
            <div style={{ fontSize: 11.5, color: "#5d6b82", textTransform: "uppercase", letterSpacing: 1.1, marginBottom: 6 }}>
              Net worth · priced &amp; verified
            </div>
            <div style={{ fontSize: 42, fontWeight: 680, letterSpacing: -0.8, fontFamily: "ui-monospace, monospace" }}>
              {usd(snap.totalUsd, 0)}
            </div>
          </section>

          {/* Allocation by asset type. Liabilities (borrows) are negative, so the bar
              is built from gross assets only and debt is shown alongside it — a
              negative segment would otherwise render as a broken or inverted bar. */}
          <section style={{ marginBottom: 26 }}>
            {(function () {
              var kinds = Object.entries(snap.byKind).sort(function (a, b) { return b[1] - a[1]; });
              var assets = kinds.filter(function (e) { return e[1] > 0; });
              var debts = kinds.filter(function (e) { return e[1] < 0; });
              var gross = assets.reduce(function (a, e) { return a + e[1]; }, 0) || 1;
              return (
                <>
                  <div style={{ display: "flex", height: 11, borderRadius: 6, overflow: "hidden", marginBottom: 12 }}>
                    {assets.map(function (e) {
                      return <div key={e[0]} title={e[0] + " " + usd(e[1])}
                        style={{ width: (e[1] / gross * 100) + "%", background: KIND_COLOR[e[0]] || "#444" }} />;
                    })}
                  </div>
                  <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
                    {assets.map(function (e) {
                      return (
                        <div key={e[0]} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5 }}>
                          <span style={{ width: 9, height: 9, borderRadius: 2, background: KIND_COLOR[e[0]] || "#444" }} />
                          <span style={{ color: "#c3cddd" }}>{e[0]}</span>
                          <span style={{ fontFamily: "ui-monospace, monospace" }}>{usd(e[1], 0)}</span>
                          <span style={{ color: "#5d6b82" }}>{(e[1] / gross * 100).toFixed(1)}%</span>
                        </div>
                      );
                    })}
                  </div>
                  {debts.length > 0 && (
                    <div style={{ marginTop: 10, display: "flex", gap: 18, flexWrap: "wrap", fontSize: 12.5 }}>
                      <span style={{ color: "#6d7a90" }}>
                        gross assets <span style={{ fontFamily: "ui-monospace, monospace", color: "#c3cddd" }}>{usd(gross, 0)}</span>
                      </span>
                      {debts.map(function (e) {
                        return (
                          <span key={e[0]} style={{ display: "flex", alignItems: "center", gap: 7 }}>
                            <span style={{ width: 9, height: 9, borderRadius: 2, background: KIND_COLOR[e[0]] || "#ff5c5c" }} />
                            <span style={{ color: "#ff8d8d" }}>less {e[0]}</span>
                            <span style={{ fontFamily: "ui-monospace, monospace", color: "#ff8d8d" }}>{usd(Math.abs(e[1]), 0)}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </section>

          {/* Things that need the user's eyes */}
          {(buckets.unverified || []).length > 0 && (
            <section style={{ marginBottom: 26, background: "rgba(255,92,92,.07)", border: "1px solid rgba(255,92,92,.3)", borderRadius: 10, padding: 16 }}>
              <div style={{ fontSize: 12.5, color: "#ff8d8d", fontWeight: 620, marginBottom: 10 }}>
                Excluded from the total — needs your confirmation
              </div>
              {(buckets.unverified || []).map(function (p) {
                return (
                  <div key={p.id} style={{ marginBottom: 10 }}>
                    <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 13.5 }}>
                      {qty(p.quantity)} {p.symbol} <span style={{ color: "#5d6b82" }}>· {p.venue}</span>
                    </div>
                    {p.flags.map(function (f, i) {
                      return <div key={i} style={{ color: "#9aa5b8", fontSize: 12, marginTop: 2 }}>— {f}</div>;
                    })}
                  </div>
                );
              })}
            </section>
          )}

          {/* Bucket tabs */}
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 14 }}>
            {[
              { k: "ok", label: "Holdings" },
              { k: "dust", label: "Dust" },
              { k: "unpriced", label: "Unpriced" },
              { k: "spam", label: "Quarantined" },
            ].map(function (t) {
              var n = (buckets[t.k] || []).length;
              var on = showBucket === t.k;
              return (
                <button key={t.k} onClick={function () { setShowBucket(t.k); }}
                  style={{
                    background: on ? "rgba(0,229,255,.12)" : "transparent",
                    color: on ? ACCENT : "#7d8aa0",
                    border: "1px solid " + (on ? "rgba(0,229,255,.4)" : "rgba(255,255,255,.1)"),
                    borderRadius: 7, padding: "6px 13px", fontSize: 12.5, cursor: "pointer",
                  }}>
                  {t.label} <span style={{ opacity: 0.65 }}>{n}</span>
                </button>
              );
            })}
          </div>

          {showBucket === "spam" && (
            <p style={{ color: "#9aa5b8", fontSize: 12.5, marginBottom: 12, lineHeight: 1.55 }}>
              Unsolicited airdrops that imitate real tokens — several spell their ticker with
              Cyrillic lookalikes and carry a &ldquo;claim&rdquo; URL. Do not interact with
              these; approving one is how wallets get drained. They are never counted.
            </p>
          )}

          {/* Positions table */}
          <div style={{ border: "1px solid rgba(255,255,255,.08)", borderRadius: 10, overflow: "hidden" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ background: "rgba(255,255,255,.03)", color: "#6d7a90", fontSize: 11, textTransform: "uppercase", letterSpacing: 0.7 }}>
                  <th style={{ textAlign: "left", padding: "9px 13px" }}>Asset</th>
                  <th style={{ textAlign: "left", padding: "9px 8px" }}>Type</th>
                  <th style={{ textAlign: "right", padding: "9px 8px" }}>Quantity</th>
                  <th style={{ textAlign: "right", padding: "9px 8px" }}>Price</th>
                  <th style={{ textAlign: "right", padding: "9px 8px" }}>Value</th>
                  <th style={{ textAlign: "left", padding: "9px 13px" }}>Venue</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(function (p) {
                  return (
                    <tr key={p.id} style={{ borderTop: "1px solid rgba(255,255,255,.055)" }}>
                      <td style={{ padding: "9px 13px" }}>
                        <div style={{ fontWeight: 580 }}>{p.symbol}</div>
                        {p.name && <div style={{ color: "#5d6b82", fontSize: 11.5, maxWidth: 230, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>}
                        {p.flags.map(function (f, i) {
                          return <div key={i} style={{ color: f.indexOf("REVIEW") === 0 ? "#ffb020" : "#5d6b82", fontSize: 11, marginTop: 3, maxWidth: 330, lineHeight: 1.4 }}>— {f}</div>;
                        })}
                      </td>
                      <td style={{ padding: "9px 8px" }}>
                        <span style={{ color: KIND_COLOR[p.kind] || "#9aa5b8", fontSize: 11.5 }}>{p.kind}</span>
                      </td>
                      <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{qty(p.quantity)}</td>
                      <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: "#9aa5b8" }}>{p.price == null ? "—" : usd(p.price)}</td>
                      <td style={{ padding: "9px 8px", textAlign: "right", fontFamily: "ui-monospace, monospace", fontWeight: 580 }}>{usd(p.usdValue)}</td>
                      <td style={{ padding: "9px 13px", color: "#7d8aa0", fontSize: 12 }}>
                        {p.venue}
                        {p.priceSource && <div style={{ color: "#48556b", fontSize: 10.5 }}>{p.priceSource}</div>}
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr><td colSpan={6} style={{ padding: 22, textAlign: "center", color: "#5d6b82" }}>Nothing in this bucket.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Provenance */}
          <section style={{ marginTop: 26 }}>
            <div style={{ fontSize: 11.5, color: "#5d6b82", textTransform: "uppercase", letterSpacing: 1.1, marginBottom: 9 }}>Sources</div>
            <div style={{ display: "flex", gap: 9, flexWrap: "wrap" }}>
              {snap.sources.map(function (s) {
                var color = s.ok ? (s.partial ? "#ffb020" : "#2fd97b") : "#ff5c5c";
                return (
                  <div key={s.name} title={s.error || ""}
                    style={{ border: "1px solid rgba(255,255,255,.1)", borderRadius: 7, padding: "6px 11px", fontSize: 12 }}>
                    <span style={{ color: color, marginRight: 6 }}>●</span>
                    <span style={{ color: "#c3cddd" }}>{s.name}</span>
                    <span style={{ color: "#5d6b82", marginLeft: 7 }}>{s.count}</span>
                  </div>
                );
              })}
            </div>
            {snap.warnings.length > 0 && (
              <ul style={{ marginTop: 12, paddingLeft: 18, color: "#ffb020", fontSize: 12, lineHeight: 1.65 }}>
                {snap.warnings.map(function (w, i) { return <li key={i}>{w}</li>; })}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
