"use client";

// Every moving-average pair, scored twice.
//
// The point of this panel is the COMPARISON, which drives three decisions:
//
//  1. One colour scale across both grids, computed from the two together. Letting
//     each panel scale to its own range is the single easiest way to make this
//     chart lie: the fitted half and the honest half would then look equally green
//     and the whole exercise would show nothing.
//  2. Sharpe and CAGR are magnitudes, so they get a sequential ramp - one hue,
//     dark to light. "Against buy and hold" is a polarity with a meaningful zero,
//     so it gets a diverging scale with a neutral grey midpoint and two hues.
//  3. Those two hues are orange and blue, not the red and green this kind of
//     heatmap usually uses. Measured on the palette validator, red/green separate
//     by ΔE 6.5 under protanopia and orange/blue by 26.8 - a four-fold difference
//     on the one chart whose entire content is colour.

import { useEffect, useMemo, useRef, useState } from "react";
import { Card, Stat, Segmented, INK, INK2, INK3, LINE, GOOD, BAD } from "../viz";

type Hold = { sharpe: number; cagr: number; maxdd: number };
type Half = { from: string; to: string; days: number; sharpe: (number | null)[]; cagr: (number | null)[]; hold: Hold };

export type MaGrid = {
  coin: string; maxPeriod: number; costBps: number; source: string; candles: number;
  generatedAt: string;
  inSample: Half; outSample: Half;
  verdict: {
    bestInSample: { fast: number; slow: number; sharpe: number; cagr: number; trades: number };
    sameCellOutOfSample: { sharpe: number; cagr: number; maxdd: number } | null;
    outOfSampleRank: number | null;
    outOfSampleCells: number;
    bestOutOfSample: { fast: number; slow: number; sharpe: number; cagr: number };
    medianOutOfSampleSharpe: number;
    medianOutOfSampleCagr: number;
  };
  error?: string;
};

type Metric = "sharpe" | "cagr" | "excess";

// Sequential: one hue, dark to light. Lightness is strictly monotonic across the
// steps (0.32 → 0.45 → 0.60 → 0.76 → 0.87), which is what makes a ramp readable;
// the categorical checks do not apply to it.
var SEQ = ["#123a2b", "#15654a", "#199e70", "#4fc99b", "#c6f0dd"];
// Diverging: two hues either side of a neutral grey. Never a hue at the midpoint.
var DIV_LOW = "#d95926";
var DIV_MID = "#4a5568";
var DIV_HIGH = "#3987e5";
var INVALID = "#171d27";

function hex2rgb(h: string) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function lerp(a: number[], b: number[], t: number) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function rampSeq(t: number) {
  var x = Math.max(0, Math.min(1, t)) * (SEQ.length - 1);
  var i = Math.min(SEQ.length - 2, Math.floor(x));
  return lerp(hex2rgb(SEQ[i]), hex2rgb(SEQ[i + 1]), x - i);
}
function rampDiv(t: number) {
  // t in [-1, 1]
  if (t >= 0) return lerp(hex2rgb(DIV_MID), hex2rgb(DIV_HIGH), Math.min(1, t));
  return lerp(hex2rgb(DIV_MID), hex2rgb(DIV_LOW), Math.min(1, -t));
}

function Heat(props: {
  half: Half; metric: Metric; maxp: number;
  lo: number; hi: number; mark: { fast: number; slow: number };
  label: string; sub: string;
}) {
  var ref = useRef<HTMLCanvasElement | null>(null);
  var [hover, setHover] = useState<{ f: number; s: number; v: number | null; x: number; y: number } | null>(null);
  var maxp = props.maxp;

  var values = useMemo(function () {
    var src = props.metric === "cagr" ? props.half.cagr : props.half.sharpe;
    if (props.metric !== "excess") return src;
    var ref0 = props.half.hold.sharpe;
    return src.map(function (v) { return v == null ? null : v - ref0; });
  }, [props.half, props.metric]);

  useEffect(function () {
    var cv = ref.current;
    if (!cv) return;
    var ctx = cv.getContext("2d");
    if (!ctx) return;
    var img = ctx.createImageData(maxp, maxp);
    var span = props.hi - props.lo || 1;
    var absMax = Math.max(Math.abs(props.lo), Math.abs(props.hi)) || 1;

    for (var f = 1; f <= maxp; f++) {
      for (var s = 1; s <= maxp; s++) {
        var v = values[(f - 1) * maxp + (s - 1)];
        // Canvas rows run top-down; the fast period should read bottom-up, as on
        // any other chart with a numeric y axis.
        var px = ((maxp - f) * maxp + (s - 1)) * 4;
        var rgb;
        if (v == null) rgb = hex2rgb(INVALID);
        else if (props.metric === "excess") rgb = rampDiv(v / absMax);
        else rgb = rampSeq((v - props.lo) / span);
        img.data[px] = rgb[0]; img.data[px + 1] = rgb[1]; img.data[px + 2] = rgb[2];
        img.data[px + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [values, maxp, props.lo, props.hi, props.metric]);

  function onMove(e: React.MouseEvent<HTMLDivElement>) {
    var box = e.currentTarget.getBoundingClientRect();
    var s = Math.round((e.clientX - box.left) / box.width * (maxp - 1)) + 1;
    var f = maxp - Math.round((e.clientY - box.top) / box.height * (maxp - 1));
    if (s < 1 || s > maxp || f < 1 || f > maxp) { setHover(null); return; }
    setHover({ f: f, s: s, v: values[(f - 1) * maxp + (s - 1)], x: e.clientX - box.left, y: e.clientY - box.top });
  }

  var markLeft = (props.mark.slow - 1) / (maxp - 1) * 100;
  var markTop = (maxp - props.mark.fast) / (maxp - 1) * 100;
  var unit = props.metric === "cagr" ? "%" : "";

  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: INK, fontWeight: 600, marginBottom: 2 }}>{props.label}</div>
      <div style={{ fontSize: 10.5, color: INK3, marginBottom: 8 }}>{props.sub}</div>
      <div
        style={{ position: "relative", width: "100%", aspectRatio: "1 / 1", borderRadius: 8, overflow: "hidden", border: "1px solid " + LINE, cursor: "crosshair" }}
        onMouseMove={onMove}
        onMouseLeave={function () { setHover(null); }}
      >
        <canvas ref={ref} width={maxp} height={maxp}
                style={{ width: "100%", height: "100%", display: "block", imageRendering: "pixelated" }} />
        {/* The in-sample winner, drawn on BOTH panels — the whole question is where
            that one cell lands when it is scored on days it never saw. */}
        <div style={{
          position: "absolute", left: markLeft + "%", top: markTop + "%",
          width: 13, height: 13, marginLeft: -7, marginTop: -7,
          border: "2px solid #ffffff", borderRadius: "50%", boxShadow: "0 0 0 1.5px rgba(0,0,0,.65)",
          pointerEvents: "none",
        }} />
        {hover && (
          <div style={{
            position: "absolute", left: Math.min(hover.x + 12, 200), top: Math.max(4, hover.y - 46),
            background: "#121a26", border: "1px solid rgba(255,255,255,.14)", borderRadius: 8,
            padding: "6px 9px", fontSize: 11, pointerEvents: "none", whiteSpace: "nowrap",
          }}>
            <div style={{ color: INK3, fontSize: 10 }}>{hover.f} / {hover.s}</div>
            <div style={{ color: INK, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
              {hover.v == null ? "fast ≥ slow" : hover.v.toFixed(2) + unit}
            </div>
          </div>
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: INK3, marginTop: 5 }}>
        <span>slow period 1</span><span>{maxp}</span>
      </div>
    </div>
  );
}

export function MaGridPanel() {
  var [g, setG] = useState<MaGrid | null>(null);
  var [err, setErr] = useState<string | null>(null);
  var [loading, setLoading] = useState(true);
  var [metric, setMetric] = useState<Metric>("sharpe");

  useEffect(function () {
    var dead = false;
    fetch("/api/ma-grid")
      .then(function (r) { return r.json(); })
      .then(function (j) { if (dead) return; if (j.error) setErr(j.error); else setG(j); })
      .catch(function (e) { if (!dead) setErr(String(e.message || e)); })
      .finally(function () { if (!dead) setLoading(false); });
    return function () { dead = true; };
  }, []);

  // One domain for both panels, from both panels. See the note at the top.
  var domain = useMemo(function () {
    if (!g) return { lo: 0, hi: 1 };
    var pick = function (h: Half) {
      var src = metric === "cagr" ? h.cagr : h.sharpe;
      if (metric !== "excess") return src.filter(function (v) { return v != null; }) as number[];
      return src.filter(function (v) { return v != null; }).map(function (v) { return (v as number) - h.hold.sharpe; });
    };
    var all = pick(g.inSample).concat(pick(g.outSample)).sort(function (a, b) { return a - b; });
    if (!all.length) return { lo: 0, hi: 1 };
    // Clipped to the 2nd–98th percentile so a handful of degenerate cells cannot
    // flatten the rest of the picture into one colour.
    var q = function (p: number) { return all[Math.min(all.length - 1, Math.max(0, Math.floor(all.length * p)))]; };
    return { lo: q(0.02), hi: q(0.98) };
  }, [g, metric]);

  if (loading) return <Card title="Every moving-average pair"><p style={{ color: INK3, fontSize: 12 }}>Loading the grid…</p></Card>;

  if (err || !g) {
    return (
      <Card title="Every moving-average pair" subtitle="Not built yet.">
        <p style={{ fontSize: 12, color: INK2, lineHeight: 1.6 }}>
          Run <code style={{ color: INK }}>node scripts/ma-grid.mjs</code> to compute it.
          It scores ~20,000 pairs twice over daily history and takes about a second.
        </p>
        {err && <p style={{ fontSize: 11, color: INK3, marginTop: 8 }}>{err}</p>}
      </Card>
    );
  }

  var v = g.verdict;
  var decayCagr = v.sameCellOutOfSample ? v.bestInSample.cagr - v.sameCellOutOfSample.cagr : null;
  var pctile = v.outOfSampleRank != null ? v.outOfSampleRank / v.outOfSampleCells * 100 : null;
  var beatHold = v.sameCellOutOfSample ? v.sameCellOutOfSample.cagr - g.outSample.hold.cagr : null;

  return (
    <Card
      title="Every moving-average pair, scored twice"
      subtitle={
        "Each cell is one fast/slow simple-moving-average crossover on " + g.coin +
        ", long while fast is above slow and flat otherwise, charged " + g.costBps +
        "bps per switch. " + g.candles.toLocaleString() + " daily candles are cut in half: " +
        "every pair is fitted on the left panel and then scored on the right, on days it never saw. " +
        "Both panels share one colour scale, so they can be compared at all."
      }
      right={
        <Segmented
          value={metric}
          onChange={function (k) { setMetric(k as Metric); }}
          options={[{ k: "sharpe", label: "Sharpe" }, { k: "cagr", label: "CAGR" }, { k: "excess", label: "vs hold" }]}
        />
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 18, marginBottom: 18 }}>
        <Heat half={g.inSample} metric={metric} maxp={g.maxPeriod} lo={domain.lo} hi={domain.hi}
              mark={{ fast: v.bestInSample.fast, slow: v.bestInSample.slow }}
              label="Fitted here" sub={g.inSample.from + " → " + g.inSample.to + " · " + g.inSample.days.toLocaleString() + " days"} />
        <Heat half={g.outSample} metric={metric} maxp={g.maxPeriod} lo={domain.lo} hi={domain.hi}
              mark={{ fast: v.bestInSample.fast, slow: v.bestInSample.slow }}
              label="Scored here" sub={g.outSample.from + " → " + g.outSample.to + " · " + g.outSample.days.toLocaleString() + " days"} />
      </div>

      <p style={{ fontSize: 11, color: INK3, lineHeight: 1.6, marginBottom: 18 }}>
        The ringed cell is the same pair on both panels: {v.bestInSample.fast}/{v.bestInSample.slow},
        the best of {v.outOfSampleCells.toLocaleString()} on the left. Vertical axis is the fast
        period, horizontal the slow one; the dark triangle is where fast ≥ slow and the rule is
        undefined. {metric === "excess"
          ? "Blue beat buy-and-hold over that half, orange lost to it, grey matched it."
          : "Lighter is better, on a scale shared by both panels."}
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginBottom: 14 }}>
        <Stat label="Best, fitted" value={v.bestInSample.fast + " / " + v.bestInSample.slow}
              tone="flat" sub={"Sharpe " + v.bestInSample.sharpe.toFixed(2) + " · " + v.bestInSample.cagr.toFixed(0) + "% a year"} />
        <Stat label="Out of sample"
              value={v.sameCellOutOfSample ? v.sameCellOutOfSample.cagr.toFixed(0) + "% a year" : "—"}
              tone={decayCagr != null && decayCagr > 0 ? "bad" : "good"}
              sub={v.sameCellOutOfSample ? "Sharpe " + v.sameCellOutOfSample.sharpe.toFixed(2) : ""}
              hint="The same parameters, scored on the half they were not chosen on." />
        <Stat label="Where it ranked"
              value={v.outOfSampleRank != null ? "#" + v.outOfSampleRank.toLocaleString() : "—"}
              tone="flat"
              sub={pctile != null ? "top " + pctile.toFixed(1) + "% of pairs" : ""} />
        <Stat label="Median pair" value={v.medianOutOfSampleCagr.toFixed(0) + "% a year"}
              tone="flat" sub={"Sharpe " + v.medianOutOfSampleSharpe.toFixed(2)}
              hint="What you would have got by picking a pair at random instead of optimising." />
        <Stat label="Buy and hold" value={g.outSample.hold.cagr.toFixed(0) + "% a year"}
              tone="flat" sub={"Sharpe " + g.outSample.hold.sharpe.toFixed(2)}
              hint="The thing every cell has to beat to have been worth the effort." />
      </div>

      <div style={{ fontSize: 12, color: INK2, lineHeight: 1.65, borderTop: "1px solid " + LINE, paddingTop: 14 }}>
        <strong style={{ color: INK }}>What this actually shows.</strong>{" "}
        {decayCagr != null && decayCagr > 0 && (
          <>The winner&rsquo;s return fell from <b style={{ color: INK }}>{v.bestInSample.cagr.toFixed(0)}%</b> a
          year to <b style={{ color: INK }}>{v.sameCellOutOfSample!.cagr.toFixed(0)}%</b> once it was scored on
          days it had not been chosen on. The backtested figure was not a forecast; roughly{" "}
          {(decayCagr / v.bestInSample.cagr * 100).toFixed(0)}% of it was the selection itself. </>
        )}
        {pctile != null && pctile <= 10 && (
          <>It is fairer than the usual telling, though: the pair still placed in the top{" "}
          {pctile.toFixed(1)}% out of sample, so the <i>ranking</i> carried information even
          though the <i>level</i> did not. </>
        )}
        {beatHold != null && beatHold < 0 && (
          <>But it still returned less than simply holding {g.coin} over the same window
          ({v.sameCellOutOfSample!.cagr.toFixed(0)}% against {g.outSample.hold.cagr.toFixed(0)}%),
          which is the comparison that decides whether any of the work was worth doing. </>
        )}
        <br /><br />
        <strong style={{ color: INK }}>Read the plateau, not the peak.</strong>{" "}
        The broad region that is bright on <i>both</i> panels is the real finding — a wide band
        where the idea works at all. The single brightest cell inside it carries no extra
        information, because the neighbours agreeing with it are not independent confirmation:
        {" "}{v.bestInSample.fast}/{v.bestInSample.slow} and {v.bestInSample.fast}/{v.bestInSample.slow + 1} are
        nearly the same strategy tested on the same days. They agree because they are the same
        bet, not because the result replicated.
      </div>

      <p style={{ fontSize: 10.5, color: INK3, marginTop: 14, lineHeight: 1.55 }}>
        {g.candles.toLocaleString()} daily candles from {g.source}, {g.inSample.from} to {g.outSample.to}.
        One split at the midpoint, not a rolling walk-forward, so this is one draw rather than a
        distribution — a different cut date would give different numbers. Costs are a flat{" "}
        {g.costBps}bps per switch with no slippage model, which flatters the fastest cells.
        Long-only and unlevered, so it is not the bot&rsquo;s strategy, which also targets volatility.
      </p>
    </Card>
  );
}
