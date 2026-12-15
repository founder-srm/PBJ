import Link from 'next/link';
import { JelloAmount } from '../../../design-system/components.jsx';
import { sql } from '../../../lib/db.js';
import { formatDateTime, getSettings } from '../../../lib/event.js';
import { MARKET_LABEL } from '../../../lib/exchange.js';
import { getRounds } from '../../../lib/judge.js';
import { importScores, runPayout, saveScores } from '../exchange-actions.js';

export const dynamic = 'force-dynamic';

const fmt = (n) => Number(n).toLocaleString('en-US');
// Preview order: teams still without a score first (so organisers see who's left), then by payout per share.
const missingFirstThenPayout = (a, b) => {
  const ma = a.effective_score == null, mb = b.effective_score == null;
  if (ma !== mb) return ma ? -1 : 1;
  return Number(b.payout_per_share ?? 0) - Number(a.payout_per_share ?? 0) || a.name.localeCompare(b.name);
};
const pps = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));

// Day 2: type each team's score out of 10 (or mark it absent), preview what every share pays, then run the
// payout for the room, once. Rooms are paid out separately.
export default async function AdminScores({ searchParams }) {
  const { msg, room: requested } = await searchParams;
  const rooms = await sql`
    select r.id, r.name, m.state, m.payout_at, m.payout_total,
      (select count(*)::int from teams t where t.room_id = r.id and t.stage in ('paid', 'finalist', 'winner')) as teams
    from rooms r join room_markets m on m.room_id = r.id order by r.name`;
  const room = rooms.find((r) => r.id === requested) ?? rooms.find((r) => r.teams > 0) ?? rooms[0];
  if (!room) return <p className="admin-sub">No rooms yet.</p>;

  const [settings, rounds, preview, paid] = await Promise.all([
    getSettings(),
    getRounds(),
    sql`select team_id, name, score, absent, effective_score, payout_per_share, shares_out, payout from payout_preview(${room.id})`,
    room.payout_at ? sql`
      select pt.team_id, t.name, pt.score, pt.absent, pt.payout_per_share,
        coalesce((select sum(p.shares) from payouts p where p.target_team_id = pt.team_id and p.room_id = pt.room_id), 0) as shares_out,
        coalesce((select sum(p.amount) from payouts p where p.target_team_id = pt.team_id and p.room_id = pt.room_id), 0) as payout
      from payout_teams pt join teams t on t.id = pt.team_id where pt.room_id = ${room.id} order by pt.payout_per_share desc` : [],
  ]);
  const missing = preview.filter((p) => p.effective_score == null).length;
  const waiting = !room.payout_at && missing > 0;
  const rows = room.payout_at ? paid : [...preview].sort((a, b) => a.name.localeCompare(b.name));
  const total = rows.reduce((s, r) => s + Number(r.payout), 0);

  return (
    <>
      <div className="admin-top">
        <h1>Scores &amp; payout</h1>
        <p className="admin-sub">
          Enter each team’s score from the professors, out of 10, or mark it absent (counts as {settings.absentScore}). When every team has one,
          the preview shows what each share pays. Running the payout closes the room’s market if it’s still open, pays every investor
          floor(shares × per-share), and can only happen once. Average payout per share is {settings.payoutBase}.
        </p>
      </div>
      {msg ? <p className="admin-msg" role="status">{msg}</p> : null}

      <nav className="admin-rounds" aria-label="Rooms">
        {rooms.map((r) => (
          <Link key={r.id} href={`/admin/scores?room=${r.id}`} aria-current={r.id === room.id ? 'page' : undefined} className="admin-round">
            <span className="admin-round-name">{r.name}</span>
            <span className="admin-round-meta">{r.payout_at ? 'Paid out' : `Market ${MARKET_LABEL[r.state].toLowerCase()}`} · {r.teams} teams</span>
          </Link>
        ))}
      </nav>

      {room.payout_at ? (
        <p className="admin-msg">Paid out {fmt(room.payout_total)} jellos on {formatDateTime(new Date(room.payout_at))}. Scores are frozen.</p>
      ) : (
        <>
          <section className="admin-panel">
            <h2>Import from judging</h2>
            <p className="admin-sub">Fills scores with a judging round’s average ÷ 10. Teams marked absent are left alone. Check the numbers afterwards.</p>
            <form action={importScores} className="admin-inline">
              <input type="hidden" name="roomId" value={room.id} />
              <select name="roundId" aria-label="Judging round" required defaultValue="">
                <option value="" disabled>Choose a round</option>
                {rounds.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <button className="admin-btn" type="submit" disabled={!rounds.length}>Import</button>
            </form>
          </section>

          <section className="admin-panel">
            <h2>Scores <span className="admin-count">{missing ? `${missing} missing` : 'all in'}</span></h2>
            <form action={saveScores} className="admin-scores">
              <input type="hidden" name="roomId" value={room.id} />
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>Team</th><th>Score /10</th><th>Absent</th></tr></thead>
                  <tbody>
                    {rows.map((t) => (
                      <tr key={t.team_id}>
                        <td><Link href={`/admin/teams/${t.team_id}`}>{t.name}</Link><input type="hidden" name="teamId" value={t.team_id} /></td>
                        <td><input name={`score_${t.team_id}`} type="number" min="0" max="10" step="0.01" inputMode="decimal" defaultValue={t.score == null ? '' : Number(t.score)} aria-label={`Score for ${t.name}`} className="admin-score-input" /></td>
                        <td><input name={`absent_${t.team_id}`} type="checkbox" defaultChecked={t.absent} aria-label={`${t.name} was absent`} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button className="admin-btn admin-btn-primary" type="submit">Save scores</button>
            </form>
          </section>
        </>
      )}

      <section className="admin-panel">
        {/* Per-share payouts compare every team with the room's mean and spread, so nothing can be worked out
            until every team in the room has a score or is marked absent. Until then show "—", not 0. */}
        <h2>{room.payout_at ? 'Payout' : 'Preview'} <span className="admin-count">{waiting ? `waiting for ${missing} ${missing === 1 ? 'score' : 'scores'}` : `${fmt(total)} jellos in total`}</span></h2>
        {waiting ? (
          <p className="admin-sub">
            Each team’s payout depends on how its score compares with every other team in {room.name}, so the numbers appear once all {preview.length} teams have a score or are marked absent. {missing} still {missing === 1 ? 'needs one' : 'need one'}; they’re listed first.
          </p>
        ) : null}
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>Team</th><th>Score</th><th>Per share</th><th>Shares held by investors</th><th>Pays out</th></tr></thead>
            <tbody>
              {[...rows].sort(missingFirstThenPayout).map((t) => (
                <tr key={t.team_id}>
                  <td>{t.name}</td>
                  <td>{t.absent ? 'Absent' : t.score == null ? <span className="admin-warn-cell">No score yet</span> : Number(t.score)}</td>
                  <td>{pps(t.payout_per_share)}</td>
                  <td>{Number(t.shares_out).toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
                  <td>{waiting ? '—' : <JelloAmount value={Number(t.payout)} size="sm" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!room.payout_at ? (
          <form action={runPayout} className="admin-inline admin-danger">
            <input type="hidden" name="roomId" value={room.id} />
            <label className="admin-check"><input type="checkbox" name="confirm" value="yes" required /> Pay {fmt(total)} jellos to {room.name}’s investors. This runs once.</label>
            <button className="admin-btn admin-btn-primary" type="submit" disabled={missing > 0}>Run payout</button>
          </form>
        ) : null}
      </section>
    </>
  );
}
