import { getExchange } from '../../../lib/exchange.js';
import { getViewer } from '../../../lib/viewer.js';

export const dynamic = 'force-dynamic';

// The signed-in team's live Exchange state (polled by the dashboard's Invest view every few seconds).
export async function GET() {
  const viewer = await getViewer();
  if (!viewer?.teamId) return Response.json({ error: 'Not signed in to a team.' }, { status: 401 });
  const state = await getExchange(viewer.teamId);
  return Response.json(state, { headers: { 'cache-control': 'no-store' } });
}
