'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { Badge, Button, Input, JelloAmount } from '../../design-system/components.jsx';
import { PriceChart, Sparkline } from './charts.jsx';
import { trade } from './actions.js';

const POLL_MS = 3000;      // prices, wallet, limits
const HISTORY_MS = 15000;  // sparklines
const CHART_MS = 10000;    // the open team's big chart
const OWN_CHART_MS = 30000; // your own team's chart, further down the page
// Phones keep tabs open with the screen locked; don't poll while the page isn't visible.
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const fmt = (n) => Number(n).toLocaleString('en-US');
const fmtPrice = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtShares = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const STATE_TONE = { open: 'gain', paused: 'butter', not_opened: 'cloud', settled: 'cloud' };
const SORTS = [['raised', 'Most backed'], ['az', 'A–Z'], ['mine', 'Yours']];

// The Invest view, laid out like a trading app: wallet, the room's market (sparkline, price, 10-minute change),
// and for the selected team a price chart and an order ticket. Wide screens show the chart beside the list;
// phones open it under the tapped row. `initial` is getExchange(…, { history: true }) from the server.
export default function ExchangePanel({ initial }) {
  const [state, setState] = useState(initial);
  const [history, setHistory] = useState(initial?.history ?? null);
  const [selected, setSelected] = useState(null);
  const [sort, setSort] = useState('raised');
  const [query, setQuery] = useState('');
  const [wide, setWide] = useState(false);
  const alive = useRef(true);

  async function refresh(withHistory = false) {
    try {
      const res = await fetch(`/api/exchange${withHistory ? '?history=1' : ''}`, { cache: 'no-store' });
      if (!res.ok || !alive.current) return;
      const next = await res.json();
      setState(next);
      if (withHistory && next.history) setHistory(next.history);
    } catch {}
  }

  useEffect(() => {
    alive.current = true;
    const a = setInterval(() => { if (visible()) refresh(false); }, POLL_MS);
    const b = setInterval(() => { if (visible()) refresh(true); }, HISTORY_MS);
    const back = () => { if (visible()) refresh(true); }; // catch up at once when the tab comes back
    document.addEventListener('visibilitychange', back);
    return () => { alive.current = false; clearInterval(a); clearInterval(b); document.removeEventListener('visibilitychange', back); };
  }, []);

  // Side-by-side layout when the panel itself is at least 960px wide (the dashboard sidebar takes room, so the
  // screen width alone isn't enough). Starts false, matching the server render, then follows the panel.
  const root = useRef(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= 960));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const teams = useMemo(() => {
    const list = [...(state?.teams ?? [])];
    const q = query.trim().toLowerCase();
    const filtered = list.filter((t) => (!q || t.name.toLowerCase().includes(q)) && (sort !== 'mine' || t.cost > 0));
    const by = {
      az: (a, b) => a.name.localeCompare(b.name),
      mine: (a, b) => b.cost - a.cost || a.name.localeCompare(b.name),
      raised: (a, b) => b.raised - a.raised || a.name.localeCompare(b.name),
    };
    return filtered.sort(by[sort]);
  }, [state, query, sort]);

  // On wide screens, always show a chart: default to the team you've put the most into, else the most backed.
  const selectedId = selected ?? (wide ? ([...(state?.teams ?? [])].sort((a, b) => b.cost - a.cost || b.raised - a.raised)[0]?.id ?? null) : null);
  const selectedTeam = state?.teams.find((t) => t.id === selectedId) ?? null;

  if (!state) return null;
  const { wallet, limits, invested, room, canTrade, payout } = state;
  const holdings = state.teams.filter((t) => t.cost > 0).sort((a, b) => b.cost - a.cost);
  const belowMin = invested < limits.min;
  const change = (t) => {
    const was = history?.ago?.[t.id] ?? state.startPrice;
    return was ? ((t.price - was) / was) * 100 : 0;
  };
  const detail = (t, inSide = false) => (
    <TeamDetail key={t.id} team={t} state={state} inSide={inSide} onDone={() => refresh(true)} />
  );

  return (
    <div className="ex" ref={root}>
      <dl className="ex-wallet">
        <div>
          <dt>Available</dt>
          <dd><JelloAmount value={wallet.available} size="md" /></dd>
          <span className="ex-note">Spend or invest this.</span>
        </div>
        <div>
          <dt>Locked incoming</dt>
          <dd><JelloAmount value={wallet.locked} size="md" /></dd>
          <span className="ex-note">Invested in you. Yours when investing closes.</span>
        </div>
        <div>
          <dt>Invested</dt>
          <dd><JelloAmount value={invested} size="md" /></dd>
          <Meter value={invested} min={limits.min} max={limits.max} />
          <span className="ex-note">Invest {fmt(limits.min)} to {fmt(limits.max)} in total.</span>
        </div>
      </dl>

      {room ? (
        <div className="ex-status" role="status">
          <Badge tone={STATE_TONE[room.state]}>Investing: {room.stateLabel}</Badge>
          <span>{room.name}</span>
          {canTrade ? <span>You can still invest <b>{fmt(state.canStillInvest)}</b>.</span> : null}
        </div>
      ) : <p className="dash-alert">Your team doesn’t have a room yet. You can invest once it does.</p>}

      {canTrade && belowMin ? <p className="ex-warn">Invest at least {fmt(limits.min)} before investing closes. Whatever you’re short is taken from your jellos.</p> : null}
      {room?.state === 'settled' && state.burned > 0 ? <p className="ex-warn">{fmt(state.burned)} jellos were taken because your team invested less than {fmt(limits.min)}.</p> : null}

      {payout ? (
        <section className="ex-section" aria-labelledby="ex-returns">
          <h2 id="ex-returns" className="ex-h">What your investments returned</h2>
          <p className="ex-total">You got <JelloAmount value={payout.total} size="md" /> back.</p>
          <ul className="ex-rows">
            {payout.rows.map((r) => (
              <li key={r.name} className="ex-row ex-row-static">
                <span className="ex-name">{r.name}</span>
                <span className="ex-meta">Put in {fmt(r.cost)} · {fmtShares(r.shares)} shares × {fmtPrice(r.perShare)}</span>
                <span className="ex-amt"><JelloAmount value={r.amount} size="sm" /></span>
              </li>
            ))}
            {payout.rows.length === 0 ? <li className="ex-empty">Your team had no investments.</li> : null}
          </ul>
        </section>
      ) : null}

      <div className={wide ? 'ex-market is-wide' : 'ex-market'}>
        <section className="ex-section ex-list" aria-labelledby="ex-teams">
          <div className="ex-head">
            <h2 id="ex-teams" className="ex-h">Market</h2>
            <div className="ex-seg" role="group" aria-label="Sort teams">
              {SORTS.map(([id, label]) => (
                <button key={id} type="button" aria-pressed={sort === id} onClick={() => setSort(id)}>{label}</button>
              ))}
            </div>
          </div>
          {state.teams.length > 6 ? (
            <Input type="search" placeholder="Find a team" aria-label="Find a team" value={query} onChange={(e) => setQuery(e.target.value)} className="ex-search" />
          ) : null}
          <div className="ex-cols" aria-hidden="true"><span>Team</span><span>Trend</span><span>Price</span><span>10 min</span></div>
          <ul className="ex-rows ex-tickers">
            {teams.map((t) => {
              const open = t.id === selectedId;
              const ch = change(t);
              return (
                <li key={t.id} className={open ? 'ex-row is-open' : 'ex-row'}>
                  <button type="button" className="ex-tick" aria-expanded={wide ? undefined : open} aria-pressed={wide ? open : undefined}
                    onClick={() => setSelected(open && !wide ? null : t.id)}>
                    <span className="ex-tick-name">
                      <span className="ex-name">{t.name}</span>
                      {t.cost > 0 ? <span className="ex-mine">You: {fmt(t.cost)}</span> : t.blocked ? <span className="ex-blocked">Invested in you</span> : null}
                    </span>
                    <Sparkline values={history?.series?.[t.id]} price={t.price} />
                    <PriceCell price={t.price} />
                    <span className={`ex-chg ${ch > 0.05 ? 'is-up' : ch < -0.05 ? 'is-down' : 'is-flat'}`}>{ch > 0.05 ? '+' : ch < -0.05 ? '−' : ''}{Math.abs(ch).toFixed(1)}%</span>
                  </button>
                  {open && !wide ? <div className="ex-inline">{detail(t)}</div> : null}
                </li>
              );
            })}
            {teams.length === 0 ? <li className="ex-empty">{query ? 'No team matches that name.' : sort === 'mine' ? 'You haven’t invested in anyone yet.' : 'No other teams in your room yet.'}</li> : null}
          </ul>
        </section>

        {wide ? (
          <aside className="ex-side" aria-label="Selected team">
            {selectedTeam ? detail(selectedTeam, true) : <p className="ex-empty">Pick a team to see its chart.</p>}
          </aside>
        ) : null}
      </div>

      {holdings.length ? (
        <section className="ex-section" aria-labelledby="ex-portfolio">
          <h2 id="ex-portfolio" className="ex-h">Your investments</h2>
          <div className="ex-alloc" role="img" aria-label={`Invested ${fmt(invested)} of ${fmt(limits.max)}`}>
            {holdings.map((h, i) => <span key={h.id} className={`ex-alloc-seg c${i % 5}`} style={{ width: `${(h.cost / limits.max) * 100}%` }} title={`${h.name}: ${fmt(h.cost)}`} />)}
            <span className="ex-alloc-min" style={{ left: `${(limits.min / limits.max) * 100}%` }} />
          </div>
          <ul className="ex-rows">
            {holdings.map((h, i) => (
              <li key={h.id} className="ex-row ex-row-static ex-hold">
                <span className="ex-name"><i className={`ex-key c${i % 5}`} aria-hidden="true" />{h.name}</span>
                <span className="ex-meta">{fmtShares(h.shares)} shares · price {fmtPrice(h.price)}</span>
                <span className="ex-amt"><JelloAmount value={h.cost} size="sm" /></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="ex-section" aria-labelledby="ex-received">
        <h2 id="ex-received" className="ex-h">Invested in your team</h2>
        <OwnChart teamId={state.team.id} price={state.team.price} />
        <p className="ex-note">{state.received.length ? `${state.received.length} ${state.received.length === 1 ? 'team has' : 'teams have'} invested ${fmt(state.team.raised)} in you.` : 'No one has invested in you yet.'}</p>
        {state.received.length ? (
          <ul className="ex-rows">
            {state.received.map((r) => (
              <li key={r.name} className="ex-row ex-row-static">
                <span className="ex-name">{r.name}</span>
                <span className="ex-meta">{fmtShares(r.shares)} shares</span>
                <span className="ex-amt"><JelloAmount value={r.cost} size="sm" /></span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

// A price that flashes briefly when it changes between polls (skipped with reduced motion, see CSS).
function PriceCell({ price }) {
  const prev = useRef(price);
  const [flash, setFlash] = useState('');
  useEffect(() => {
    if (price === prev.current) return;
    setFlash(price > prev.current ? 'flash-up' : 'flash-down');
    prev.current = price;
    const id = setTimeout(() => setFlash(''), 900);
    return () => clearTimeout(id);
  }, [price]);
  return <span className={`ex-price ${flash}`}>{fmtPrice(price)}</span>;
}

// Load (and keep refreshing) one team's full price history.
function useChart(teamId, live = true, every = CHART_MS) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/exchange/chart?team=${teamId}`, { cache: 'no-store' });
        if (res.ok && alive) setData(await res.json());
      } catch {}
    };
    load();
    const id = live ? setInterval(() => { if (visible()) load(); }, every) : null;
    const back = () => { if (live && visible()) load(); }; // catch up at once when the tab comes back
    document.addEventListener('visibilitychange', back);
    return () => { alive = false; if (id) clearInterval(id); document.removeEventListener('visibilitychange', back); };
  }, [teamId, live, every]);
  return data;
}

function OwnChart({ teamId, price }) {
  const data = useChart(teamId, true, OWN_CHART_MS);
  if (data && data.trades === 0) return <p className="ex-note">Your share price is {fmtPrice(price)}. Its chart appears after the first investment in your team.</p>;
  return <div className="ex-ownchart"><p className="ex-note">Your share price</p><PriceChart data={data} height={180} /></div>;
}

// Chart height that leaves room for the order ticket. In the side panel (which is sticky and must fit the screen)
// it shrinks on short screens: 768px tall → ~170px, 900px and up → 260px. Under a tapped row on a phone: 170px.
const SIDE_CHROME = 128 + 470; // sticky offset + everything in the panel except the chart
function useChartHeight(inSide) {
  const [h, setH] = useState(170);
  useEffect(() => {
    if (!inSide) return;
    const set = () => setH(Math.max(120, Math.min(260, window.innerHeight - SIDE_CHROME)));
    set();
    window.addEventListener('resize', set);
    return () => window.removeEventListener('resize', set);
  }, [inSide]);
  return h;
}

// The selected team: price chart, the order ticket right under it, then key numbers.
function TeamDetail({ team: t, state, inSide, onDone }) {
  const data = useChart(t.id, state.room?.state !== 'settled');
  const chartHeight = useChartHeight(inSide);
  const box = useRef(null);
  // On a phone, bring the tapped team to the top so its ticket is close (instant if motion is reduced).
  useEffect(() => {
    if (inSide) return;
    const row = box.current?.closest('.ex-row');
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }, [inSide]);
  // Open on Pull out when the team can't take more from us (we're at the per-team cap) but we hold some.
  const [side, setSide] = useState(t.maxInvest <= 0 && t.cost > 0 ? 'pull_out' : 'invest');
  const [amount, setAmount] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, start] = useTransition();
  const { canTrade, room, limits } = state;
  const canPull = t.cost > 0;
  const mode = canPull && (side === 'pull_out' || t.maxInvest <= 0) ? 'pull_out' : 'invest';
  const max = mode === 'invest' ? t.maxInvest : t.cost;
  const n = Number(amount);
  const sinceOpen = data ? ((t.price - data.startPrice) / data.startPrice) * 100 : null;

  function submit(e) {
    e.preventDefault();
    if (!amount || !Number.isInteger(n) || n <= 0) return setMsg({ kind: 'error', text: 'Enter a whole number of jellos above zero.' });
    if (n > max) return setMsg({ kind: 'error', text: mode === 'invest' ? `You can invest up to ${fmt(max)} in ${t.name} right now.` : `You can pull out up to ${fmt(max)}.` });
    setMsg(null);
    start(async () => {
      const res = await trade({ side: mode, targetId: t.id, amount: n, key: crypto.randomUUID() });
      if (res?.error) return setMsg({ kind: 'error', text: res.error });
      setMsg({ kind: 'ok', text: mode === 'invest' ? `Invested ${fmt(n)} in ${t.name}.` : `Pulled ${fmt(n)} out of ${t.name}.` });
      setAmount('');
      await onDone();
    });
  }

  const quick = mode === 'invest' ? [1000, 5000].filter((q) => q < max) : [Math.floor(t.cost / 2)].filter((q) => q > 0 && q < max);

  return (
    <div className="ex-detail" ref={box}>
      <div className="ex-detail-head">
        <h3 className="ex-detail-name">{t.name}</h3>
        <p className="ex-detail-price">
          <b>{fmtPrice(t.price)}</b>
          {sinceOpen != null ? <span className={sinceOpen > 0.05 ? 'ex-chg is-up' : 'ex-chg is-flat'}>{sinceOpen > 0.05 ? '+' : ''}{sinceOpen.toFixed(1)}% since open</span> : null}
        </p>
      </div>

      <PriceChart data={data} height={chartHeight} />

      {t.blocked ? <p className="ex-note">{t.name} has invested in your team, so you can’t invest in them.</p> : null}
      {!canTrade ? <p className="ex-note">{room ? `Investing is ${room.stateLabel.toLowerCase()}.` : 'You need a room to invest.'}</p> : null}

      {canTrade && (t.maxInvest > 0 || canPull) ? (
        <form className="ex-ticket" onSubmit={submit} noValidate>
          {canPull ? (
            <div className="ex-seg ex-seg-wide" role="group" aria-label="Invest or pull out">
              <button type="button" aria-pressed={mode === 'invest'} disabled={t.maxInvest <= 0} onClick={() => { setSide('invest'); setMsg(null); }}>Invest</button>
              <button type="button" aria-pressed={mode === 'pull_out'} onClick={() => { setSide('pull_out'); setMsg(null); }}>Pull out</button>
            </div>
          ) : null}
          <div className="ex-ticket-row">
            <Input id={`amt-${t.id}`} type="number" inputMode="numeric" min="1" step="1" placeholder="Jellos"
              aria-label={mode === 'invest' ? `Jellos to invest in ${t.name}` : `Jellos to pull out of ${t.name}`}
              value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby={`hint-${t.id}`} />
            <Button type="submit" disabled={busy || max <= 0}>{busy ? 'Working…' : `${mode === 'invest' ? 'Invest' : 'Pull out'}${amount && n > 0 ? ` ${fmt(n)}` : ''}`}</Button>
          </div>
          <div className="ex-quick">
            {quick.map((q) => <button key={q} type="button" onClick={() => setAmount(String(q))}>{fmt(q)}</button>)}
            {max > 0 ? <button type="button" onClick={() => setAmount(String(max))}>Max {fmt(max)}</button> : null}
          </div>
          <p className="ex-hint" id={`hint-${t.id}`}>
            {mode === 'invest'
              ? <>Up to <b>{fmt(max)}</b> here (at most {fmt(limits.perTeam)} in one team).{amount && n > 0 ? <> At {fmtPrice(t.price)} that buys about {fmtShares(n / t.price)} shares.</> : null}</>
              : <>You get back what you paid, up to <b>{fmt(t.cost)}</b>.</>}
          </p>
          {msg ? <p className={msg.kind === 'error' ? 'ex-msg is-error' : 'ex-msg'} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p> : null}
        </form>
      ) : null}

      <dl className="ex-stats">
        <div><dt>Invested in them</dt><dd>{fmt(t.raised)}</dd></div>
        <div><dt>Investors</dt><dd>{t.investors}</dd></div>
        <div><dt>Your stake</dt><dd>{t.cost > 0 ? fmt(t.cost) : '—'}</dd></div>
        <div><dt>Your shares</dt><dd>{t.shares > 0 ? fmtShares(t.shares) : '—'}</dd></div>
      </dl>
    </div>
  );
}

// Progress toward the investing range: a bar to the maximum with a tick at the minimum.
function Meter({ value, min, max }) {
  const pct = Math.min(100, (value / max) * 100);
  return (
    <span className="ex-meter" aria-hidden="true">
      <span className={value >= min ? 'ex-meter-fill is-ok' : 'ex-meter-fill'} style={{ width: `${pct}%` }} />
      <span className="ex-meter-min" style={{ left: `${(min / max) * 100}%` }} />
    </span>
  );
}
