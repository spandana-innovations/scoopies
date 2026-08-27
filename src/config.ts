import path from "path";
import dotenv from "dotenv";

dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback = ""): string {
  return process.env[name] ?? fallback;
}

function toInt(value: string, fallback: number): number {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const dataDir = path.resolve(optional("DATA_DIR", "./data"));
const authDir = path.resolve(optional("AUTH_DIR", "./auth_state"));
const uploadDir = path.resolve(optional("UPLOAD_DIR", "./uploads"));

export const config = {
  env: optional("NODE_ENV", "development"),
  isProduction: optional("NODE_ENV", "development") === "production",

  // Dashboard
  port: toInt(optional("PORT", "8080"), 8080),
  sessionSecret: required("SESSION_SECRET", "dev-insecure-session-secret"),
  adminUsername: optional("ADMIN_USERNAME", "admin"),
  adminPassword: optional("ADMIN_PASSWORD", "admin"),

  // Shop
  shopName: optional("SHOP_NAME", "Scoopie's"),
  currencySymbol: optional("CURRENCY_SYMBOL", "₹"),

  // UPI
  upiVpa: optional("UPI_VPA", ""),
  upiPayeeName: optional("UPI_PAYEE_NAME", optional("SHOP_NAME", "Scoopies Ice Cream")),

  // WhatsApp
  whatsappProvider: optional("WHATSAPP_PROVIDER", "baileys") as "baileys" | "cloud",
  ownerWhatsapp: optional("OWNER_WHATSAPP", ""),
  lowStockThreshold: toInt(optional("LOW_STOCK_THRESHOLD", "5"), 5),

  // Storage
  dataDir,
  authDir,
  uploadDir,
  dbPath: path.join(dataDir, "scoopies.sqlite"),
} as const;

export type AppConfig = typeof config;
