import { Router, type NextFunction, type Request, type Response } from "express";
import { getUserByUsername, verifyPassword } from "../db/users";
import { logger } from "../utils/logger";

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
  res.render("login", { flash, title: "Staff sign in" });
});

// Keep the old /login path working (bookmarks, muscle memory).
authRouter.get("/login", (_req, res) => res.redirect("/admin"));

authRouter.post("/admin", (req, res) => {
  const { username, password } = req.body as {
    username?: string;
    password?: string;
  };

  const user = username ? getUserByUsername(username) : undefined;
  if (!user || !password || !verifyPassword(user, password)) {
    req.session.flash = { type: "error", message: "Invalid username or password." };
    res.redirect("/admin");
    return;
  }
  if (!user.is_active) {
    req.session.flash = { type: "error", message: "This account has been deactivated." };
    res.redirect("/admin");
    return;
  }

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
