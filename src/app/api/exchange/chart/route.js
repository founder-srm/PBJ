import { z } from 'zod';
import { getTeamChart } from '../../../../lib/exchange.js';
import { getViewer } from '../../../../lib/viewer.js';

export const dynamic = 'force-dynamic';

// Full price history of one team in the viewer's room (the Invest view's big chart): ?team=<id>.
export async function GET(req) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return Response.json({ error: 'Not signed in to a team.' }, { status: 401 });
  const team = new URL(req.url).searchParams.get('team');
  if (!z.uuid().safeParse(team).success) return Response.json({ error: 'Unknown team.' }, { status: 400 });
  const chart = await getTeamChart(viewer.teamId, team);
  if (!chart) return Response.json({ error: 'Unknown team.' }, { status: 404 });
  return Response.json(chart, { headers: { 'cache-control': 'no-store' } });
}
