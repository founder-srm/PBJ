'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { sql } from '../../lib/db.js';
import { checkDriveLink, DRIVE_MESSAGES } from '../../lib/drive.js';
import { getSchedule, getSettings } from '../../lib/event.js';
import { friendlyError } from '../../lib/exchange.js';
import { pitchVideoSchema } from '../../lib/pitch.js';
import { windowState } from '../../lib/stage.js';
import { getViewer } from '../../lib/viewer.js';

const SESSION_ENDED = { error: 'Your session ended. Sign in again.' };
const TRY_AGAIN = { error: 'Something went wrong. Try again in a moment.' };

// Save (or change) the team's pitch-video link while submissions are open. Moves the team to 'in_review'.
// Returns { ok } or { error }.
export async function submitPitchVideo(input) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return SESSION_ENDED;
  const parsed = pitchVideoSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const schedule = await getSchedule();
  if (windowState(schedule.pitch_video) !== 'open') return { error: 'Video submissions are closed.' };

  // Judges can't watch a private video, so refuse links Google says aren't public.
  // If Google doesn't answer clearly, accept the link but remind the team to check its sharing.
  const access = await checkDriveLink(parsed.data.url);
  if (access !== 'public' && access !== 'unknown') return { error: DRIVE_MESSAGES[access] };

  const rows = await sql`
    update teams set pitch_video_url = ${parsed.data.url}, pitch_submitted_at = now(), stage = 'in_review'
    where id = ${viewer.teamId} and stage in ('pitch_video', 'in_review')
    returning id`;
  if (!rows.length) return { error: 'Your video can’t be changed any more.' };
  revalidatePath('/dashboard');
  return access === 'unknown' ? { ok: true, warning: DRIVE_MESSAGES.unknown } : { ok: true };
}

// Map a database error to { error }; unknown errors are logged and get a generic message.
async function failed(err, where) {
  const message = friendlyError(err, await getSettings());
  if (message) return { error: message };
  console.error(`${where} failed`, err);
  return TRY_AGAIN;
}

const jellos = z.coerce.number({ error: 'Enter a number.' }).int('Enter a whole number of jellos.').positive('Enter a whole number of jellos above zero.').max(10_000_000, 'That’s too many jellos.');

const tradeSchema = z.object({
  side: z.enum(['invest', 'pull_out']),
  targetId: z.uuid(),
  amount: jellos,
  key: z.uuid(), // one per click, so a retried request can't trade twice
});

// Invest in, or pull out of, another team in your room. Every rule is checked by the database.
// Returns { ok } or { error }.
export async function trade(input) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return SESSION_ENDED;
  const parsed = tradeSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { side, targetId, amount, key } = parsed.data;
  const idem = `${side}:${viewer.teamId}:${key}`;
  try {
    if (side === 'invest') await sql`select exchange_invest(${viewer.teamId}, ${targetId}, ${amount}, ${viewer.id}, ${idem})`;
    else await sql`select exchange_pull_out(${viewer.teamId}, ${targetId}, ${amount}, ${viewer.id}, ${idem})`;
  } catch (err) {
    return failed(err, 'trade');
  }
  // No revalidatePath: re-rendering the whole dashboard after every trade is wasted work at 100 teams; the Invest
  // panel refreshes its own numbers from /api/exchange right after.
  return { ok: true };
}

const questionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), prompt: z.string().trim().min(3, 'Each question needs at least 3 characters.').max(200, 'Keep questions under 200 characters.') }),
  z.object({
    kind: z.literal('choice'),
    prompt: z.string().trim().min(3, 'Each question needs at least 3 characters.').max(200, 'Keep questions under 200 characters.'),
    options: z.array(z.string().trim().max(60, 'Keep options under 60 characters.')).transform((o) => o.filter(Boolean))
      .pipe(z.array(z.string()).min(2, 'Give multiple-choice questions 2 to 6 options.').max(6, 'Give multiple-choice questions 2 to 6 options.')),
  }),
]);

const buySchema = z.object({
  itemId: z.uuid(),
  key: z.uuid(),
  survey: z.array(questionSchema).min(1, 'Write at least one question.').max(3, 'You can ask up to 3 questions.').optional(),
});

// Buy one shop item (a quick survey also sends its questions). Returns { ok } or { error }.
export async function buyItem(input) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return SESSION_ENDED;
  const parsed = buySchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { itemId, key, survey } = parsed.data;
  try {
    await sql`select buy_item(${viewer.teamId}, ${itemId}, ${viewer.id}, ${`buy:${viewer.teamId}:${key}`}, ${survey ? JSON.stringify(survey) : null}::jsonb)`;
  } catch (err) {
    return failed(err, 'buyItem');
  }
  revalidatePath('/dashboard');
  return { ok: true };
}

const answerSchema = z.object({
  surveyId: z.uuid(),
  answers: z.record(z.string().regex(/^[1-3]$/), z.string().trim().min(1, 'Answer every question.').max(300, 'Keep answers under 300 characters.')),
});

// Answer another team's survey; the team is paid for it. Returns { ok, paid } or { error }.
export async function answerSurvey(input) {
  const viewer = await getViewer();
  if (!viewer?.teamId) return SESSION_ENDED;
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  let result;
  try {
    [result] = await sql`select answer_survey(${parsed.data.surveyId}, ${viewer.teamId}, ${viewer.id}, ${JSON.stringify(parsed.data.answers)}::jsonb) as r`;
  } catch (err) {
    return failed(err, 'answerSurvey');
  }
  revalidatePath('/dashboard');
  return result.r === 'answered' ? { ok: true } : { error: 'This survey has just closed.' };
}
