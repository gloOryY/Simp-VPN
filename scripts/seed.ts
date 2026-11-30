import "dotenv/config";
import { pool } from "@/db";
import { seedDemoCatalog } from "@/lib/plans";

async function main() {
  try {
    await seedDemoCatalog();
    process.stdout.write("NightLink demo catalog and health placeholders are ready.\n");
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  process.stderr.write("NightLink seed failed. Check DATABASE_URL and PostgreSQL availability.\n");
  process.exitCode = 1;
});
