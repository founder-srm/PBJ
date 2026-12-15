import { notFound } from 'next/navigation';
import { getBoard } from '../../../lib/exchange.js';
import Board from './Board.jsx';
import './board.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Exchange board · PBJ', robots: { index: false, follow: false } };

// The projector page for one room: public and read-only. The secret token in the URL (room_markets.board_token,
// shown in /admin/exchange) is the only key. The client polls /api/board/<token> every 2.5 s.
export default async function BoardPage({ params }) {
  const { token } = await params;
  const board = await getBoard(token);
  if (!board) notFound();
  return <Board token={token} initial={board} />;
}
