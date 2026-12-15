import Link from 'next/link';
import { PeanutAmount } from '../../../design-system/components.jsx';
import { sql } from '../../../lib/db.js';
import { formatDateTime, getSettings } from '../../../lib/event.js';
import { MARKET_LABEL } from '../../../lib/exchange.js';
import { setMarket, settleMarket } from '../exchange-actions.js';

export const dynamic = 'force-dynamic';

const fmt = (n) => Number(n).toLocaleString('en-US');

// The PBJ Exchange, per room: open / pause / close & settle the market, the projector link, who is pitching,
// and every team's wallet and investing progress.
export default async function AdminExchange({ searchParams }) {
  const { msg } = await searchParams;
  const [settings, rooms, teams] = await Promise.all([
    getSettings(),
    sql`
      select r.id, r.name, m.state, m.board_token, m.opened_at, m.settled_at, m.settle_summary, m.payout_at, m.payout_total,
        (select t.name from pitches p join teams t on t.id = p.team_id where p.room_id = r.id and p.ended_at is null) as pitching,
        (select count(*)::int from trades tr where tr.room_id = r.id) as trades
      from rooms r join room_markets m on m.room_id = r.id order by r.name`,
    sql`
      select t.id, t.name, t.room_id, w.available, w.locked, tp.price, tp.net_raised, tp.investors,
        coalesce((select sum(p.cost_basis) from positions p where p.investor_team_id = t.id), 0)::bigint as invested
      from teams t join team_wallets w on w.team_id = t.id join team_prices tp on tp.team_id = t.id
      where t.stage in ('paid', 'finalist', 'winner') and t.room_id is not null order by lower(t.name)`,
  ]);

  return (
    <>
      <div className="admin-top">
        <h1>Exchange</h1>
        <p className="admin-sub">
          Each room is its own market. Open it for trading and pause it whenever you need to. <b>Close &amp; settle</b> once, at the end of Day 1 pitching:
          it takes the shortfall from every team that invested less than {fmt(settings.budgetMin)} and unlocks the jellos invested in each team. It can’t be undone.
          Set who is pitching in <Link href="/admin/venues">Venues</Link>; the board shows that team’s price.
        </p>
      </div>
      {msg ? <p className="admin-msg" role="status">{msg}</p> : null}

      {rooms.map((r) => {
        const here = teams.filter((t) => t.room_id === r.id);
        const below = here.filter((t) => Number(t.invested) < settings.budgetMin).length;
        const total = here.reduce((s, t) => s + Number(t.invested), 0);
        return (
          <section key={r.id} className="admin-panel">
            <header className="admin-venue-head">
              <h2>{r.name}</h2>
              <span className={`admin-badge is-${r.state}`}>{MARKET_LABEL[r.state]}</span>
            </header>

            <dl className="admin-toolbar-stats admin-stats-row">
              <div><dt>Teams</dt><dd>{here.length}</dd></div>
              <div><dt>Invested</dt><dd>{fmt(total)}</dd></div>
              <div><dt>Below {fmt(settings.budgetMin)}</dt><dd>{below}</dd></div>
              <div><dt>Trades</dt><dd>{r.trades}</dd></div>
            </dl>

            <div className="admin-actions">
              {r.state === 'not_opened' || r.state === 'paused' ? (
                <form action={setMarket}><input type="hidden" name="roomId" value={r.id} /><input type="hidden" name="state" value="open" />
                  <button className="admin-btn admin-btn-primary" type="submit">{r.state === 'paused' ? 'Resume trading' : 'Open trading'}</button></form>
              ) : null}
              {r.state === 'open' ? (
                <form action={setMarket}><input type="hidden" name="roomId" value={r.id} /><input type="hidden" name="state" value="paused" />
                  <button className="admin-btn" type="submit">Pause trading</button></form>
              ) : null}
              {r.state !== 'settled' ? (
                <form action={settleMarket} className="admin-inline admin-danger">
                  <input type="hidden" name="roomId" value={r.id} />
                  <label className="admin-check"><input type="checkbox" name="confirm" value="yes" required /> Final: burn shortfalls, unlock jellos</label>
                  <button className="admin-btn" type="submit">Close &amp; settle</button>
                </form>
              ) : (
                <p className="admin-sub">
                  Closed {formatDateTime(new Date(r.settled_at))}: {fmt(r.settle_summary?.burned ?? 0)} burned, {fmt(r.settle_summary?.unlocked ?? 0)} unlocked.
                  {r.payout_at ? ` Paid out ${fmt(r.payout_total)} on ${formatDateTime(new Date(r.payout_at))}.` : <> Next: <Link href={`/admin/scores?room=${r.id}`}>scores and payout</Link>.</>}
                </p>
              )}
            </div>

            <p className="admin-sub">
              Pitching now: <b>{r.pitching ?? 'no one'}</b> · Projector: <a href={`/board/${r.board_token}`} target="_blank" rel="noopener noreferrer">/board/{r.board_token}</a>
            </p>

            {here.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>Team</th><th>Available</th><th>Locked</th><th>Invested</th><th>Price</th><th>Raised</th><th>Investors</th></tr></thead>
                  <tbody>
                    {here.map((t) => (
                      <tr key={t.id}>
                        <td><Link href={`/admin/teams/${t.id}`}>{t.name}</Link></td>
                        <td><PeanutAmount value={Number(t.available)} size="sm" /></td>
                        <td>{fmt(t.locked)}</td>
                        <td className={Number(t.invested) < settings.budgetMin ? 'admin-warn-cell' : undefined}>{fmt(t.invested)}</td>
                        <td>{Number(t.price).toFixed(1)}</td>
                        <td>{fmt(t.net_raised)}</td>
                        <td>{t.investors}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="admin-sub">No paid teams in this room yet. Assign them in <Link href="/admin/venues">Venues</Link>.</p>}
          </section>
        );
      })}
    </>
  );
}
