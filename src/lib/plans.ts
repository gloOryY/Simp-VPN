import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { gatewayHealth, plans, promoCodes } from "@/db/schema";

/** Demo catalog prices in kopecks (RUB minor units). */
const DEFAULT_PLANS = [
  { code: "30-days", title: "30 дней", durationDays: 30, priceKopecks: 29_900, isActive: true },
  { code: "60-days", title: "60 дней", durationDays: 60, priceKopecks: 49_900, isActive: true },
  { code: "90-days", title: "90 дней", durationDays: 90, priceKopecks: 69_900, isActive: true },
] as const;

const DEFAULT_PROMOS = [
  { code: "WELCOME100", bonusKopecks: 10_000, maxUses: null, isActive: true },
] as const;

export async function seedDemoCatalog() {
  for (const plan of DEFAULT_PLANS) {
    await db
      .insert(plans)
      .values({ ...plan })
      .onConflictDoNothing({ target: plans.code });
  }
  for (const promo of DEFAULT_PROMOS) {
    await db
      .insert(promoCodes)
      .values({ ...promo })
      .onConflictDoNothing({ target: promoCodes.code });
  }
  await db
    .insert(gatewayHealth)
    .values([
      { component: "ingress", state: "unconfigured", note: "Демо: проверка доступности не выполняется" },
      { component: "upstream", state: "unconfigured", note: "VPN-серверы не подключены и не проверяются" },
    ])
    .onConflictDoNothing({ target: gatewayHealth.component });
}

export async function listActivePlans() {
  await seedDemoCatalog();
  return db.select().from(plans).where(eq(plans.isActive, true)).orderBy(asc(plans.durationDays));
}
