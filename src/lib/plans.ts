import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { gatewayHealth, plans } from "@/db/schema";

const DEFAULT_PLANS = [
  { code: "30-days", title: "30 дней", durationDays: 30, priceStars: 79, isActive: true },
  { code: "60-days", title: "60 дней", durationDays: 60, priceStars: 149, isActive: true },
  { code: "90-days", title: "90 дней", durationDays: 90, priceStars: 209, isActive: true },
] as const;

export async function seedDemoCatalog() {
  await db.insert(plans).values([...DEFAULT_PLANS]).onConflictDoNothing({ target: plans.code });
  await db
    .insert(gatewayHealth)
    .values([
      { component: "ingress", state: "unconfigured", note: "Демо: проверка доступности не выполняется" },
      { component: "upstream", state: "unconfigured", note: "Разрешённый upstream не настроен" },
    ])
    .onConflictDoNothing({ target: gatewayHealth.component });
}

export async function listActivePlans() {
  await seedDemoCatalog();
  return db.select().from(plans).where(eq(plans.isActive, true)).orderBy(asc(plans.durationDays));
}
