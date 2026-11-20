"use client";

import { Card, SERIES, GOOD, BAD, INK, INK2, INK3, LINE, usd, compact, pct } from "../viz";

export type Forecast = {
  basis: string; note: string; sims: number; sampleDays: number;
  trackedUsd: number; coveragePct: number | null;
  distributions: {
    label: string; days: number;
    median: number; p05: number; p01: number; p25: number; p75: number; p95: number;
    expectedShortfall: number; var95Pct: number | null; var99Pct: number | null;
    esPct: number | null; probLoss: number; worstSimulated: number;
  }[];
  scenarios: {
    factor: string; shockPct: number; totalUsd: number;
    worst: { label: string; beta: number | null; movePct: number; deltaUsd: number }[];
  }[];
  liquidation: {
    symbol: string; dex?: string; side?: string;
    distancePct?: number; notionalUsd?: number; marginUsd?: number;
    probability: number | null; reason?: string;
  }[];
  forward?: {
    scale: { crypto: number; equity: number };
    impliedVol: { btc: number | null; equity: number | null; equityMonthAgo?: number | null };
    realisedVol: { crypto: number | null; equity: number | null; equityBasis?: string };
    distributions: Forecast["distributions"];
  } | null;
  caveats: string[];
};

export type Signals = {
  impliedVol: { btc: number | null; equity: number | null; equityMonthAgo?: number | null };
  realisedVol: { crypto: number | null; equity: number | null; equityBasis?: string };
  volScale: { crypto: number; equity: number };
  positioning: { symbol: string; dex?: string; side?: string; fundingAnnualPct: number;
                 openInterest: number; payingFunding?: boolean; crowded?: boolean }[];
  sentiment: { value: number; label: string; weekAgo: number | null; note: string } | null;
  hierarchy: string[];
};

/* A fan showing where the simulated outcomes landed. The wide band is the middle
   half, the thin whisker the 5th-to-95th, and the marker the median — so the shape
   of the risk is visible rather than reduced to one number. */
function Fan(props: { d: Forecast["distributions"][0]; scale: number }) {
  var W = 100;
  var mid = W / 2;
  var x = function (v: number) { return mid + (v / props.scale) * (W / 2); };
  var d = props.d;
  return (
    <div style={{ position: "relative", height: 26 }}>
      <div style={{ position: "absolute", left: mid + "%", top: 0, bottom: 0, width: 1, background: "rgba(255,255,255,.22)" }} />
      <div style={{
        position: "absolute", top: 11, height: 3, borderRadius: 2,
        left: Math.max(0, x(d.p05)) + "%", width: Math.max(0.5, x(d.p95) - Math.max(0, x(d.p05))) + "%",
        background: "rgba(255,255,255,.2)",
      }} />
      <div style={{
        position: "absolute", top: 7, height: 11, borderRadius: 3,
        left: Math.max(0, x(d.p25)) + "%", width: Math.max(0.5, x(d.p75) - Math.max(0, x(d.p25))) + "%",
        background: "rgba(57,135,229,.5)",
      }} />
      <div style={{
        position: "absolute", top: 5, height: 15, width: 2, background: INK,
        left: x(d.median) + "%",
      }} />
      <div style={{
        position: "absolute", top: 8, height: 9, width: 2, background: BAD,
        left: Math.max(0, x(d.p01)) + "%",
      }} title="99% VaR" />
    </div>
  );
}

export function SignalsPanel(props: { g: Signals }) {
  var g = props.g;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(420px,1fr))", gap: 14, alignItems: "start" }}>
      <Card title="Positioning"
        subtitle="Funding on the markets you actually hold. This is the honest version of sentiment: it measures what people did with money and are paying to keep doing, rather than what they posted. A long paying funding is both carrying a cost and standing in a crowded queue — which is what makes a liquidation cascade possible.">
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
              <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Market</th>
              <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Funding / yr</th>
              <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>You</th>
            </tr>
          </thead>
          <tbody>
            {(g.positioning || []).map(function (p) {
              return (
                <tr key={p.symbol + (p.dex || "")} style={{ borderTop: "1px solid " + LINE }}>
                  <td style={{ padding: "8px 10px 8px 0" }}>
                    {p.symbol}
                    <span style={{ color: INK3, fontSize: 10.5, marginLeft: 6 }}>{p.side} {p.dex}</span>
                    {p.crowded && <span style={{ color: "#e6a23c", fontSize: 10, marginLeft: 7 }}>crowded</span>}
                  </td>
                  <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace",
                               color: p.payingFunding ? BAD : GOOD }}>
                    {(p.fundingAnnualPct >= 0 ? "+" : "") + p.fundingAnnualPct.toFixed(1) + "%"}
                  </td>
                  <td style={{ padding: "8px 0 8px 10px", textAlign: "right", fontSize: 11.5,
                               color: p.payingFunding ? BAD : GOOD }}>
                    {p.payingFunding ? "pay" : "receive"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card title="Context, and what is deliberately absent"
        subtitle="Not everything that looks like information is worth acting on, so the ranking is stated rather than implied.">
        {g.sentiment && (
          <div style={{ border: "1px solid " + LINE, borderRadius: 10, padding: "12px 14px", marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <span style={{ fontSize: 10.5, color: INK3, textTransform: "uppercase", letterSpacing: .9 }}>Crypto Fear &amp; Greed</span>
              <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace", fontSize: 19,
                             color: g.sentiment.value < 25 ? BAD : g.sentiment.value > 75 ? "#e6a23c" : INK }}>
                {g.sentiment.value}
              </span>
              <span style={{ color: INK2, fontSize: 12 }}>{g.sentiment.label}</span>
            </div>
            {g.sentiment.weekAgo != null && (
              <div style={{ fontSize: 11, color: INK3, marginTop: 4 }}>a week ago: {g.sentiment.weekAgo}</div>
            )}
            <div style={{ fontSize: 11, color: INK3, marginTop: 6, lineHeight: 1.5 }}>{g.sentiment.note}</div>
          </div>
        )}
        <ol style={{ margin: 0, paddingLeft: 18, color: INK2, fontSize: 12, lineHeight: 1.75 }}>
          {(g.hierarchy || []).map(function (hLine, i) { return <li key={i}>{hLine}</li>; })}
        </ol>
      </Card>
    </div>
  );
}

export function ForecastPanel(props: { f: Forecast; totalUsd: number }) {
  var f = props.f;
  var scale = Math.max.apply(null, f.distributions.map(function (d) {
    return Math.max(Math.abs(d.p01), Math.abs(d.p95));
  }).concat([1])) * 1.05;

  return (
    <>
      <Card title="How much could this move"
        subtitle={f.note + " Based on " + f.sims.toLocaleString() + " resampled paths over " +
          f.sampleDays + " days of history, covering " +
          (f.coveragePct == null ? "—" : f.coveragePct.toFixed(0) + "%") + " of the portfolio."}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 720 }}>
            <thead>
              <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
                <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Horizon</th>
                <th style={{ textAlign: "left", padding: "0 10px 9px", width: "34%" }}>Outcome range</th>
                <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Typical</th>
                <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Bad day (1 in 20)</th>
                <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Worse (1 in 100)</th>
                <th style={{ textAlign: "right", padding: "0 10px 9px" }}>If it goes bad</th>
                <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>Chance of a loss</th>
              </tr>
            </thead>
            <tbody>
              {f.distributions.map(function (d) {
                return (
                  <tr key={d.label} style={{ borderTop: "1px solid " + LINE }}>
                    <td style={{ padding: "11px 10px 11px 0", fontWeight: 600 }}>{d.label}</td>
                    <td style={{ padding: "11px 10px" }}><Fan d={d} scale={scale} /></td>
                    <td style={{ padding: "11px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>
                      {usd(d.median, 0)}
                    </td>
                    <td style={{ padding: "11px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: BAD }}>
                      {usd(d.p05, 0)}
                      <div style={{ color: INK3, fontSize: 10.5 }}>{d.var95Pct == null ? "" : d.var95Pct.toFixed(1) + "%"}</div>
                      {(function () {
                        var fw = f.forward && f.forward.distributions.find(function (x) { return x.label === d.label; });
                        if (!fw) return null;
                        return (
                          <div style={{ color: "#e6a23c", fontSize: 10.5, marginTop: 3 }}>
                            {usd(fw.p05, 0)} on implied vol
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ padding: "11px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: BAD }}>
                      {usd(d.p01, 0)}
                    </td>
                    <td style={{ padding: "11px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: BAD }}>
                      {usd(d.expectedShortfall, 0)}
                      <div style={{ color: INK3, fontSize: 10.5 }}>average of the worst 5%</div>
                    </td>
                    <td style={{ padding: "11px 0 11px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>
                      {d.probLoss.toFixed(0)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p style={{ fontSize: 11, color: INK3, marginTop: 12, lineHeight: 1.6 }}>
          The bar is the middle half of outcomes, the thin line the 5th to 95th percentile, the
          white mark the median and the red mark the 1-in-100 loss. Drift is stripped out, so a
          median near zero is by construction — this measures spread, not direction.
        </p>
      </Card>

      {f.forward && (
        <div style={{ marginTop: 14 }}>
          <Card title="What the market is charging for risk ahead"
            subtitle="The figures above are measured from what already happened. These rescale the same simulation to the volatility options traders are currently pricing for the next 30 days — the only genuinely forward-looking input available. The gap between the two is the point: a backward-looking window is stale by construction, because it measured a calm stretch right up until it wasn't.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12, marginBottom: 14 }}>
              {[
                { k: "Crypto", imp: f.forward.impliedVol.btc, real: f.forward.realisedVol.crypto,
                  sc: f.forward.scale.crypto, basis: "BTC implied (Deribit) vs BTC realised" },
                { k: "Equities", imp: f.forward.impliedVol.equity, real: f.forward.realisedVol.equity,
                  sc: f.forward.scale.equity, basis: f.forward.realisedVol.equityBasis || "VIX vs index realised" },
              ].map(function (r) {
                return (
                  <div key={r.k} style={{ border: "1px solid " + LINE, borderRadius: 10, padding: "11px 13px" }}>
                    <div style={{ fontSize: 10.5, color: INK3, textTransform: "uppercase", letterSpacing: .9 }}>{r.k}</div>
                    <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 17, marginTop: 5 }}>
                      <span style={{ color: INK3 }}>{r.real == null ? "—" : r.real.toFixed(1) + "%"}</span>
                      <span style={{ color: INK3, fontSize: 13 }}> → </span>
                      <span style={{ color: r.sc > 1.15 ? "#e6a23c" : INK }}>{r.imp == null ? "—" : r.imp.toFixed(1) + "%"}</span>
                    </div>
                    <div style={{ fontSize: 11, color: r.sc > 1.15 ? "#e6a23c" : INK3, marginTop: 3 }}>
                      risk scaled ×{r.sc.toFixed(2)}
                    </div>
                    <div style={{ fontSize: 10.5, color: INK3, marginTop: 4, lineHeight: 1.45 }}>{r.basis}</div>
                  </div>
                );
              })}
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
                  <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Horizon</th>
                  <th style={{ textAlign: "right", padding: "0 10px 9px" }}>95% VaR on history</th>
                  <th style={{ textAlign: "right", padding: "0 10px 9px" }}>95% VaR on implied vol</th>
                  <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {f.distributions.map(function (d) {
                  var fw = f.forward && f.forward.distributions.find(function (x) { return x.label === d.label; });
                  if (!fw) return null;
                  return (
                    <tr key={d.label} style={{ borderTop: "1px solid " + LINE }}>
                      <td style={{ padding: "9px 10px 9px 0", fontWeight: 600 }}>{d.label}</td>
                      <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK2 }}>{usd(d.p05, 0)}</td>
                      <td style={{ padding: "9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: "#e6a23c", fontWeight: 600 }}>{usd(fw.p05, 0)}</td>
                      <td style={{ padding: "9px 0 9px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: BAD }}>
                        {((fw.p05 / d.p05 - 1) * 100).toFixed(0)}% worse
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(420px,1fr))", gap: 14, marginTop: 14, alignItems: "start" }}>
        <Card title="If one thing broke"
          subtitle="A shock to one holding, with everything else moved by how it historically moves alongside it. Rows beyond the shocked asset are beta-implied — how things usually react, not a promise about this time.">
          {f.scenarios.map(function (s) {
            var pctOfTotal = props.totalUsd ? (s.totalUsd / props.totalUsd) * 100 : 0;
            return (
              <div key={s.factor + s.shockPct} style={{ padding: "10px 0", borderTop: "1px solid " + LINE }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span style={{ fontWeight: 600 }}>{s.factor} {s.shockPct}%</span>
                  <span style={{ marginLeft: "auto", fontFamily: "ui-monospace, monospace", color: BAD, fontSize: 13.5 }}>
                    {usd(s.totalUsd, 0)}
                  </span>
                  <span style={{ color: INK3, fontSize: 11.5, minWidth: 48, textAlign: "right" }}>
                    {pctOfTotal.toFixed(1)}%
                  </span>
                </div>
                <div style={{ color: INK3, fontSize: 11, marginTop: 4 }}>
                  worst hit: {s.worst.slice(0, 4).map(function (w) {
                    return w.label + " " + compact(w.deltaUsd);
                  }).join(" · ")}
                </div>
              </div>
            );
          })}
        </Card>

        <Card title="Liquidation risk"
          subtitle="Chance each perp touches its liquidation price within a month, simulated on that market's own history. A path counts the first time it crosses — not merely if it ends there.">
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: INK3, fontSize: 10.5, textTransform: "uppercase", letterSpacing: .7 }}>
                  <th style={{ textAlign: "left", padding: "0 10px 9px 0" }}>Market</th>
                  <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Distance</th>
                  <th style={{ textAlign: "right", padding: "0 10px 9px" }}>Notional</th>
                  <th style={{ textAlign: "right", padding: "0 0 9px 10px" }}>Chance in 1 month</th>
                </tr>
              </thead>
              <tbody>
                {f.liquidation.map(function (l) {
                  var p = l.probability;
                  var tone = p == null ? INK3 : p > 15 ? BAD : p > 5 ? "#e6a23c" : INK2;
                  return (
                    <tr key={l.symbol + (l.dex || "")} style={{ borderTop: "1px solid " + LINE }}>
                      <td style={{ padding: "8px 10px 8px 0" }}>
                        {l.symbol}
                        <span style={{ color: INK3, fontSize: 10.5, marginLeft: 6 }}>{l.side} {l.dex}</span>
                      </td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK3 }}>
                        {l.distancePct == null ? "—" : l.distancePct.toFixed(0) + "%"}
                      </td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: INK3 }}>
                        {l.notionalUsd == null ? "—" : compact(l.notionalUsd)}
                      </td>
                      <td style={{ padding: "8px 0 8px 10px", textAlign: "right", fontFamily: "ui-monospace, monospace", color: tone, fontWeight: p != null && p > 15 ? 600 : 400 }}>
                        {p == null ? <span style={{ fontSize: 11 }}>{l.reason}</span> : p.toFixed(1) + "%"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <div style={{ marginTop: 14 }}>
        <Card title="What this cannot tell you"
          subtitle="Stated plainly, because a number with a confidence interval is easy to trust further than it deserves.">
          <ul style={{ margin: 0, paddingLeft: 18, color: INK2, fontSize: 12, lineHeight: 1.8 }}>
            {f.caveats.map(function (c, i) { return <li key={i}>{c}</li>; })}
            <li>
              <strong style={{ color: "#e6a23c" }}>None of this forecasts returns.</strong> There is no
              honest way to do that from this data, so the simulation is deliberately centred on zero
              and says only how far things could move, not which way.
            </li>
          </ul>
        </Card>
      </div>
    </>
  );
}
