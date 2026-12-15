import { getBoard } from '../../../../lib/exchange.js';

export const dynamic = 'force-dynamic';

// Public, read-only projector data for one room. The token in the URL is the only key (room_markets.board_token).
export async function GET(_req, { params }) {
  const { token } = await params;
  const board = await getBoard(token);
  if (!board) return Response.json({ error: 'Unknown board.' }, { status: 404 });
  return Response.json(board, { headers: { 'cache-control': 'no-store' } });
}
