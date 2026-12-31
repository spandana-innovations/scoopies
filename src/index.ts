import { config } from "./config";
import { logger } from "./utils/logger";
import { getDb, closeDb } from "./db";
import { startServer } from "./web/server";
import { startWhatsApp } from "./whatsapp";

async function main(): Promise<void> {
  logger.info({ env: config.env }, `Starting ${config.shopName}`);

  // 1. Open + migrate the database, then backfill catalogue metadata (category,
  //    item numbers, images) for any products imported before those existed.
  getDb();
  try {
    const { backfillCatalogueMeta, splitSundaesCategory } = await import("./services/catalogueImport");
    splitSundaesCategory();
    backfillCatalogueMeta();
  } catch (err) {
    logger.error({ err }, "Catalogue backfill failed");
  }

  // 1b. Security self-check — warn loudly if secrets are left at defaults.
  try {
    const { computeSecurityWarnings } = await import("./security");
    for (const w of computeSecurityWarnings()) logger.warn(`SECURITY: ${w}`);
  } catch (err) {
    logger.error({ err }, "Security self-check failed");
  }

  // 2. Start the staff dashboard (works even before WhatsApp is linked).
  startServer();

  // 3. Start the WhatsApp connector. Failures here shouldn't take down the
  //    dashboard — staff can still manage existing orders.
  try {
    await startWhatsApp();
  } catch (err) {
    logger.error({ err }, "WhatsApp connector failed to start");
  }
}

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down");
  closeDb();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "Unhandled promise rejection");
});

main().catch((err) => {
  logger.error({ err }, "Fatal error during startup");
  process.exit(1);
});
