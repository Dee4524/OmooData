// Migration runner CLI. Dry-run by default: lists migrations + checksums.
// Applying needs a live Postgres + driver, which do not exist yet —
// it refuses clearly instead of half-applying (see docs/BETA-READINESS.md).
// Usage: node scripts/migrate.ts [--apply]
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMigrations, listMigrations } from "../src/db/repositories.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = listMigrations(join(root, "migrations"));
if (process.argv.includes("--apply")) {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL not set: no live Postgres wired yet. Nothing applied.");
    process.exit(1);
  }
  // No pg driver dependency in this codebase yet; wiring it is a beta step.
  await applyMigrations(null, files);
} else {
  console.log(`Dry run: ${files.length} migrations (nothing applied)`);
  for (const f of files) console.log(`  ${f.name}  sha256:${f.checksum.slice(0, 12)}`);
}
