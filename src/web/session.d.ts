import "express-session";

declare module "express-session" {
  interface SessionData {
    userId?: number;
    username?: string;
    flash?: { type: "success" | "error"; message: string };
  }
}
