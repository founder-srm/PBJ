import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Badge, JellyDrip, JelloAmount } from '../../design-system/components.jsx';
import SignOutButton from '../../components/SignOutButton.jsx';
import { SiteFooter, SiteHeader } from '../../site.jsx';
import { sql } from '../../lib/db.js';
import { getSchedule, getSettings, formatDate } from '../../lib/event.js';
import { checkDriveLink } from '../../lib/drive.js';
import { getExchange, getShop, getSurveys } from '../../lib/exchange.js';
import { effectiveStage } from '../../lib/stage.js';
import { getViewer } from '../../lib/viewer.js';
import HomeStage, { STAGE_BADGE, formatEventDates } from './HomeStage.jsx';
import ExchangePanel from './ExchangePanel.jsx';
import ShopView from './ShopView.jsx';
import SurveysView from './SurveysView.jsx';
import './dashboard.css';

export const metadata = { title: 'Dashboard · PBJ' };
export const dynamic = 'force-dynamic';

// Sidebar items. The selected one comes from ?view=; the first (home) is the default.
// `short` is the label in the phone tab bar.
const VIEWS = [
  { id: 'home', label: 'Home' },
  { id: 'invest', label: 'Invest' },
  { id: 'shop', label: 'Shop' },
  { id: 'surveys', label: 'Surveys' },
  { id: 'leaderboard', label: 'Leaderboard', short: 'Ranks' },
  { id: 'team', label: 'Team Details', short: 'Team' },
];
const PLAYING = ['paid', 'finalist', 'winner'];

export default async function DashboardPage({ searchParams }) {
  const viewer = await getViewer();
  if (!viewer) redirect('/login');
  if (!viewer.teamId) redirect('/register');

  const { view: requested } = await searchParams;
  const view = VIEWS.find((v) => v.id === requested)?.id ?? VIEWS[0].id;

  // Everything this view needs, in parallel (each is one round trip): schedule, settings, the team, and the
  // view's own data. Only the home view's live Exchange card depends on the team's stage, so it waits.
  const [schedule, settings, [team], members, viewData] = await Promise.all([
    getSchedule(),
    getSettings(),
    sql`
      select t.name, t.slug, t.stage, t.size, t.team_code, t.pitch_video_url, t.created_at, r.name as room, w.available, w.locked
      from teams t
      left join rooms r on r.id = t.room_id
      join team_wallets w on w.team_id = t.id
      where t.id = ${viewer.teamId}`,
    view === 'team'
      ? sql`select position, name, ra_number, college_email from team_members where team_id = ${viewer.teamId} order by position`
      : [],
    view === 'invest' ? getExchange(viewer.teamId, { history: true })
      : view === 'shop' ? getShop(viewer.teamId)
      : view === 'surveys' ? getSurveys(viewer.teamId)
      : null,
  ]);
  const stage = effectiveStage(team.stage, schedule);
  const badge = STAGE_BADGE[stage];
  const playing = PLAYING.includes(team.stage);
  const available = Number(team.available), locked = Number(team.locked);
  const exchange = view === 'invest' ? viewData : view === 'home' && stage === 'live' ? await getExchange(viewer.teamId) : null;
  const shop = view === 'shop' ? viewData : null;
  const surveys = view === 'surveys' ? viewData : null;
  // Re-check the video's sharing while it's under review, in case the team made it private after submitting.
  const videoAccess = view === 'home' && stage === 'in_review' && team.pitch_video_url ? await checkDriveLink(team.pitch_video_url) : null;
  const opensOn = `Opens ${formatDate(schedule.event.startsAt).replace(/ \d{4}$/, '')}`;
  const firstName = viewer.name.split(' ')[0] || 'there';

  return (
    <div className="dash-shell">
      <aside className="dash-side">
        <p className="dash-side-title">Dashboard</p>
        <nav className="dash-side-nav" aria-label="Dashboard sections">
          {VIEWS.map((v) => (
            <Link
              key={v.id}
              href={v.id === VIEWS[0].id ? '/dashboard' : `/dashboard?view=${v.id}`}
              scroll={false}
              className="dash-side-link"
              aria-label={v.short ? v.label : undefined}
              aria-current={v.id === view ? 'page' : undefined}
            >
              <span className={v.short ? "dash-side-long has-short" : "dash-side-long"}>{v.label}</span>
              {v.short ? <span className="dash-side-short">{v.short}</span> : null}
            </Link>
          ))}
        </nav>
        <div className="dash-side-foot">
          <p className="note">Signed in as {viewer.email}</p>
          <SignOutButton />
        </div>
      </aside>

      <div className="page page-plain">
        <JellyDrip className="page-drip" />
        <SiteHeader />
        <main className="plain-main">
          <div className={view === 'invest' ? 'plain-inner dash dash-wide' : 'plain-inner dash'}>
            {view === 'home' ? (
              <>
                <div className="band-head">
                  <p className="eyebrow">Dashboard</p>
                  <h1 className="display-l">{team.name}</h1>
                  <div className="dash-wallet-line">
                    <JelloAmount value={available} size="md" unit />
                    {locked > 0 ? <span className="dash-locked">+ <JelloAmount value={locked} size="sm" /> locked until investing closes</span> : null}
                  </div>
                  <p className="plain-lead">Welcome, {firstName}. This is your team’s home for PBJ.</p>
                  <div className="meta">
                    {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
                    {team.room ? <Badge tone="cloud">Venue: {team.room}</Badge> : null}
                  </div>
                </div>

                <HomeStage stage={stage} team={team} schedule={schedule} settings={settings} exchange={exchange} videoAccess={videoAccess} />
              </>
            ) : null}

            {view === 'team' ? (
              <section className="dash-view" aria-labelledby="dash-view-title">
                <div className="band-head">
                  <h1 id="dash-view-title" className="dash-view-title">Team Details</h1>
                  <p className="plain-lead">{team.size} members. The leader manages the team from this login.</p>
                </div>
                <ol className="dash-members">
                  {members.map((m) => (
                    <li key={m.position}>
                      <span className="dash-member-name">{m.name}{m.position === 1 ? <Badge tone="jelly">Leader</Badge> : null}</span>
                      <span className="dash-member-meta">{m.ra_number} · {m.college_email}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {view === 'invest' ? (
              <section className="dash-view" aria-labelledby="dash-view-title">
                <div className="band-head">
                  <h1 id="dash-view-title" className="dash-view-title">Invest</h1>
                  <p className="plain-lead">Back the teams in your room. The better they score on Day 2, the more you get back.</p>
                </div>
                {exchange && playing ? <ExchangePanel initial={exchange} /> : <p className="dash-alert">Investing is for teams that have paid the entry fee.</p>}
              </section>
            ) : null}

            {view === 'shop' ? (
              <section className="dash-view" aria-labelledby="dash-view-title">
                <div className="band-head">
                  <h1 id="dash-view-title" className="dash-view-title">Shop</h1>
                  <p className="plain-lead">Spend jellos on mock pitches, mentor time, surveys and Founders Club promotion.</p>
                </div>
                <ShopView items={shop} available={available} playing={playing} />
              </section>
            ) : null}

            {view === 'surveys' ? (
              <section className="dash-view" aria-labelledby="dash-view-title">
                <div className="band-head">
                  <h1 id="dash-view-title" className="dash-view-title">Surveys</h1>
                  <p className="plain-lead">Answer other teams’ quick surveys to earn jellos.</p>
                </div>
                <SurveysView surveys={surveys} playing={playing} />
              </section>
            ) : null}

            {view === 'leaderboard' ? (
              <section className="dash-view" aria-labelledby="dash-view-title">
                <div className="band-head">
                  <h1 id="dash-view-title" className="dash-view-title">Leaderboard <Badge tone="cloud">{opensOn}</Badge></h1>
                  <p className="plain-lead">Live share prices, funding raised and verified users.</p>
                </div>
              </section>
            ) : null}
          </div>
        </main>
        <SiteFooter />
      </div>
    </div>
  );
}
