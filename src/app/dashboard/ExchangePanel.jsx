'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Input, PeanutAmount } from '../../design-system/components.jsx';
import { trade } from './actions.js';

const POLL_MS = 3000;
const fmt = (n) => Number(n).toLocaleString('en-US');
const fmtPrice = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtShares = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const STATE_TONE = { open: 'gain', paused: 'butter', not_opened: 'cloud', settled: 'cloud' };

// The Invest view: wallet, how much the team can still invest, every team in its room with invest / pull-out,
// investments received and, after Day 2, what each investment returned. `initial` is getExchange() from the server;
// the panel then polls /api/exchange so prices and limits stay live.
export default function ExchangePanel({ initial }) {
  const router = useRouter();
  const [state, setState] = useState(initial);
  const [openId, setOpenId] = useState(null);
  const [query, setQuery] = useState('');
  const [amounts, setAmounts] = useState({});
  const [msg, setMsg] = useState(null); // { teamId, kind: 'error' | 'ok', text }
  const [busy, start] = useTransition();
  const alive = useRef(true);

  async function refresh() {
    try {
      const res = await fetch('/api/exchange', { cache: 'no-store' });
      if (res.ok && alive.current) setState(await res.json());
    } catch {}
  }

  useEffect(() => {
    alive.current = true;
    const id = setInterval(refresh, POLL_MS);
    return () => { alive.current = false; clearInterval(id); };
  }, []);

  const teams = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = state?.teams ?? [];
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }, [state, query]);

  if (!state) return null;
  const { wallet, limits, invested, room, canTrade, payout } = state;
  const holdings = state.teams.filter((t) => t.cost > 0);
  const belowMin = invested < limits.min;

  function submit(team, side) {
    const raw = amounts[team.id] ?? '';
    const n = Number(raw);
    const max = side === 'invest' ? team.maxInvest : team.cost;
    if (!raw || !Number.isInteger(n) || n <= 0) return setMsg({ teamId: team.id, kind: 'error', text: 'Enter a whole number of jellos above zero.' });
    if (n > max) {
      return setMsg({ teamId: team.id, kind: 'error', text: side === 'invest' ? `You can invest up to ${fmt(max)} in ${team.name} right now.` : `You can pull out up to ${fmt(max)}.` });
    }
    setMsg(null);
    start(async () => {
      const res = await trade({ side, targetId: team.id, amount: n, key: crypto.randomUUID() });
      if (res?.error) return setMsg({ teamId: team.id, kind: 'error', text: res.error });
      setMsg({ teamId: team.id, kind: 'ok', text: side === 'invest' ? `Invested ${fmt(n)} in ${team.name}.` : `Pulled ${fmt(n)} out of ${team.name}.` });
      setAmounts((a) => ({ ...a, [team.id]: '' }));
      await refresh();
      router.refresh();
    });
  }

  return (
    <div className="ex">
      <dl className="ex-wallet">
        <div>
          <dt>Available</dt>
          <dd><PeanutAmount value={wallet.available} size="md" /></dd>
          <span className="ex-note">You can spend or invest this.</span>
        </div>
        <div>
          <dt>Locked incoming</dt>
          <dd><PeanutAmount value={wallet.locked} size="md" /></dd>
          <span className="ex-note">Invested in you. Yours when investing closes.</span>
        </div>
        <div>
          <dt>You’ve invested</dt>
          <dd><PeanutAmount value={invested} size="md" /></dd>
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

      {canTrade && belowMin ? (
        <p className="ex-warn">Invest at least {fmt(limits.min)} before investing closes. Whatever you’re short is taken from your jellos.</p>
      ) : null}
      {room?.state === 'settled' && state.burned > 0 ? (
        <p className="ex-warn">{fmt(state.burned)} jellos were taken because your team invested less than {fmt(limits.min)}.</p>
      ) : null}

      {payout ? (
        <section className="ex-section" aria-labelledby="ex-returns">
          <h2 id="ex-returns" className="ex-h">What your investments returned</h2>
          <p className="ex-total">You got <PeanutAmount value={payout.total} size="md" /> back.</p>
          <ul className="ex-rows">
            {payout.rows.map((r) => (
              <li key={r.name} className="ex-row ex-row-static">
                <span className="ex-name">{r.name}</span>
                <span className="ex-meta">Put in {fmt(r.cost)} · {fmtShares(r.shares)} shares × {fmtPrice(r.perShare)}</span>
                <span className="ex-amt"><PeanutAmount value={r.amount} size="sm" /></span>
              </li>
            ))}
            {payout.rows.length === 0 ? <li className="ex-empty">Your team had no investments.</li> : null}
          </ul>
        </section>
      ) : null}

      <section className="ex-section" aria-labelledby="ex-teams">
        <div className="ex-head">
          <h2 id="ex-teams" className="ex-h">Teams in your room</h2>
          {state.teams.length > 6 ? (
            <Input type="search" placeholder="Find a team" aria-label="Find a team" value={query} onChange={(e) => setQuery(e.target.value)} className="ex-search" />
          ) : null}
        </div>
        {holdings.length ? <p className="ex-note">You’ve invested in {holdings.length} {holdings.length === 1 ? 'team' : 'teams'}. Tap a team to invest or pull out.</p> : <p className="ex-note">Tap a team to invest in it.</p>}
        <ul className="ex-rows">
          {teams.map((t) => {
            const open = openId === t.id;
            const m = msg?.teamId === t.id ? msg : null;
            return (
              <li key={t.id} className={open ? 'ex-row is-open' : 'ex-row'}>
                <button type="button" className="ex-row-btn" aria-expanded={open} onClick={() => { setOpenId(open ? null : t.id); setMsg(null); }}>
                  <span className="ex-name">{t.name}</span>
                  <span className="ex-price" title="Share price">{fmtPrice(t.price)}</span>
                  {t.cost > 0 ? <span className="ex-mine">You: {fmt(t.cost)}</span> : null}
                </button>
                {open ? (
                  <div className="ex-detail">
                    <p className="ex-meta">
                      Share price {fmtPrice(t.price)} · {t.investors} {t.investors === 1 ? 'investor' : 'investors'}
                      {t.cost > 0 ? <> · you hold {fmtShares(t.shares)} shares for {fmt(t.cost)}</> : null}
                    </p>
                    {t.blocked ? (
                      <p className="ex-note">{t.name} has invested in your team, so you can’t invest in them.</p>
                    ) : !canTrade ? (
                      <p className="ex-note">{room ? `Investing is ${room.stateLabel.toLowerCase()}.` : 'You need a room to invest.'}</p>
                    ) : null}
                    {canTrade && (t.maxInvest > 0 || t.cost > 0) ? (
                      <form className="ex-form" onSubmit={(e) => { e.preventDefault(); submit(t, 'invest'); }} noValidate>
                        <label className="ex-label" htmlFor={`amt-${t.id}`}>Jellos</label>
                        <Input id={`amt-${t.id}`} type="number" inputMode="numeric" min="1" step="1" placeholder="5000"
                          value={amounts[t.id] ?? ''} onChange={(e) => setAmounts((a) => ({ ...a, [t.id]: e.target.value }))}
                          aria-describedby={`hint-${t.id}`} />
                        <div className="ex-btns">
                          {t.maxInvest > 0 ? <Button type="submit" disabled={busy}>{busy ? 'Working…' : 'Invest'}</Button> : null}
                          {t.cost > 0 ? <Button type="button" variant="secondary" disabled={busy} onClick={() => submit(t, 'pull_out')}>Pull out</Button> : null}
                        </div>
                        <p className="ex-hint" id={`hint-${t.id}`}>
                          {t.maxInvest > 0 ? <>Invest up to <b>{fmt(t.maxInvest)}</b> here (at most {fmt(limits.perTeam)} in one team). </> : <>You can’t invest more here. </>}
                          {t.cost > 0 ? <>Pull out up to <b>{fmt(t.cost)}</b>: you get back what you paid.</> : null}
                        </p>
                      </form>
                    ) : null}
                    {m ? <p className={m.kind === 'error' ? 'ex-msg is-error' : 'ex-msg'} role={m.kind === 'error' ? 'alert' : 'status'}>{m.text}</p> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
          {teams.length === 0 ? <li className="ex-empty">{query ? 'No team matches that name.' : 'No other teams in your room yet.'}</li> : null}
        </ul>
      </section>

      <section className="ex-section" aria-labelledby="ex-received">
        <h2 id="ex-received" className="ex-h">Invested in your team</h2>
        <p className="ex-note">Your share price is {fmtPrice(state.team.price)}. {state.received.length ? `${state.received.length} ${state.received.length === 1 ? 'team has' : 'teams have'} invested ${fmt(state.team.raised)}.` : 'No one has invested yet.'}</p>
        {state.received.length ? (
          <ul className="ex-rows">
            {state.received.map((r) => (
              <li key={r.name} className="ex-row ex-row-static">
                <span className="ex-name">{r.name}</span>
                <span className="ex-meta">{fmtShares(r.shares)} shares</span>
                <span className="ex-amt"><PeanutAmount value={r.cost} size="sm" /></span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

// Progress toward the investing range: a bar to max with a tick at the minimum.
function Meter({ value, min, max }) {
  const pct = Math.min(100, (value / max) * 100);
  return (
    <span className="ex-meter" aria-hidden="true">
      <span className={value >= min ? 'ex-meter-fill is-ok' : 'ex-meter-fill'} style={{ width: `${pct}%` }} />
      <span className="ex-meter-min" style={{ left: `${(min / max) * 100}%` }} />
    </span>
  );
}
