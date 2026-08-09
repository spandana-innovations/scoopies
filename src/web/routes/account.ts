import { Router } from "express";
import { requireAuth } from "../auth";
import { logger } from "../../utils/logger";
import { getUserById, updatePassword, verifyPassword } from "../../db/users";
import { refreshSecurityWarnings } from "../../security";

export const accountRouter = Router();
accountRouter.use(requireAuth);

accountRouter.get("/account", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("account", { title: "Account", flash });
});

accountRouter.post("/account/password", (req, res) => {
  const { current, next: nextPw, confirm } = req.body as Record<string, string>;
  const user = req.session.userId ? getUserById(req.session.userId) : undefined;

  const fail = (message: string) => {
    req.session.flash = { type: "error", message };
    res.redirect("/account");
  };

  if (!user) return fail("Session expired. Please sign in again.");
  if (!current || !verifyPassword(user, current)) {
    return fail("Current password is incorrect.");
  }
  if (!nextPw || nextPw.length < 8) {
    return fail("New password must be at least 8 characters.");
  }
  if (nextPw !== confirm) {
    return fail("New password and confirmation do not match.");
  }

  updatePassword(user.id, nextPw);
  refreshSecurityWarnings();
  logger.info({ username: user.username }, "Dashboard password changed");
  req.session.flash = { type: "success", message: "Password updated." };
  res.redirect("/account");
});
