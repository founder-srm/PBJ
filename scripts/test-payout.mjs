// The Day 2 payout formula, checked against the numbers in the spec (dry-run branch; no writes).
//   node scripts/test-payout.mjs
import assert from 'node:assert/strict';
import { sql } from './dry-run-db.mjs';

const pps = async (scores) => (await sql`
  select payout_per_share(${scores}::numeric[], payout_base, payout_k, payout_min_sd) as p from event_settings`)[0].p.map(Number);
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;

const five = await pps([9.5, 7.5, 7.0, 6.5, 6.0]);
console.log('5 teams (9.5, 7.5, 7, 6.5, 6):', five.map((x) => x.toFixed(1)).join(', '));
[436.7, 161.8, 126.2, 98.5, 76.8].forEach((want, i) => assert.ok(near(five[i], want), `team ${i + 1}: ${five[i]} ≠ ${want}`));

const thirty = await pps([...Array(29).fill(10), 1]);
console.log('30 teams (29 × 10, 1 × 1): low team', thirty[29].toFixed(2), '· others', thirty[0].toFixed(2));
assert.ok(near(thirty[29], 6.6, 0.05), `low team ${thirty[29]} ≠ ~6.6`);

const same = await pps([7, 7, 7, 7]);
console.log('all equal (7, 7, 7, 7):', same.join(', '));
same.forEach((x) => assert.equal(x, 180));

// The average payout per share is always the base (180): w is normalised by its mean.
const random = Array.from({ length: 50 }, () => Math.round(Math.random() * 100) / 10);
const r = await pps(random);
assert.ok(near(r.reduce((a, b) => a + b, 0) / r.length, 180, 0.001));
console.log('50 random scores: mean per share = 180 ✓');
console.log('Payout formula OK.');
