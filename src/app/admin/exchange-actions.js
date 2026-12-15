'use server';

// Organiser actions for the Exchange, Day 2 scores and payout, the shop and wallets. Each re-checks the role,
// calls a database function (which re-checks every rule) and redirects back with ?msg=… so the result shows.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { sql } from '../../lib/db.js';
import { getOrganiser } from '../../lib/admin.js';

async function staff() {
  const org = await getOrganiser();
  if (!org) redirect('/login');
  return org;
}
const back = (path, msg) => redirect(`${path}${path.includes('?') ? '&' : '?'}msg=${encodeURIComponent(msg)}`);
const str = (fd, k) => String(fd.get(k) ?? '').trim();
const uuid = z.uuid();
const dbMessage = (err) => String(err?.message ?? 'Something went wrong.').replace(/^[a-z_]+: /, '');
const fmt = (n) => Number(n).toLocaleString('en-US');
const from = (fd, fallback) => { const p = str(fd, 'from'); return p.startsWith('/admin/') ? p : fallback; };
const confirmed = (fd) => fd.get('confirm') === 'yes';

/* ---------- Markets ---------- */

export async function setMarket(fd) {
  await staff();
  const roomId = str(fd, 'roomId'), state = str(fd, 'state');
  if (!uuid.safeParse(roomId).success || !['open', 'paused'].includes(state)) back('/admin/exchange', 'Invalid request.');
  try {
    await sql`select set_market_state(${roomId}, ${state})`;
  } catch (err) {
    back('/admin/exchange', dbMessage(err));
  }
  back('/admin/exchange', state === 'open' ? 'Investing is open.' : 'Investing is paused.');
}

export async function settleMarket(fd) {
  const org = await staff();
  const roomId = str(fd, 'roomId');
  if (!uuid.safeParse(roomId).success) back('/admin/exchange', 'Invalid request.');
  if (!confirmed(fd)) back('/admin/exchange', 'Tick the box to confirm. Closing is final.');
  let summary;
  try {
    [{ settle_market: summary }] = await sql`select settle_market(${roomId}, ${org.id})`;
  } catch (err) {
    back('/admin/exchange', dbMessage(err));
  }
  back('/admin/exchange', summary.status === 'already_settled'
    ? 'That room was already closed.'
    : `Closed. ${fmt(summary.burned)} jellos burned for shortfalls; ${fmt(summary.unlocked)} unlocked.`);
}

/* ---------- Scores and payout ---------- */

const scoreValue = z.string().regex(/^(10(\.0{1,2})?|\d(\.\d{1,2})?)$/, 'Scores are 0 to 10, up to two decimals.');

// Save every score in one room's form. Empty + not absent = no score yet.
export async function saveScores(fd) {
  const org = await staff();
  const roomId = str(fd, 'roomId');
  if (!uuid.safeParse(roomId).success) back('/admin/scores', 'Invalid request.');
  const path = `/admin/scores?room=${roomId}`;
  const ids = fd.getAll('teamId').map(String).filter((id) => uuid.safeParse(id).success);
  const writes = [];
  for (const id of ids) {
    const absent = fd.get(`absent_${id}`) === 'on';
    const raw = str(fd, `score_${id}`);
    if (absent) {
      writes.push(sql`
        insert into team_scores (team_id, score, absent, updated_by) values (${id}, null, true, ${org.id})
        on conflict (team_id) do update set score = null, absent = true, updated_by = excluded.updated_by, updated_at = now()
        where team_scores.absent is distinct from true`);
    } else if (raw) {
      const ok = scoreValue.safeParse(raw);
      if (!ok.success) back(path, ok.error.issues[0].message);
      writes.push(sql`
        insert into team_scores (team_id, score, absent, updated_by) values (${id}, ${raw}, false, ${org.id})
        on conflict (team_id) do update set score = excluded.score, absent = false, updated_by = excluded.updated_by, updated_at = now()
        where team_scores.score is distinct from excluded.score or team_scores.absent`);
    } else {
      writes.push(sql`delete from team_scores where team_id = ${id}`);
    }
  }
  try {
    if (writes.length) await sql.transaction(writes);
  } catch (err) {
    back(path, dbMessage(err));
  }
  back(path, 'Scores saved.');
}

// Fill scores from a judging round: the round's average (0–100) ÷ 10. Teams marked absent are left alone.
export async function importScores(fd) {
  const org = await staff();
  const roomId = str(fd, 'roomId'), roundId = str(fd, 'roundId');
  if (!uuid.safeParse(roomId).success || !uuid.safeParse(roundId).success) back('/admin/scores', 'Pick a judging round.');
  const path = `/admin/scores?room=${roomId}`;
  let rows;
  try {
    rows = await sql`
      insert into team_scores (team_id, score, absent, updated_by)
      select tj.team_id, round(tj.avg_score / 10, 2), false, ${org.id}
      from team_judging tj join teams t on t.id = tj.team_id
      where tj.round_id = ${roundId} and t.room_id = ${roomId}
        and not exists (select 1 from team_scores s where s.team_id = tj.team_id and s.absent)
      on conflict (team_id) do update set score = excluded.score, absent = false, updated_by = excluded.updated_by, updated_at = now()
      returning team_id`;
  } catch (err) {
    back(path, dbMessage(err));
  }
  back(path, rows.length ? `Imported ${rows.length} scores. Check them before running the payout.` : 'That round has no results for this room.');
}

export async function runPayout(fd) {
  const org = await staff();
  const roomId = str(fd, 'roomId');
  if (!uuid.safeParse(roomId).success) back('/admin/scores', 'Invalid request.');
  const path = `/admin/scores?room=${roomId}`;
  if (!confirmed(fd)) back(path, 'Tick the box to confirm. The payout runs once.');
  let result;
  try {
    [{ run_payout: result }] = await sql`select run_payout(${roomId}, ${org.id})`;
  } catch (err) {
    back(path, dbMessage(err));
  }
  back(path, result.status === 'already_paid' ? 'This room was already paid out.' : `Paid out ${fmt(result.total)} jellos.`);
}

/* ---------- Shop ---------- */

const istInput = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const fromIST = (v) => (v ? new Date(`${v}:00+05:30`) : null);
const optInt = (min) => z.union([z.literal(''), z.coerce.number().int().min(min)]).transform((v) => (v === '' ? null : v));

const itemSchema = z.object({
  name: z.string().min(2, 'Give the item a name.').max(60),
  description: z.string().max(300),
  price: z.coerce.number().int().positive('The price must be a whole number above zero.'),
  stock: optInt(0),
  stockScope: z.enum(['total', 'per_room']),
  perTeamLimit: optInt(1),
  kind: z.enum(['standard', 'extra_time', 'survey']),
  opensAt: z.union([z.literal(''), istInput]),
  closesAt: z.union([z.literal(''), istInput]),
  opensOnPayout: z.boolean(),
  active: z.boolean(),
});
const readItem = (fd) => itemSchema.safeParse({
  ...Object.fromEntries(['name', 'description', 'price', 'stock', 'stockScope', 'perTeamLimit', 'kind', 'opensAt', 'closesAt'].map((k) => [k, str(fd, k)])),
  opensOnPayout: fd.get('opensOnPayout') === 'on',
  active: fd.get('active') === 'on',
});

export async function saveItem(fd) {
  await staff();
  const id = str(fd, 'itemId');
  const r = readItem(fd);
  if (!r.success) back('/admin/shop', r.error.issues[0].message);
  const s = r.data;
  const opensAt = fromIST(s.opensAt), closesAt = fromIST(s.closesAt);
  if (opensAt && closesAt && closesAt <= opensAt) back('/admin/shop', 'The sale must end after it starts.');
  try {
    if (id) {
      if (!uuid.safeParse(id).success) back('/admin/shop', 'Invalid request.');
      await sql`
        update shop_items set name = ${s.name}, description = ${s.description || null}, price = ${s.price}, stock = ${s.stock},
          stock_scope = ${s.stockScope}, per_team_limit = ${s.perTeamLimit}, item_kind = ${s.kind}, opens_at = ${opensAt},
          closes_at = ${closesAt}, opens_on_payout = ${s.opensOnPayout}, active = ${s.active}, updated_at = now()
        where id = ${id}`;
    } else {
      const slug = `${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item'}-${crypto.randomUUID().slice(0, 4)}`;
      await sql`
        insert into shop_items (slug, name, description, category, price, stock, stock_scope, per_team_limit, item_kind, opens_at, closes_at, opens_on_payout, active, position)
        values (${slug}, ${s.name}, ${s.description || null}, 'other', ${s.price}, ${s.stock}, ${s.stockScope}, ${s.perTeamLimit}, ${s.kind},
          ${opensAt}, ${closesAt}, ${s.opensOnPayout}, ${s.active}, (select coalesce(max(position), 0) + 1 from shop_items))`;
    }
  } catch (err) {
    back('/admin/shop', dbMessage(err));
  }
  back('/admin/shop', `${s.name} saved.`);
}

// Open or close an item by hand, or go back to its sale times ('auto').
export async function setItemManual(fd) {
  await staff();
  const id = str(fd, 'itemId'), manual = str(fd, 'manual');
  if (!uuid.safeParse(id).success || !['auto', 'open', 'closed'].includes(manual)) back('/admin/shop', 'Invalid request.');
  const [i] = await sql`update shop_items set manual = ${manual}, updated_at = now() where id = ${id} returning name`;
  back('/admin/shop', `${i?.name ?? 'Item'}: ${manual === 'auto' ? 'follows its sale times' : manual === 'open' ? 'open now' : 'closed now'}.`);
}

export async function markDelivered(fd) {
  const org = await staff();
  const id = str(fd, 'purchaseId'), undo = fd.get('undo') === '1';
  if (!uuid.safeParse(id).success) back('/admin/shop', 'Invalid request.');
  if (undo) await sql`update purchases set status = 'pending', fulfilled_at = null, fulfilled_by = null where id = ${id} and status = 'fulfilled'`;
  else await sql`update purchases set status = 'fulfilled', fulfilled_at = now(), fulfilled_by = ${org.id} where id = ${id} and status = 'pending'`;
  back(from(fd, '/admin/shop'), undo ? 'Marked not delivered.' : 'Marked delivered.');
}

export async function closeSurvey(fd) {
  const org = await staff();
  const id = str(fd, 'surveyId');
  if (!uuid.safeParse(id).success) back('/admin/shop', 'Invalid request.');
  let refunded;
  try {
    [{ settle_survey: refunded }] = await sql`select settle_survey(${id}, ${org.id})`;
  } catch (err) {
    back('/admin/shop', dbMessage(err));
  }
  back('/admin/shop', `Survey closed. ${fmt(refunded ?? 0)} jellos refunded to the buyer.`);
}

/* ---------- Wallets ---------- */

const adjustSchema = z.object({
  amount: z.coerce.number().int('Whole jellos only.').refine((n) => n !== 0, 'Enter an amount other than zero.').refine((n) => Math.abs(n) <= 1_000_000, 'That’s too large.'),
  reason: z.string().trim().min(3, 'Give a reason (at least 3 characters).').max(300),
  key: z.uuid(),
});

export async function adjustWallet(fd) {
  const org = await staff();
  const teamId = str(fd, 'teamId');
  if (!uuid.safeParse(teamId).success) back('/admin/teams', 'Invalid request.');
  const path = `/admin/teams/${teamId}`;
  const r = adjustSchema.safeParse({ amount: str(fd, 'amount'), reason: str(fd, 'reason'), key: str(fd, 'key') });
  if (!r.success) back(path, r.error.issues[0].message);
  try {
    await sql`select admin_adjust(${teamId}, ${r.data.amount}, ${r.data.reason}, ${org.id}, ${'adjust:' + r.data.key})`;
  } catch (err) {
    back(path, /negative_balance/.test(err?.message) ? 'That would take the team below zero available jellos.' : dbMessage(err));
  }
  back(path, `${r.data.amount > 0 ? 'Added' : 'Removed'} ${fmt(Math.abs(r.data.amount))} jellos.`);
}
