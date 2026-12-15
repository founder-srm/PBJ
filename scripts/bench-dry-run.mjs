// Speed check on the "dry-run" branch: round-trip time, how long each page's data takes, and a load test with
// many teams polling and trading at once. Never runs against main (see dry-run-db.mjs).
//   node --conditions=react-server scripts/bench-dry-run.mjs [--teams 100] [--seconds 20]
import { readFileSync } from 'node:fs';
import { sql, errCode, sleep } from './dry-run-db.mjs';

process.env.DATABASE_URL = readFileSync('.env.dryrun', 'utf8').match(/^DATABASE_URL='?([^'\n]+)/m)[1];
const ex = await import('../src/lib/exchange.js');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const TEAMS = arg('--teams', 100), SECONDS = arg('--seconds', 20);

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const summary = (xs) => xs.length ? `p50 ${pct(xs, 50).toFixed(0)}ms · p95 ${pct(xs, 95).toFixed(0)}ms · max ${Math.max(...xs).toFixed(0)}ms (n=${xs.length})` : 'n=0';
async function time(fn) { const t = performance.now(); await fn(); return performance.now() - t; }
let rtt = 0; // median round trip, measured first; page times are also shown as "≈ N round trips"
async function repeat(label, fn, n = 15) {
  const xs = []; let failed = 0;
  try { await fn(); } catch {}
  for (let i = 0; i < n; i++) { try { xs.push(await time(fn)); } catch { failed++; } }
  const trips = rtt ? ` · ≈ ${(pct(xs, 50) / rtt).toFixed(1)} round trips` : '';
  console.log(label.padEnd(34), summary(xs) + trips + (failed ? ` · ${failed} dropped by the network` : ''));
  return pct(xs, 50);
}

const [me] = await sql`select t.id, t.room_id from teams t join rooms r on r.id = t.room_id where r.name = 'TP2 711' and t.stage = 'paid' order by t.name limit 1`;
const [board] = await sql`select board_token from room_markets where room_id = ${me.room_id}`;
const [other] = await sql`select id from teams where room_id = ${me.room_id} and id <> ${me.id} limit 1`;

console.log('1) One round trip to the database from this machine');
rtt = await repeat('  select 1', () => sql`select 1`);
console.log('2) Data for each page (sequential round trips included)');
await repeat('  Invest view (poll, 3 s)', () => ex.getExchange(me.id));
await repeat('  Invest view + sparklines (15 s)', () => ex.getExchange(me.id, { history: true }));
await repeat('  Team chart (10 s)', () => ex.getTeamChart(me.id, other.id));
await repeat('  Shop', () => ex.getShop(me.id));
await repeat('  Projector board (2.5 s)', () => ex.getBoard(board.board_token));

// 3) Load: every team polls like an open Invest tab and trades now and then, all at once, on a throwaway room.
console.log(`3) Load: ${TEAMS} teams polling every 3 s and trading every ~10 s, for ${SECONDS} s`);
const { createPaidTeam, roomId } = await import('./dry-run-fixtures.mjs');
const room = await roomId(`Bench ${new Date().toISOString().slice(0, 16)}`);
const existing = await sql`select id from teams where room_id = ${room}`;
const ids = existing.map((t) => t.id);
for (let i = ids.length; i < TEAMS; i += 10) {
  ids.push(...await Promise.all(Array.from({ length: Math.min(10, TEAMS - i) }, (_, k) => createPaidTeam({ name: `Bench ${room.slice(-4)} ${String(i + k + 1).padStart(3, '0')}`, roomId: room, tag: '9' + String(Math.floor(Math.random() * 90) + 10), index: i + k }))));
}
await sql`select set_market_state(${room}, 'open')`;
const polls = [], trades = [], codes = {};
const end = Date.now() + SECONDS * 1000;
await Promise.all(ids.map(async (id, k) => {
  await sleep(Math.random() * 3000);
  let nextTrade = Date.now() + Math.random() * 10000;
  while (Date.now() < end) {
    try { polls.push(await time(() => ex.getExchange(id))); } catch (e) { codes['poll ' + errCode(e)] = (codes['poll ' + errCode(e)] || 0) + 1; }
    if (Date.now() >= nextTrade) {
      const target = ids[(k + 1 + Math.floor(Math.random() * (ids.length - 1))) % ids.length];
      const t0 = performance.now();
      try { await sql`select exchange_invest(${id}, ${target}, ${100 * (5 + Math.floor(Math.random() * 40))}, null, ${crypto.randomUUID()})`; codes.ok = (codes.ok || 0) + 1; }
      catch (e) { codes[errCode(e)] = (codes[errCode(e)] || 0) + 1; }
      trades.push(performance.now() - t0);
      nextTrade = Date.now() + 5000 + Math.random() * 10000;
    }
    await sleep(3000);
  }
}));
console.log('  Invest poll under load'.padEnd(34), summary(polls));
console.log('  Trade under load'.padEnd(34), summary(trades));
console.log('  Trade results', codes);
await sql`select set_market_state(${room}, 'paused')`;
