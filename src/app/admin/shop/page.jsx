import Link from 'next/link';
import { sql } from '../../../lib/db.js';
import { formatDateTime, toISTInput } from '../../../lib/event.js';
import { closeSurvey, markDelivered, saveItem, setItemManual } from '../exchange-actions.js';

export const dynamic = 'force-dynamic';

const fmt = (n) => Number(n).toLocaleString('en-US');
const MANUAL = { auto: 'Follows sale times', open: 'Opened by hand', closed: 'Closed by hand' };
const KIND = { standard: 'Delivered in person', extra_time: 'Extra pitch time', survey: 'Quick survey (runs itself)' };

// Shop items (edit, open/close by hand), who bought what (mark delivered), and quick surveys (close early).
export default async function AdminShop({ searchParams }) {
  const { msg } = await searchParams;
  await sql`select settle_due_surveys()`;
  const [items, purchases, surveys] = await Promise.all([
    sql`
      select i.*, shop_item_open(i) as open_now,
        (select count(*)::int from purchases p where p.item_id = i.id and p.status <> 'cancelled') as sold
      from shop_items i order by i.active desc, i.position, i.price`,
    sql`
      select p.id, p.item_id, p.status, p.created_at, p.fulfilled_at, t.id as team_id, t.name as team, r.name as room
      from purchases p join teams t on t.id = p.team_id left join rooms r on r.id = p.room_id
      order by p.created_at`,
    sql`
      select s.id, t.name as team, s.max_answers, s.closes_at, s.closed_at, s.refunded,
        (select count(*)::int from survey_responses r where r.survey_id = s.id) as answers
      from surveys s join teams t on t.id = s.team_id order by s.created_at desc`,
  ]);

  return (
    <>
      <div className="admin-top">
        <h1>Shop</h1>
        <p className="admin-sub">
          Items are on sale between their times (IST). “After the payout” items open once every room has been paid out.
          Open or close any item by hand to override its times. Mark each purchase delivered when a volunteer has done it.
        </p>
      </div>
      {msg ? <p className="admin-msg" role="status">{msg}</p> : null}

      {items.map((i) => {
        const bought = purchases.filter((p) => p.item_id === i.id);
        const pending = bought.filter((p) => p.status === 'pending').length;
        return (
          <section key={i.id} className={i.active ? 'admin-panel' : 'admin-panel admin-muted'}>
            <header className="admin-venue-head">
              <h2>{i.name} <span className="admin-count">{fmt(i.price)} jellos · {KIND[i.item_kind]}</span></h2>
              <span className={`admin-badge ${i.open_now ? 'is-open' : 'is-not_opened'}`}>{!i.active ? 'Disabled' : i.open_now ? 'On sale' : 'Not on sale'}</span>
            </header>
            <p className="admin-sub">
              {i.stock == null ? 'Unlimited' : `${i.stock} ${i.stock_scope === 'per_room' ? 'per room' : 'in total'}`} · sold {i.sold}{pending ? ` · ${pending} to deliver` : ''} ·{' '}
              {i.opens_on_payout ? 'after the payout' : i.opens_at ? formatDateTime(new Date(i.opens_at)) : 'any time'}
              {i.closes_at ? ` until ${formatDateTime(new Date(i.closes_at))}` : ''} · {MANUAL[i.manual]}
            </p>
            <div className="admin-actions">
              {['open', 'closed', 'auto'].filter((m) => m !== i.manual).map((m) => (
                <form key={m} action={setItemManual}>
                  <input type="hidden" name="itemId" value={i.id} />
                  <input type="hidden" name="manual" value={m} />
                  <button className={m === 'open' ? 'admin-btn admin-btn-primary' : 'admin-btn'} type="submit">{m === 'open' ? 'Open now' : m === 'closed' ? 'Close now' : 'Use sale times'}</button>
                </form>
              ))}
            </div>

            <details className="admin-details">
              <summary>Edit item</summary>
              <ItemForm item={i} />
            </details>

            {bought.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>Team</th><th>Room</th><th>Bought</th><th>Delivered</th></tr></thead>
                  <tbody>
                    {bought.map((p) => (
                      <tr key={p.id}>
                        <td><Link href={`/admin/teams/${p.team_id}`}>{p.team}</Link></td>
                        <td>{p.room ?? '—'}</td>
                        <td>{formatDateTime(new Date(p.created_at))}</td>
                        <td>
                          <form action={markDelivered} className="admin-inline">
                            <input type="hidden" name="purchaseId" value={p.id} />
                            {p.status === 'fulfilled' ? <input type="hidden" name="undo" value="1" /> : null}
                            {p.status === 'fulfilled' ? <span className="admin-sub">{formatDateTime(new Date(p.fulfilled_at))}</span> : null}
                            <button className={p.status === 'fulfilled' ? 'admin-btn' : 'admin-btn admin-btn-primary'} type="submit">{p.status === 'fulfilled' ? 'Undo' : 'Mark delivered'}</button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      })}

      <section className="admin-panel">
        <h2>Quick surveys <span className="admin-count">{surveys.length}</span></h2>
        {surveys.length ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Bought by</th><th>Answers</th><th>Closes</th><th>Status</th></tr></thead>
              <tbody>
                {surveys.map((s) => (
                  <tr key={s.id}>
                    <td>{s.team}</td>
                    <td>{s.answers} / {s.max_answers}</td>
                    <td>{s.closes_at ? formatDateTime(new Date(s.closes_at)) : '—'}</td>
                    <td>
                      {s.closed_at ? `Closed · ${fmt(s.refunded)} refunded` : (
                        <form action={closeSurvey} className="admin-inline">
                          <input type="hidden" name="surveyId" value={s.id} />
                          <button className="admin-btn" type="submit">Close now</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="admin-sub">No surveys bought yet.</p>}
      </section>

      <section className="admin-panel">
        <h2>Add an item</h2>
        <ItemForm />
      </section>
    </>
  );
}

function ItemForm({ item }) {
  const i = item ?? {};
  return (
    <form action={saveItem} className="admin-item-form">
      {item ? <input type="hidden" name="itemId" value={i.id} /> : null}
      <label>Name<input name="name" defaultValue={i.name ?? ''} required maxLength={60} /></label>
      <label className="wide">Description<input name="description" defaultValue={i.description ?? ''} maxLength={300} /></label>
      <label>Price (jellos)<input name="price" type="number" min="1" step="1" defaultValue={i.price ?? ''} required /></label>
      <label>Stock (empty = unlimited)<input name="stock" type="number" min="0" step="1" defaultValue={i.stock ?? ''} /></label>
      <label>Stock is
        <select name="stockScope" defaultValue={i.stock_scope ?? 'total'}><option value="total">In total</option><option value="per_room">Per room</option></select>
      </label>
      <label>Per team (empty = no limit)<input name="perTeamLimit" type="number" min="1" step="1" defaultValue={item ? (i.per_team_limit ?? '') : 1} /></label>
      <label>Type
        <select name="kind" defaultValue={i.item_kind ?? 'standard'}>
          {Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label>Opens (IST)<input name="opensAt" type="datetime-local" defaultValue={i.opens_at ? toISTInput(i.opens_at) : ''} /></label>
      <label>Closes (IST)<input name="closesAt" type="datetime-local" defaultValue={i.closes_at ? toISTInput(i.closes_at) : ''} /></label>
      <label className="admin-check"><input name="opensOnPayout" type="checkbox" defaultChecked={Boolean(i.opens_on_payout)} /> Only after every room’s payout</label>
      <label className="admin-check"><input name="active" type="checkbox" defaultChecked={item ? i.active : true} /> Enabled</label>
      <button className="admin-btn admin-btn-primary" type="submit">{item ? 'Save' : 'Add item'}</button>
    </form>
  );
}
