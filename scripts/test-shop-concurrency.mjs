// Proves the shop can't oversell, on the "dry-run" branch (run seed-dry-run.mjs first).
// Every seeded team fires two buy requests at the same moment for:
//   1. an item with 5 in stock in total,
//   2. an item with 3 in stock per room,
// and also buys a quick survey that other teams answer (30-answer cap, refund at close).
//   node scripts/test-shop-concurrency.mjs
import assert from 'node:assert/strict';
import { sql, errCode, pool } from './dry-run-db.mjs';

const teams = await sql`
  select t.id, t.room_id from teams t join rooms r on r.id = t.room_id
  where r.name in ('TP2 711', 'TP2 712') and t.stage = 'paid' order by t.id`;
assert.ok(teams.length >= 20, 'Seed the dry-run branch first: node scripts/seed-dry-run.mjs');
const tag = Date.now().toString(36);

async function makeItem(slug, name, stock, scope, kind = 'standard', price = 1000) {
  const [i] = await sql`
    insert into shop_items (slug, name, category, price, stock, stock_scope, per_team_limit, item_kind, manual, active)
    values (${slug}, ${name}, 'other', ${price}, ${stock}, ${scope}, 1, ${kind}, 'open', true) returning id`;
  return i.id;
}

async function stampede(itemId, survey = null) {
  const jobs = teams.flatMap((t) => [0, 1].map(() => () => sql`select buy_item(${t.id}, ${itemId}, null, ${crypto.randomUUID()}, ${survey})`));
  // Shuffle so both requests from one team don't always go out back to back.
  jobs.sort(() => Math.random() - 0.5);
  const results = await pool(jobs, jobs.length);
  const codes = {};
  for (const r of results) { const c = r.ok ? 'ok' : errCode(r.error); codes[c] = (codes[c] || 0) + 1; }
  return codes;
}

console.log(`${teams.length} teams × 2 simultaneous requests each`);

const totalItem = await makeItem(`test-total-${tag}`, `Test total ${tag}`, 5, 'total');
const c1 = await stampede(totalItem);
const sold1 = await sql`select count(*)::int as n, count(distinct team_id)::int as teams from purchases where item_id = ${totalItem}`;
console.log('  total stock 5:', c1);
assert.equal(sold1[0].n, 5, 'exactly 5 sold');
assert.equal(sold1[0].teams, 5, 'no team bought twice');
console.log('  ✓ exactly 5 sold, to 5 different teams');

const roomItem = await makeItem(`test-room-${tag}`, `Test per room ${tag}`, 3, 'per_room');
const c2 = await stampede(roomItem);
const sold2 = await sql`select room_id, count(*)::int as n, count(distinct team_id)::int as teams from purchases where item_id = ${roomItem} group by room_id`;
console.log('  3 per room:', c2);
assert.equal(sold2.length, 2);
for (const r of sold2) { assert.equal(r.n, 3); assert.equal(r.teams, 3); }
console.log('  ✓ exactly 3 sold in each room, no team twice');

// Every sale is matched by exactly one ledger charge.
const charges = await sql`
  select count(*)::int as n from purchases p join ledger_postings lp on lp.transaction_id = p.transaction_id and lp.team_id = p.team_id
  where p.item_id in (${totalItem}, ${roomItem}) and lp.amount = -1000 and lp.entry_type = 'shop_purchase'`;
assert.equal(charges[0].n, 11);
console.log('  ✓ 11 purchases ↔ 11 ledger charges');

// Quick survey: one buyer; every other team answers at once; only 30 get paid; the buyer gets the rest back.
const surveyItem = await makeItem(`test-survey-${tag}`, `Test survey ${tag}`, 1, 'total', 'survey', 20000);
const buyer = teams[0].id;
const questions = [{ prompt: 'Would you use it?', kind: 'choice', options: ['Yes', 'No'] }, { prompt: 'Why?', kind: 'text' }];
const [{ available: buyerBefore }] = await sql`select available from team_wallets where team_id = ${buyer}`;
await sql`select buy_item(${buyer}, ${surveyItem}, null, ${crypto.randomUUID()}, ${JSON.stringify(questions)}::jsonb)`;
const [survey] = await sql`select s.id, s.per_answer from surveys s join purchases p on p.id = s.purchase_id where p.item_id = ${surveyItem}`;
assert.equal(Number(survey.per_answer), 666);
await assert.rejects(sql`select answer_survey(${survey.id}, ${buyer}, null, '{"1":"Yes","2":"x"}'::jsonb)`, /own_survey/);
await assert.rejects(sql`select answer_survey(${survey.id}, ${teams[1].id}, null, '{"1":"Maybe","2":"x"}'::jsonb)`, /bad_answer/);
const answers = await pool(teams.slice(1).flatMap((t) => [0, 1].map(() => () => sql`select answer_survey(${survey.id}, ${t.id}, null, '{"1":"Yes","2":"Looks useful"}'::jsonb) as r`)), 200);
const answered = answers.filter((a) => a.ok && a.value[0].r === 'answered').length;
const [st] = await sql`select (select count(*)::int from survey_responses where survey_id = ${survey.id}) as n, closed_at, refunded from surveys where id = ${survey.id}`;
const [{ available: buyerAfter }] = await sql`select available from team_wallets where team_id = ${buyer}`;
console.log(`  survey: ${answered} paid answers, closed ${Boolean(st.closed_at)}, refunded ${st.refunded}`);
assert.equal(st.n, 30);
assert.equal(answered, 30);
assert.ok(st.closed_at);
assert.equal(Number(st.refunded), 20000 - 30 * 666);
assert.equal(Number(buyerAfter), Number(buyerBefore) - 20000 + 20000 - 30 * 666);
console.log('  ✓ 30 answers paid 666 each, no team twice, buyer refunded the 20 left over');

// Hide the test items from the dry-run shop.
await sql`update shop_items set active = false where slug like ${'test-%-' + tag}`;
const [g] = await sql`select coalesce(sum(amount), 0)::bigint as total from ledger_postings`;
assert.equal(Number(g.total), 0);
console.log('  ✓ ledger sums to zero\nNo overselling.');
