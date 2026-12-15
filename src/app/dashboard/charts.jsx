'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

// Charts for the Invest view, drawn in SVG (no chart library). Up = --gain, down = --jelly, via CSS classes.

const fmtPrice = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtTime = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

// A tiny line of recent prices. `values` oldest → newest; a flat line when there's no history.
export function Sparkline({ values, price, width = 88, height = 30 }) {
  const v = values?.length ? values : [price, price];
  const lo = Math.min(...v), hi = Math.max(...v);
  const span = hi - lo || 1;
  const step = width / (v.length - 1);
  const y = (p) => (hi === lo ? height / 2 : 2 + (height - 4) * (1 - (p - lo) / span));
  const d = v.map((p, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)} ${y(p).toFixed(1)}`).join(' ');
  const dir = v[v.length - 1] > v[0] ? 'is-up' : v[v.length - 1] < v[0] ? 'is-down' : 'is-flat';
  return (
    <svg className={`spark ${dir}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

// The big price chart for one team: a step line (the price only changes when someone trades) over the whole
// session, with a crosshair you can drag to read the price at any moment. Measures its own width so text stays crisp.
export function PriceChart({ data, height = 240 }) {
  const box = useRef(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chart = useMemo(() => {
    if (!data || !width) return null;
    const t0 = new Date(data.start).getTime();
    const t1 = Math.max(new Date(data.end).getTime(), t0 + 60_000);
    const pts = [{ t: t0, p: data.startPrice }, ...data.points.map((x) => ({ t: new Date(x.t).getTime(), p: x.p }))];
    const last = pts[pts.length - 1].p;
    const lo = Math.min(...pts.map((x) => x.p)), hi = Math.max(...pts.map((x) => x.p));
    const pad = Math.max((hi - lo) * 0.15, data.startPrice * 0.02);
    const min = Math.max(0, lo - pad), max = hi + pad;
    const L = 8, R = 52, T = 12, B = 26;
    const x = (t) => L + ((t - t0) / (t1 - t0)) * (width - L - R);
    const y = (p) => T + (1 - (p - min) / (max - min)) * (height - T - B);
    let d = `M${x(pts[0].t)} ${y(pts[0].p)}`;
    for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i].t).toFixed(1)} V${y(pts[i].p).toFixed(1)}`;
    d += ` H${x(t1).toFixed(1)}`;
    const area = `${d} V${height - B} H${x(t0)} Z`;
    const yTicks = [min + (max - min) * 0.15, (min + max) / 2, max - (max - min) * 0.15];
    const xTicks = [0, 1 / 3, 2 / 3, 1].map((f) => t0 + f * (t1 - t0));
    return { pts, x, y, d, area, yTicks, xTicks, t0, t1, L, R, T, B, up: last >= data.startPrice, last };
  }, [data, width, height]);

  function onMove(e) {
    if (!chart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const t = chart.t0 + ((px - chart.L) / (width - chart.L - chart.R)) * (chart.t1 - chart.t0);
    const tc = Math.min(chart.t1, Math.max(chart.t0, t));
    let p = chart.pts[0].p;
    for (const pt of chart.pts) { if (pt.t <= tc) p = pt.p; else break; }
    setHover({ t: tc, p });
  }

  const read = hover ?? (chart ? { t: chart.t1, p: chart.last } : null);
  return (
    <figure className={`pchart ${chart?.up === false ? 'is-down' : 'is-up'}`} aria-label={data ? `Share price of ${data.name} from ${fmtPrice(data.startPrice)} to ${fmtPrice(data.price)}` : 'Loading chart'}>
      <figcaption className="pchart-read" aria-live="off">
        {read ? <><b>{fmtPrice(read.p)}</b> <span>{hover ? `at ${fmtTime(read.t)}` : data?.live ? 'now' : 'at close'}</span></> : <span>Loading…</span>}
      </figcaption>
      <div ref={box} className="pchart-box" style={{ height }}>
        {chart ? (
          <svg width={width} height={height} onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} role="img" aria-hidden="true">
            <defs>
              <linearGradient id={`pfill-${data.teamId}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="currentColor" stopOpacity="0.28" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            {chart.yTicks.map((p) => (
              <g key={p}>
                <line className="pchart-grid" x1={chart.L} x2={width - chart.R} y1={chart.y(p)} y2={chart.y(p)} />
                <text className="pchart-axis" x={width - chart.R + 6} y={chart.y(p) + 4}>{fmtPrice(p)}</text>
              </g>
            ))}
            {/* The starting price: every team began here (always inside the range, since it's the first point). */}
            <line className="pchart-base" x1={chart.L} x2={width - chart.R} y1={chart.y(data.startPrice)} y2={chart.y(data.startPrice)} />
            {chart.xTicks.map((t, i) => (
              <text key={t} className="pchart-axis" x={chart.x(t)} y={height - 6} textAnchor={i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}>{fmtTime(t)}</text>
            ))}
            <path className="pchart-area" d={chart.area} fill={`url(#pfill-${data.teamId})`} />
            <path className="pchart-line" d={chart.d} />
            {hover ? (
              <g className="pchart-cross">
                <line x1={chart.x(hover.t)} x2={chart.x(hover.t)} y1={chart.T} y2={height - chart.B} />
                <circle cx={chart.x(hover.t)} cy={chart.y(hover.p)} r="5" />
              </g>
            ) : (
              <circle className="pchart-dot" cx={chart.x(chart.t1)} cy={chart.y(chart.last)} r="4.5" />
            )}
          </svg>
        ) : null}
      </div>
    </figure>
  );
}
