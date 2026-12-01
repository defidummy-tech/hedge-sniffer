"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import {
  Card, Stat, Segmented, SERIES, GOOD, BAD, INK, INK2, INK3, SURFACE, LINE,
  usd, compact, pct,
} from "../viz";
import { CorrelationSpace, CorrelationMatrix } from "./viz3d";
import { Terrain } from "./terrain";
import { ForecastPanel, SignalsPanel, type Forecast, type Signals } from "./forecast";
import { CarryPanel, BasisPanel, type Basis } from "./carry";
import { MaGridPanel } from "./magrid";

type Asset = {
  label: string; weightUsd: number; weightPct: number;
  volPct: number; periodReturnPct: number | null;
  maxDrawdownPct: number; avgCorr: number | null;
};
type Analytics = {
  basis: string; note: string; days: number;
  names: string[]; matrix: (number | null)[][];
  coverage?: { shownCount: number; totalCount: number; shownPct: number;
               omitted: { label: string; weightUsd: number }[]; omittedUsd: number };
  assets: Asset[];
  embedding: { label: string; x: number; y: number; z: number }[];
  portfolio: {
    volPct: number; periodReturnPct: number | null; maxDrawdownPct: number;
    drawdownSeries: { t: number; dd: number }[];
    weightedAvgVolPct: number; diversificationRatio: number | null;
    returnOverVol: number | null;
  };
  bestPerformer: Asset | null; worstPerformer: Asset | null;
};
type Snap = {
  generatedAt: string; totalUsd: number;
  analytics: Analytics | null;
  basis?: Basis | null;
  forecast?: Forecast | null;
  signals?: Signals | null;
  history?: { days: number; underlyingSeries: Record<string, { t: number; value: number | null }[]> } | null;
  positions: { underlying: string; assetClass: string; bucket: string; usdValue: number | null; source?: string }[];
  error?: string;
};

// Asset classes get the categorical palette in fixed slot order; a 9th folds to grey.
var CLASS_ORDER = ["Equity", "Crypto", "Equity (tokenised)", "Stablecoin",
  "Equity (synthetic)", "Commodity (synthetic)", "Commodity (tokenised)", "Crypto (synthetic)"];
function classColor(c: string) {
  var i = CLASS_ORDER.indexOf(c);
  return i >= 0 ? SERIES[i] : "#64748b";
}

function DrawdownTip(p: any) {
  if (!p.active || !p.payload || !p.payload.length) return null;
  var d = p.payload[0].payload;
  return (
    <div style={{ background: "#121a26", border: "1px solid rgba(255,255,255,.14)", borderRadius: 9, padding: "8px 11px", fontSize: 12 }}>
      <div style={{ color: INK3, fontSize: 10.5 }}>{new Date(d.t).toLocaleDateString()}</div>
      <div style={{ color: d.dd < -0.01 ? BAD : INK, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
        {d.dd.toFixed(1)}% from peak
      </div>
    </div>
  );
}

export default function AnalysisPage() {
  var [snap, setSnap] = useState<Snap | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [loading, setLoading] = useState(true);
  var [scatterX, setScatterX] = useState("vol");
  var [terrainMode, setTerrainMode] = useState<"value" | "pnl" | "pct" | "daily">("value");

  function load(refresh?: boolean) {
    setLoading(true); setErr(null);
    fetch("/api/portfolio" + (refresh ? "?refresh=1" : ""))
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.error) setErr(j.error); else setSnap(j); })
      .catch(function (e) { setErr(String(e.message || e)); })
      .finally(function () { setLoading(false); });
  }
  useEffect(function () { load(); }, []);

  var a = snap ? snap.analytics : null;

  // Map each exposure to the asset class that dominates it, for colour.
  var classOf = useMemo(function () {
    var m: Record<string, Record<string, number>> = {};
    (snap ? snap.positions : []).forEach(function (p) {
      if (p.bucket !== "ok" || p.usdValue == null) return;
      (m[p.underlying] = m[p.underlying] || {});
      m[p.underlying][p.assetClass] = (m[p.underlying][p.assetClass] || 0) + Math.abs(p.usdValue);
    });
    var out: Record<string, string> = {};
    Object.keys(m).forEach(function (u) {
      out[u] = Object.entries(m[u]).sort(function (x, y) { return y[1] - x[1]; })[0][0];
    });
    return out;
  }, [snap]);

  var nodes = useMemo(function () {
    if (!a) return [];
    return a.embedding.map(function (e) {
      var asset = a.assets.find(function (x) { return x.label === e.label; });
      return {
        label: e.label, x: e.x, y: e.y, z: e.z,
        weightUsd: asset ? asset.weightUsd : 0,
        volPct: asset ? asset.volPct : 0,
        returnPct: asset ? asset.periodReturnPct : null,
        color: classColor(classOf[e.label] || ""),
      };
    });
  }, [a, classOf]);

  // Only strong relationships are drawn — all pairs would be an unreadable hairball.
  var edges = useMemo(function () {
    if (!a) return [];
    var out: { a: number; b: number; r: number }[] = [];
    for (var i = 0; i < a.names.length; i++) {
      for (var j = i + 1; j < a.names.length; j++) {
        var r = a.matrix[i][j];
        if (r == null) continue;
        if (r > 0.5 || r < -0.3) out.push({ a: i, b: j, r: r });
      }
    }
    return out;
  }, [a]);

  var scatter = useMemo(function () {
    if (!a) return { pts: [], xMax: 1, yMin: 0, yMax: 1 };
    var pts = a.assets.filter(function (x) { return x.periodReturnPct != null; });
    var xs = pts.map(function (p) { return scatterX === "vol" ? p.volPct : Math.abs(p.maxDrawdownPct); });
    var ys = pts.map(function (p) { return p.periodReturnPct as number; });
    return {
      pts: pts,
      xMax: Math.max.apply(null, xs.concat([1])) * 1.1,
      yMin: Math.min.apply(null, ys.concat([0])) * 1.15,
      yMax: Math.max.apply(null, ys.concat([0])) * 1.15,
    };
  }, [a, scatterX]);

  // Ridges for the 3D terrain: the largest exposures, ordered so the biggest sits at
  // the back and does not hide the rest behind it.
  var terrain = useMemo(function () {
    if (!a || !snap || !snap.history || !snap.history.underlyingSeries) return null;
    var us = snap.history.underlyingSeries;
    var picked = a.assets
      .filter(function (x) { return us[x.label]; })
      .slice(0, 18)
      .sort(function (x, y) { return Math.abs(y.weightUsd) - Math.abs(x.weightUsd); });
    if (!picked.length) return null;
    var days = us[picked[0].label].map(function (p) { return p.t; });
    return {
      days: days,
      ridges: picked.map(function (x) {
        return {
          label: x.label,
          color: classColor(classOf[x.label] || ""),
          points: us[x.label].map(function (p) { return p.value; }),
        };
      }),
    };
  }, [a, snap, classOf]);

  var BG = "#06090f";

  return (
    <main style={{ padding: "22px 18px 70px", maxWidth: 1480, margin: "0 auto", background: BG, color: INK }}>
      <header style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", marginBottom: 18 }}>
        <h1 style={{ fontSize: 19, fontWeight: 650 }}>Analysis</h1>
        <a href="/portfolio" style={{ fontSize: 12, color: "#00e5ff", textDecoration: "none" }}>← Portfolio</a>
        <span style={{ color: INK3, fontSize: 11.5, fontFamily: "ui-monospace, monospace" }}>
          {snap ? new Date(snap.generatedAt).toLocaleString() : "—"}
        </span>
        <button onClick={function () { load(true); }} disabled={loading}
          style={{
            marginLeft: "auto", background: "transparent", color: loading ? INK3 : "#00e5ff",
            border: "1px solid " + (loading ? LINE : "rgba(0,229,255,.35)"),
            borderRadius: 8, padding: "7px 15px", fontSize: 12, cursor: loading ? "wait" : "pointer",
          }}>
          {loading ? "Collecting…" : "Refresh"}
        </button>
      </header>

      {err && <div style={{ color: "#ff9b9b", fontSize: 13 }}>Collection failed: {err}</div>}
      {loading && !snap && <p style={{ color: INK3, fontSize: 13 }}>Computing correlations and risk…</p>}
      {snap && !a && <p style={{ color: INK3, fontSize: 13 }}>Not enough price history yet to compute analytics.</p>}

      {a && (
        <>
          <p style={{ fontSize: 11.5, color: INK3, marginBottom: 16, maxWidth: 820, lineHeight: 1.6 }}>
            {a.note} Measured over {a.days} days, grouped by what each holding is exposure
            <em> to</em> rather than where it is held.
            {a.coverage && (
              <>
                {" "}Showing the <strong style={{ color: INK2 }}>{a.coverage.shownCount} largest
                of {a.coverage.totalCount}</strong> exposures — {a.coverage.shownPct.toFixed(0)}% of
                portfolio value. A correlation matrix of every holding is unreadable, so the
                smallest are left out;{" "}
                {a.coverage.omitted.length > 0 && (
                  <span title={a.coverage.omitted.map(function (o) { return o.label + "  " + usd(o.weightUsd, 0); }).join(String.fromCharCode(10))}
                        style={{ borderBottom: "1px dotted " + INK3, cursor: "help" }}>
                    {a.coverage.omitted.length} omitted, {compact(a.coverage.omittedUsd)} between them
                  </span>
                )}.
              </>
            )}
          </p>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(152px,1fr))", gap: 12, marginBottom: 14 }}>
            <Stat label="Portfolio volatility" value={a.portfolio.volPct.toFixed(1) + "%"}
              sub="annualised" hint="Standard deviation of daily moves, annualised" />
            <Stat label="If undiversified" value={a.portfolio.weightedAvgVolPct.toFixed(1) + "%"}
              sub="weighted avg of parts" hint="What the volatility would be if everything moved together" />
            <Stat label="Diversification" value={(a.portfolio.diversificationRatio || 0).toFixed(2) + "×"}
              tone={(a.portfolio.diversificationRatio || 0) > 1.3 ? "good" : "flat"}
              sub="parts ÷ whole" hint="Above 1 means the mix is calmer than its components" />
            <Stat label={a.days + "-day return"}
              value={a.portfolio.periodReturnPct == null ? "—" : pct(a.portfolio.periodReturnPct, 1)}
              tone={(a.portfolio.periodReturnPct || 0) >= 0 ? "good" : "bad"} sub="constant holdings" />
            <Stat label="Max drawdown" value={a.portfolio.maxDrawdownPct.toFixed(1) + "%"}
              tone="bad" sub="peak to trough" />
            <Stat label="Return / risk" value={a.portfolio.returnOverVol == null ? "—" : a.portfolio.returnOverVol.toFixed(2)}
              sub="annualised, no risk-free rate" hint="Not a Sharpe ratio — no risk-free rate is subtracted" />
          </div>

          {terrain && (
            <div style={{ marginBottom: 14 }}>
              <Card title="Value and P&L over time"
                right={<Segmented value={terrainMode} onChange={function (k) { setTerrainMode(k as any); }} options={[
                  { k: "value", label: "Value" }, { k: "pnl", label: "P&L" },
                  { k: "pct", label: "Cumulative %" }, { k: "daily", label: "Daily %" },
                ]} />}
                subtitle={terrainMode === "value"
                  ? "Each ridge is one holding's dollar value across the window. Height is money, so the big positions dominate — which is the point of this view."
                  : terrainMode === "pnl"
                  ? "Gain or loss against the start of the window, in dollars. Bars below the floor are losses. Big positions still dominate, because a percent of a large holding is more money."
                  : terrainMode === "pct"
                  ? "Percentage change from the start, which puts a small holding and a large one on the same footing — the view for spotting movers regardless of size."
                  : "Each day's move on its own, not accumulated. A trend reads as a run of bars on the same side, and a day the whole market moved shows as a band running straight across every ridge. The scale is set to the 98th percentile so one wild day cannot flatten the rest; bars that ran past it carry a white cap."}>
                <Terrain ridges={terrain.ridges} days={terrain.days} mode={terrainMode} height={470} />
              </Card>
            </div>
          )}

          {snap && snap.forecast && (
            <div style={{ marginBottom: 14 }}>
              <ForecastPanel f={snap.forecast} totalUsd={snap.totalUsd} />
            </div>
          )}

          {snap && snap.signals && (
            <div style={{ marginBottom: 14 }}>
              <SignalsPanel g={snap.signals} />
            </div>
          )}

          {/* Sits here on purpose: everything above measures the portfolio as it
              stands, and this is where that turns into what holding it has actually
              cost. It loads from its own endpoint, so a slow or cold ledger never
              delays the rest of the page. */}
          <div style={{ marginBottom: 14, display: "grid", gap: 14 }}>
            <BasisPanel basis={snap ? snap.basis : undefined} />
            <CarryPanel positions={snap ? snap.positions : undefined} />
            <MaGridPanel />
          </div>

          <div style={{ marginBottom: 14 }}>
            <Card title="Correlation space"
              subtitle="Assets placed by how they move together, embedded in three dimensions. There is no single correct flat view of this, which is the one case where rotating actually tells you something — clusters that look merged from one angle separate from another.">
              <CorrelationSpace nodes={nodes} edges={edges} height={430} />
            </Card>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(420px,1fr))", gap: 14, marginBottom: 14, alignItems: "start" }}>
            <Card title="Correlation matrix"
              subtitle="Red means they move together, blue means they move against each other, grey means no relationship. Two holdings deep in red are one bet wearing two names.">
              <CorrelationMatrix names={a.names} matrix={a.matrix} />
            </Card>

            <Card title="Risk and return"
              right={<Segmented value={scatterX} onChange={setScatterX} options={[
                { k: "vol", label: "Volatility" }, { k: "dd", label: "Drawdown" },
              ]} />}
              subtitle="Up and to the left is better: more return for less risk. Disc area is position size.">
              {(function () {
                var W = 560, H = 300, padL = 46, padB = 34, padT = 12, padR = 14;
                var maxW2 = Math.max.apply(null, scatter.pts.map(function (p) { return Math.abs(p.weightUsd); })) || 1;
                var X = function (v: number) { return padL + (v / scatter.xMax) * (W - padL - padR); };
                var Y = function (v: number) {
                  var span = scatter.yMax - scatter.yMin || 1;
                  return padT + (1 - (v - scatter.yMin) / span) * (H - padT - padB);
                };
                return (
                  <svg viewBox={"0 0 " + W + " " + H} width="100%" height={H} style={{ display: "block" }}>
                    <line x1={padL} y1={Y(0)} x2={W - padR} y2={Y(0)} stroke="rgba(255,255,255,.18)" strokeDasharray="3 4" />
                    <line x1={padL} y1={padT} x2={padL} y2={H - padB} stroke={LINE} />
                    {[0, 0.25, 0.5, 0.75, 1].map(function (f, i) {
                      var v = scatter.xMax * f;
                      return (
                        <g key={i}>
                          <line x1={X(v)} y1={H - padB} x2={X(v)} y2={H - padB + 4} stroke={LINE} />
                          <text x={X(v)} y={H - padB + 15} textAnchor="middle" fill={INK3} fontSize="10">{v.toFixed(0)}%</text>
                        </g>
                      );
                    })}
                    {[scatter.yMin, 0, scatter.yMax].map(function (v, i) {
                      return (
                        <text key={i} x={padL - 7} y={Y(v) + 3} textAnchor="end" fill={INK3} fontSize="10">
                          {v.toFixed(0)}%
                        </text>
                      );
                    })}
                    {scatter.pts.map(function (p) {
                      var xv = scatterX === "vol" ? p.volPct : Math.abs(p.maxDrawdownPct);
                      var r = 4 + 16 * Math.sqrt(Math.abs(p.weightUsd) / maxW2);
                      return (
                        <g key={p.label}>
                          <circle cx={X(xv)} cy={Y(p.periodReturnPct as number)} r={r}
                            fill={classColor(classOf[p.label] || "")} opacity={0.82}
                            stroke={SURFACE} strokeWidth="2">
                            <title>{p.label + " · " + compact(p.weightUsd) + " · vol " + p.volPct.toFixed(0) + "% · " + (p.periodReturnPct as number).toFixed(0) + "%"}</title>
                          </circle>
                          {r > 9 && (
                            <text x={X(xv)} y={Y(p.periodReturnPct as number) - r - 4} textAnchor="middle" fill={INK2} fontSize="9.5">
                              {p.label.length > 14 ? p.label.slice(0, 13) + "…" : p.label}
                            </text>
                          )}
                        </g>
                      );
                    })}
                    <text x={(W + padL) / 2} y={H - 2} textAnchor="middle" fill={INK3} fontSize="10">
                      {scatterX === "vol" ? "annualised volatility" : "max drawdown"}
                    </text>
                  </svg>
                );
              })()}
            </Card>
          </div>

          <div style={{ marginBottom: 14 }}>
            <Card title="Drawdown"
              subtitle="How far below its running peak the portfolio sat on each day. Flat at zero means it was making new highs.">
              <ResponsiveContainer width="100%" height={200}>
                <AreaChart data={a.portfolio.drawdownSeries} margin={{ top: 6, right: 8, bottom: 2, left: 2 }}>
                  <defs>
                    <linearGradient id="ddg" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={BAD} stopOpacity={0.05} />
                      <stop offset="100%" stopColor={BAD} stopOpacity={0.3} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={LINE} vertical={false} />
                  <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]}
                    tickFormatter={function (t) { return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }}
                    tick={{ fill: INK3, fontSize: 10.5 }} axisLine={{ stroke: LINE }} tickLine={false} minTickGap={44} />
                  <YAxis tickFormatter={function (v) { return v.toFixed(0) + "%"; }} width={46}
                    tick={{ fill: INK3, fontSize: 10.5 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<DrawdownTip />} cursor={{ stroke: "rgba(255,255,255,.3)", strokeWidth: 1 }} />
                  <Area type="monotone" dataKey="dd" stroke={BAD} strokeWidth={1.8} fill="url(#ddg)"
                    dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </Card>
          </div>

          {/* The table view: everything above, readable without colour. */}
          <Card title="Exposures" subtitle="The same figures as a table, sortable by eye and readable without colour.">
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 720 }}>
                <thead>
                  <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
                    <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Exposure</th>
                    <th style={{ textAlign: "left", padding: "0 10px 9px" }}>Class</th>
                    <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Value</th>
                    <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Weight</th>
                    <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Volatility</th>
                    <th style={{ textAlign: "right", padding: "0 10px 9px" }}>{a.days}d</th>
                    <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Max DD</th>
                    <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>Avg corr</th>
                  </tr>
                </thead>
                <tbody>
                  {a.assets.map(function (x) {
                    return (
                      <tr key={x.label} style={{ borderTop: "1px solid " + LINE }}>
                        <td style={{ padding: "8px 10px 8px 0" }}>
                          <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: classColor(classOf[x.label] || ""), marginRight: 8 }} />
                          {x.label}
                        </td>
                        <td style={{ padding: "8px 10px", color: INK3, fontSize: 11.5 }}>{classOf[x.label] || "—"}</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{usd(x.weightUsd, 0)}</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", color: INK3, fontFamily: "ui-monospace, monospace" }}>{x.weightPct.toFixed(1)}%</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace" }}>{x.volPct.toFixed(0)}%</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: (x.periodReturnPct || 0) >= 0 ? GOOD : BAD }}>
                          {x.periodReturnPct == null ? "—" : pct(x.periodReturnPct, 0)}
                        </td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK3 }}>{x.maxDrawdownPct.toFixed(0)}%</td>
                        <td style={{ padding: "8px 0 8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: x.avgCorr == null ? INK3 : x.avgCorr > 0.3 ? "#e6a23c" : INK2 }}>
                          {x.avgCorr == null ? "—" : x.avgCorr.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </main>
  );
}
