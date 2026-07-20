import "express-session";

declare module "express-session" {
  interface SessionData {
    userId?: number;
    username?: string;
    csrf?: string;
    flash?: { type: "success" | "error"; message: string };
  }
}
