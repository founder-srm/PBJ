// Dry run with club members: make a signed-in person the leader of a seeded fake team on the "dry-run" branch,
// so they see that team's dashboard (Invest, Shop, Surveys).
//   node scripts/link-leader-dry-run.mjs someone@gmail.com "Brave Otters 711-01"
//   node scripts/link-leader-dry-run.mjs someone@gmail.com --any 711     # first free team in TP2 711
// The person must have signed in once to the app running against the dry-run database (so a users row exists).
import { sql } from './dry-run-db.mjs';

const [email, team, room] = process.argv.slice(2);
if (!email || !team) {
  console.error('Usage: node scripts/link-leader-dry-run.mjs <login email> "<team name>" | --any <711|712>');
  process.exit(1);
}
const [user] = await sql`select id, email from users where email = ${email.toLowerCase()}`;
if (!user) {
  console.error(`No user ${email} on the dry-run branch yet. Ask them to sign in once, then run this again.`);
  process.exit(1);
}
const [already] = await sql`select t.name from team_members m join teams t on t.id = m.team_id where m.user_id = ${user.id}`;
if (already) {
  console.log(`${email} already leads ${already.name}.`);
  process.exit(0);
}
const [target] = team === '--any'
  ? await sql`
      select t.id, t.name from teams t join rooms r on r.id = t.room_id join team_members m on m.team_id = t.id and m.position = 1
      where r.name = ${'TP2 ' + room} and m.user_id is null and t.name like '% ' || ${room} || '-%' order by t.name limit 1`
  : await sql`select t.id, t.name from teams t where lower(t.name) = lower(${team})`;
if (!target) {
  console.error('No such team (or no free team in that room).');
  process.exit(1);
}
const rows = await sql`update team_members set user_id = ${user.id} where team_id = ${target.id} and position = 1 and user_id is null returning id`;
console.log(rows.length ? `${email} now leads ${target.name}.` : `${target.name} already has a leader.`);
