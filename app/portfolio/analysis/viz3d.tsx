"use client";

import { useEffect, useRef, useState } from "react";
import { INK, INK2, INK3, LINE, SURFACE, compact } from "../viz";

/* ──────────────────────────────────────────────────────────────────────────
   On 3D: perspective foreshortening and occlusion make 3D a bad way to
   compare magnitudes — a 3D bar or pie reads wrong by construction, and no
   amount of rotation fixes it. It earns its place only when the data really
   has three dimensions and no single flat view is correct.

   That is the case here. Assets are embedded in a 3-space derived from their
   correlation distances, so proximity means "these move together". There is
   no canonical 2D projection of that structure, and rotating it is how you
   see which clusters are genuinely close rather than merely overlapping from
   one angle. Size still encodes position value — but on a 2D-projected disc,
   not a shaded solid, so area stays comparable regardless of depth.
   ────────────────────────────────────────────────────────────────────────── */

export type Node3D = {
  label: string; x: number; y: number; z: number;
  weightUsd: number; color: string; volPct: number; returnPct: number | null;
};

function rotate(p: { x: number; y: number; z: number }, yaw: number, pitch: number) {
  var cy = Math.cos(yaw), sy = Math.sin(yaw);
  var x1 = p.x * cy - p.z * sy;
  var z1 = p.x * sy + p.z * cy;
  var cx = Math.cos(pitch), sx = Math.sin(pitch);
  var y1 = p.y * cx - z1 * sx;
  var z2 = p.y * sx + z1 * cx;
  return { x: x1, y: y1, z: z2 };
}

export function CorrelationSpace(props: { nodes: Node3D[]; edges?: { a: number; b: number; r: number }[]; height?: number }) {
  var H = props.height || 420;
  var [yaw, setYaw] = useState(0.6);
  var [pitch, setPitch] = useState(-0.35);
  var [spin, setSpin] = useState(true);
  var [hover, setHover] = useState<number | null>(null);
  var drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  var raf = useRef<number | null>(null);

  useEffect(function () {
    if (!spin) return;
    var last = performance.now();
    function tick(now: number) {
      var dt = (now - last) / 1000; last = now;
      setYaw(function (y) { return y + dt * 0.28; });
      raf.current = requestAnimationFrame(tick);
    }
    raf.current = requestAnimationFrame(tick);
    return function () { if (raf.current) cancelAnimationFrame(raf.current); };
  }, [spin]);

  var nodes = props.nodes;
  if (!nodes.length) return <div style={{ color: INK3, fontSize: 12.5, padding: 40, textAlign: "center" }}>Not enough history to place assets.</div>;

  // Normalise the embedding into a unit cube so the view is stable run to run.
  var ex = nodes.map(function (n) { return Math.abs(n.x); });
  var ey = nodes.map(function (n) { return Math.abs(n.y); });
  var ez = nodes.map(function (n) { return Math.abs(n.z); });
  var scale = Math.max(Math.max.apply(null, ex), Math.max.apply(null, ey), Math.max.apply(null, ez)) || 1;

  var W = 760;
  var cx = W / 2, cy = H / 2;
  var R = Math.min(W, H) * 0.34;
  var maxW = Math.max.apply(null, nodes.map(function (n) { return Math.abs(n.weightUsd); })) || 1;

  var projected = nodes.map(function (n, i) {
    var p = rotate({ x: n.x / scale, y: n.y / scale, z: n.z / scale }, yaw, pitch);
    var persp = 1 / (1 + p.z * 0.32);           // mild perspective; depth is a cue, not the encoding
    return {
      i: i, n: n,
      sx: cx + p.x * R * persp,
      sy: cy + p.y * R * persp,
      depth: p.z,
      // Radius tracks sqrt(value) so AREA is proportional to value, and is not
      // scaled by depth — otherwise the far side would read as smaller holdings.
      r: 5 + 22 * Math.sqrt(Math.abs(n.weightUsd) / maxW),
      dim: 0.45 + 0.55 * (1 - Math.min(1, Math.max(0, (p.z + 1) / 2))),
    };
  }).sort(function (a, b) { return b.depth - a.depth; });   // far first

  function onDown(e: React.PointerEvent) {
    setSpin(false);
    drag.current = { x: e.clientX, y: e.clientY, yaw: yaw, pitch: pitch };
    (e.target as Element).setPointerCapture(e.pointerId);
  }
  function onMove(e: React.PointerEvent) {
    if (!drag.current) return;
    var dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
    setYaw(drag.current.yaw + dx * 0.009);
    setPitch(Math.max(-1.3, Math.min(1.3, drag.current.pitch + dy * 0.009)));
  }
  function onUp(e: React.PointerEvent) {
    drag.current = null;
    try { (e.target as Element).releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
  }

  var hv = hover == null ? null : nodes[hover];

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={"0 0 " + W + " " + H} width="100%" height={H}
        style={{ display: "block", cursor: drag.current ? "grabbing" : "grab", touchAction: "none" }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}>
        {/* A faint floor grid gives the rotation something to read against. */}
        {[-1, -0.5, 0, 0.5, 1].map(function (g, gi) {
          var a = rotate({ x: -1, y: 0.95, z: g }, yaw, pitch);
          var b = rotate({ x: 1, y: 0.95, z: g }, yaw, pitch);
          var c = rotate({ x: g, y: 0.95, z: -1 }, yaw, pitch);
          var d = rotate({ x: g, y: 0.95, z: 1 }, yaw, pitch);
          var pr = function (p: any) { var k = 1 / (1 + p.z * 0.32); return [cx + p.x * R * k, cy + p.y * R * k]; };
          var A = pr(a), B = pr(b), C = pr(c), D = pr(d);
          return (
            <g key={gi} stroke="rgba(255,255,255,.06)" strokeWidth="1">
              <line x1={A[0]} y1={A[1]} x2={B[0]} y2={B[1]} />
              <line x1={C[0]} y1={C[1]} x2={D[0]} y2={D[1]} />
            </g>
          );
        })}

        {/* Only strong links are drawn; every pair would be a hairball. */}
        {(props.edges || []).map(function (e, ei) {
          var A = projected.find(function (p) { return p.i === e.a; });
          var B = projected.find(function (p) { return p.i === e.b; });
          if (!A || !B) return null;
          var on = hover == null || hover === e.a || hover === e.b;
          return (
            <line key={ei} x1={A.sx} y1={A.sy} x2={B.sx} y2={B.sy}
              stroke={e.r > 0 ? "rgba(217,89,38,.5)" : "rgba(57,135,229,.5)"}
              strokeWidth={Math.max(0.6, Math.abs(e.r) * 2.4)}
              opacity={on ? Math.abs(e.r) * 0.9 : 0.06} />
          );
        })}

        {projected.map(function (p) {
          var on = hover == null || hover === p.i;
          return (
            <g key={p.n.label} opacity={on ? 1 : 0.25}
              onMouseEnter={function () { setHover(p.i); }}
              onMouseLeave={function () { setHover(null); }}>
              <circle cx={p.sx} cy={p.sy} r={p.r} fill={p.n.color} opacity={p.dim}
                stroke={SURFACE} strokeWidth="2" />
              {(p.r > 13 || hover === p.i) && (
                <text x={p.sx} y={p.sy + p.r + 12} textAnchor="middle"
                  fill={hover === p.i ? INK : INK2} fontSize="10.5"
                  style={{ pointerEvents: "none", fontWeight: hover === p.i ? 600 : 400 }}>
                  {p.n.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div style={{ position: "absolute", top: 0, right: 0, display: "flex", gap: 7 }}>
        <button onClick={function () { setSpin(!spin); }}
          style={{ background: "transparent", border: "1px solid " + LINE, color: INK3, borderRadius: 7, padding: "4px 10px", fontSize: 11, cursor: "pointer" }}>
          {spin ? "Pause" : "Rotate"}
        </button>
        <button onClick={function () { setYaw(0.6); setPitch(-0.35); }}
          style={{ background: "transparent", border: "1px solid " + LINE, color: INK3, borderRadius: 7, padding: "4px 10px", fontSize: 11, cursor: "pointer" }}>
          Reset
        </button>
      </div>

      {hv && (
        <div style={{ position: "absolute", left: 0, bottom: 0, background: "#121a26", border: "1px solid rgba(255,255,255,.14)", borderRadius: 9, padding: "9px 12px", fontSize: 12, pointerEvents: "none" }}>
          <div style={{ fontWeight: 600, color: INK }}>{hv.label}</div>
          <div style={{ color: INK2, fontFamily: "ui-monospace, monospace", marginTop: 3 }}>
            {compact(hv.weightUsd)} · vol {hv.volPct.toFixed(0)}%
            {hv.returnPct != null && <> · {hv.returnPct >= 0 ? "+" : ""}{hv.returnPct.toFixed(0)}%</>}
          </div>
        </div>
      )}

      <div style={{ fontSize: 11, color: INK3, marginTop: 8, lineHeight: 1.55 }}>
        Drag to rotate. Position comes from correlation distance — assets that move together sit together.
        Disc area is position size. Lines link pairs correlated above 0.5
        (<span style={{ color: "#d95926" }}>together</span>) or below −0.3
        (<span style={{ color: "#3987e5" }}>opposed</span>).
      </div>
    </div>
  );
}

/* ── Correlation heatmap ──────────────────────────────────────────────────
   Diverging scale: two hues with a neutral grey midpoint, never a rainbow and
   never a hue at zero — zero correlation is the absence of a relationship, so
   it should read as absence rather than as its own colour.
   ─────────────────────────────────────────────────────────────────────── */
function corrColor(r: number | null) {
  if (r == null) return "rgba(255,255,255,.04)";
  var t = Math.max(-1, Math.min(1, r));
  var mid = [58, 68, 84];
  var pos = [217, 89, 38];
  var neg = [57, 135, 229];
  var to = t >= 0 ? pos : neg;
  var k = Math.abs(t);
  var c = mid.map(function (m, i) { return Math.round(m + (to[i] - m) * k); });
  return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")";
}

export function CorrelationMatrix(props: { names: string[]; matrix: (number | null)[][] }) {
  var [hover, setHover] = useState<{ i: number; j: number } | null>(null);
  var n = props.names.length;
  if (!n) return <div style={{ color: INK3, fontSize: 12.5 }}>Not enough overlapping history.</div>;
  var cell = Math.max(17, Math.min(30, Math.floor(520 / n)));
  var labelW = 104;

  return (
    <div>
      <div style={{ overflowX: "auto" }}>
        <div style={{ display: "inline-block", minWidth: labelW + n * (cell + 2) }}>
          {props.names.map(function (rowName, i) {
            return (
              <div key={rowName} style={{ display: "flex", alignItems: "center", gap: 2, marginBottom: 2 }}>
                <div style={{
                  width: labelW, fontSize: 10.5, color: hover && hover.i === i ? INK : INK3,
                  textAlign: "right", paddingRight: 8, overflow: "hidden",
                  textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 0,
                }}>{rowName}</div>
                {props.names.map(function (colName, j) {
                  var r = props.matrix[i][j];
                  var on = !hover || hover.i === i || hover.j === j;
                  return (
                    <div key={colName}
                      onMouseEnter={function () { setHover({ i: i, j: j }); }}
                      onMouseLeave={function () { setHover(null); }}
                      title={rowName + " vs " + colName + ": " + (r == null ? "not enough data" : r.toFixed(2))}
                      style={{
                        width: cell, height: cell, flexShrink: 0, borderRadius: 3,
                        background: corrColor(r), opacity: on ? 1 : 0.3,
                        display: "flex", alignItems: "center", justifyContent: "center",
                        fontSize: cell >= 26 ? 9 : 0,
                        color: r != null && Math.abs(r) > 0.55 ? "#fff" : "rgba(255,255,255,.55)",
                        cursor: "default",
                      }}>
                      {cell >= 26 && r != null ? (Math.abs(r) >= 0.995 ? "1" : r.toFixed(1).replace("0.", ".")) : ""}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, fontSize: 11, color: INK3 }}>
        <span>−1 opposed</span>
        <div style={{ display: "flex", flex: 1, maxWidth: 220, height: 8, borderRadius: 4, overflow: "hidden" }}>
          {Array.from({ length: 41 }).map(function (_, k) {
            return <div key={k} style={{ flex: 1, background: corrColor(-1 + k * 0.05) }} />;
          })}
        </div>
        <span>+1 together</span>
        {hover && (
          <span style={{ marginLeft: "auto", color: INK2, fontFamily: "ui-monospace, monospace" }}>
            {props.names[hover.i]} · {props.names[hover.j]} ={" "}
            {props.matrix[hover.i][hover.j] == null ? "—" : (props.matrix[hover.i][hover.j] as number).toFixed(2)}
          </span>
        )}
      </div>
    </div>
  );
}
