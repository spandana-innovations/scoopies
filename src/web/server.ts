import fs from "fs";
import path from "path";
import express from "express";
import session from "express-session";
import { config } from "../config";
import { logger } from "../utils/logger";
import { formatMoney } from "../utils/money";
import { STATUS_LABELS } from "../domain/status";
import {
  countUsers,
  createUser,
  countActiveAdmins,
  getUserByUsername,
  listUsers,
  setUserRole,
} from "../db/users";
import * as settings from "../services/settings";
import { getMessenger } from "../whatsapp/registry";
import { verifyWebhookSignature, extractPaidOrder } from "../payments/razorpay";
import { securityWarnings } from "../security";
import { listLowStock } from "../db/products";
import { getOrder, listOrders } from "../db/orders";
import { markPaid } from "../services/orderService";
import { authRouter } from "./auth";
import { csrf } from "./csrf";
import { ordersRouter } from "./routes/orders";
import { productsRouter } from "./routes/products";
import { staffRouter } from "./routes/staff";
import { accountRouter } from "./routes/account";
import { settingsRouter } from "./routes/settings";
import { customersRouter } from "./routes/customers";
import { reportsRouter } from "./routes/reports";
import { chatRouter } from "./routes/chat";
import { packRouter } from "./routes/pack";
import { whatsappRouter } from "./routes/whatsapp";
import { swiggyRouter, swiggyWebhookRouter } from "./routes/swiggy";

/**
 * Ensures there is at least one admin. On a fresh database this creates the
 * initial admin from env. On an existing database that predates roles (all
 * users defaulted to 'staff' by the migration), it promotes the configured
 * admin — or the earliest user — so the dashboard is never left without an admin.
 */
function ensureAdminUser(): void {
  if (countUsers() === 0) {
    createUser(config.adminUsername, config.adminPassword, "admin");
    logger.warn(
      { username: config.adminUsername },
      "Created initial dashboard admin user from env. Change the password after first login."
    );
    return;
  }
  if (countActiveAdmins() === 0) {
    const promote = getUserByUsername(config.adminUsername) ?? listUsers()[0];
    if (promote) {
      setUserRole(promote.id, "admin");
      logger.warn({ username: promote.username }, "Promoted existing user to admin");
    }
  }
}

export function createServer(): express.Express {
  ensureAdminUser();

  const app = express();

  // We sit behind Caddy (TLS terminator) — trust its X-Forwarded-* headers so
  // req.ip and secure cookies work correctly.
  app.set("trust proxy", 1);
  app.disable("x-powered-by"); // don't advertise the stack

  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "views"));

  // Security headers on every response.
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "img-src 'self' data: https:",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src https://fonts.gstatic.com data:",
        "script-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
      ].join("; ")
    );
    if (config.env === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    }
    next();
  });

  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
  // Uploaded product images (persisted on a mounted volume, not baked into the image).
  fs.mkdirSync(config.uploadDir, { recursive: true });
  app.use("/uploads", express.static(config.uploadDir));

  // Health check for Docker / monitoring — public, no session needed.
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", whatsapp: getMessenger().isReady() });
  });

  // Razorpay webhook — public, raw body for signature verification, no CSRF.
  // Mounted before the session/urlencoded/CSRF middleware on purpose.
  app.post(
    "/webhooks/razorpay",
    express.raw({ type: "*/*" }),
    async (req: express.Request, res: express.Response) => {
      const raw = req.body as Buffer;
      const sig = req.header("x-razorpay-signature");
      if (!verifyWebhookSignature(raw, sig)) {
        res.status(400).json({ ok: false, error: "bad signature" });
        return;
      }
      try {
        const payload = JSON.parse(raw.toString("utf8"));
        const hit = extractPaidOrder(payload);
        if (hit) {
          const order = getOrder(hit.orderId);
          if (order && order.status === "pending_payment") {
            await markPaid(hit.orderId, { method: "online", ref: hit.paymentId });
            logger.info({ orderId: hit.orderId, ref: hit.paymentId }, "Order marked paid via Razorpay webhook");
          }
        }
      } catch (err) {
        logger.error({ err }, "Razorpay webhook processing failed");
      }
      // Always 200 so Razorpay doesn't retry a message we've accepted.
      res.json({ ok: true });
    }
  );

  app.use(swiggyWebhookRouter);

  app.use(
    session({
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: config.env === "production", // HTTPS-only cookie behind Caddy
        maxAge: 1000 * 60 * 60 * 12, // 12h
      },
    })
  );

  // CSRF protection for all mutating dashboard requests (after session + body).
  app.use(csrf);

  // View locals available to every template.
  app.use((req, res, next) => {
    res.locals.shopName = settings.shopName();
    res.locals.currency = settings.currencySymbol();
    res.locals.username = req.session.username;
    res.locals.role = req.session.role;
    res.locals.isAdmin = req.session.role === "admin";
    res.locals.whatsappReady = getMessenger().isReady();
    res.locals.formatMoney = formatMoney;
    res.locals.statusLabel = (s: string) =>
      (STATUS_LABELS as Record<string, string>)[s] ?? s;
    res.locals.path = req.path;
    res.locals.lowStockThreshold = settings.lowStockThreshold();
    res.locals.lowStock = req.session.userId ? listLowStock(settings.lowStockThreshold()) : [];
    res.locals.swiggyWaiting = req.session.userId
      ? listOrders({ source: "swiggy", status: "paid" }).map((o) => ({ id: o.id, ref: o.external_ref }))
      : [];
    res.locals.securityWarnings = req.session.role === "admin" ? securityWarnings() : [];
    next();
  });

  // Public landing page (no auth): logo + "Order on WhatsApp". Staff sign in at /admin.
  app.get("/", (_req, res) => {
    const number = settings.whatsappNumber();
    res.render("home", {
      title: `${settings.shopName()} — Order on WhatsApp`,
      whatsappNumber: number,
      layout: false,
    });
  });

  app.use(authRouter);
  app.use(ordersRouter);
  app.use(swiggyRouter);
  app.use(packRouter);
  app.use(whatsappRouter);
  app.use(productsRouter);
  app.use(customersRouter);
  app.use(reportsRouter);
  app.use(chatRouter);
  app.use(staffRouter);
  app.use(accountRouter);
  app.use(settingsRouter);

  // 404
  app.use((req, res) => {
    res.status(404).render("error", { title: "Not found", message: "Page not found" });
  });

  return app;
}

export function startServer(): void {
  const app = createServer();
  app.listen(config.port, () => {
    logger.info(`Staff dashboard running on http://localhost:${config.port}`);
  });
}
