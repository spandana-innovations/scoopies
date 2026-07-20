import path from "path";
import express from "express";
import session from "express-session";
import { config } from "../config";
import { logger } from "../utils/logger";
import { formatMoney } from "../utils/money";
import { STATUS_LABELS } from "../domain/status";
import { countUsers, createUser } from "../db/users";
import { getMessenger } from "../whatsapp/registry";
import { authRouter } from "./auth";
import { csrf } from "./csrf";
import { ordersRouter } from "./routes/orders";
import { productsRouter } from "./routes/products";
import { staffRouter } from "./routes/staff";
import { accountRouter } from "./routes/account";

/** Creates the initial admin user from env if no dashboard users exist. */
function ensureAdminUser(): void {
  if (countUsers() > 0) return;
  createUser(config.adminUsername, config.adminPassword);
  logger.warn(
    { username: config.adminUsername },
    "Created initial dashboard admin user from env. Change the password after first login."
  );
}

export function createServer(): express.Express {
  ensureAdminUser();

  const app = express();

  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "views"));

  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(path.join(__dirname, "..", "..", "public")));

  // Health check for Docker / monitoring — public, no session needed.
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", whatsapp: getMessenger().isReady() });
  });

  app.use(
    session({
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        maxAge: 1000 * 60 * 60 * 12, // 12h
      },
    })
  );

  // CSRF protection for all mutating dashboard requests (after session + body).
  app.use(csrf);

  // View locals available to every template.
  app.use((req, res, next) => {
    res.locals.shopName = config.shopName;
    res.locals.currency = config.currencySymbol;
    res.locals.username = req.session.username;
    res.locals.whatsappReady = getMessenger().isReady();
    res.locals.formatMoney = formatMoney;
    res.locals.statusLabel = (s: string) =>
      (STATUS_LABELS as Record<string, string>)[s] ?? s;
    res.locals.path = req.path;
    next();
  });

  app.use(authRouter);
  app.use(ordersRouter);
  app.use(productsRouter);
  app.use(staffRouter);
  app.use(accountRouter);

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
