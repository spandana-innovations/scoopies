import "express-session";

declare module "express-session" {
  interface SessionData {
    userId?: number;
    username?: string;
    role?: "admin" | "staff";
    csrf?: string;
    captcha?: string;
    flash?: { type: "success" | "error"; message: string };
    deliveryQuotes?: { id: number; quotes: import("../delivery/service").DeliveryQuote[] };
  }
}
