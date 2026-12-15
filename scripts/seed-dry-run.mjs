// Seed the Neon branch "dry-run": rooms TP2 711 and TP2 712 with 50 paid fake teams each (100,000 jellos each).
//   node scripts/seed-dry-run.mjs            # 50 per room
//   node scripts/seed-dry-run.mjs --teams 10 # fewer
// Safe to run twice: it only adds teams a room is missing. Never runs against main (see dry-run-db.mjs).
import { sql, pool } from './dry-run-db.mjs';
import { createPaidTeam, roomId, teamName } from './dry-run-fixtures.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const perRoom = Number(arg('--teams', 50));

for (const [room, tag] of [['TP2 711', '711'], ['TP2 712', '712']]) {
  const rid = await roomId(room);
  const existing = new Set((await sql`select name from teams where room_id = ${rid}`).map((t) => t.name));
  const todo = Array.from({ length: perRoom }, (_, i) => i).filter((i) => !existing.has(teamName(tag + '-', i)));
  const results = await pool(todo.map((i) => () => createPaidTeam({ name: teamName(tag + '-', i), roomId: rid, tag, index: i })), 8);
  const failed = results.filter((r) => !r.ok);
  console.log(`${room}: ${existing.size} already there, ${results.length - failed.length} added${failed.length ? `, ${failed.length} failed (${failed[0].error.message})` : ''}`);
}

const [s] = await sql`
  select count(*)::int as teams, coalesce(sum(w.available), 0)::bigint as jellos
  from teams t join team_wallets w on w.team_id = t.id join rooms r on r.id = t.room_id
  where r.name in ('TP2 711', 'TP2 712') and t.stage = 'paid'`;
console.log(`Done: ${s.teams} paid teams in TP2 711 + TP2 712 holding ${Number(s.jellos).toLocaleString('en-US')} jellos.`);
console.log('Board links:');
for (const r of await sql`select r.name, m.board_token from room_markets m join rooms r on r.id = m.room_id where r.name in ('TP2 711', 'TP2 712') order by r.name`) {
  console.log(`  ${r.name}: /board/${r.board_token}`);
}
