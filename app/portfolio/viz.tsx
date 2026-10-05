"use client";

import { useMemo, useState } from "react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";

/* ──────────────────────────────────────────────────────────────────────────
   Palette. Categorical slots are assigned in fixed order and never cycled;
   a 9th category folds into "Other". Validated against the #0c1119 chart
   surface: lightness band, chroma floor, CVD separation, normal-vision floor
   and contrast all pass.
   Bars that encode only magnitude use ONE hue — position and length carry the
   value, so varying colour there would imply a distinction that isn't real.
   ────────────────────────────────────────────────────────────────────────── */
export var SERIES = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"];
export var MAG = "#3987e5";
export var GOOD = "#199e70";
export var BAD = "#e66767";
export var INK = "#e8edf6";
export var INK2 = "#9aa8bf";
export var INK3 = "#64748b";
export var SURFACE = "#0c1119";
export var LINE = "rgba(255,255,255,.07)";

export function usd(n: number | null | undefined, dp?: number) {
  if (n == null || !isFinite(n)) return "—";
  var a = Math.abs(n);
  var d = dp != null ? dp : a >= 1000 ? 0 : a >= 1 ? 2 : 4;
  return (n < 0 ? "−$" : "$") + a.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function compact(n: number | null | undefined) {
  if (n == null || !isFinite(n)) return "—";
  var a = Math.abs(n), s = n < 0 ? "−$" : "$";
  if (a >= 1e6) return s + (a / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return s + (a / 1e3).toFixed(1) + "k";
  return s + a.toFixed(0);
}
export function pct(n: number | null | undefined, dp?: number) {
  if (n == null || !isFinite(n)) return "—";
  return (n >= 0 ? "+" : "") + n.toFixed(dp == null ? 2 : dp) + "%";
}
export function qty(n: number) {
  if (n == null || !isFinite(n)) return "—";
  var a = Math.abs(n);
  if (a >= 1e6) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return n.toPrecision(4);
}

/* ── Card ─────────────────────────────────────────────────────────────── */
export function Card(props: { title?: string; subtitle?: string; right?: any; children: any; pad?: number }) {
  return (
    <section style={{
      background: SURFACE, border: "1px solid " + LINE, borderRadius: 14,
      padding: props.pad == null ? 18 : props.pad, minWidth: 0,
    }}>
      {(props.title || props.right) && (
        <header style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: props.subtitle ? 4 : 14 }}>
          {props.title && <h2 style={{ fontSize: 13, fontWeight: 600, letterSpacing: .2, color: INK }}>{props.title}</h2>}
          <div style={{ marginLeft: "auto" }}>{props.right}</div>
        </header>
      )}
      {props.subtitle && <p style={{ fontSize: 11.5, color: INK3, marginBottom: 14, lineHeight: 1.5 }}>{props.subtitle}</p>}
      {props.children}
    </section>
  );
}

/* ── Stat tile. A number with no plot needs no chart. ─────────────────── */
export function Stat(props: { label: string; value: string; sub?: string; tone?: "good" | "bad" | "flat"; hint?: string }) {
  var c = props.tone === "good" ? GOOD : props.tone === "bad" ? BAD : INK;
  return (
    <div style={{ background: SURFACE, border: "1px solid " + LINE, borderRadius: 12, padding: "13px 15px", minWidth: 0 }}
         title={props.hint || ""}>
      <div style={{ fontSize: 10.5, color: INK3, textTransform: "uppercase", letterSpacing: .9, marginBottom: 6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {props.label}
      </div>
      <div style={{ fontSize: 21, fontWeight: 650, color: c, fontFamily: "ui-monospace, SFMono-Regular, monospace", letterSpacing: -.4 }}>
        {props.value}
      </div>
      {props.sub && <div style={{ fontSize: 11, color: INK3, marginTop: 3 }}>{props.sub}</div>}
    </div>
  );
}

/* ── Horizontal magnitude bars ────────────────────────────────────────────
   Ranked magnitude with a category label per row: bar length is the encoding,
   so one hue throughout. Every row is directly labelled, so no legend and no
   colour-only identity. Negative values (debt) get the status red and run from
   the same baseline.
   ─────────────────────────────────────────────────────────────────────── */
export function Bars(props: {
  data: { label: string; value: number; note?: string }[];
  max?: number; limit?: number; unit?: "usd" | "pct";
  colorFor?: (d: { label: string; value: number }, i: number) => string;
}) {
  var rows = props.data.slice(0, props.limit || 999);
  var max = props.max || Math.max.apply(null, rows.map(function (r) { return Math.abs(r.value); }).concat([1]));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
      {rows.map(function (r, i) {
        var w = Math.max(1.5, (Math.abs(r.value) / max) * 100);
        var neg = r.value < 0;
        var color = props.colorFor ? props.colorFor(r, i) : (neg ? BAD : MAG);
        return (
          <div key={r.label + i} style={{ display: "grid", gridTemplateColumns: "minmax(96px,30%) 1fr auto", gap: 11, alignItems: "center" }}>
            <div style={{ fontSize: 12, color: INK2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.label}>
              {r.label}
            </div>
            <div style={{ position: "relative", height: 9, background: "rgba(255,255,255,.045)", borderRadius: 5 }}>
              <div style={{
                position: "absolute", inset: "0 auto 0 0", width: w + "%", background: color,
                borderRadius: "5px", minWidth: 3,
              }} />
            </div>
            <div style={{ fontSize: 12, color: INK, fontFamily: "ui-monospace, monospace", textAlign: "right", minWidth: 62 }}>
              {props.unit === "pct" ? r.value.toFixed(1) + "%" : compact(r.value)}
              {r.note && <span style={{ color: INK3, fontSize: 10.5, marginLeft: 6 }}>{r.note}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ── Composition bar ──────────────────────────────────────────────────────
   One bar, segments summing to the whole: identity matters here, so the
   categorical palette is used in fixed slot order with a 2px surface gap
   between segments, plus a legend. Slots beyond 8 fold into "Other".
   ─────────────────────────────────────────────────────────────────────── */
export function Composition(props: { data: { label: string; value: number }[]; height?: number }) {
  var pos = props.data.filter(function (d) { return d.value > 0; }).sort(function (a, b) { return b.value - a.value; });
  var head = pos.slice(0, 8);
  var tail = pos.slice(8);
  if (tail.length) head.push({ label: "Other (" + tail.length + ")", value: tail.reduce(function (a, b) { return a + b.value; }, 0) });
  var total = head.reduce(function (a, b) { return a + b.value; }, 0) || 1;
  return (
    <div>
      <div style={{ display: "flex", gap: 2, height: props.height || 13, marginBottom: 13 }}>
        {head.map(function (d, i) {
          return <div key={d.label} title={d.label + "  " + usd(d.value)}
            style={{ width: (d.value / total * 100) + "%", background: SERIES[i % SERIES.length], borderRadius: 3, minWidth: 2 }} />;
        })}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(168px,1fr))", gap: "7px 16px" }}>
        {head.map(function (d, i) {
          return (
            <div key={d.label} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, minWidth: 0 }}>
              <span style={{ width: 9, height: 9, borderRadius: 2, background: SERIES[i % SERIES.length], flexShrink: 0 }} />
              <span style={{ color: INK2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.label}</span>
              <span style={{ marginLeft: "auto", color: INK, fontFamily: "ui-monospace, monospace", flexShrink: 0 }}>{compact(d.value)}</span>
              <span style={{ color: INK3, flexShrink: 0, minWidth: 34, textAlign: "right" }}>{(d.value / total * 100).toFixed(1)}%</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Portfolio value over time ────────────────────────────────────────────
   One series, so the title names it and no legend box is needed. Crosshair
   and tooltip on hover. Single y-axis — the measured snapshot overlay shares
   the same dollar scale rather than getting an axis of its own.
   ─────────────────────────────────────────────────────────────────────── */
function ValueTooltip(p: any) {
  if (!p.active || !p.payload || !p.payload.length) return null;
  var row = p.payload[0].payload;
  return (
    <div style={{ background: "#121a26", border: "1px solid rgba(255,255,255,.14)", borderRadius: 9, padding: "9px 12px", fontSize: 12 }}>
      <div style={{ color: INK3, fontSize: 10.5, marginBottom: 4 }}>
        {new Date(row.t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}
      </div>
      <div style={{ color: INK, fontFamily: "ui-monospace, monospace", fontSize: 14, fontWeight: 600 }}>{usd(row.value, 0)}</div>
      {row.measured != null && (
        <div style={{ color: SERIES[3], fontFamily: "ui-monospace, monospace", fontSize: 12, marginTop: 3 }}>
          recorded {usd(row.measured, 0)}
        </div>
      )}
      {row.delta != null && (
        <div style={{ color: row.delta >= 0 ? GOOD : BAD, fontSize: 11.5, marginTop: 3 }}>
          {pct(row.delta)} vs start
        </div>
      )}
    </div>
  );
}

export function ValueChart(props: { series: { t: number; value: number }[]; measured?: { t: number; value: number }[]; height?: number }) {
  var data = useMemo(function () {
    if (!props.series.length) return [];
    var base = props.series[0].value || 1;
    var meas: Record<string, number> = {};
    (props.measured || []).forEach(function (m) {
      meas[new Date(m.t).toISOString().slice(0, 10)] = m.value;
    });
    return props.series.map(function (p) {
      return {
        t: p.t, value: p.value,
        delta: (p.value / base - 1) * 100,
        measured: meas[new Date(p.t).toISOString().slice(0, 10)],
      };
    });
  }, [props.series, props.measured]);

  if (!data.length) return <div style={{ color: INK3, fontSize: 12.5, padding: "40px 0", textAlign: "center" }}>No history available.</div>;

  var vals = data.map(function (d) { return d.value; });
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  var padY = (hi - lo) * 0.14 || hi * 0.05;
  var up = data[data.length - 1].value >= data[0].value;
  var stroke = up ? GOOD : BAD;

  return (
    <ResponsiveContainer width="100%" height={props.height || 260}>
      <AreaChart data={data} margin={{ top: 6, right: 8, bottom: 2, left: 2 }}>
        <defs>
          <linearGradient id="pv" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.28} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0.01} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={LINE} vertical={false} />
        <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]}
          tickFormatter={function (t) { return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }}
          tick={{ fill: INK3, fontSize: 10.5 }} axisLine={{ stroke: LINE }} tickLine={false} minTickGap={44} />
        <YAxis domain={[lo - padY, hi + padY]} width={56}
          tickFormatter={function (v) { return compact(v); }}
          tick={{ fill: INK3, fontSize: 10.5 }} axisLine={false} tickLine={false} />
        <Tooltip content={<ValueTooltip />} cursor={{ stroke: "rgba(255,255,255,.3)", strokeWidth: 1 }} />
        <ReferenceLine y={data[0].value} stroke="rgba(255,255,255,.16)" strokeDasharray="3 4" />
        <Area type="monotone" dataKey="value" stroke={stroke} strokeWidth={2} fill="url(#pv)"
          dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: SURFACE }} isAnimationActive={false} />
        {props.measured && props.measured.length > 1 && (
          <Area type="monotone" dataKey="measured" stroke={SERIES[3]} strokeWidth={2} fill="none"
            dot={{ r: 3, fill: SERIES[3], strokeWidth: 0 }} connectNulls isAnimationActive={false} />
        )}
      </AreaChart>
    </ResponsiveContainer>
  );
}

/* ── Segmented control ────────────────────────────────────────────────── */
export function Segmented(props: { options: { k: string; label: string }[]; value: string; onChange: (k: string) => void }) {
  return (
    <div style={{ display: "inline-flex", gap: 2, background: "rgba(255,255,255,.04)", padding: 2, borderRadius: 8 }}>
      {props.options.map(function (o) {
        var on = o.k === props.value;
        return (
          <button key={o.k} onClick={function () { props.onChange(o.k); }}
            style={{
              background: on ? "rgba(255,255,255,.1)" : "transparent",
              color: on ? INK : INK3, border: "none", borderRadius: 6,
              padding: "5px 11px", fontSize: 11.5, cursor: "pointer", fontWeight: on ? 600 : 400,
            }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
