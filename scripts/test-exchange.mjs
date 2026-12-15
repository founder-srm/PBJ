// End-to-end test of the Exchange rules on the "dry-run" branch, in a fresh room of its own:
// limits, mutual/self, pause, pull-out maths, prices, concurrency on the 40,000 cap, settle (burn + unlock),
// payout (formula, idempotency, frozen scores) and admin adjustments.
//   node scripts/test-exchange.mjs
import assert from 'node:assert/strict';
import { sql, errCode, pool } from './dry-run-db.mjs';
import { createPaidTeam, roomId, checkInvariants } from './dry-run-fixtures.mjs';

const runTag = String(100 + Math.floor(Math.random() * 900));
const room = await roomId(`Test room ${runTag}-${Date.now().toString(36)}`);
const names = 'ABCDEFGHIJ'.split('');
const T = {};
for (const [i, n] of names.entries()) T[n] = await createPaidTeam({ name: `Test ${runTag} ${n}${Date.now().toString(36)}`, roomId: room, tag: runTag, index: i, size: 2 });
const key = () => crypto.randomUUID();
let passed = 0;
const ok = (label) => { passed++; console.log(`  ✓ ${label}`); };

async function expectErr(code, fn, label) {
  try { await fn(); } catch (e) { assert.equal(errCode(e), code, `${label}: expected ${code}, got ${e.message}`); return ok(label); }
  assert.fail(`${label}: expected ${code}, but it succeeded`);
}
const invest = (a, b, amt, k = key()) => sql`select exchange_invest(${T[a]}, ${T[b]}, ${amt}, null, ${k}) as tx`;
const pull = (a, b, amt, k = key()) => sql`select exchange_pull_out(${T[a]}, ${T[b]}, ${amt}, null, ${k}) as tx`;
const wallet = async (n) => { const [w] = await sql`select available, locked from team_wallets where team_id = ${T[n]}`; return { available: Number(w.available), locked: Number(w.locked) }; };
const position = async (a, b) => { const [p] = await sql`select shares, cost_basis from positions where investor_team_id = ${T[a]} and target_team_id = ${T[b]}`; return p ? { shares: Number(p.shares), cost: Number(p.cost_basis) } : null; };
const price = async (n) => Number((await sql`select price from team_prices where team_id = ${T[n]}`)[0].price);

console.log('Market state');
await expectErr('market_not_opened', () => invest('A', 'B', 1000), 'investing before the market opens is refused');
await sql`select set_market_state(${room}, 'open')`;

console.log('Investing and prices');
await invest('A', 'B', 10000);
assert.deepEqual(await position('A', 'B'), { shares: 100, cost: 10000 });
assert.equal(await price('B'), 110);
assert.deepEqual(await wallet('A'), { available: 90000, locked: 0 });
assert.deepEqual(await wallet('B'), { available: 100000, locked: 10000 });
ok('10,000 at price 100 buys 100 shares; price moves to 110; B gets 10,000 locked');
await invest('C', 'B', 11000);
assert.deepEqual(await position('C', 'B'), { shares: 100, cost: 11000 }); // 11,000 / 110
assert.equal(await price('B'), 121);
ok('the next investor buys at the price before their trade (11,000 / 110 = 100 shares)');

console.log('Limits');
await expectErr('self', () => invest('A', 'A', 1000), 'no self-investment');
await expectErr('mutual', () => invest('B', 'A', 1000), 'no investing in a team that holds you');
await expectErr('over_team_limit', () => invest('A', 'B', 5001), '15,000 per team');
await invest('A', 'D', 15000);
await invest('A', 'E', 15000);
await expectErr('over_total_limit', () => invest('A', 'F', 1), '40,000 in total');
await expectErr('bad_amount', () => invest('A', 'F', 0), 'amount must be above zero');
const replayKey = key();
const [first] = await invest('G', 'H', 1000, replayKey);
const [again] = await invest('G', 'H', 1000, replayKey);
assert.equal(first.tx, again.tx);
assert.equal((await position('G', 'H')).cost, 1000);
ok('replaying an idempotency key does not invest twice');

console.log('Pause');
await sql`select set_market_state(${room}, 'paused')`;
await expectErr('market_paused', () => invest('G', 'I', 1000), 'paused market refuses trades');
await expectErr('market_paused', () => pull('A', 'B', 1000), 'paused market refuses pull-outs');
await sql`select set_market_state(${room}, 'open')`;

console.log('Pull-outs');
await pull('A', 'B', 4000);
assert.deepEqual(await position('A', 'B'), { shares: 60, cost: 6000 });
assert.equal(await price('B'), 117);
assert.equal((await wallet('A')).available, 100000 - 40000 + 4000);
assert.equal((await wallet('B')).locked, 17000);
ok('pulling out 4,000 of 10,000 removes 40% of shares, refunds 4,000 at cost, price falls');
await expectErr('over_position', () => pull('A', 'B', 6001), 'cannot pull out more than you put in');
await expectErr('no_position', () => pull('A', 'J', 1), 'cannot pull out of a team you never invested in');
await pull('G', 'H', 1000);
assert.deepEqual(await position('G', 'H'), { shares: 0, cost: 0 });
await invest('H', 'G', 1000);
ok('after a full pull-out the reverse investment is allowed again');

console.log('Concurrency: 12 simultaneous 5,000 invests from one team (cap 40,000)');
const targets = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const before = (await sql`select coalesce(sum(cost_basis), 0)::int as s from positions where investor_team_id = ${T.I}`)[0].s;
const res = await pool(Array.from({ length: 12 }, (_, k) => () => invest('I', targets[k % targets.length], 5000)), 12);
const after = (await sql`select coalesce(sum(cost_basis), 0)::int as s from positions where investor_team_id = ${T.I}`)[0].s;
assert.ok(after <= 40000, `total invested ${after} > 40000`);
assert.equal(res.filter((r) => r.ok).length * 5000, after - before);
ok(`${res.filter((r) => r.ok).length} succeeded, total ${after}: never above the cap`);
assert.deepEqual(await checkInvariants(room), []);
ok('invariants hold (ledger balanced, locked = invested, prices match last trade)');

console.log('Close & settle');
const shortBefore = await wallet('J'); // J invested nothing → burn 20,000
const bBefore = await wallet('B');
const [{ settle_market: summary }] = await sql`select settle_market(${room}, null)`;
assert.equal(summary.status, 'settled');
assert.equal((await wallet('J')).available, shortBefore.available - 20000);
ok('a team with 0 invested loses 20,000 (shortfall burn)');
const hNow = await sql`select coalesce(sum(cost_basis), 0)::int as s from positions where investor_team_id = ${T.H}`;
assert.equal(hNow[0].s, 1000);
const bAfter = await wallet('B');
assert.equal(bAfter.locked, 0);
assert.equal(bAfter.available, bBefore.available + bBefore.locked - 20000); // B invested nothing either
ok('locked jellos unlock into available at settlement');
await expectErr('market_settled', () => invest('A', 'F', 1), 'no trades after settlement');
await expectErr('market_settled', () => sql`select set_market_state(${room}, 'open')`, 'a settled market cannot be reopened');
const [{ settle_market: again2 }] = await sql`select settle_market(${room}, null)`;
assert.equal(again2.status, 'already_settled');
ok('settling twice does nothing the second time');

console.log('Payout');
await expectErr('missing_scores', () => sql`select run_payout(${room}, null)`, 'payout refuses while scores are missing');
const scores = { A: 9.5, B: 7.5, C: 7, D: 6.5, E: 6, F: 5, G: 8, H: 4, I: 3 };
for (const [n, s] of Object.entries(scores)) await sql`insert into team_scores (team_id, score) values (${T[n]}, ${s})`;
await sql`insert into team_scores (team_id, score, absent) values (${T.J}, null, true)`;
const preview = await sql`select team_id, payout_per_share, payout from payout_preview(${room})`;
const expected = await sql`select payout_per_share(${[9.5, 7.5, 7, 6.5, 6, 5, 8, 4, 3, 0]}::numeric[], 180, 0.6, 1) as p`;
const pps = Object.fromEntries(preview.map((r) => [r.team_id, Number(r.payout_per_share)]));
for (const [i, n] of names.entries()) assert.ok(Math.abs(pps[T[n]] - Number(expected[0].p[i])) < 1e-6, `pps for ${n}`);
ok('preview per-share values match the formula (absent = 0)');
const aBefore = (await wallet('A')).available;
const holdings = await sql`select target_team_id, shares from positions where investor_team_id = ${T.A} and shares > 0`;
const owed = holdings.reduce((sum, h) => sum + Math.floor(Number(h.shares) * pps[h.target_team_id]), 0);
const [{ run_payout: paid }] = await sql`select run_payout(${room}, null)`;
assert.equal(paid.status, 'paid');
assert.equal((await wallet('A')).available, aBefore + owed);
ok(`A is paid floor(shares × per-share) for each holding (${owed} jellos)`);
const [{ run_payout: paid2 }] = await sql`select run_payout(${room}, null)`;
assert.equal(paid2.status, 'already_paid');
assert.equal((await wallet('A')).available, aBefore + owed);
ok('running the payout again pays nothing');
await expectErr('paid_out', () => sql`update team_scores set score = 10 where team_id = ${T.A}`, 'scores are frozen after the payout');

console.log('Admin adjustment');
const [org] = await sql`select id from users where role in ('organiser', 'admin') limit 1`;
if (org) {
  await sql`select admin_adjust(${T.A}, 500, 'Prize for best demo', ${org.id}, ${key()})`;
  assert.equal((await wallet('A')).available, aBefore + owed + 500);
  await expectErr('no_reason', () => sql`select admin_adjust(${T.A}, 5, '', ${org.id}, ${key()})`, 'a reason is required');
  await expectErr('negative_balance', () => sql`select admin_adjust(${T.A}, ${-10_000_000}, 'Too much', ${org.id}, ${key()})`, 'cannot adjust a wallet below zero');
} else console.log('  (no organiser user on this branch; skipped)');
await expectErr('not_organiser', () => sql`select admin_adjust(${T.A}, 5, 'Nope', null, ${key()})`, 'only organisers can adjust');

const [g] = await sql`select coalesce(sum(amount), 0)::bigint as total from ledger_postings`;
assert.equal(Number(g.total), 0);
ok('the whole ledger still sums to zero');
console.log(`\nAll ${passed} checks passed.`);
