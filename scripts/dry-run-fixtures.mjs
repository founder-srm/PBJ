// Fake teams for the dry-run branch. Each team is inserted with its members in one transaction (the member-count
// trigger checks at commit), then paid through confirm_team_payment(), so it gets the real starting grant.
import { sql } from './dry-run-db.mjs';

const ADJ = ['Brave', 'Quiet', 'Rapid', 'Lucky', 'Bright', 'Bold', 'Clever', 'Sunny', 'Swift', 'Mighty', 'Tiny', 'Golden', 'Cosmic', 'Happy', 'Neon'];
const NOUN = ['Otters', 'Rockets', 'Mangoes', 'Pixels', 'Falcons', 'Toasters', 'Lemons', 'Comets', 'Pandas', 'Robots', 'Waffles', 'Tigers', 'Kites', 'Beacons', 'Jars'];
const FIRST = ['Aarav', 'Diya', 'Ishaan', 'Meera', 'Kabir', 'Ananya', 'Rohan', 'Sara', 'Vihaan', 'Nila', 'Arjun', 'Tara'];

export function teamName(prefix, i) {
  return `${ADJ[i % ADJ.length]} ${NOUN[Math.floor(i / ADJ.length) % NOUN.length]} ${prefix}${String(i + 1).padStart(2, '0')}`;
}

// tag: 3 digits that keep RA numbers and emails unique per batch (e.g. the room number, or a test run id).
export async function createPaidTeam({ name, roomId, tag, index, size = 2 + (index % 3) }) {
  const id = crypto.randomUUID();
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 38)}-${id.slice(0, 6)}`;
  const n3 = String(index + 1).padStart(3, '0');
  const members = Array.from({ length: size }, (_, k) => ({
    position: k + 1,
    name: `${FIRST[(index + k) % FIRST.length]} Dryrun`,
    ra: `RA999999${tag}${n3}${k + 1}`, // RA + 13 digits
    email: `dryrun.${tag}.${n3}.${k + 1}@srmist.edu.in`,
  }));
  await sql.transaction([
    sql`insert into teams (id, name, slug, size, stage, room_id) values (${id}, ${name}, ${slug}, ${size}, 'shortlisted', ${roomId})`,
    ...members.map((m) => sql`
      insert into team_members (team_id, position, name, ra_number, college_email)
      values (${id}, ${m.position}, ${m.name}, ${m.ra}, ${m.email})`),
  ]);
  await sql`select confirm_team_payment(${id}, ${'dryrun-' + tag + '-' + n3}, null)`;
  return id;
}

export async function roomId(name) {
  const [r] = await sql`insert into rooms (name) values (${name}) on conflict (name) do update set name = excluded.name returning id`;
  return r.id;
}

// Invariants that must hold at any moment; returns a list of problems (empty = fine).
export async function checkInvariants(room) {
  const problems = [];
  const [s] = await sql`select invest_budget_max, invest_per_team_max from event_settings`;
  const [g] = await sql`select coalesce(sum(amount), 0)::bigint as total from ledger_postings`;
  if (Number(g.total) !== 0) problems.push(`ledger does not sum to zero (${g.total})`);
  const neg = await sql`select team_id, available, locked from team_wallets where available < 0 or locked < 0`;
  if (neg.length) problems.push(`${neg.length} wallets below zero`);
  const over = await sql`
    select investor_team_id, sum(cost_basis) as total from positions where room_id = ${room}
    group by investor_team_id having sum(cost_basis) > ${s.invest_budget_max}`;
  if (over.length) problems.push(`${over.length} teams over the total limit`);
  const overOne = await sql`select count(*)::int as n from positions where room_id = ${room} and cost_basis > ${s.invest_per_team_max}`;
  if (overOne[0].n) problems.push(`${overOne[0].n} positions over the per-team limit`);
  const mutual = await sql`
    select count(*)::int as n from positions a join positions b
      on a.investor_team_id = b.target_team_id and a.target_team_id = b.investor_team_id
    where a.room_id = ${room} and a.cost_basis > 0 and b.cost_basis > 0`;
  if (mutual[0].n) problems.push(`${mutual[0].n / 2} mutual investments`);
  const [m] = await sql`select state from room_markets where room_id = ${room}`;
  if (m.state !== 'settled') {
    // Before settlement, each team's locked jellos = what is currently invested in it.
    const locked = await sql`
      select tp.team_id, tp.net_raised, w.locked from team_prices tp join team_wallets w on w.team_id = tp.team_id
      where tp.room_id = ${room} and tp.net_raised <> w.locked`;
    if (locked.length) problems.push(`${locked.length} teams whose locked jellos don't match what was invested in them`);
  }
  const lastPrice = await sql`
    select count(*)::int as n from team_prices tp
    join lateral (select price_after from trades t where t.target_team_id = tp.team_id order by created_at desc, id desc limit 1) lt on true
    where tp.room_id = ${room} and lt.price_after <> tp.price`;
  if (lastPrice[0].n) problems.push(`${lastPrice[0].n} teams whose last trade price differs from the current price`);
  return problems;
}
