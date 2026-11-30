/** One-time opt-in baseline for databases created by the previous `drizzle-kit push`. */
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";

async function main() {
  if (process.argv[2] !== "--confirm-legacy-push") throw new Error("Back up the database, then pass --confirm-legacy-push explicitly.");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(7822501)");
    const { rows } = await client.query<{ table_name:string;column_name:string }>("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public'");
    const has = (t:string,c:string) => rows.some(r=>r.table_name===t && r.column_name===c);
    const required = ["users","plans","orders","payments","entitlements","entitlement_grants","gateway_credentials","gateway_health","subscription_urls","outbox_jobs","audit_events"];
    if (required.some(t=>!has(t,"id")) || !has("plans","price_stars") || !has("orders","price_stars_snapshot") || !has("payments","amount_stars") || has("plans","price_kopecks") || has("users","referral_code")) throw new Error("Not a recognizable untouched legacy push schema; inspect manually.");
    await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
    await client.query('CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
    const existing = await client.query('SELECT id FROM drizzle.__drizzle_migrations LIMIT 1');
    if (existing.rowCount) throw new Error("Migration journal already has entries; refusing to baseline.");
    const hash = createHash("sha256").update(await readFile("src/db/migrations/0000_nightlink_demo_init.sql")).digest("hex");
    await client.query('INSERT INTO drizzle.__drizzle_migrations (hash,created_at) VALUES ($1,$2)',[hash,1796019915992]);
    await client.query("COMMIT");
    console.log("Legacy baseline recorded. Now run npx drizzle-kit migrate.");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { await client.end(); }
}
main().catch(e=>{console.error(e);process.exitCode=1});
