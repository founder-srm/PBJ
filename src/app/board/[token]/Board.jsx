'use client';

import { useEffect, useState } from 'react';

const POLL_MS = 2500;
const fmtPrice = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt = (n) => Number(n).toLocaleString('en-US');

// Projector board: every team's share price as bars, and candles for the team pitching now (or last).
export default function Board({ token, initial }) {
  const [data, setData] = useState(initial);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/board/${token}`, { cache: 'no-store' });
        if (!alive) return;
        if (res.ok) { setData(await res.json()); setStale(false); } else setStale(true);
      } catch { if (alive) setStale(true); }
    };
    const id = setInterval(tick, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [token]);

  const { room, teams, chart, basePrice } = data;
  return (
    <main className="board">
      <header className="board-head">
        <div>
          <p className="eyebrow board-eyebrow">PBJ Exchange</p>
          <h1 className="board-title">{room.name}</h1>
        </div>
        <div className="board-state">
          <span className={`board-dot is-${room.state}`} aria-hidden="true" />
          <span>Investing {room.stateLabel.toLowerCase()}</span>
          {stale ? <span className="board-stale">Reconnecting…</span> : null}
        </div>
      </header>

      <section className="board-panel board-candles" aria-labelledby="board-pitch">
        <div className="board-panel-head">
          <h2 id="board-pitch">{chart ? (chart.live ? `Now pitching: ${chart.teamName}` : `Last pitch: ${chart.teamName}`) : 'No pitch yet'}</h2>
          {chart ? (
            <dl className="board-ohlc">
              <div><dt>Open</dt><dd>{fmtPrice(chart.ohlc.o)}</dd></div>
              <div><dt>High</dt><dd>{fmtPrice(chart.ohlc.h)}</dd></div>
              <div><dt>Low</dt><dd>{fmtPrice(chart.ohlc.l)}</dd></div>
              <div><dt>Now</dt><dd className={chart.ohlc.c >= chart.ohlc.o ? 'up' : 'down'}>{fmtPrice(chart.ohlc.c)}</dd></div>
            </dl>
          ) : null}
        </div>
        {chart ? <Candles chart={chart} /> : <p className="board-empty">The chart appears when the first team starts pitching.</p>}
      </section>

      <section className="board-panel board-bars" aria-labelledby="board-prices">
        <div className="board-panel-head">
          <h2 id="board-prices">Share prices</h2>
          <span className="board-sub">{teams.length} teams · every team starts at {fmtPrice(basePrice)}</span>
        </div>
        <Bars teams={teams} base={basePrice} highlight={chart?.live ? chart.teamId : null} />
      </section>
    </main>
  );
}

// Candlestick chart, drawn in SVG. Up candles (close ≥ open) are filled green; down candles red.
function Candles({ chart }) {
  const { candles } = chart;
  const W = 1000, H = 560, padL = 76, padR = 12, padT = 16, padB = 40;
  const lo = Math.min(...candles.map((c) => c.l)), hi = Math.max(...candles.map((c) => c.h));
  const span = Math.max(hi - lo, 2);
  const min = lo - span * 0.1, max = hi + span * 0.1;
  const y = (p) => padT + (H - padT - padB) * (1 - (p - min) / (max - min));
  const slot = (W - padL - padR) / Math.max(candles.length, 12);
  const bodyW = Math.max(3, slot * 0.6);
  const ticks = [min + (max - min) * 0.1, (min + max) / 2, max - (max - min) * 0.1];
  const t0 = new Date(chart.from);
  const label = (iso) => {
    const s = Math.round((new Date(iso) - t0) / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const every = Math.ceil(candles.length / 8);
  return (
    <svg className="board-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Price of ${chart.teamName} during the pitch, from ${fmtPrice(chart.ohlc.o)} to ${fmtPrice(chart.ohlc.c)}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} />
          <text className="axis" x={padL - 8} y={y(t) + 4} textAnchor="end">{fmtPrice(t)}</text>
        </g>
      ))}
      {candles.map((c, i) => {
        const x = padL + slot * i + slot / 2;
        const up = c.c >= c.o;
        const top = y(Math.max(c.o, c.c)), bottom = y(Math.min(c.o, c.c));
        return (
          <g key={c.t} className={up ? 'candle up' : 'candle down'}>
            <line x1={x} x2={x} y1={y(c.h)} y2={y(c.l)} />
            <rect x={x - bodyW / 2} y={top} width={bodyW} height={Math.max(2, bottom - top)} rx="1.5" />
            {i % every === 0 ? <text className="axis" x={x} y={H - 10} textAnchor={i === 0 ? 'start' : x > W - padR - 40 ? 'end' : 'middle'}>{label(c.t)}</text> : null}
          </g>
        );
      })}
    </svg>
  );
}

// One bar per team, ranked by price. Prices never fall below the base (nothing invested = base), so the axis
// starts just under the base to make small differences visible; the tick marks the base price.
function Bars({ teams, base, highlight }) {
  if (!teams.length) return <p className="board-empty">No teams in this room yet.</p>;
  const sorted = [...teams].sort((a, b) => b.price - a.price);
  const floor = base * 0.9;
  const top = Math.max(...sorted.map((t) => t.price), base * 1.1);
  const pct = (p) => `${Math.max(0, ((p - floor) / (top - floor)) * 100)}%`;
  return (
    <ol className="board-barlist">
      {sorted.map((t, i) => (
        <li key={t.id} className={t.id === highlight ? 'is-pitching' : undefined}>
          <span className="rank">{i + 1}</span>
          <span className="name">{t.name}</span>
          <span className="track" aria-hidden="true">
            <span className="fill" style={{ width: pct(t.price) }} />
            <span className="base" style={{ left: pct(base) }} />
          </span>
          <span className="price">{fmtPrice(t.price)}</span>
          <span className="raised">{fmt(t.raised)}</span>
        </li>
      ))}
    </ol>
  );
}
