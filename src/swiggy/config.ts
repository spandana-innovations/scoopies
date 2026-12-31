import crypto from "crypto";
import { getSetting, setSetting } from "../db/settings";

/**
 * Swiggy connection settings. Swiggy issues no API keys to individual shops:
 * orders are relayed by an approved partner (UrbanPiper), so these are the
 * UrbanPiper credentials. Editable from Settings → Swiggy.
 */
export interface SwiggyConfig {
  enabled: boolean;
  username: string;
  apiKey: string;
  bizId: string;
  /** Secret UrbanPiper must send with every order (its webhooks aren't signed). */
  token: string;
}

export const TOKEN_HEADER = "X-Scoopies-Token";

export function swiggyConfig(): SwiggyConfig {
  return {
    enabled: getSetting("swiggy_enabled") === "1",
    username: getSetting("swiggy_username") ?? "",
    apiKey: getSetting("swiggy_api_key") ?? "",
    bizId: getSetting("swiggy_biz_id") ?? "",
    token: getSetting("swiggy_token") ?? "",
  };
}

/** Ready to exchange orders with UrbanPiper. */
export function swiggyConnected(): boolean {
  const c = swiggyConfig();
  return c.enabled && !!(c.username && c.apiKey && c.bizId && c.token);
}

/** Create the webhook token the first time it's needed. */
export function ensureToken(): string {
  const existing = getSetting("swiggy_token");
  if (existing) return existing;
  const token = crypto.randomBytes(24).toString("hex");
  setSetting("swiggy_token", token);
  return token;
}

/** Saves the form. Throws if switched on without every key. */
export function updateSwiggyConfig(body: Record<string, string>): void {
  const text = (k: string) => (body[k] ?? "").trim();
  const apiKey = text("api_key") || swiggyConfig().apiKey; // blank keeps the stored one
  const enabled = !!body.enabled;
  ensureToken();
  setSetting("swiggy_username", text("username"));
  setSetting("swiggy_biz_id", text("biz_id"));
  setSetting("swiggy_api_key", apiKey);
  const complete = !!(text("username") && text("biz_id") && apiKey);
  setSetting("swiggy_enabled", enabled && complete ? "1" : "0");
  if (enabled && !complete) {
    throw new Error("Keys saved, but automatic orders stay off until the username, API key and Business ID are all filled in.");
  }
}
