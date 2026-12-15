import 'server-only';
import { redirect } from 'next/navigation';
import { getViewer } from './viewer.js';

const STAFF = ['organiser', 'admin'];

// The signed-in viewer if they're an organiser or admin, else null. Roles live in users.role.
// getViewer() already read users.role from the database in this request, so no second query is needed.
export async function getOrganiser() {
  const viewer = await getViewer();
  return viewer && STAFF.includes(viewer.role) ? viewer : null;
}

// For admin pages: signed out → /login, not staff → /dashboard.
export async function requireOrganiser() {
  const org = await getOrganiser();
  if (!org) redirect((await getViewer()) ? '/dashboard' : '/login');
  return org;
}
