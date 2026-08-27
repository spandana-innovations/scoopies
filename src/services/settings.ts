import { getDb } from "../db";
import { getSetting as dbGet, setSetting as dbSet } from "../db/settings";
import { config } from "../config";

/**
 * Runtime-editable shop settings. Values live in the `settings` table so an
 * admin can change them from the dashboard (e.g. set the UPI VPA without SSH-ing
 * into the server). Anything not set in the DB falls back to the environment
 * (config). Reads are served from a small in-memory cache, refreshed on write.
 */
export type ShopSettingKey =
  | "shop_name"
  | "currency_symbol"
  | "upi_vpa"
  | "upi_payee_name"
  | "low_stock_threshold"
  | "owner_whatsapp"
  | "whatsapp_number"
  | "razorpay_key_id"
  | "razorpay_key_secret"
  | "razorpay_webhook_secret"
  | "shop_address"
  | "shop_gstin";

const cache = new Map<string, string | undefined>();

function raw(key: ShopSettingKey): string | undefined {
  if (!cache.has(key)) {
    getDb();
    cache.set(key, dbGet(key));
  }
  return cache.get(key);
}

export function shopName(): string {
  return raw("shop_name") || config.shopName;
}
export function currencySymbol(): string {
  return raw("currency_symbol") || config.currencySymbol;
}
export function upiVpa(): string {
  const v = raw("upi_vpa");
  return v !== undefined ? v : config.upiVpa;
}
export function upiPayeeName(): string {
  return raw("upi_payee_name") || config.upiPayeeName;
}
export function lowStockThreshold(): number {
  const v = raw("low_stock_threshold");
  const n = v !== undefined ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : config.lowStockThreshold;
}
export function ownerWhatsapp(): string {
  const v = raw("owner_whatsapp");
  return v !== undefined ? v : config.ownerWhatsapp;
}
/** The public WhatsApp number customers message (digits only). Falls back to the owner number. */
export function whatsappNumber(): string {
  const v = raw("whatsapp_number");
  return (v !== undefined && v !== "" ? v : ownerWhatsapp()).replace(/[^\d]/g, "");
}

export function razorpayKeyId(): string {
  return raw("razorpay_key_id") ?? "";
}
export function razorpayKeySecret(): string {
  return raw("razorpay_key_secret") ?? "";
}
export function razorpayWebhookSecret(): string {
  return raw("razorpay_webhook_secret") ?? "";
}
export function razorpayConfigured(): boolean {
  return !!(razorpayKeyId() && razorpayKeySecret());
}
export function shopAddress(): string {
  return raw("shop_address") ?? "";
}
export function shopGstin(): string {
  return raw("shop_gstin") ?? "";
}

/** Effective current values (for pre-filling the settings form). */
export function currentSettings() {
  return {
    shop_name: shopName(),
    currency_symbol: currencySymbol(),
    upi_vpa: upiVpa(),
    upi_payee_name: upiPayeeName(),
    low_stock_threshold: lowStockThreshold(),
    owner_whatsapp: ownerWhatsapp(),
    whatsapp_number: raw("whatsapp_number") ?? "",
    razorpay_key_id: razorpayKeyId(),
    razorpay_key_secret: razorpayKeySecret(),
    razorpay_webhook_secret: razorpayWebhookSecret(),
    shop_address: shopAddress(),
    shop_gstin: shopGstin(),
  };
}

/** Persist a partial set of settings and refresh the cache. */
export function updateSettings(values: Partial<Record<ShopSettingKey, string>>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    dbSet(key, value);
    cache.set(key, value);
  }
}
