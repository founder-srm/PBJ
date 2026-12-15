# The PBJ Exchange, shop, surveys and Day 2 payout

Owner area: **Dashboard & platform** (pages) + **Database** (`db/migrations/0006_exchange.sql`). Currency: **jellos**, shown with the `JelloAmount` component.

Participants never see a formula. They see balances, prices, buttons and plain error messages. **Every rule is enforced by a database function**; the app only maps error codes to messages (`friendlyError()` in `src/lib/exchange.js`).

## The rules, and where each one lives

| Rule | Enforced by | Config (`event_settings`, edited in `/admin/schedule`) |
| --- | --- | --- |
| Every team starts with 100,000 jellos (the ₹200 fee comes back) | `confirm_team_payment()` → `initial_grant` | `fee_grant` |
| Each room is its own market; only invest in teams in your room | `exchange_invest()` (`wrong_room`) | |
| Trade only while the room's market is **open** | `exchange_invest/pull_out()` lock `room_markets` FOR SHARE | |
| At most 40,000 invested in total, 15,000 in one team (net of pull-outs) | `exchange_invest()` (`over_total_limit`, `over_team_limit`) | `invest_budget_max`, `invest_per_team_max` |
| No self-investment; no mutual investment | `exchange_invest()` (`self`, `mutual`) | |
| Pull out at cost, never at current value | `exchange_pull_out()`: refund X, shares × X / cost removed | |
| Invested jellos are **locked** in the target until its room settles | postings to bucket `locked`; per-bucket non-negative trigger | |
| Minimum 20,000 invested, checked at close; shortfall burned (never below 0) | `settle_market()` → `shortfall_burn` | `invest_budget_min` |
| price = 100 × (1 + net raised / 100,000); buy at the price before the trade; shares to 6 dp | `share_price()`, `exchange_invest()` | `start_price`, `price_scale` |
| Shop: fixed price, limited stock (total or per room), one per team, sale window, manual open/close | `buy_item()` locks the item row | per item in `/admin/shop` |
| Survey: ≤ 3 questions, one answer per team, pays floor(20,000 / 30) = 666 per answer, closes at 30 or its deadline, rest refunded | `buy_item()`, `answer_survey()`, `settle_survey()` | `survey_answers` |
| Day 2 payout: z-scores within the room, w = e^(0.6z), per share = 180 × w / mean(w), floor(shares × per share), once per room | `payout_per_share()`, `payout_preview()`, `run_payout()` | `payout_base`, `payout_k`, `payout_min_sd`, `absent_score` |
| "From payout" shop items open only after **every** room has been paid out | `all_payouts_done()` in `shop_item_open()` | `opens_on_payout` per item |
| Teams can't change room once they hold or received an investment | trigger `teams_room_locked` | |

## Money flow (all in the double-entry ledger; see `docs/database.md`)

| Event | Postings |
| --- | --- |
| Invest X in B | A `available −X` (`invest`), B `locked +X` (`investment_received`) |
| Pull out X | B `locked −X` (`investment_withdrawn`), A `available +X` (`pull_out`) |
| Close & settle | per playing team: `available −burn`, house `+burn` (`shortfall_burn`); per team with locked jellos: `locked −L`, `available +L` (`unlock`) |
| Shop purchase | team `available −price`, house `+price` (`shop_purchase`): spent jellos leave the economy |
| Survey answer / refund | house `−666`, answering team `+666` (`survey_payment`); house `−rest`, buyer `+rest` (`survey_refund`). Paid out of the buyer's 20,000, so no jellos are created |
| Payout | house `−x`, investor `+x` (`payout`) per holding |
| Manual adjustment | team `±x`, house `∓x` (`admin_adjustment`, reason required) |

## Race conditions

- **Trades vs closing.** A trade takes the room's `room_markets` row `FOR SHARE`; `settle_market()` and `set_market_state()` take it `FOR UPDATE`. So a close waits for in-flight trades, and no trade can start once the room is paused or settled.
- **Limits.** Both teams' rows are locked (`FOR UPDATE`, in id order so A→B and B→A can't deadlock) before any limit is checked. Two quick clicks on one team queue up; the target's price is computed under its lock.
- **Shop.** `buy_item()` locks the item row, then the team, then counts stock and the team's purchases. Buyers of one item queue; overselling is impossible (`scripts/test-shop-concurrency.mjs`: 100 teams × 2 simultaneous requests → exactly the stock sold, no team twice).
- **Surveys.** `answer_survey()` locks the survey row; unique (survey, team) stops double answers.
- **Payout.** `run_payout()` locks the room row and refuses a second run; every payout posting also has an idempotency key `payout:<room>:<investor>:<target>`.
- **Retries.** Every money action from the app carries a per-click UUID as its idempotency key.

## Pages

| URL | Who | What |
| --- | --- | --- |
| `/dashboard?view=invest` | team leaders | `ExchangePanel` (client), laid out like a trading app: wallet; **Market** list (sort: most backed / A–Z / yours) with a sparkline, price and 10-minute change per team; the selected team's step-line price chart (drag to read any moment), key numbers and an Invest / Pull out ticket with quick amounts, beside the list when the panel is ≥ 960px wide or under the tapped row on phones; your investments as an allocation bar; your own price chart. Polls `GET /api/exchange` every 3 s, `?history=1` (sparklines, bucketed in SQL) every 15 s, `GET /api/exchange/chart?team=` (one team, viewer's room only) every 10 s and your own chart every 30 s; all polling pauses while the tab is hidden. Charts are plain SVG in `charts.jsx`; price rises use the `rise` token (green), falls use `jelly` |
| `/dashboard?view=shop` | team leaders | `ShopView` (refreshes every 5 s): price, stock left, status, sale times; `ShopBuy` (two-tap confirm; survey question builder) |
| `/dashboard?view=surveys` | team leaders | answer other teams' surveys (`SurveyAnswer`); own surveys with an answers table |
| `/board/<token>` | anyone with the link (projector) | `Board` (client, polls `GET /api/board/<token>` every 2.5 s): ranked price bars; 30-second candles for the team pitching now (or last). Token = `room_markets.board_token`, shown in `/admin/exchange` |
| `/admin/exchange` | organisers | open / pause / resume / **Close & settle** per room (checkbox confirm), board links, every team's wallet and progress |
| `/admin/scores` | organisers | scores /10 or absent per room, import from a judging round (avg ÷ 10), live payout preview, **Run payout** (checkbox confirm) |
| `/admin/shop` | organisers | edit items, open/close by hand, purchases with Mark delivered, surveys with Close now |
| `/admin/teams/<id>` | organisers | full ledger for the team + Adjust wallet (reason required) |
| `/admin/venues` | organisers | "3 min" badge on teams that bought extra pitch time; "now pitching" drives the board |

Only team leaders log in, so surveys take **one answer per team** (any team in either room except the buyer).

## Day-of checklist

1. Rooms TP2 711 and TP2 712 exist (added by the migration); assign teams in `/admin/venues`.
2. Check item times in `/admin/shop` (seeded for 15–16 Feb 2027, IST) and the numbers in `/admin/schedule`.
3. Open each room's market in `/admin/exchange`; put each room's board link on its projector.
4. Use Start / Next pitch in `/admin/venues` as teams pitch.
5. End of Day 1 pitching: **Close & settle** each room.
6. Day 2: enter scores in `/admin/scores` (or import), check the preview, **Run payout** per room. "From payout" items open after both rooms are paid.

## Dry run (Neon branch `dry-run`, never main)

`.env.dryrun` (gitignored) holds the branch's `DATABASE_URL` and `NEON_AUTH_BASE_URL`. The scripts refuse to run if it points at the same endpoint as `.env.local`.

```bash
npm run dry-run:seed                      # TP2 711 + TP2 712, 50 paid fake teams each
npm run dry-run:simulate -- --room "TP2 711" --trades 500 --pace 3000   # random trades, slow enough to watch the board
npm run dry-run:simulate -- --settle --payout                            # then close, random scores, payout
npm run test:exchange && npm run test:shop && npm run test:payout       # rule, concurrency and formula tests
# Run the site against the branch (its own Neon Auth; sign in once, then link yourself to a fake team):
set -a; source .env.dryrun; set +a; npx next dev -p 4800
npm run dry-run:link-leader -- you@gmail.com --any 711
```

Ledger rows can't be deleted, so to start a dry run over, reset the branch from main in Neon (`reset_from_parent`) and seed again (apply `0006` first if main doesn't have it yet: `npm run dry-run:migrate -- db/migrations/0006_exchange.sql`).

## Speed

Every read in `src/lib/exchange.js` is **one round trip**: its queries go to Neon as one read-only batch (`sql.transaction(…, { readOnly: true })`), and anything that depends on the team's room uses a subselect instead of a second trip. `getViewer()` is one round trip too and only rewrites the `users` row when the profile changed or `last_seen_at` is over 5 minutes old. Money moves are one database function call each. Trades don't re-render the dashboard; the Invest panel refreshes itself from `/api/exchange`.

Measure on the dry-run branch with `npm run bench -- --teams 100 --seconds 20` (round trip, each page's data, then N teams polling and trading at once). From a laptop most of the time is the network distance to Neon (ap-southeast-1, ~170 ms from India); in production:

- **Host the app in the same region as the database** (e.g. Vercel region `sin1`, Singapore). That turns each ~170 ms round trip into ~2 ms.
- **Size the Neon compute for the event days**: the branches run at 0.25 CU. Raise the main branch's autoscaling (e.g. min 1, max 4 CU) and turn off scale-to-zero for the event, then set it back.
