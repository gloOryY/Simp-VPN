import "dotenv/config";
import { pool } from "@/db";
import { processNextBotDelivery } from "@/lib/bot-delivery";
import { processNextOutboxJob } from "@/lib/provisioning";
import { refreshProvider } from "@/lib/provider-store";
import { reconcileDueEntitlements } from "@/lib/subscriptions";

let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  let nextProviderScan = 0;
  try {
    while (!stopping) {
      let didWork = false;
      try {
        if (Date.now() >= nextProviderScan) {
          nextProviderScan = Date.now() + 60_000;
          await refreshProvider();
        }
        await reconcileDueEntitlements();
        didWork = await processNextOutboxJob();
        didWork = await processNextBotDelivery() || didWork;
      } catch {
        process.stderr.write("NightLink worker iteration failed; retrying without logging job payloads.\n");
        await wait(2_000);
        continue;
      }
      if (!didWork) await wait(1_000);
    }
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  process.stderr.write("NightLink worker stopped after an unexpected error.\n");
  process.exitCode = 1;
});
