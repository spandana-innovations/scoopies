import type { Messenger } from "./types";
import { logger } from "../utils/logger";

/**
 * Holds the single active Messenger for the process. Set once at startup by the
 * connector, read by the order service and dashboard. Before the connector is
 * ready (or if messaging is disabled), a no-op messenger is returned so callers
 * never crash — outgoing messages are simply logged and dropped.
 */
const noopMessenger: Messenger = {
  isReady: () => false,
  async sendText(waId, text) {
    logger.warn({ waId, text }, "WhatsApp not ready — text message dropped");
  },
  async sendImage(waId) {
    logger.warn({ waId }, "WhatsApp not ready — image message dropped");
  },
  async sendDocument(waId) {
    logger.warn({ waId }, "WhatsApp not ready — document dropped");
  },
};

let active: Messenger = noopMessenger;

export function setMessenger(m: Messenger): void {
  active = m;
}

export function getMessenger(): Messenger {
  return active;
}
