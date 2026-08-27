import { Router, type NextFunction, type Request, type Response } from "express";
import { getUserByUsername, verifyPassword } from "../db/users";
import { logger } from "../utils/logger";
import { makeCaptcha, checkCaptcha } from "./captcha";

// ── Simple in-memory brute-force throttle for the login form ────────────────
const MAX_FAILS = 6;
const LOCK_MS = 15 * 60 * 1000; // 15 minutes
const attempts = new Map<string, { fails: number; until: number }>();

function clientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}
function isLocked(req: Request): boolean {
  const a = attempts.get(clientKey(req));
  return !!a && a.until > Date.now();
}
function recordFail(req: Request): void {
  const key = clientKey(req);
  const a = attempts.get(key) ?? { fails: 0, until: 0 };
  a.fails += 1;
  if (a.fails >= MAX_FAILS) a.until = Date.now() + LOCK_MS;
  attempts.set(key, a);
}
function clearFails(req: Request): void {
  attempts.delete(clientKey(req));
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.session.userId) {
    next();
    return;
  }
  res.redirect("/admin");
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.userId) {
    res.redirect("/admin");
    return;
  }
  if (req.session.role !== "admin") {
    res.status(403).render("error", {
      title: "Admins only",
      message: "You need an admin account to view this page.",
    });
    return;
  }
  next();
}

export const authRouter = Router();

// The staff sign-in page lives at /admin (the public homepage is at /).
authRouter.get("/admin", (req, res) => {
  if (req.session.userId) {
    res.redirect("/orders");
    return;
  }
  const flash = req.session.flash;
  req.session.flash = undefined;
  const captcha = makeCaptcha();
  req.session.captcha = captcha.text;
  res.render("login", { flash, title: "Staff sign in", captchaSvg: captcha.svg });
});

// Keep the old /login path working (bookmarks, muscle memory).
authRouter.get("/login", (_req, res) => res.redirect("/admin"));

authRouter.post("/admin", (req, res) => {
  const { username, password, captcha } = req.body as {
    username?: string;
    password?: string;
    captcha?: string;
  };

  const fail = (message: string) => {
    req.session.flash = { type: "error", message };
    res.redirect("/admin");
  };

  if (isLocked(req)) {
    return fail("Too many attempts. Please wait 15 minutes and try again.");
  }

  // Captcha is single-use — clear it whatever the outcome.
  const expectedCaptcha = req.session.captcha;
  req.session.captcha = undefined;
  if (!checkCaptcha(expectedCaptcha, captcha)) {
    recordFail(req);
    return fail("The security code didn't match. Please try again.");
  }

  const user = username ? getUserByUsername(username) : undefined;
  if (!user || !password || !verifyPassword(user, password)) {
    recordFail(req);
    return fail("Invalid username or password.");
  }
  if (!user.is_active) {
    return fail("This account has been deactivated.");
  }

  clearFails(req);
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.role = user.role;
  logger.info({ username: user.username, role: user.role }, "Dashboard login");
  res.redirect("/orders");
});

authRouter.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.redirect("/admin");
  });
});
