import { config } from "../config";
import { logger } from "../utils/logger";
import { startBaileys } from "./baileys";
import { setMessenger } from "./registry";
import type { Messenger } from "./types";

/**
 * Starts the configured WhatsApp connector and registers it as the active
 * Messenger. Only Baileys is wired today; the Cloud API path is stubbed so the
 * abstraction is proven and adding it later is one module, not a rewrite.
 */
export async function startWhatsApp(): Promise<Messenger> {
  switch (config.whatsappProvider) {
    case "baileys":
      return startBaileys();
    case "cloud":
      logger.error(
        "WHATSAPP_PROVIDER=cloud is not implemented yet; falling back to a no-op messenger."
      );
      // The registry already defaults to a no-op messenger.
      return {
        isReady: () => false,
        async sendText() {},
        async sendImage() {},
        async sendDocument() {},
      };
    default:
      throw new Error(`Unknown WHATSAPP_PROVIDER: ${config.whatsappProvider}`);
  }
}

export { setMessenger };
