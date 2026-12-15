// Simulate a market session with random trades on the "dry-run" branch (run seed-dry-run.mjs first).
//   node scripts/simulate-market.mjs                          # both rooms, 400 trades, 20 at a time
//   node scripts/simulate-market.mjs --room "TP2 711" --trades 1000 --pace 500   # one room, slow enough to watch the board
//   node scripts/simulate-market.mjs --settle                 # then Close & settle each room
//   node scripts/simulate-market.mjs --settle --payout        # then random scores (5% absent) and the payout
// Trades go through the same database functions the app uses, so every rule applies.
import { sql, errCode, pool, sleep } from './dry-run-db.mjs';
import { checkInvariants } from './dry-run-fixtures.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(k);
const roomNames = arg('--room') ? [arg('--room')] : ['TP2 711', 'TP2 712'];
const trades = Number(arg('--trades', 400));
const concurrency = Number(arg('--concurrency', 20));
const pace = Number(arg('--pace', 0));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

for (const name of roomNames) {
  const [room] = await sql`select r.id, m.state, m.board_token from rooms r join room_markets m on m.room_id = r.id where r.name = ${name}`;
  if (!room) { console.log(`${name}: no such room`); continue; }
  const teams = (await sql`select id from teams where room_id = ${room.id} and stage in ('paid', 'finalist', 'winner')`).map((t) => t.id);
  if (teams.length < 3) { console.log(`${name}: needs teams (run seed-dry-run.mjs)`); continue; }
  console.log(`\n${name}: ${teams.length} teams · board /board/${room.board_token}`);

  if (room.state !== 'settled') {
    if (room.state !== 'open') await sql`select set_market_state(${room.id}, 'open')`;
    const codes = {};
    await pool(Array.from({ length: trades }, () => async () => {
      if (pace) await sleep(Math.random() * pace);
      const investor = pick(teams);
      let res;
      try {
        if (Math.random() < 0.25) {
          const [p] = await sql`select target_team_id, cost_basis from positions where investor_team_id = ${investor} and cost_basis > 0 order by random() limit 1`;
          if (!p) return;
          const amount = Math.max(1, Math.floor(Number(p.cost_basis) * (Math.random() < 0.5 ? 1 : Math.random())));
          await sql`select exchange_pull_out(${investor}, ${p.target_team_id}, ${amount}, null, ${crypto.randomUUID()})`;
          res = 'pull_out';
        } else {
          const target = pick(teams.filter((t) => t !== investor));
          const amount = 100 * (5 + Math.floor(Math.random() * 120)); // 500–12,400
          await sql`select exchange_invest(${investor}, ${target}, ${amount}, null, ${crypto.randomUUID()})`;
          res = 'invest';
        }
      } catch (e) { res = errCode(e); }
      codes[res] = (codes[res] || 0) + 1;
    }), concurrency);
    console.log('  results:', codes);
    const problems = await checkInvariants(room.id);
    console.log(problems.length ? `  ✗ ${problems.join('; ')}` : '  ✓ invariants hold');
    const [st] = await sql`
      select count(*) filter (where total >= 20000)::int as at_min, count(*)::int as teams, max(total)::int as max_total
      from (select t.id, coalesce(sum(p.cost_basis), 0) as total from teams t left join positions p on p.investor_team_id = t.id
            where t.room_id = ${room.id} and t.stage in ('paid', 'finalist', 'winner') group by t.id) x`;
    console.log(`  ${st.at_min}/${st.teams} teams have invested at least 20,000 (max ${st.max_total})`);
    const top = await sql`select t.name, tp.price, tp.net_raised from team_prices tp join teams t on t.id = tp.team_id where tp.room_id = ${room.id} order by tp.price desc limit 5`;
    console.log('  top prices:', top.map((t) => `${t.name} ${Number(t.price).toFixed(1)}`).join(' · '));
  }

  if (flag('--settle')) {
    const [{ settle_market: s }] = await sql`select settle_market(${room.id}, null)`;
    console.log('  settle:', s);
  }
  if (flag('--payout')) {
    for (const id of teams) {
      const absent = Math.random() < 0.05;
      const score = absent ? null : Math.round((4 + Math.random() * 6) * 10) / 10;
      try { await sql`insert into team_scores (team_id, score, absent) values (${id}, ${score}, ${absent}) on conflict (team_id) do update set score = excluded.score, absent = excluded.absent`; } catch {}
    }
    const preview = await sql`select name, effective_score, payout_per_share, payout from payout_preview(${room.id}) order by payout_per_share desc`;
    const total = preview.reduce((a, r) => a + Number(r.payout), 0);
    console.log(`  preview: best ${preview[0].name} ${Number(preview[0].payout_per_share).toFixed(1)}/share · worst ${preview.at(-1).name} ${Number(preview.at(-1).payout_per_share).toFixed(1)}/share · total ${total.toLocaleString('en-US')}`);
    const [{ run_payout: p }] = await sql`select run_payout(${room.id}, null)`;
    console.log('  payout:', p);
  }
}
