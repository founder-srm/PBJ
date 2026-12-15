import { getExchange } from '../../../lib/exchange.js';
import { getViewer } from '../../../lib/viewer.js';

export const dynamic = 'force-dynamic';

// The signed-in team's live Exchange state (polled by the dashboard's Invest view every few seconds).
// ?history=1 adds sparkline data for every team in the room (the view asks for it every 15 s).
export async function GET(req) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return Response.json({ error: 'Not signed in to a team.' }, { status: 401 });
  const history = new URL(req.url).searchParams.get('history') === '1';
  const state = await getExchange(viewer.teamId, { history });
  return Response.json(state, { headers: { 'cache-control': 'no-store' } });
}
