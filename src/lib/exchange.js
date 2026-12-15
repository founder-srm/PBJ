import 'server-only';
import { sql } from './db.js';
import { getSettings } from './event.js';
import { buildCandles } from './candles.js';

// Read side of the PBJ Exchange, shop and surveys. Every write goes through a database function
// (exchange_invest, exchange_pull_out, buy_item, answer_survey, …) that re-checks every rule; what's computed
// here (e.g. "can still invest") is only for showing the right buttons and limits.

const PLAYING = ['paid', 'finalist', 'winner'];
const num = (v) => (v == null ? null : Number(v));

export const MARKET_LABEL = { not_opened: 'Not open yet', open: 'Open', paused: 'Paused', settled: 'Closed' };

// Error codes raised by the database functions → plain language. Some need the current limits.
export function friendlyError(err, settings) {
  const fmt = (n) => Number(n).toLocaleString('en-US');
  if (err?.code === '23505') return 'That was already done.';
  if (err?.code !== '23514') return null;
  const code = String(err.message).split(':')[0];
  const messages = {
    bad_amount: 'Enter a whole number of jellos above zero.',
    self: 'You can’t invest in your own team.',
    no_room: 'Your team hasn’t been given a room yet.',
    market_not_opened: 'Investing hasn’t opened in your room yet.',
    market_paused: 'Investing is paused right now. Try again when the organisers reopen it.',
    market_settled: 'Investing has closed for your room.',
    not_playing: 'Only teams that have paid can do this.',
    target_not_playing: 'That team isn’t playing.',
    wrong_room: 'You can only invest in teams in your own room.',
    mutual: 'That team has invested in you, so you can’t invest in them.',
    over_team_limit: `You can invest at most ${fmt(settings.perTeamMax)} in one team.`,
    over_total_limit: `You can invest at most ${fmt(settings.budgetMax)} in total.`,
    not_enough: 'You don’t have enough available jellos for that.',
    negative_balance: 'You don’t have enough available jellos for that.',
    no_position: 'You haven’t invested in that team.',
    over_position: 'You can’t pull out more than you put in.',
    no_item: 'That item doesn’t exist.',
    item_closed: 'That item isn’t on sale right now.',
    limit: 'Your team has already bought this.',
    sold_out: 'Sold out.',
    bad_survey: 'Write 1 to 3 questions.',
    no_survey: 'That survey doesn’t exist.',
    survey_closed: 'This survey has closed.',
    own_survey: 'You can’t answer your own team’s survey.',
    already_answered: 'Your team has already answered this survey.',
    missing_answer: 'Answer every question.',
    bad_answer: String(err.message).replace(/^bad_answer: /, '').replace(/^./, (c) => c.toUpperCase()) + '.',
  };
  return messages[code] ?? null;
}

// Everything a team's Invest view needs. Polled by the dashboard (GET /api/exchange).
// { history: true } adds sparkline data for every team in the room (the client asks for it less often).
export async function getExchange(teamId, { history = false } = {}) {
  const settings = await getSettings();
  const [me] = await sql`
    select t.id, t.name, t.stage, t.room_id, r.name as room, m.state, m.payout_at, m.opened_at, m.settled_at, w.available, w.locked, tp.price, tp.net_raised
    from teams t
    join team_wallets w on w.team_id = t.id
    join team_prices tp on tp.team_id = t.id
    left join rooms r on r.id = t.room_id
    left join room_markets m on m.room_id = t.room_id
    where t.id = ${teamId}`;
  if (!me) return null;

  const [others, received, payouts, burn] = await Promise.all([
    me.room_id ? sql`
      select t.id, t.name, tp.price, tp.net_raised, tp.investors,
        coalesce(mine.shares, 0) as shares, coalesce(mine.cost_basis, 0) as cost,
        coalesce(theirs.cost_basis, 0) as theirs
      from teams t
      join team_prices tp on tp.team_id = t.id
      left join positions mine on mine.investor_team_id = ${teamId} and mine.target_team_id = t.id
      left join positions theirs on theirs.investor_team_id = t.id and theirs.target_team_id = ${teamId}
      where t.room_id = ${me.room_id} and t.stage in ('paid', 'finalist', 'winner') and t.id <> ${teamId}
      order by lower(t.name)` : [],
    sql`
      select t.name, p.cost_basis, p.shares from positions p join teams t on t.id = p.investor_team_id
      where p.target_team_id = ${teamId} and p.cost_basis > 0 order by p.cost_basis desc, lower(t.name)`,
    sql`
      select t.name, p.cost_basis, p.shares, p.payout_per_share, p.amount from payouts p join teams t on t.id = p.target_team_id
      where p.investor_team_id = ${teamId} order by p.amount desc`,
    sql`select coalesce(-sum(amount), 0)::bigint as burned from ledger_postings where team_id = ${teamId} and entry_type = 'shortfall_burn'`,
  ]);

  const available = Number(me.available);
  const invested = others.reduce((sum, o) => sum + Number(o.cost), 0);
  const totalLeft = Math.max(0, settings.budgetMax - invested);
  const playing = PLAYING.includes(me.stage);
  const state = me.state ?? 'not_opened';

  return {
    team: { id: me.id, name: me.name, price: num(me.price), raised: num(me.net_raised) },
    room: me.room_id ? { id: me.room_id, name: me.room, state, stateLabel: MARKET_LABEL[state] } : null,
    playing,
    canTrade: playing && state === 'open',
    wallet: { available, locked: Number(me.locked) },
    limits: { min: settings.budgetMin, max: settings.budgetMax, perTeam: settings.perTeamMax },
    startPrice: settings.startPrice,
    invested,
    canStillInvest: Math.min(totalLeft, available),
    burned: Number(burn[0].burned),
    teams: others.map((o) => {
      const cost = Number(o.cost);
      const blocked = Number(o.theirs) > 0;
      return {
        id: o.id,
        name: o.name,
        price: Number(o.price),
        raised: Number(o.net_raised),
        investors: o.investors,
        shares: Number(o.shares),
        cost,
        blocked, // they hold a position in us → we can't invest in them
        maxInvest: blocked ? 0 : Math.max(0, Math.min(settings.perTeamMax - cost, totalLeft, available)),
      };
    }),
    received: received.map((r) => ({ name: r.name, cost: Number(r.cost_basis), shares: Number(r.shares) })),
    history: history && me.room_id ? await getMarketHistory(me.room_id, { openedAt: me.opened_at, settledAt: me.settled_at, startPrice: settings.startPrice }) : undefined,
    payout: me.payout_at ? {
      total: payouts.reduce((s, p) => s + Number(p.amount), 0),
      rows: payouts.map((p) => ({ name: p.name, cost: Number(p.cost_basis), shares: Number(p.shares), perShare: Number(p.payout_per_share), amount: Number(p.amount) })),
    } : null,
  };
}

// Price history for every team in a room, for sparklines: the opening price, then each team's price at the end of
// SPARK_POINTS equal time slices from the market opening to now (or to settlement), carried forward, plus its price
// 10 minutes ago.
// Bucketed in SQL so the payload stays small however many trades there are.
const SPARK_POINTS = 30;
export async function getMarketHistory(roomId, { openedAt, settledAt, startPrice }) {
  const [{ first }] = await sql`select min(created_at) as first from trades where room_id = ${roomId}`;
  const end = settledAt ? new Date(settledAt) : new Date();
  if (!first) return { points: SPARK_POINTS, series: {}, ago: {} };
  const start = new Date(openedAt ?? first);
  const s = start.getTime() / 1000, e = Math.max(end.getTime() / 1000, s + 60);
  const [buckets, ago] = await Promise.all([
    sql`
      select target_team_id as id, greatest(1, least(${SPARK_POINTS}, width_bucket(extract(epoch from created_at)::float8, ${s}::float8, ${e}::float8, ${SPARK_POINTS}))) as b,
        (array_agg(price_after order by created_at desc, id desc))[1] as p
      from trades where room_id = ${roomId} group by 1, 2`,
    sql`
      select distinct on (target_team_id) target_team_id as id, price_after as p from trades
      where room_id = ${roomId} and created_at <= now() - interval '10 minutes'
      order by target_team_id, created_at desc, id desc`,
  ]);
  const byTeam = {};
  for (const r of buckets) (byTeam[r.id] ??= {})[r.b] = Number(r.p);
  const series = {};
  for (const [id, slots] of Object.entries(byTeam)) {
    let last = startPrice;
    // Start at the opening price, like the big chart, so a jump in the first slice still shows and the line's
    // colour (last vs first point) means the same as the chart's: up or down since investing opened.
    series[id] = [startPrice, ...Array.from({ length: SPARK_POINTS }, (_, k) => (last = slots[k + 1] ?? last))];
  }
  return { points: SPARK_POINTS, series, ago: Object.fromEntries(ago.map((r) => [r.id, Number(r.p)])) };
}

// One team's full price history for the big chart. Only for teams in the viewer's own room (or the viewer itself).
export async function getTeamChart(viewerTeamId, targetId) {
  const settings = await getSettings();
  const [t] = await sql`
    select t.id, t.name, m.opened_at, m.settled_at, tp.price, tp.net_raised, tp.investors
    from teams t
    join teams v on v.id = ${viewerTeamId}
    join room_markets m on m.room_id = t.room_id
    join team_prices tp on tp.team_id = t.id
    where t.id = ${targetId} and t.room_id = v.room_id`;
  if (!t) return null;
  const trades = await sql`
    select price_after, created_at, side, amount from trades where target_team_id = ${targetId}
    order by created_at, id limit 3000`;
  const end = t.settled_at ? new Date(t.settled_at) : new Date();
  const start = t.opened_at ? new Date(t.opened_at) : trades[0] ? new Date(trades[0].created_at) : end;
  return {
    teamId: t.id,
    name: t.name,
    startPrice: settings.startPrice,
    price: Number(t.price),
    raised: Number(t.net_raised),
    investors: t.investors,
    trades: trades.length,
    start: start.toISOString(),
    end: end.toISOString(),
    live: !t.settled_at,
    points: trades.map((r) => ({ t: new Date(r.created_at).toISOString(), p: Number(r.price_after) })),
  };
}

// Shop items with this team's view of each: price, stock left, and a status.
// status: bought | sold_out | open | upcoming | waiting_payout | closed
export async function getShop(teamId) {
  const [team] = await sql`select room_id from teams where id = ${teamId}`;
  const [items, payoutsDone] = await Promise.all([
    sql`
      select i.id, i.slug, i.name, i.description, i.price, i.stock, i.stock_scope, i.per_team_limit, i.item_kind,
        i.opens_at, i.closes_at, i.opens_on_payout, i.manual, shop_item_open(i) as open,
        (select count(*)::int from purchases p where p.item_id = i.id and p.status <> 'cancelled'
           and (i.stock_scope = 'total' or p.room_id is not distinct from ${team?.room_id ?? null})) as sold,
        (select count(*)::int from purchases p where p.item_id = i.id and p.team_id = ${teamId} and p.status <> 'cancelled') as mine
      from shop_items i where i.active order by i.position, i.price`,
    sql`select all_payouts_done() as done`,
  ]);
  const now = new Date();
  return items.map((i) => {
    const left = i.stock == null ? null : Math.max(0, i.stock - i.sold);
    let status;
    if (i.per_team_limit != null && i.mine >= i.per_team_limit) status = 'bought';
    else if (left === 0) status = 'sold_out';
    else if (i.open) status = 'open';
    else if (i.manual === 'closed') status = 'closed';
    else if (i.opens_at && now < new Date(i.opens_at)) status = 'upcoming';
    else if (i.opens_on_payout && !payoutsDone[0].done && !(i.closes_at && now >= new Date(i.closes_at))) status = 'waiting_payout';
    else status = 'closed';
    return {
      id: i.id, name: i.name, description: i.description, price: Number(i.price), kind: i.item_kind,
      stock: i.stock, stockScope: i.stock_scope, left, status,
      opensAt: i.opens_at ? new Date(i.opens_at) : null, closesAt: i.closes_at ? new Date(i.closes_at) : null,
      opensOnPayout: i.opens_on_payout,
    };
  });
}

// Surveys this team can answer, and the ones it bought (with answers). Settles expired surveys first.
export async function getSurveys(teamId) {
  await sql`select settle_due_surveys()`;
  const [open, mine] = await Promise.all([
    sql`
      select s.id, t.name as buyer, s.per_answer, s.max_answers, s.closes_at,
        (select count(*)::int from survey_responses r where r.survey_id = s.id) as answers,
        exists (select 1 from survey_responses r where r.survey_id = s.id and r.team_id = ${teamId}) as answered
      from surveys s join teams t on t.id = s.team_id
      where s.closed_at is null and s.team_id <> ${teamId}
      order by s.created_at`,
    sql`
      select s.id, s.per_answer, s.max_answers, s.closes_at, s.closed_at, s.refunded,
        (select count(*)::int from survey_responses r where r.survey_id = s.id) as answers
      from surveys s where s.team_id = ${teamId} order by s.created_at desc`,
  ]);
  const ids = [...open, ...mine].map((s) => s.id);
  const [questions, responses] = await Promise.all([
    ids.length ? sql`select survey_id, position, prompt, kind, options from survey_questions where survey_id = any(${ids}) order by position` : [],
    mine.length ? sql`
      select r.survey_id, t.name as team, r.answers, r.created_at from survey_responses r join teams t on t.id = r.team_id
      where r.survey_id = any(${mine.map((s) => s.id)}) order by r.created_at` : [],
  ]);
  const qs = (id) => questions.filter((q) => q.survey_id === id).map((q) => ({ position: q.position, prompt: q.prompt, kind: q.kind, options: q.options }));
  return {
    open: open.filter((s) => !s.answered).map((s) => ({ id: s.id, buyer: s.buyer, pay: Number(s.per_answer), answers: s.answers, max: s.max_answers, closesAt: s.closes_at ? new Date(s.closes_at) : null, questions: qs(s.id) })),
    answeredCount: open.filter((s) => s.answered).length,
    mine: mine.map((s) => ({
      id: s.id, answers: s.answers, max: s.max_answers, closesAt: s.closes_at ? new Date(s.closes_at) : null,
      closed: Boolean(s.closed_at), refunded: num(s.refunded), questions: qs(s.id),
      responses: responses.filter((r) => r.survey_id === s.id).map((r) => ({ team: r.team, answers: r.answers })),
    })),
  };
}

// The projector board for one room, by its secret token. null if the token is unknown.
export async function getBoard(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) return null;
  const [room] = await sql`
    select r.id, r.name, m.state from room_markets m join rooms r on r.id = m.room_id where m.board_token = ${token}`;
  if (!room) return null;
  const settings = await getSettings();
  const [teams, [pitch]] = await Promise.all([
    sql`
      select t.id, t.name, tp.price, tp.net_raised, tp.investors from teams t join team_prices tp on tp.team_id = t.id
      where t.room_id = ${room.id} and t.stage in ('paid', 'finalist', 'winner') order by lower(t.name)`,
    sql`
      select p.team_id, p.started_at, p.ended_at, t.name from pitches p join teams t on t.id = p.team_id
      where p.room_id = ${room.id} order by p.started_at desc limit 1`,
  ]);
  let chart = null;
  if (pitch) {
    const from = new Date(pitch.started_at);
    const to = pitch.ended_at ? new Date(pitch.ended_at) : new Date();
    const [trades, [before]] = await Promise.all([
      sql`
        select price_after, created_at from trades
        where target_team_id = ${pitch.team_id} and created_at >= ${from} and created_at <= ${to} order by created_at, id`,
      sql`select price_after from trades where target_team_id = ${pitch.team_id} and created_at < ${from} order by created_at desc, id desc limit 1`,
    ]);
    const startPrice = before ? Number(before.price_after) : settings.startPrice;
    chart = {
      teamId: pitch.team_id,
      teamName: pitch.name,
      live: !pitch.ended_at,
      from: from.toISOString(),
      to: to.toISOString(),
      trades: trades.length,
      ...buildCandles({ trades: trades.map((t) => ({ price: Number(t.price_after), at: new Date(t.created_at) })), startPrice, from, to, bucketSeconds: settings.candleSeconds }),
    };
  }
  return {
    room: { name: room.name, state: room.state, stateLabel: MARKET_LABEL[room.state] },
    basePrice: settings.startPrice,
    teams: teams.map((t) => ({ id: t.id, name: t.name, price: Number(t.price), raised: Number(t.net_raised), investors: t.investors })),
    chart,
    at: new Date().toISOString(),
  };
}
