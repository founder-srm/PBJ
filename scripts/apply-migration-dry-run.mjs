// Apply one migration file to the Neon branch "dry-run" in a single transaction (all or nothing).
//   node scripts/apply-migration-dry-run.mjs db/migrations/0006_exchange.sql
// main is migrated with the Neon MCP run_sql_transaction tool instead (see docs/database.md).
import { readFileSync } from 'node:fs';
import { sql, DRY_RUN_ENDPOINT } from './dry-run-db.mjs';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/apply-migration-dry-run.mjs <file.sql>');
  process.exit(1);
}
// Statements are separated by blank lines; function bodies contain none. Comment-only chunks are skipped.
const statements = readFileSync(file, 'utf8')
  .split(/\n\s*\n/)
  .map((s) => s.trim())
  .filter((s) => s.split('\n').some((l) => l.trim() && !l.trim().startsWith('--')));

console.log(`Applying ${statements.length} statements from ${file} to ${DRY_RUN_ENDPOINT} (dry-run)…`);
try {
  await sql.transaction(statements.map((s) => sql.query(s)));
  console.log('Applied.');
} catch (err) {
  console.error('Failed, nothing applied:', err.message);
  process.exit(1);
}
