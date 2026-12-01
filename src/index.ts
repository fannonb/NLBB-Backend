import { networkInterfaces } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { apiProtocol, createApiServer } from "./httpServer";
import { env } from "./config/env";
import { initializeDatabase, getDb } from "./db/client";
import { ensureDefaultCategories } from "./services/ensureDefaultCategories";
import { getEmailDiagnostics, verifyEmailTransport } from "./services/emailService";
import { startSubscriptionReminderScheduler } from "./services/subscriptionReminderService";

const listLanAddresses = () => {
  const addresses = new Set<string>();
  for (const interfaces of Object.values(networkInterfaces())) {
    for (const entry of interfaces ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.add(entry.address);
      }
    }
  }
  return [...addresses];
};

async function start() {
  try {
    await initializeDatabase();
    await migrate(getDb(), {
      migrationsFolder: path.join(process.cwd(), "drizzle"),
    });
    await ensureDefaultCategories();
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("ensureDefaultCategories failed (check DATABASE_URL and migrations):", error);
    process.exit(1);
  }

  createApiServer().listen(env.PORT, env.HOST, () => {
    // eslint-disable-next-line no-console
    console.log(`NLBB backend running on ${apiProtocol}://${env.HOST}:${env.PORT}`);
    for (const address of listLanAddresses()) {
      // eslint-disable-next-line no-console
      console.log(`  reachable at ${apiProtocol}://${address}:${env.PORT}/api`);
    }
    if (!env.SUPABASE_JWT_SECRET) {
      // eslint-disable-next-line no-console
      console.warn(
        "[auth] SUPABASE_JWT_SECRET is not set — every request verifies tokens via Supabase over the network. " +
          "Add it from Supabase Dashboard > Project Settings > API > JWT Secret for much faster admin actions."
      );
    }
    startSubscriptionReminderScheduler();

    const email = getEmailDiagnostics();
    if (!email.configured) {
      // eslint-disable-next-line no-console
      console.warn("[email] email transport is not fully configured", {
        provider: email.provider,
        missing: email.missing,
      });
      return;
    }

    void verifyEmailTransport()
      .then((result) => {
        if (result.ok) {
          // eslint-disable-next-line no-console
          console.log(`[email] verification succeeded using ${result.candidate}`);
          return;
        }

        // eslint-disable-next-line no-console
        console.error("[email] verification failed:", result.reason);
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error("[email] verification crashed:", error);
      });
  });
}

void start();
