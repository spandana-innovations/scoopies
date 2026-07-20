import { Router, type NextFunction, type Request, type Response } from "express";
import { getUserByUsername, verifyPassword } from "../db/users";
import { logger } from "../utils/logger";

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.session.userId) {
    next();
    return;
  }
  res.redirect("/login");
}

export const authRouter = Router();

authRouter.get("/login", (req, res) => {
  if (req.session.userId) {
    res.redirect("/");
    return;
  }
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("login", { flash, title: "Sign in" });
});

authRouter.post("/login", (req, res) => {
  const { username, password } = req.body as {
    username?: string;
    password?: string;
  };

  const user = username ? getUserByUsername(username) : undefined;
  if (!user || !password || !verifyPassword(user, password)) {
    req.session.flash = { type: "error", message: "Invalid username or password." };
    res.redirect("/login");
    return;
  }

  req.session.userId = user.id;
  req.session.username = user.username;
  logger.info({ username: user.username }, "Dashboard login");
  res.redirect("/");
});

authRouter.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.redirect("/login");
  });
});
