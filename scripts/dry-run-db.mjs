// Shared by the dry-run scripts: a `sql` client for the Neon branch "dry-run", never main.
//
// The connection string comes from .env.dryrun (gitignored): DATABASE_URL=postgresql://…dry-run endpoint…
// Get it with the Neon MCP get_connection_string for branch "dry-run", database "pbj".
// As a guard, the scripts refuse to run if that URL points at the same endpoint as .env.local (main).
import { readFileSync, existsSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';

function readEnv(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, 'utf8').split('\n')
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
      .filter(Boolean)
      .map(([, k, v]) => [k, v.replace(/^['"]|['"]$/g, '')]),
  );
}

const endpoint = (url) => {
  try { return new URL(url).hostname.split('.')[0].replace(/-pooler$/, ''); } catch { return null; }
};

const url = readEnv('.env.dryrun').DATABASE_URL;
if (!url) {
  console.error('Missing .env.dryrun with DATABASE_URL for the Neon branch "dry-run".');
  process.exit(1);
}
const mainUrl = readEnv('.env.local').DATABASE_URL;
if (mainUrl && endpoint(mainUrl) === endpoint(url)) {
  console.error('Refusing to run: .env.dryrun points at the same database endpoint as .env.local (main).');
  process.exit(1);
}

export const sql = neon(url);
export const DRY_RUN_ENDPOINT = endpoint(url);

// Error code from our plpgsql functions ('over_team_limit: …' → 'over_team_limit').
// 'network' = the request never reached the database (Node can't open hundreds of HTTPS connections at once
// from one process; during the event every team's request comes from its own browser and server call).
export const errCode = (err) => {
  if (err?.code === '23514') return String(err.message).split(':')[0];
  if (/fetch failed|Error connecting to database/.test(String(err?.message))) return 'network';
  return err?.code || 'error';
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run promise-returning jobs with at most `n` in flight.
export async function pool(jobs, n = 20) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (i < jobs.length) {
      const k = i++;
      try { results[k] = { ok: true, value: await jobs[k]() }; } catch (error) { results[k] = { ok: false, error }; }
    }
  }));
  return results;
}
