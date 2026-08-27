import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Minimal per-session CSRF protection. A random token is stored in the session
 * and exposed to templates as `csrfToken`; every mutating request must echo it
 * back via a hidden `_csrf` form field (or the `x-csrf-token` header). This must
 * run after the session and body-parser middleware.
 */
export function csrf(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.csrf) {
    req.session.csrf = crypto.randomBytes(24).toString("hex");
  }
  res.locals.csrfToken = req.session.csrf;

  if (!MUTATING.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const provided =
    (req.body && (req.body._csrf as string | undefined)) ||
    req.get("x-csrf-token") ||
    undefined;

  if (!provided || provided !== req.session.csrf) {
    res.status(403).render("error", {
      title: "Security check failed",
      message:
        "Your session may have expired or the form was invalid. Please go back and try again.",
    });
    return;
  }

  next();
}
