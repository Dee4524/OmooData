// Migration runner. Dry-run by default (lists migrations + checksums).
//   npm run migrate:dry     # plan only, applies nothing
//   npm run migrate:apply   # apply pending 001-014 to DATABASE_URL
// On Railway this runs as the pre-deploy command (docs/RAILWAY-SETUP.md),
// so schema is ready before the new version takes traffic. Each migration
// runs in its own transaction; checksum drift on an applied file aborts.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMigrations, listMigrations } from "../src/db/repositories.ts";
import { createPgExecutor } from "../src/db/pg.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = listMigrations(join(root, "migrations"));
if (process.argv.includes("--apply")) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL not set: cannot apply migrations. On Railway set it to ${{Postgres.DATABASE_URL}}.");
    process.exit(1);
  }
  const db = await createPgExecutor(url);
  try {
    const { applied } = await applyMigrations(db, files);
    console.log(applied.length
      ? `Applied ${applied.length} migration(s): ${applied.join(", ")}`
      : `Database up to date (${files.length} migrations, none pending)`);
  } finally { await db.close(); }
} else {
  console.log(`Dry run: ${files.length} migrations (nothing applied)`);
  for (const f of files) console.log(`  ${f.name}  sha256:${f.checksum.slice(0, 12)}`);
}
