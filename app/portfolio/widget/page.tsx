"use client";

import { useEffect, useMemo, useState } from "react";
import { GOOD, BAD, INK, INK2, INK3, LINE, usd, compact, pct } from "../viz";

/* A desktop widget is read in glances, not studied, so this is not the dashboard
   scaled down — it carries only what answers "is anything happening": the total,
   today's move, the shape of the last month, and whatever moved most. Everything
   else is one click away in the full view. */

type P = {
  id: string; symbol: string; venue: string; usdValue: number | null;
  bucket: string; kind: string; liquidity: string;
  change24hPct: number | null; change24hUsd: number | null;
};
type Snap = {
  generatedAt: string; totalUsd: number;
  incomplete?: boolean; failedSources?: string[];
  change24hUsd?: number; change24hPct?: number;
  byLiquidity?: Record<string, number>;
  history?: { series: { t: number; value: number }[] } | null;
  positions: P[]; sources: { ok: boolean; partial?: boolean }[]; warnings: string[];
  error?: string;
};

function Spark(props: { points: { t: number; value: number }[]; up: boolean }) {
  var W = 320, H = 54, pad = 3;
  var d = useMemo(function () {
    var p = props.points;
    if (p.length < 2) return null;
    var vs = p.map(function (x) { return x.value; });
    var lo = Math.min.apply(null, vs), hi = Math.max.apply(null, vs);
    var span = hi - lo || 1;
    var step = (W - pad * 2) / (p.length - 1);
    var pts = p.map(function (x, i) {
      return [pad + i * step, pad + (H - pad * 2) * (1 - (x.value - lo) / span)];
    });
    return {
      line: pts.map(function (q, i) { return (i ? "L" : "M") + q[0].toFixed(1) + " " + q[1].toFixed(1); }).join(" "),
      area: "M" + pts[0][0].toFixed(1) + " " + H + " " +
            pts.map(function (q) { return "L" + q[0].toFixed(1) + " " + q[1].toFixed(1); }).join(" ") +
            " L" + pts[pts.length - 1][0].toFixed(1) + " " + H + " Z",
      last: pts[pts.length - 1],
    };
  }, [props.points]);
  if (!d) return null;
  var c = props.up ? GOOD : BAD;
  return (
    <svg viewBox={"0 0 " + W + " " + H} width="100%" height={H} style={{ display: "block", overflow: "visible" }}>
      <defs>
        <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={c} stopOpacity="0.26" />
          <stop offset="100%" stopColor={c} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={d.area} fill="url(#sg)" />
      <path d={d.line} fill="none" stroke={c} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={d.last[0]} cy={d.last[1]} r="3" fill={c} stroke="#0b0f17" strokeWidth="1.5" />
    </svg>
  );
}

function Row(props: { label: string; sub?: string; value: string; tone?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, padding: "6px 0", borderTop: "1px solid " + LINE }}>
      <span style={{ fontSize: 12, color: INK2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {props.label}
      </span>
      {props.sub && <span style={{ fontSize: 10.5, color: INK3, flexShrink: 0 }}>{props.sub}</span>}
      <span style={{ marginLeft: "auto", fontSize: 12, fontFamily: "ui-monospace, monospace", color: props.tone || INK, flexShrink: 0 }}>
        {props.value}
      </span>
    </div>
  );
}

export default function Widget() {
  var [s, setS] = useState<Snap | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [, setTick] = useState(0);

  // No ?refresh=1: the route already caches for 60s, which is exactly the freshness
  // a glanceable widget needs. Forcing a collect on every poll would also mean the
  // widget and an open dashboard each triggering their own full fan-out.
  function load(quiet?: boolean) {
    return fetch("/api/portfolio")
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.error) { if (!quiet) setErr(j.error); } else { setS(j); setErr(null); } })
      .catch(function (e) { if (!quiet) setErr(String(e.message || e)); });
  }

  useEffect(function () {
    load();
    var iv = window.setInterval(function () {
      if (document.visibilityState === "visible") load(true);
    }, 60000);
    var tk = window.setInterval(function () { setTick(function (n) { return n + 1; }); }, 1000);
    return function () { window.clearInterval(iv); window.clearInterval(tk); };
  }, []);

  var movers = useMemo(function () {
    if (!s) return [];
    return s.positions
      .filter(function (p) { return p.bucket === "ok" && p.change24hUsd != null && Math.abs(p.change24hUsd) >= 1; })
      .sort(function (a, b) { return Math.abs(b.change24hUsd as number) - Math.abs(a.change24hUsd as number); })
      .slice(0, 5);
  }, [s]);

  var up = s && s.change24hUsd != null ? s.change24hUsd >= 0 : true;
  var age = s ? Math.round((Date.now() - Date.parse(s.generatedAt)) / 1000) : 0;
  var degraded = s ? s.sources.filter(function (x) { return !x.ok; }).length : 0;

  return (
    <main style={{
      background: "#0b0f17", color: INK,
      // dvh follows the phone's shrinking viewport as browser chrome hides;
      // vh does not, and leaves a gap at the bottom.
      minHeight: "100dvh",
      padding: "max(13px, env(safe-area-inset-top)) max(15px, env(safe-area-inset-right)) max(15px, env(safe-area-inset-bottom)) max(15px, env(safe-area-inset-left))",
      fontFamily: "system-ui, -apple-system, sans-serif",
      WebkitUserSelect: "none", userSelect: "none",
      maxWidth: 520, margin: "0 auto",
    }}>
      {err && <div style={{ color: "#ff9b9b", fontSize: 12 }}>Collection failed: {err}</div>}
      {!s && !err && <div style={{ color: INK3, fontSize: 12.5, paddingTop: 30, textAlign: "center" }}>Loading…</div>}

      {s && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 9 }}>
            <span style={{
              width: 6, height: 6, borderRadius: "50%",
              background: degraded ? "#e6a23c" : GOOD,
              boxShadow: "0 0 0 3px " + (degraded ? "rgba(230,162,60,.14)" : "rgba(25,158,112,.14)"),
            }} />
            <span style={{ fontSize: 10, color: INK3, textTransform: "uppercase", letterSpacing: .9 }}>
              Net worth
            </span>
            <span style={{ marginLeft: "auto", fontSize: 10, color: INK3 }}>
              {age < 90 ? age + "s" : Math.round(age / 60) + "m"} ago
            </span>
          </div>

          <div style={{ fontSize: 31, fontWeight: 680, letterSpacing: -.9, fontFamily: "ui-monospace, monospace",
                        lineHeight: 1, color: s.incomplete ? "#e6a23c" : INK }}>
            {usd(s.totalUsd, 0)}
          </div>
          {s.incomplete && (
            <div style={{ marginTop: 5, fontSize: 10.5, color: "#e6a23c" }}>
              incomplete — {(s.failedSources || []).join(", ")} did not report
            </div>
          )}

          {s.change24hUsd != null && (
            <div style={{ marginTop: 6, fontSize: 12.5, color: up ? GOOD : BAD, fontFamily: "ui-monospace, monospace" }}>
              {up ? "▲" : "▼"} {usd(Math.abs(s.change24hUsd), 0)} · {pct(s.change24hPct)} <span style={{ color: INK3 }}>24h</span>
            </div>
          )}

          {s.history && s.history.series.length > 1 && (
            <div style={{ marginTop: 11 }}>
              <Spark points={s.history.series.slice(-30)} up={up} />
              <div style={{ fontSize: 9.5, color: INK3, marginTop: 3, textAlign: "right" }}>last 30 days</div>
            </div>
          )}

          <div style={{ marginTop: 11 }}>
            {movers.length > 0 && (
              <div style={{ fontSize: 9.5, color: INK3, textTransform: "uppercase", letterSpacing: .9, marginBottom: 2 }}>
                Movers today
              </div>
            )}
            {movers.map(function (m) {
              return (
                <Row key={m.id}
                  label={m.symbol}
                  sub={m.change24hPct == null ? undefined : pct(m.change24hPct, 1)}
                  value={usd(m.change24hUsd, 0)}
                  tone={(m.change24hUsd as number) >= 0 ? GOOD : BAD} />
              );
            })}
          </div>

          <div style={{ marginTop: 11 }}>
            <div style={{ fontSize: 9.5, color: INK3, textTransform: "uppercase", letterSpacing: .9, marginBottom: 2 }}>
              Split
            </div>
            <Row label="Liquid" value={compact((s.byLiquidity || {})["Liquid"] || 0)} />
            <Row label="Staked + locked"
              value={compact(Object.entries(s.byLiquidity || {})
                .filter(function (e) { return /Staked|Locked|Unbonding|LP/.test(e[0]); })
                .reduce(function (a, b) { return a + b[1]; }, 0))} />
            <Row label="Borrowed"
              value={compact(Math.abs((s.byLiquidity || {})["Liability"] || 0))}
              tone={(s.byLiquidity || {})["Liability"] ? BAD : INK3} />
          </div>

          <div style={{ display: "flex", gap: 7, marginTop: 13 }}>
            <a href="/portfolio" target="_blank" rel="noreferrer"
              style={{
                flex: 1, textAlign: "center", textDecoration: "none",
                border: "1px solid " + LINE, borderRadius: 7, padding: "6px 0",
                fontSize: 11, color: INK2,
              }}>
              Full dashboard
            </a>
            <button onClick={function () { load(); }}
              style={{ border: "1px solid " + LINE, background: "transparent", color: INK2, borderRadius: 7, padding: "6px 12px", fontSize: 11, cursor: "pointer" }}>
              Refresh
            </button>
          </div>

          {(degraded > 0 || s.warnings.length > 0) && (
            <div style={{ marginTop: 9, fontSize: 10, color: "#e6a23c", lineHeight: 1.5 }}>
              {degraded > 0 ? degraded + " source(s) failed — total is incomplete" : s.warnings.length + " warning(s)"}
            </div>
          )}
        </>
      )}
    </main>
  );
}
