-- The PBJ Exchange (Day 1 investing), the shop, quick surveys and the Day 2 payout.
--
-- Currency: jellos (formerly "Peanuts"). Whole numbers, double-entry ledger, append-only (see 0001).
-- New in this migration:
--   * every posting has an entry_type (what it was for) and a bucket: 'available' (spendable) or 'locked'
--     (investments a team has received, held until its room's market is settled). Each bucket can't go below zero.
--   * per-room markets (room_markets), positions (shares + cost basis), trades (price history for the board).
--   * the shop gets sale windows, per-room stock and a manual open/close; purchases remember the buyer's room.
--   * quick surveys, Day 2 scores and payouts.
--   * the old pitch-only investing model (invest(), investments, share_prices, investment_windows) is dropped:
--     all four were empty.
-- Every money-moving rule lives in a plpgsql function below; errors are check_violation with a message that
-- starts with a code ('over_team_limit: …') that the app maps to plain language.
-- Statements are separated by blank lines; function bodies contain none.

alter type ledger_kind rename value 'fee_grant' to 'initial_grant';

alter type ledger_kind add value 'invest';

alter type ledger_kind add value 'pull_out';

alter type ledger_kind add value 'unlock';

alter type ledger_kind add value 'shortfall_burn';

alter type ledger_kind add value 'payout';

alter type ledger_kind add value 'shop_purchase';

alter type ledger_kind add value 'survey_payment';

alter type ledger_kind add value 'survey_refund';

alter type ledger_kind add value 'admin_adjustment';

-- What one posting was for, from that team's point of view.
create type ledger_entry as enum ('initial_grant', 'invest', 'pull_out', 'investment_received', 'investment_withdrawn', 'unlock', 'shortfall_burn', 'payout', 'shop_purchase', 'survey_payment', 'survey_refund', 'admin_adjustment');

create type ledger_bucket as enum ('available', 'locked');

-- Existing postings can only be entry-fee grants (nothing else has ever been posted).
alter table ledger_postings
  add column entry_type ledger_entry not null default 'initial_grant',
  add column bucket ledger_bucket not null default 'available',
  add constraint ledger_postings_locked_team check (bucket = 'available' or team_id is not null);

alter table ledger_postings alter column entry_type drop default;

alter table ledger_transactions add column ref text;

drop index ledger_postings_team_id_idx;

create index ledger_postings_team_bucket_idx on ledger_postings (team_id, bucket) include (amount);

-- Checked at commit: the transaction balances and neither of a team's buckets ends up below zero.
create or replace function ledger_check_posting() returns trigger language plpgsql as $$
declare
  total bigint;
  bal bigint;
begin
  select sum(amount) into total from ledger_postings where transaction_id = new.transaction_id;
  if total <> 0 then
    raise exception 'ledger transaction % does not balance (off by %)', new.transaction_id, total
      using errcode = 'check_violation';
  end if;
  if new.team_id is not null then
    select sum(amount) into bal from ledger_postings where team_id = new.team_id and bucket = new.bucket;
    if bal < 0 then
      raise exception 'negative_balance: team % would have a negative balance (% %)', new.team_id, bal, new.bucket
        using errcode = 'check_violation';
    end if;
  end if;
  return null;
end
$$;

-- team_balances (kept for older callers) is the total; team_wallets splits it.
create view team_wallets as
select t.id as team_id,
  coalesce(sum(p.amount) filter (where p.bucket = 'available'), 0)::bigint as available,
  coalesce(sum(p.amount) filter (where p.bucket = 'locked'), 0)::bigint as locked,
  coalesce(sum(p.amount), 0)::bigint as balance
from teams t
left join ledger_postings p on p.team_id = t.id
group by t.id;

create function team_available(p_team uuid) returns bigint language sql stable as $$
  select coalesce(sum(amount), 0)::bigint from ledger_postings where team_id = p_team and bucket = 'available'
$$;

-- One row per posting, with its transaction, for audits (/admin/teams/<id>).
create view ledger_entries as
select p.id, p.team_id, p.amount, p.entry_type, p.bucket, p.created_at,
  tx.id as transaction_id, tx.kind, tx.ref, tx.memo, tx.created_by, tx.idempotency_key,
  (select o.team_id from ledger_postings o where o.transaction_id = p.transaction_id and o.team_id is distinct from p.team_id and o.team_id is not null limit 1) as other_team_id
from ledger_postings p
join ledger_transactions tx on tx.id = p.transaction_id;

-- Every rule's number lives here (edited in /admin/schedule). The starting balance is fee_grant.
alter table event_settings
  add column invest_per_team_max bigint not null default 15000 check (invest_per_team_max > 0),
  add column start_price numeric(14, 4) not null default 100 check (start_price > 0),
  add column price_scale bigint not null default 100000 check (price_scale > 0),
  add column payout_base numeric(14, 4) not null default 180 check (payout_base > 0),
  add column payout_k numeric(8, 4) not null default 0.6 check (payout_k >= 0),
  add column payout_min_sd numeric(8, 4) not null default 1 check (payout_min_sd > 0),
  add column absent_score numeric(4, 2) not null default 0 check (absent_score between 0 and 10),
  add column survey_answers integer not null default 30 check (survey_answers > 0),
  add column candle_seconds integer not null default 30 check (candle_seconds between 5 and 600);

drop view leaderboard;

drop function invest(uuid, uuid, bigint, uuid, text);

drop table share_prices;

drop table investments;

drop table investment_windows;

-- Grant the starting jellos (same as before, with the new posting columns).
create or replace function confirm_team_payment(p_team uuid, p_payment_ref text, p_actor uuid) returns text language plpgsql as $$
declare
  v_stage team_stage;
  v_grant bigint;
  v_tx uuid;
begin
  select stage into v_stage from teams where id = p_team for update;
  if not found then
    raise exception 'no_team: team % does not exist', p_team using errcode = 'check_violation';
  end if;
  if v_stage in ('paid', 'finalist', 'winner') then
    return 'already_paid';
  end if;
  if v_stage <> 'shortlisted' then
    raise exception 'not_shortlisted: team % is %', p_team, v_stage using errcode = 'check_violation';
  end if;
  select fee_grant into v_grant from event_settings;
  update teams set stage = 'paid', fee_paid_at = now(), payment_ref = p_payment_ref where id = p_team;
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, memo, ref, created_by)
    values (v_tx, 'initial_grant', 'fee:' || p_team, 'Entry fee ' || coalesce(p_payment_ref, ''), 'team:' || p_team, p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, null, -v_grant, 'initial_grant', 'available'), (v_tx, p_team, v_grant, 'initial_grant', 'available');
  return 'paid';
end
$$;

-- ---------- Markets ----------
create type market_state as enum ('not_opened', 'open', 'paused', 'settled');

-- One market per room. board_token is the secret part of the projector URL (/board/<token>).
create table room_markets (
  room_id uuid primary key references rooms (id) on delete cascade,
  state market_state not null default 'not_opened',
  board_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  opened_at timestamptz,
  settled_at timestamptz,
  settled_by uuid references users (id),
  settle_summary jsonb,
  payout_at timestamptz,
  payout_by uuid references users (id),
  payout_total bigint,
  updated_at timestamptz not null default now(),
  check ((state = 'settled') = (settled_at is not null)),
  check (payout_at is null or state = 'settled')
);

insert into rooms (name) values ('TP2 711'), ('TP2 712') on conflict do nothing;

insert into room_markets (room_id) select id from rooms on conflict do nothing;

create function rooms_add_market() returns trigger language plpgsql as $$
begin
  insert into room_markets (room_id) values (new.id) on conflict do nothing;
  return null;
end
$$;

create trigger rooms_add_market after insert on rooms for each row execute function rooms_add_market();

-- A team's holding in another team. cost_basis = jellos paid in, net of pull-outs (refunds are at cost).
create table positions (
  investor_team_id uuid not null references teams (id),
  target_team_id uuid not null references teams (id),
  room_id uuid not null references rooms (id),
  shares numeric(20, 6) not null default 0 check (shares >= 0),
  cost_basis bigint not null default 0 check (cost_basis >= 0),
  updated_at timestamptz not null default now(),
  primary key (investor_team_id, target_team_id),
  check (investor_team_id <> target_team_id)
);

create index positions_target_idx on positions (target_team_id);

create index positions_room_idx on positions (room_id);

create type trade_side as enum ('invest', 'pull_out');

-- Every invest / pull-out with the price before and after: the board's price history and candles.
create table trades (
  id uuid primary key default uuidv7(),
  transaction_id uuid not null unique references ledger_transactions (id),
  room_id uuid not null references rooms (id),
  investor_team_id uuid not null references teams (id),
  target_team_id uuid not null references teams (id),
  side trade_side not null,
  amount bigint not null check (amount > 0),
  shares numeric(20, 6) not null check (shares >= 0),
  price_before numeric(14, 4) not null,
  price_after numeric(14, 4) not null,
  created_at timestamptz not null default now()
);

create index trades_target_time_idx on trades (target_team_id, created_at);

create index trades_room_time_idx on trades (room_id, created_at);

create index trades_investor_idx on trades (investor_team_id);

create index pitches_room_started_idx on pitches (room_id, started_at);

-- price = start_price × (1 + net_raised / price_scale)
create function share_price(p_net bigint) returns numeric language sql stable as $$
  select round(s.start_price * (1 + p_net::numeric / s.price_scale), 4) from event_settings s
$$;

create view team_prices as
select t.id as team_id, t.room_id,
  coalesce(sum(p.cost_basis), 0)::bigint as net_raised,
  share_price(coalesce(sum(p.cost_basis), 0)::bigint) as price,
  (count(*) filter (where p.cost_basis > 0))::int as investors
from teams t
left join positions p on p.target_team_id = t.id
group by t.id;

-- A team can't change rooms while it holds or has received an investment.
create function teams_room_locked() returns trigger language plpgsql as $$
begin
  if new.room_id is distinct from old.room_id and exists (
    select 1 from positions where (investor_team_id = new.id or target_team_id = new.id) and cost_basis > 0
  ) then
    raise exception 'has_positions: % has investments in its room, so it cannot change rooms', old.name using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger teams_room_locked before update of room_id on teams for each row execute function teams_room_locked();

-- Invest p_amount jellos from the investor's available balance into another team in its room.
-- Locks: the room's market row FOR SHARE (settling waits for this trade), then both teams in id order.
-- Replaying p_key returns the first transaction id.
create function exchange_invest(p_investor uuid, p_target uuid, p_amount bigint, p_actor uuid, p_key text) returns uuid language plpgsql as $$
declare
  s event_settings%rowtype;
  v_room uuid;
  v_state market_state;
  v_inv_room uuid;
  v_inv_stage team_stage;
  v_tgt_room uuid;
  v_tgt_stage team_stage;
  v_total bigint;
  v_here bigint;
  v_net bigint;
  v_price numeric;
  v_shares numeric;
  v_tx uuid;
begin
  if p_key is not null then
    select id into v_tx from ledger_transactions where idempotency_key = p_key;
    if found then
      return v_tx;
    end if;
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'bad_amount: amount must be a whole number above zero' using errcode = 'check_violation';
  end if;
  if p_investor = p_target then
    raise exception 'self: a team cannot invest in itself' using errcode = 'check_violation';
  end if;
  select room_id into v_room from teams where id = p_investor;
  if v_room is null then
    raise exception 'no_room: team % has no room', p_investor using errcode = 'check_violation';
  end if;
  select state into v_state from room_markets where room_id = v_room for share;
  if v_state is distinct from 'open' then
    raise exception '%: the market is not open', 'market_' || coalesce(v_state::text, 'not_opened') using errcode = 'check_violation';
  end if;
  perform 1 from teams where id in (p_investor, p_target) order by id for update;
  select room_id, stage into v_inv_room, v_inv_stage from teams where id = p_investor;
  select room_id, stage into v_tgt_room, v_tgt_stage from teams where id = p_target;
  if v_inv_stage not in ('paid', 'finalist', 'winner') then
    raise exception 'not_playing: team % cannot invest', p_investor using errcode = 'check_violation';
  end if;
  if v_tgt_stage is null or v_tgt_stage not in ('paid', 'finalist', 'winner') then
    raise exception 'target_not_playing: team % is not in the game', p_target using errcode = 'check_violation';
  end if;
  if v_inv_room is distinct from v_room or v_tgt_room is distinct from v_room then
    raise exception 'wrong_room: both teams must be in the same room' using errcode = 'check_violation';
  end if;
  if exists (select 1 from positions where investor_team_id = p_target and target_team_id = p_investor and cost_basis > 0) then
    raise exception 'mutual: that team has invested in you' using errcode = 'check_violation';
  end if;
  select * into s from event_settings;
  select coalesce(sum(cost_basis), 0) into v_total from positions where investor_team_id = p_investor;
  select cost_basis into v_here from positions where investor_team_id = p_investor and target_team_id = p_target;
  v_here := coalesce(v_here, 0);
  if v_here + p_amount > s.invest_per_team_max then
    raise exception 'over_team_limit: % already in this team, limit %', v_here, s.invest_per_team_max using errcode = 'check_violation';
  end if;
  if v_total + p_amount > s.invest_budget_max then
    raise exception 'over_total_limit: % already invested, limit %', v_total, s.invest_budget_max using errcode = 'check_violation';
  end if;
  if team_available(p_investor) < p_amount then
    raise exception 'not_enough: not enough available jellos' using errcode = 'check_violation';
  end if;
  select coalesce(sum(cost_basis), 0) into v_net from positions where target_team_id = p_target;
  v_price := share_price(v_net);
  v_shares := trunc(p_amount::numeric / v_price, 6);
  if v_shares <= 0 then
    raise exception 'bad_amount: amount too small to buy a share fraction' using errcode = 'check_violation';
  end if;
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
    values (v_tx, 'invest', p_key, 'trade:' || p_investor || '>' || p_target, p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, p_investor, -p_amount, 'invest', 'available'), (v_tx, p_target, p_amount, 'investment_received', 'locked');
  insert into positions (investor_team_id, target_team_id, room_id, shares, cost_basis)
    values (p_investor, p_target, v_room, v_shares, p_amount)
    on conflict (investor_team_id, target_team_id) do update
      set shares = positions.shares + excluded.shares, cost_basis = positions.cost_basis + excluded.cost_basis, updated_at = now();
  insert into trades (transaction_id, room_id, investor_team_id, target_team_id, side, amount, shares, price_before, price_after)
    values (v_tx, v_room, p_investor, p_target, 'invest', p_amount, v_shares, v_price, share_price(v_net + p_amount));
  return v_tx;
end
$$;

-- Pull p_amount jellos (at cost) out of a holding while the market is open. Shares removed are proportional.
create function exchange_pull_out(p_investor uuid, p_target uuid, p_amount bigint, p_actor uuid, p_key text) returns uuid language plpgsql as $$
declare
  v_room uuid;
  v_state market_state;
  v_shares numeric;
  v_basis bigint;
  v_remove numeric;
  v_net bigint;
  v_price numeric;
  v_tx uuid;
begin
  if p_key is not null then
    select id into v_tx from ledger_transactions where idempotency_key = p_key;
    if found then
      return v_tx;
    end if;
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'bad_amount: amount must be a whole number above zero' using errcode = 'check_violation';
  end if;
  select room_id into v_room from positions where investor_team_id = p_investor and target_team_id = p_target;
  if v_room is null then
    raise exception 'no_position: you have not invested in that team' using errcode = 'check_violation';
  end if;
  select state into v_state from room_markets where room_id = v_room for share;
  if v_state is distinct from 'open' then
    raise exception '%: the market is not open', 'market_' || coalesce(v_state::text, 'not_opened') using errcode = 'check_violation';
  end if;
  perform 1 from teams where id in (p_investor, p_target) order by id for update;
  select shares, cost_basis into v_shares, v_basis from positions where investor_team_id = p_investor and target_team_id = p_target;
  if v_basis is null or v_basis = 0 then
    raise exception 'no_position: you have not invested in that team' using errcode = 'check_violation';
  end if;
  if p_amount > v_basis then
    raise exception 'over_position: you have % in this team', v_basis using errcode = 'check_violation';
  end if;
  if p_amount = v_basis then
    v_remove := v_shares;
  else
    v_remove := trunc(v_shares * p_amount / v_basis, 6);
  end if;
  select coalesce(sum(cost_basis), 0) into v_net from positions where target_team_id = p_target;
  v_price := share_price(v_net);
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
    values (v_tx, 'pull_out', p_key, 'trade:' || p_investor || '>' || p_target, p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, p_target, -p_amount, 'investment_withdrawn', 'locked'), (v_tx, p_investor, p_amount, 'pull_out', 'available');
  update positions set shares = shares - v_remove, cost_basis = cost_basis - p_amount, updated_at = now()
    where investor_team_id = p_investor and target_team_id = p_target;
  insert into trades (transaction_id, room_id, investor_team_id, target_team_id, side, amount, shares, price_before, price_after)
    values (v_tx, v_room, p_investor, p_target, 'pull_out', p_amount, v_remove, v_price, share_price(v_net - p_amount));
  return v_tx;
end
$$;

-- Close & settle a room's market, once: burn each playing team's shortfall below the minimum (never below zero),
-- then unlock every team's received investments. Waits for in-flight trades (they hold the market row FOR SHARE).
create function settle_market(p_room uuid, p_actor uuid) returns jsonb language plpgsql as $$
declare
  v_state market_state;
  s event_settings%rowtype;
  t record;
  v_total bigint;
  v_short bigint;
  v_burn bigint;
  v_burned bigint := 0;
  v_unlocked bigint := 0;
  v_tx uuid;
  v_summary jsonb;
begin
  select state into v_state from room_markets where room_id = p_room for update;
  if not found then
    raise exception 'no_room: room % does not exist', p_room using errcode = 'check_violation';
  end if;
  if v_state = 'settled' then
    return jsonb_build_object('status', 'already_settled');
  end if;
  select * into s from event_settings;
  for t in select id from teams where room_id = p_room and stage in ('paid', 'finalist', 'winner') order by id for update loop
    select coalesce(sum(cost_basis), 0) into v_total from positions where investor_team_id = t.id;
    v_short := s.invest_budget_min - v_total;
    if v_short > 0 then
      v_burn := least(v_short, team_available(t.id));
      if v_burn > 0 then
        v_tx := uuidv7();
        insert into ledger_transactions (id, kind, idempotency_key, ref, memo, created_by)
          values (v_tx, 'shortfall_burn', 'burn:' || p_room || ':' || t.id, 'room:' || p_room,
            format('Invested %s of the %s minimum', v_total, s.invest_budget_min), p_actor);
        insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
          values (v_tx, t.id, -v_burn, 'shortfall_burn', 'available'), (v_tx, null, v_burn, 'shortfall_burn', 'available');
        v_burned := v_burned + v_burn;
      end if;
    end if;
  end loop;
  for t in
    select p.team_id, sum(p.amount)::bigint as locked from ledger_postings p
    where p.bucket = 'locked' and p.team_id in (select target_team_id from positions where room_id = p_room union select id from teams where room_id = p_room)
    group by p.team_id having sum(p.amount) > 0 order by p.team_id
  loop
    v_tx := uuidv7();
    insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
      values (v_tx, 'unlock', 'unlock:' || p_room || ':' || t.team_id, 'room:' || p_room, p_actor);
    insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
      values (v_tx, t.team_id, -t.locked, 'unlock', 'locked'), (v_tx, t.team_id, t.locked, 'unlock', 'available');
    v_unlocked := v_unlocked + t.locked;
  end loop;
  v_summary := jsonb_build_object('status', 'settled', 'burned', v_burned, 'unlocked', v_unlocked);
  update room_markets set state = 'settled', settled_at = now(), settled_by = p_actor, settle_summary = v_summary, updated_at = now()
    where room_id = p_room;
  return v_summary;
end
$$;

-- Open / pause / resume a market (not settle: that's settle_market). Refused once settled.
create function set_market_state(p_room uuid, p_state market_state) returns market_state language plpgsql as $$
declare
  v_state market_state;
begin
  if p_state not in ('open', 'paused') then
    raise exception 'bad_state: use settle_market to close a market' using errcode = 'check_violation';
  end if;
  select state into v_state from room_markets where room_id = p_room for update;
  if not found then
    raise exception 'no_room: room % does not exist', p_room using errcode = 'check_violation';
  end if;
  if v_state = 'settled' then
    raise exception 'market_settled: this market has already been settled' using errcode = 'check_violation';
  end if;
  update room_markets set state = p_state, opened_at = coalesce(opened_at, case when p_state = 'open' then now() end), updated_at = now()
    where room_id = p_room;
  return p_state;
end
$$;

-- ---------- Day 2 scores and payout ----------
-- Professors' score out of 10, typed in by organisers. Absent teams have no score (they count as absent_score).
create table team_scores (
  team_id uuid primary key references teams (id),
  score numeric(4, 2) check (score between 0 and 10),
  absent boolean not null default false,
  updated_by uuid references users (id),
  updated_at timestamptz not null default now(),
  check (absent = (score is null))
);

-- The per-share payout for one room, frozen when the payout runs.
create table payout_teams (
  room_id uuid not null references rooms (id),
  team_id uuid not null references teams (id),
  score numeric(4, 2),
  absent boolean not null,
  effective_score numeric(4, 2) not null,
  payout_per_share numeric(14, 6) not null,
  primary key (room_id, team_id)
);

create index payout_teams_team_idx on payout_teams (team_id);

-- What each holding paid. amount 0 → no ledger transaction.
create table payouts (
  id uuid primary key default uuidv7(),
  room_id uuid not null references rooms (id),
  investor_team_id uuid not null references teams (id),
  target_team_id uuid not null references teams (id),
  shares numeric(20, 6) not null,
  cost_basis bigint not null,
  payout_per_share numeric(14, 6) not null,
  amount bigint not null check (amount >= 0),
  transaction_id uuid unique references ledger_transactions (id),
  created_at timestamptz not null default now(),
  unique (investor_team_id, target_team_id)
);

create index payouts_room_idx on payouts (room_id);

create function team_scores_frozen() returns trigger language plpgsql as $$
begin
  if exists (select 1 from payout_teams where team_id = coalesce(new.team_id, old.team_id)) then
    raise exception 'paid_out: scores can''t change after the payout' using errcode = 'check_violation';
  end if;
  return coalesce(new, old);
end
$$;

create trigger team_scores_frozen before insert or update or delete on team_scores for each row execute function team_scores_frozen();

-- The formula, pure: z = (score − mean) / max(population SD, min_sd); w = e^(k·z); per share = base × w / mean(w).
-- Returns one value per input score, in the same order.
create function payout_per_share(p_scores numeric[], p_base numeric, p_k numeric, p_min_sd numeric) returns numeric[] language sql immutable as $$
  with s as (select x, ord from unnest(p_scores) with ordinality as u(x, ord)),
  st as (select avg(x) as mean, greatest(coalesce(stddev_pop(x), 0), p_min_sd) as sd from s),
  w as (select s.ord, exp(p_k * (s.x - st.mean) / st.sd) as w from s, st),
  aw as (select avg(w) as aw from w)
  select array_agg(round(p_base * w.w / aw.aw, 6) order by w.ord) from w, aw
$$;

-- Teams in a room's payout: its playing teams plus any team that holds investments made in this room.
-- payout_per_share is null for everyone until every team has a score or is marked absent.
create function payout_preview(p_room uuid) returns table (team_id uuid, name text, score numeric, absent boolean, effective_score numeric, payout_per_share numeric, shares_out numeric, payout bigint) language plpgsql stable as $$
#variable_conflict use_column
declare
  s event_settings%rowtype;
  v_ids uuid[];
  v_scores numeric[];
  v_missing int;
  v_pps numeric[];
begin
  select * into s from event_settings;
  select array_agg(x.id order by x.id), array_agg(x.eff order by x.id), count(*) filter (where x.eff is null)
    into v_ids, v_scores, v_missing
    from (
      select t.id, case when sc.absent then s.absent_score else sc.score end as eff
      from teams t left join team_scores sc on sc.team_id = t.id
      where t.id in (select id from teams where room_id = p_room and stage in ('paid', 'finalist', 'winner') union select target_team_id from positions where room_id = p_room)
    ) x;
  if v_ids is not null and v_missing = 0 then
    v_pps := payout_per_share(v_scores, s.payout_base, s.payout_k, s.payout_min_sd);
  end if;
  return query
    select t.id, t.name, sc.score, coalesce(sc.absent, false), u.eff, v_pps[u.ord],
      coalesce((select sum(p.shares) from positions p where p.target_team_id = t.id and p.room_id = p_room), 0),
      coalesce((select sum(floor(p.shares * v_pps[u.ord]))::bigint from positions p where p.target_team_id = t.id and p.room_id = p_room), 0)
    from unnest(v_ids, v_scores) with ordinality as u(id, eff, ord)
    join teams t on t.id = u.id
    left join team_scores sc on sc.team_id = t.id
    order by u.ord;
end
$$;

-- Pay a room's investors, once. Settles the market first if needed. Each holding gets floor(shares × per-share).
create function run_payout(p_room uuid, p_actor uuid) returns jsonb language plpgsql as $$
declare
  m room_markets%rowtype;
  p record;
  v_amt bigint;
  v_total bigint := 0;
  v_tx uuid;
  v_missing int;
begin
  select * into m from room_markets where room_id = p_room for update;
  if not found then
    raise exception 'no_room: room % does not exist', p_room using errcode = 'check_violation';
  end if;
  if m.payout_at is not null then
    return jsonb_build_object('status', 'already_paid', 'total', m.payout_total);
  end if;
  if m.state <> 'settled' then
    perform settle_market(p_room, p_actor);
  end if;
  select count(*) into v_missing from payout_preview(p_room) x where x.payout_per_share is null;
  if v_missing > 0 then
    raise exception 'missing_scores: % teams have no score and are not marked absent', v_missing using errcode = 'check_violation';
  end if;
  insert into payout_teams (room_id, team_id, score, absent, effective_score, payout_per_share)
    select p_room, x.team_id, x.score, x.absent, x.effective_score, x.payout_per_share from payout_preview(p_room) x;
  for p in
    select pos.investor_team_id, pos.target_team_id, pos.shares, pos.cost_basis, pt.payout_per_share
    from positions pos join payout_teams pt on pt.room_id = p_room and pt.team_id = pos.target_team_id
    where pos.room_id = p_room and pos.shares > 0
    order by pos.investor_team_id, pos.target_team_id
  loop
    v_amt := floor(p.shares * p.payout_per_share)::bigint;
    v_tx := null;
    if v_amt > 0 then
      v_tx := uuidv7();
      insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
        values (v_tx, 'payout', 'payout:' || p_room || ':' || p.investor_team_id || ':' || p.target_team_id, 'team:' || p.target_team_id, p_actor);
      insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
        values (v_tx, null, -v_amt, 'payout', 'available'), (v_tx, p.investor_team_id, v_amt, 'payout', 'available');
    end if;
    insert into payouts (room_id, investor_team_id, target_team_id, shares, cost_basis, payout_per_share, amount, transaction_id)
      values (p_room, p.investor_team_id, p.target_team_id, p.shares, p.cost_basis, p.payout_per_share, v_amt, v_tx);
    v_total := v_total + v_amt;
  end loop;
  update room_markets set payout_at = now(), payout_by = p_actor, payout_total = v_total, updated_at = now() where room_id = p_room;
  return jsonb_build_object('status', 'paid', 'total', v_total);
end
$$;

-- ---------- Shop ----------
alter table shop_items
  add column item_kind text not null default 'standard' check (item_kind in ('standard', 'extra_time', 'survey')),
  add column stock_scope text not null default 'total' check (stock_scope in ('total', 'per_room')),
  add column opens_at timestamptz,
  add column closes_at timestamptz,
  add column opens_on_payout boolean not null default false,
  add column manual text not null default 'auto' check (manual in ('auto', 'open', 'closed')),
  add column position smallint not null default 0,
  add column updated_at timestamptz not null default now(),
  add constraint shop_items_window check (closes_at is null or opens_at is null or closes_at > opens_at);

alter table shop_items alter column per_team_limit set default 1;

alter table purchases
  add column room_id uuid references rooms (id),
  add column fulfilled_by uuid references users (id);

create index purchases_item_room_idx on purchases (item_id, room_id);

create index purchases_team_item_idx on purchases (team_id, item_id);

-- True once every room that has playing teams has been paid out (and at least one has).
create function all_payouts_done() returns boolean language sql stable as $$
  select exists (select 1 from room_markets where payout_at is not null)
    and not exists (
      select 1 from room_markets m
      where m.payout_at is null and exists (select 1 from teams t where t.room_id = m.room_id and t.stage in ('paid', 'finalist', 'winner'))
    )
$$;

create function shop_item_open(i shop_items) returns boolean language sql stable as $$
  select i.active and case i.manual
    when 'open' then true
    when 'closed' then false
    else (i.opens_at is null or now() >= i.opens_at) and (i.closes_at is null or now() < i.closes_at) and (not i.opens_on_payout or all_payouts_done())
  end
$$;

-- Quick surveys: the buyer's jellos pay each answering team; the rest is refunded when the survey closes.
create table surveys (
  id uuid primary key default uuidv7(),
  purchase_id uuid not null unique references purchases (id),
  team_id uuid not null references teams (id),
  budget bigint not null check (budget > 0),
  per_answer bigint not null check (per_answer > 0),
  max_answers integer not null check (max_answers > 0),
  closes_at timestamptz,
  closed_at timestamptz,
  refunded bigint,
  created_at timestamptz not null default now(),
  check (per_answer * max_answers <= budget),
  check ((closed_at is null) = (refunded is null))
);

create index surveys_team_idx on surveys (team_id);

create table survey_questions (
  survey_id uuid not null references surveys (id),
  position smallint not null check (position between 1 and 3),
  prompt text not null check (char_length(prompt) between 3 and 200),
  kind text not null check (kind in ('choice', 'text')),
  options text[],
  primary key (survey_id, position),
  check ((kind = 'text' and options is null) or (kind = 'choice' and cardinality(options) between 2 and 6))
);

-- One answer per team per survey (only team leaders have logins).
create table survey_responses (
  id uuid primary key default uuidv7(),
  survey_id uuid not null references surveys (id),
  team_id uuid not null references teams (id),
  answered_by uuid references users (id),
  answers jsonb not null check (jsonb_typeof(answers) = 'object'),
  transaction_id uuid not null unique references ledger_transactions (id),
  created_at timestamptz not null default now(),
  unique (survey_id, team_id)
);

create index survey_responses_team_idx on survey_responses (team_id);

-- Buy one item. Locks the item row (buyers of one item queue up), then the team; checks the window, the
-- per-team limit, stock (total or per room) and the available balance, then charges. A survey item also
-- needs p_survey = [{prompt, kind: 'choice'|'text', options?: [...]}, …] (1 to 3 questions).
create function buy_item(p_team uuid, p_item uuid, p_actor uuid, p_key text, p_survey jsonb) returns uuid language plpgsql as $$
declare
  i shop_items%rowtype;
  s event_settings%rowtype;
  v_stage team_stage;
  v_room uuid;
  v_mine int;
  v_sold int;
  v_tx uuid;
  v_purchase uuid;
  v_survey uuid;
  q jsonb;
  v_pos int := 0;
begin
  if p_key is not null then
    select id into v_tx from ledger_transactions where idempotency_key = p_key;
    if found then
      return v_tx;
    end if;
  end if;
  select stage, room_id into v_stage, v_room from teams where id = p_team;
  if not found or v_stage not in ('paid', 'finalist', 'winner') then
    raise exception 'not_playing: team % cannot buy', p_team using errcode = 'check_violation';
  end if;
  select * into i from shop_items where id = p_item for update;
  if not found then
    raise exception 'no_item: that item does not exist' using errcode = 'check_violation';
  end if;
  if not shop_item_open(i) then
    raise exception 'item_closed: % is not on sale now', i.name using errcode = 'check_violation';
  end if;
  if i.stock_scope = 'per_room' and v_room is null then
    raise exception 'no_room: you need a room to buy this' using errcode = 'check_violation';
  end if;
  perform 1 from teams where id = p_team for update;
  select count(*) into v_mine from purchases where team_id = p_team and item_id = p_item and status <> 'cancelled';
  if i.per_team_limit is not null and v_mine >= i.per_team_limit then
    raise exception 'limit: you already bought %', i.name using errcode = 'check_violation';
  end if;
  if i.stock is not null then
    select count(*) into v_sold from purchases
      where item_id = p_item and status <> 'cancelled' and (i.stock_scope = 'total' or room_id = v_room);
    if v_sold >= i.stock then
      raise exception 'sold_out: % is sold out', i.name using errcode = 'check_violation';
    end if;
  end if;
  if team_available(p_team) < i.price then
    raise exception 'not_enough: not enough available jellos' using errcode = 'check_violation';
  end if;
  if i.item_kind = 'survey' and (jsonb_typeof(p_survey) is distinct from 'array' or jsonb_array_length(p_survey) not between 1 and 3) then
    raise exception 'bad_survey: write 1 to 3 questions' using errcode = 'check_violation';
  end if;
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
    values (v_tx, 'shop_purchase', p_key, 'item:' || i.slug, p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, p_team, -i.price, 'shop_purchase', 'available'), (v_tx, null, i.price, 'shop_purchase', 'available');
  v_purchase := uuidv7();
  insert into purchases (id, transaction_id, team_id, item_id, quantity, unit_price, room_id)
    values (v_purchase, v_tx, p_team, p_item, 1, i.price, v_room);
  if i.item_kind = 'survey' then
    select * into s from event_settings;
    v_survey := uuidv7();
    insert into surveys (id, purchase_id, team_id, budget, per_answer, max_answers, closes_at)
      values (v_survey, v_purchase, p_team, i.price, floor(i.price::numeric / s.survey_answers)::bigint, s.survey_answers, i.closes_at);
    for q in select value from jsonb_array_elements(p_survey) loop
      v_pos := v_pos + 1;
      insert into survey_questions (survey_id, position, prompt, kind, options)
        values (v_survey, v_pos, btrim(q ->> 'prompt'), q ->> 'kind',
          case when q ->> 'kind' = 'choice' then array(select btrim(o) from jsonb_array_elements_text(q -> 'options') o where btrim(o) <> '') end);
    end loop;
  end if;
  return v_tx;
end
$$;

-- Close a survey (at 30 answers, at its deadline, or by an organiser) and refund what wasn't paid out. Idempotent.
create function settle_survey(p_survey uuid, p_actor uuid) returns bigint language plpgsql as $$
declare
  v surveys%rowtype;
  n int;
  v_refund bigint;
  v_tx uuid;
begin
  select * into v from surveys where id = p_survey for update;
  if not found then
    raise exception 'no_survey: that survey does not exist' using errcode = 'check_violation';
  end if;
  if v.closed_at is not null then
    return v.refunded;
  end if;
  select count(*) into n from survey_responses where survey_id = p_survey;
  v_refund := v.budget - n * v.per_answer;
  if v_refund > 0 then
    v_tx := uuidv7();
    insert into ledger_transactions (id, kind, idempotency_key, ref, memo, created_by)
      values (v_tx, 'survey_refund', 'survey-refund:' || p_survey, 'survey:' || p_survey, format('%s of %s answers', n, v.max_answers), p_actor);
    insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
      values (v_tx, null, -v_refund, 'survey_refund', 'available'), (v_tx, v.team_id, v_refund, 'survey_refund', 'available');
  end if;
  update surveys set closed_at = now(), refunded = v_refund where id = p_survey;
  return v_refund;
end
$$;

-- Settle every survey whose deadline has passed. Pages call this before showing surveys (there is no cron).
create function settle_due_surveys() returns int language plpgsql as $$
declare
  r record;
  n int := 0;
begin
  for r in select id from surveys where closed_at is null and closes_at is not null and closes_at <= now() order by id loop
    perform settle_survey(r.id, null);
    n := n + 1;
  end loop;
  return n;
end
$$;

-- One team answers a survey and is paid per_answer jellos. Returns 'answered', or 'closed' if the survey had just
-- expired or filled up (it is settled, and that settlement is kept).
create function answer_survey(p_survey uuid, p_team uuid, p_actor uuid, p_answers jsonb) returns text language plpgsql as $$
declare
  v surveys%rowtype;
  v_stage team_stage;
  n int;
  q record;
  a text;
  v_clean jsonb := '{}';
  v_tx uuid;
begin
  select * into v from surveys where id = p_survey for update;
  if not found then
    raise exception 'no_survey: that survey does not exist' using errcode = 'check_violation';
  end if;
  if v.closed_at is not null then
    raise exception 'survey_closed: this survey has closed' using errcode = 'check_violation';
  end if;
  select count(*) into n from survey_responses where survey_id = p_survey;
  if (v.closes_at is not null and now() >= v.closes_at) or n >= v.max_answers then
    perform settle_survey(p_survey, null);
    return 'closed';
  end if;
  if v.team_id = p_team then
    raise exception 'own_survey: you can''t answer your own survey' using errcode = 'check_violation';
  end if;
  select stage into v_stage from teams where id = p_team;
  if v_stage is null or v_stage not in ('paid', 'finalist', 'winner') then
    raise exception 'not_playing: team % cannot answer', p_team using errcode = 'check_violation';
  end if;
  if exists (select 1 from survey_responses where survey_id = p_survey and team_id = p_team) then
    raise exception 'already_answered: your team already answered this survey' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'bad_answer: answers must be an object' using errcode = 'check_violation';
  end if;
  for q in select position, kind, options from survey_questions where survey_id = p_survey order by position loop
    a := btrim(p_answers ->> q.position::text);
    if a is null or a = '' then
      raise exception 'missing_answer: answer question %', q.position using errcode = 'check_violation';
    end if;
    if q.kind = 'choice' and not (a = any (q.options)) then
      raise exception 'bad_answer: pick one of the options for question %', q.position using errcode = 'check_violation';
    end if;
    if char_length(a) > 300 then
      raise exception 'bad_answer: keep answers under 300 characters' using errcode = 'check_violation';
    end if;
    v_clean := v_clean || jsonb_build_object(q.position::text, a);
  end loop;
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, ref, created_by)
    values (v_tx, 'survey_payment', 'survey-answer:' || p_survey || ':' || p_team, 'survey:' || p_survey, p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, null, -v.per_answer, 'survey_payment', 'available'), (v_tx, p_team, v.per_answer, 'survey_payment', 'available');
  insert into survey_responses (survey_id, team_id, answered_by, answers, transaction_id) values (p_survey, p_team, p_actor, v_clean, v_tx);
  if n + 1 >= v.max_answers then
    perform settle_survey(p_survey, p_actor);
  end if;
  return 'answered';
end
$$;

-- An organiser's manual change to a team's available jellos, with a reason. Can't take a team below zero.
create function admin_adjust(p_team uuid, p_amount bigint, p_reason text, p_actor uuid, p_key text) returns uuid language plpgsql as $$
declare
  v_role user_role;
  v_tx uuid;
begin
  if p_key is not null then
    select id into v_tx from ledger_transactions where idempotency_key = p_key;
    if found then
      return v_tx;
    end if;
  end if;
  select role into v_role from users where id = p_actor;
  if v_role is null or v_role not in ('organiser', 'admin') then
    raise exception 'not_organiser: only organisers can adjust wallets' using errcode = 'check_violation';
  end if;
  if p_amount is null or p_amount = 0 then
    raise exception 'bad_amount: enter a non-zero whole number' using errcode = 'check_violation';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'no_reason: a reason is required' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from teams where id = p_team) then
    raise exception 'no_team: team % does not exist', p_team using errcode = 'check_violation';
  end if;
  v_tx := uuidv7();
  insert into ledger_transactions (id, kind, idempotency_key, ref, memo, created_by)
    values (v_tx, 'admin_adjustment', p_key, 'team:' || p_team, btrim(p_reason), p_actor);
  insert into ledger_postings (transaction_id, team_id, amount, entry_type, bucket)
    values (v_tx, p_team, p_amount, 'admin_adjustment', 'available'), (v_tx, null, -p_amount, 'admin_adjustment', 'available');
  return v_tx;
end
$$;

-- The PBJ item list (prices in jellos; Day 1 = 15 Feb 2027, IST). Everything is editable in /admin/shop.
insert into shop_items (slug, name, description, category, price, stock, stock_scope, per_team_limit, item_kind, opens_at, closes_at, opens_on_payout, position) values
  ('mock-pitch', 'Mock pitch', 'A 2-minute run-through of your pitch, then 3 minutes of mentor feedback.', 'mentor', 10000, 20, 'per_room', 1, 'standard', '2027-02-15 08:00+05:30', '2027-02-15 09:45+05:30', false, 1),
  ('extra-pitch-time', 'Extra pitch time', 'One more minute on your elevator pitch: 3 minutes instead of 2.', 'other', 25000, 5, 'per_room', 1, 'extra_time', '2027-02-15 08:00+05:30', '2027-02-15 09:30+05:30', false, 2),
  ('mentor-slot', 'Mentor slot', '5 minutes with a mentor.', 'mentor', 15000, 30, 'per_room', 1, 'standard', '2027-02-15 14:00+05:30', '2027-02-15 16:30+05:30', false, 3),
  ('quick-survey', 'Quick survey', 'Ask up to 3 questions and get 30 answers from other teams.', 'testing', 20000, 15, 'total', 1, 'survey', '2027-02-15 14:00+05:30', '2027-02-15 16:30+05:30', false, 4),
  ('fc-instagram-story', 'FC Instagram story', 'Founders Club posts your product on its Instagram story.', 'promotion', 80000, 6, 'total', 1, 'standard', null, null, true, 5),
  ('fc-whatsapp-broadcast', 'FC WhatsApp broadcast', 'Founders Club sends your product to its WhatsApp broadcast list.', 'promotion', 40000, 5, 'total', 1, 'standard', null, null, true, 6),
  ('reel-help', 'Reel help', 'Two volunteers film and edit a reel with your team for 1 hour. It''s posted on Instagram.', 'design', 50000, 5, 'total', 1, 'standard', '2027-02-16 10:00+05:30', '2027-02-16 16:00+05:30', false, 7),
  ('featured-spot', 'Featured spot', 'Your team is featured for the whole of Day 2.', 'promotion', 25000, 3, 'total', 1, 'standard', null, null, true, 8)
on conflict (slug) do nothing;

-- ---------- Leaderboard ----------
create view leaderboard as
with latest_judging as (
  select distinct on (tj.team_id) tj.team_id, tj.avg_score, tj.judges
  from team_judging tj
  join judging_rounds jr on jr.id = tj.round_id
  order by tj.team_id, jr.starts_at desc, jr.position desc
),
verified as (
  select team_id, count(*) as verified_users from verified_users group by team_id
),
returning_users as (
  select v.team_id, count(*) as returning_users
  from (
    select pv.team_id, pv.user_id
    from product_visits pv
    join verified_users vu on vu.team_id = pv.team_id and vu.user_id = pv.user_id
    group by pv.team_id, pv.user_id
    having count(*) > 1
  ) v
  group by v.team_id
)
select
  t.id as team_id,
  t.name,
  t.slug,
  t.stage,
  t.room_id,
  b.balance,
  tp.net_raised as raised,
  tp.investors,
  tp.price as share_price,
  j.avg_score,
  coalesce(j.judges, 0) as judges,
  coalesce(v.verified_users, 0) as verified_users,
  coalesce(ru.returning_users, 0) as returning_users
from teams t
join team_balances b on b.team_id = t.id
join team_prices tp on tp.team_id = t.id
left join latest_judging j on j.team_id = t.id
left join verified v on v.team_id = t.id
left join returning_users ru on ru.team_id = t.id
where t.stage in ('paid', 'finalist', 'winner');
