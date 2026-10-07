"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { INK, INK2, INK3, LINE, GOOD, BAD, compact } from "../viz";

/* ──────────────────────────────────────────────────────────────────────────
   A 3D ridgeline over time x asset x value.

   This is genuinely three-dimensional data — every holding has its own curve
   through the same 90 days — so rotating it reveals real structure: which
   positions dominate the mass, when moves happened, and which ridges share a
   silhouette (things that move together look alike).

   What it is NOT good for is reading exact magnitudes. Perspective shrinks the
   far side and near ridges hide what is behind them. So this answers shape and
   timing questions, and the table underneath answers "how much exactly". That
   division is deliberate, not a compromise.

   Canvas rather than SVG: 16 assets x 90 days is ~1,400 quads per frame, which
   SVG would struggle to keep interactive.
   ────────────────────────────────────────────────────────────────────────── */

export type Ridge = { label: string; color: string; points: (number | null)[] };

type Props = {
  ridges: Ridge[];
  days: number[];            // epoch ms per column
  mode: "value" | "pnl" | "pct" | "daily";
  height?: number;
};

function rot(x: number, y: number, z: number, yaw: number, pitch: number) {
  var cy = Math.cos(yaw), sy = Math.sin(yaw);
  var x1 = x * cy - z * sy;
  var z1 = x * sy + z * cy;
  var cx = Math.cos(pitch), sx = Math.sin(pitch);
  var y1 = y * cx - z1 * sx;
  var z2 = y * sx + z1 * cx;
  return [x1, y1, z2];
}

function hexToRgb(h: string) {
  var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [120, 120, 120];
}

export function Terrain(props: Props) {
  var H = props.height || 460;
  var canvasRef = useRef<HTMLCanvasElement | null>(null);
  var wrapRef = useRef<HTMLDivElement | null>(null);
  var [yaw, setYaw] = useState(-0.62);
  var [pitch, setPitch] = useState(0.52);
  var [zoom, setZoom] = useState(1);
  var [spin, setSpin] = useState(false);
  var [hover, setHover] = useState<{ ridge: number; col: number } | null>(null);
  var drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  var pan = useRef({ x: 0, y: 0 });
  var panDrag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  var hitmap = useRef<{ x: number; y: number; r: number; c: number }[]>([]);

  // Transform each series into the heights this mode wants to draw.
  var data = useMemo(function () {
    var out = props.ridges.map(function (r) {
      var base: number | null = null;
      for (var i = 0; i < r.points.length; i++) { if (r.points[i] != null) { base = r.points[i]; break; } }
      var vals = r.points.map(function (v, i) {
        if (v == null) return null;
        if (props.mode === "value") return v;
        if (props.mode === "pnl") return base == null ? null : v - base;
        if (props.mode === "pct") return base ? (v / base - 1) * 100 : null;
        // daily: change against the previous day that actually had a value, so a gap
        // does not fabricate a huge move on the day it reappears.
        var prev = null;
        for (var k = i - 1; k >= 0; k--) { if (r.points[k] != null) { prev = r.points[k]; break; } }
        return prev && i > 0 ? (v / prev - 1) * 100 : null;
      });
      return { label: r.label, color: r.color, vals: vals };
    });
    var all: number[] = [];
    out.forEach(function (r) { r.vals.forEach(function (v) { if (v != null) all.push(v); }); });
    var lo = all.length ? Math.min.apply(null, all) : 0;
    var hi = all.length ? Math.max.apply(null, all) : 1;
    if (props.mode === "value") lo = Math.min(0, lo);
    // Diverging modes get a symmetric scale so zero sits on the floor plane.
    var clampAt = null;
    if (props.mode !== "value") {
      var m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
      if (props.mode === "daily") {
        // One asset's worst day would otherwise set the scale and flatten everything
        // else into noise. Scale to a high percentile instead and mark the bars that
        // exceed it, so the usual range stays readable without hiding the outliers.
        var mags = all.map(Math.abs).sort(function (x, y) { return x - y; });
        var p98 = mags.length ? mags[Math.floor(mags.length * 0.98)] : m;
        m = Math.max(0.5, p98 || m);
        clampAt = m;
      }
      lo = -m; hi = m;
    }
    return { rows: out, lo: lo, hi: hi, clampAt: clampAt };
  }, [props.ridges, props.mode]);

  useEffect(function () {
    if (!spin) return;
    var last = performance.now();
    var id = 0;
    function tick(now: number) {
      var dt = (now - last) / 1000; last = now;
      setYaw(function (y) { return y + dt * 0.22; });
      id = requestAnimationFrame(tick);
    }
    id = requestAnimationFrame(tick);
    return function () { cancelAnimationFrame(id); };
  }, [spin]);

  useEffect(function () {
    var canvas = canvasRef.current;
    var wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    var W = wrap.clientWidth || 800;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var rows = data.rows;
    var nCols = props.days.length || 1;
    var nRows = rows.length || 1;
    var span = (data.hi - data.lo) || 1;
    var zeroY = props.mode === "value" ? 0 : (0 - data.lo) / span;   // floor of the bars

    var cx = W / 2 + pan.current.x;
    var cy = H / 2 + 40 + pan.current.y;
    var scale = Math.min(W, H) * 0.52 * zoom;

    function project(xN: number, yN: number, zN: number) {
      var p = rot(xN, -yN, zN, yaw, pitch);
      var persp = 1 / (1 + p[2] * 0.22);
      return [cx + p[0] * scale * persp, cy + p[1] * scale * persp, p[2]];
    }

    // Floor grid, so rotation has something to read against.
    ctx.strokeStyle = "rgba(255,255,255,.07)";
    ctx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var t = g / 4;
      var a = project(-1 + 2 * t, zeroY, -1), b = project(-1 + 2 * t, zeroY, 1);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      var c = project(-1, zeroY, -1 + 2 * t), d = project(1, zeroY, -1 + 2 * t);
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
    }

    // In the diverging modes the floor IS zero, so mark it clearly.
    if (props.mode !== "value") {
      ctx.strokeStyle = "rgba(255,255,255,.22)";
      ctx.lineWidth = 1.2;
      var z0 = project(-1, zeroY, -1), z1 = project(1, zeroY, -1);
      var z2 = project(1, zeroY, 1), z3 = project(-1, zeroY, 1);
      ctx.beginPath();
      ctx.moveTo(z0[0], z0[1]); ctx.lineTo(z1[0], z1[1]);
      ctx.lineTo(z2[0], z2[1]); ctx.lineTo(z3[0], z3[1]); ctx.closePath();
      ctx.stroke();
    }

    // Painter's algorithm: draw the ridges furthest away first.
    var order = rows.map(function (_, i) {
      var zN = nRows === 1 ? 0 : (i / (nRows - 1)) * 2 - 1;
      var p = rot(0, 0, zN, yaw, pitch);
      return { i: i, depth: p[2] };
    }).sort(function (a, b) { return b.depth - a.depth; });

    hitmap.current = [];
    var barW = (2 / nCols) * 0.78;
    var labels: { x: number; y: number; text: string; hot: boolean; color: string }[] = [];

    order.forEach(function (o) {
      var r = rows[o.i];
      var zN = nRows === 1 ? 0 : (o.i / (nRows - 1)) * 2 - 1;
      var rgb = hexToRgb(r.color);
      var dim = hover && hover.ridge !== o.i ? 0.22 : 1;

      for (var c = 0; c < nCols; c++) {
        var v = r.vals[c];
        if (v == null) continue;
        var xN = nCols === 1 ? 0 : (c / (nCols - 1)) * 2 - 1;
        var drawV = v;
        var clipped = false;
        if (data.clampAt != null && Math.abs(v) > data.clampAt) {
          drawV = v > 0 ? data.clampAt : -data.clampAt;
          clipped = true;
        }
        var yN = (drawV - data.lo) / span;

        var top = project(xN, yN, zN);
        var bot = project(xN, zeroY, zN);
        var topR = project(xN + barW, yN, zN);
        var botR = project(xN + barW, zeroY, zN);

        // Shade by depth so the far side recedes rather than competing.
        var shade = 0.55 + 0.45 * (1 - Math.min(1, Math.max(0, (top[2] + 1) / 2)));
        // Daily returns flip sign constantly, so colouring by asset turns the view into
        // noise. Here sign IS the signal: a run of one colour is a trend, and a day the
        // whole market moved reads as a band straight across every ridge. Identity is
        // carried by the ridge labels instead.
        var col = props.mode === "daily"
          ? hexToRgb(v >= 0 ? GOOD : BAD)
          : (props.mode !== "value" && v < 0 ? hexToRgb(BAD) : rgb);
        var alpha = props.mode === "daily" ? 0.8 : 0.93;
        ctx.fillStyle = "rgba(" + Math.round(col[0] * shade) + "," + Math.round(col[1] * shade) + "," +
          Math.round(col[2] * shade) + "," + (alpha * dim) + ")";

        ctx.beginPath();
        ctx.moveTo(top[0], top[1]); ctx.lineTo(topR[0], topR[1]);
        ctx.lineTo(botR[0], botR[1]); ctx.lineTo(bot[0], bot[1]);
        ctx.closePath(); ctx.fill();

        if (clipped) {
          // A bright cap says "this day ran past the scale" rather than silently
          // pretending it stopped there.
          ctx.fillStyle = "rgba(255,255,255,.85)";
          ctx.fillRect(Math.min(top[0], topR[0]), top[1] - 2, Math.abs(topR[0] - top[0]) || 1, 2);
        }
        if (hover && hover.ridge === o.i && hover.col === c) {
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke();
        }
        hitmap.current.push({ x: top[0], y: top[1], r: o.i, c: c });
      }

      // Crest line, which is what makes the silhouette readable. Skipped for daily
      // returns, where it would only zig-zag through zero and obscure the bars.
      if (props.mode === "daily") { ctx.strokeStyle = "rgba(0,0,0,0)"; }
      else ctx.strokeStyle = "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + (0.95 * dim) + ")";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      var started = false;
      for (var c2 = 0; c2 < nCols; c2++) {
        var v2 = r.vals[c2];
        if (v2 == null) { started = false; continue; }
        var xN2 = nCols === 1 ? 0 : (c2 / (nCols - 1)) * 2 - 1;
        var dv2 = data.clampAt != null && Math.abs(v2) > data.clampAt
          ? (v2 > 0 ? data.clampAt : -data.clampAt) : v2;
        var p2 = project(xN2, (dv2 - data.lo) / span, zN);
        if (!started) { ctx.moveTo(p2[0], p2[1]); started = true; } else ctx.lineTo(p2[0], p2[1]);
      }
      ctx.stroke();

      // Label at the near end of each ridge.
      var lastIdx = -1;
      for (var k = nCols - 1; k >= 0; k--) { if (r.vals[k] != null) { lastIdx = k; break; } }
      if (lastIdx >= 0 && dim === 1) {
        var lv = r.vals[lastIdx] as number;
        if (data.clampAt != null && Math.abs(lv) > data.clampAt) lv = lv > 0 ? data.clampAt : -data.clampAt;
        var lp = project(1.03, (lv - data.lo) / span, zN);
        labels.push({
          x: lp[0] + 5, y: lp[1] + 4,
          text: r.label.length > 16 ? r.label.slice(0, 15) + "…" : r.label,
          hot: !!(hover && hover.ridge === o.i),
          color: r.color,
        });
      }
    });

    // Place labels last, nearest ridge first, skipping any that would collide with one
    // already drawn. Ridges sit close together at shallow angles, and overlapping text
    // is worse than no text — a hover tooltip names the hidden ones anyway.
    ctx.textAlign = "left";
    var placed: { y: number; x: number }[] = [];
    labels.reverse().forEach(function (L) {
      var clash = placed.some(function (q) { return Math.abs(q.y - L.y) < 12 && Math.abs(q.x - L.x) < 120; });
      if (clash && !L.hot) return;
      placed.push({ y: L.y, x: L.x });
      ctx.font = (L.hot ? "600 " : "") + "11px system-ui, sans-serif";
      // A dark pad keeps text legible where it crosses a bright ridge.
      var w = ctx.measureText(L.text).width;
      ctx.fillStyle = "rgba(6,9,15,.62)";
      ctx.fillRect(L.x - 3, L.y - 9, w + 6, 13);
      ctx.fillStyle = L.hot ? "#fff" : "rgba(205,216,232,.88)";
      ctx.fillText(L.text, L.x, L.y);
    });
  }, [data, yaw, pitch, zoom, hover, props.days, props.mode, H]);

  function onDown(e: React.PointerEvent) {
    setSpin(false);
    if (e.button === 2 || e.shiftKey) {
      panDrag.current = { x: e.clientX, y: e.clientY, px: pan.current.x, py: pan.current.y };
    } else {
      drag.current = { x: e.clientX, y: e.clientY, yaw: yaw, pitch: pitch };
    }
    (e.target as Element).setPointerCapture(e.pointerId);
  }
  function onMove(e: React.PointerEvent) {
    if (panDrag.current) {
      pan.current = {
        x: panDrag.current.px + (e.clientX - panDrag.current.x),
        y: panDrag.current.py + (e.clientY - panDrag.current.y),
      };
      setYaw(function (y) { return y; });       // nudge a repaint
      return;
    }
    if (drag.current) {
      setYaw(drag.current.yaw + (e.clientX - drag.current.x) * 0.008);
      setPitch(Math.max(-0.2, Math.min(1.35, drag.current.pitch - (e.clientY - drag.current.y) * 0.006)));
      return;
    }
    // Hover test against the drawn bar tops.
    var rect = (e.currentTarget as Element).getBoundingClientRect();
    var mx = e.clientX - rect.left, my = e.clientY - rect.top;
    var best = null, bestD = 18 * 18;
    for (var i = 0; i < hitmap.current.length; i++) {
      var h = hitmap.current[i];
      var d = (h.x - mx) * (h.x - mx) + (h.y - my) * (h.y - my);
      if (d < bestD) { bestD = d; best = h; }
    }
    setHover(best ? { ridge: best.r, col: best.c } : null);
  }
  function onUp(e: React.PointerEvent) {
    drag.current = null; panDrag.current = null;
    try { (e.target as Element).releasePointerCapture(e.pointerId); } catch (err) { /* already gone */ }
  }
  function onWheel(e: React.WheelEvent) {
    setSpin(false);
    setZoom(function (z) { return Math.max(0.4, Math.min(4, z * (e.deltaY > 0 ? 0.9 : 1.1))); });
  }

  var hv = hover ? data.rows[hover.ridge] : null;
  var hvVal = hv ? hv.vals[hover!.col] : null;
  var hvDay = hover ? props.days[hover.col] : null;

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <canvas ref={canvasRef}
        style={{ display: "block", cursor: drag.current ? "grabbing" : "grab", touchAction: "none" }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}
        onWheel={onWheel} onContextMenu={function (e) { e.preventDefault(); }} />

      <div style={{ position: "absolute", top: 0, right: 0, display: "flex", gap: 6 }}>
        <button onClick={function () { setSpin(!spin); }} style={btn}>{spin ? "Pause" : "Rotate"}</button>
        <button onClick={function () { setZoom(function (z) { return Math.min(4, z * 1.25); }); }} style={btn}>+</button>
        <button onClick={function () { setZoom(function (z) { return Math.max(0.4, z / 1.25); }); }} style={btn}>−</button>
        <button onClick={function () {
          setYaw(-0.62); setPitch(0.52); setZoom(1); pan.current = { x: 0, y: 0 };
        }} style={btn}>Reset</button>
      </div>

      {hv && hvVal != null && (
        <div style={{
          position: "absolute", left: 0, bottom: 0, background: "#121a26",
          border: "1px solid rgba(255,255,255,.14)", borderRadius: 9, padding: "9px 12px",
          fontSize: 12, pointerEvents: "none",
        }}>
          <div style={{ fontWeight: 600, color: INK }}>{hv.label}</div>
          <div style={{ color: INK3, fontSize: 10.5, marginTop: 2 }}>
            {hvDay ? new Date(hvDay).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : ""}
          </div>
          <div style={{
            fontFamily: "ui-monospace, monospace", marginTop: 3,
            color: props.mode === "value" ? INK : hvVal >= 0 ? GOOD : BAD,
          }}>
            {props.mode === "pct" || props.mode === "daily"
              ? (hvVal >= 0 ? "+" : "") + hvVal.toFixed(2) + "%"
              : (hvVal >= 0 && props.mode === "pnl" ? "+" : "") + compact(hvVal)}
            {data.clampAt != null && Math.abs(hvVal) > data.clampAt && (
              <span style={{ color: INK3, fontWeight: 400 }}> · beyond the scale, bar capped</span>
            )}
          </div>
        </div>
      )}

      <div style={{ fontSize: 11, color: INK3, marginTop: 8, lineHeight: 1.55 }}>
        Drag to rotate · scroll to zoom · shift-drag to pan · hover a bar for its exact figure.
        Time runs left to right, one ridge per holding.
        {props.mode === "daily" && <> Bars with a white cap moved further than the scale shows.</>}
        <strong style={{ color: INK2 }}> Read shape and timing here, not precise magnitudes</strong> —
        perspective shrinks the far side and near ridges hide what is behind them. The table below is
        the place for exact numbers.
      </div>
    </div>
  );
}

var btn: React.CSSProperties = {
  background: "rgba(10,14,22,.75)", border: "1px solid " + LINE, color: INK3,
  borderRadius: 7, padding: "4px 10px", fontSize: 11, cursor: "pointer", minWidth: 30,
};
