import { Router } from "express";
import { requireAuth, requireAdmin } from "../auth";
import { logger } from "../../utils/logger";
import type { UserRole } from "../../domain/types";
import {
  listUsers,
  getUserById,
  getUserByUsername,
  createUser,
  updatePassword,
  setUserRole,
  setUserActive,
  deleteUser,
  countActiveAdmins,
} from "../../db/users";
import * as settings from "../../services/settings";
import { deliveryConfig, updateDeliveryConfig } from "../../delivery/config";
import { TOKEN_HEADER, ensureToken, swiggyConfig, swiggyConnected, updateSwiggyConfig } from "../../swiggy/config";
import { importCatalogue } from "../../services/catalogueImport";
import { IDEAL_CATALOGUE_CSV } from "../../data/idealCatalogue";

export const settingsRouter = Router();
settingsRouter.use(requireAuth, requireAdmin);

function takeFlash(req: import("express").Request) {
  const flash = req.session.flash;
  req.session.flash = undefined;
  return flash;
}

// ─── Users ──────────────────────────────────────────────────────────────
settingsRouter.get("/settings/users", (req, res) => {
  res.render("settings-users", {
    title: "Users",
    users: listUsers(),
    meId: req.session.userId,
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/users", (req, res) => {
  const { username, password, role } = req.body as Record<string, string>;
  try {
    const uname = (username || "").trim();
    if (!uname) throw new Error("Username is required.");
    if (!password || password.length < 8)
      throw new Error("Password must be at least 8 characters.");
    if (getUserByUsername(uname)) throw new Error("That username is already taken.");
    const r: UserRole = role === "admin" ? "admin" : "staff";
    createUser(uname, password, r);
    logger.info({ username: uname, role: r }, "User created");
    req.session.flash = { type: "success", message: `Added ${uname} (${r}).` };
  } catch (err) {
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Could not create user.",
    };
  }
  res.redirect("/settings/users");
});

settingsRouter.post("/settings/users/:id/password", (req, res) => {
  const id = Number(req.params.id);
  const { password } = req.body as Record<string, string>;
  if (!password || password.length < 8) {
    req.session.flash = { type: "error", message: "Password must be at least 8 characters." };
  } else if (!getUserById(id)) {
    req.session.flash = { type: "error", message: "User not found." };
  } else {
    updatePassword(id, password);
    req.session.flash = { type: "success", message: "Password reset." };
  }
  res.redirect("/settings/users");
});

settingsRouter.post("/settings/users/:id/role", (req, res) => {
  const id = Number(req.params.id);
  const role: UserRole = req.body.role === "admin" ? "admin" : "staff";
  const user = getUserById(id);
  if (!user) {
    req.session.flash = { type: "error", message: "User not found." };
  } else if (user.role === "admin" && role === "staff" && countActiveAdmins() <= 1) {
    req.session.flash = { type: "error", message: "You can't remove the last admin." };
  } else {
    setUserRole(id, role);
    req.session.flash = { type: "success", message: `${user.username} is now ${role}.` };
  }
  res.redirect("/settings/users");
});

settingsRouter.post("/settings/users/:id/active", (req, res) => {
  const id = Number(req.params.id);
  const active = req.body.active === "1";
  const user = getUserById(id);
  if (!user) {
    req.session.flash = { type: "error", message: "User not found." };
  } else if (id === req.session.userId) {
    req.session.flash = { type: "error", message: "You can't deactivate your own account." };
  } else if (!active && user.role === "admin" && countActiveAdmins() <= 1) {
    req.session.flash = { type: "error", message: "You can't deactivate the last admin." };
  } else {
    setUserActive(id, active);
    req.session.flash = {
      type: "success",
      message: `${user.username} ${active ? "activated" : "deactivated"}.`,
    };
  }
  res.redirect("/settings/users");
});

settingsRouter.post("/settings/users/:id/delete", (req, res) => {
  const id = Number(req.params.id);
  const user = getUserById(id);
  if (!user) {
    req.session.flash = { type: "error", message: "User not found." };
  } else if (id === req.session.userId) {
    req.session.flash = { type: "error", message: "You can't delete your own account." };
  } else if (user.role === "admin" && countActiveAdmins() <= 1) {
    req.session.flash = { type: "error", message: "You can't delete the last admin." };
  } else {
    deleteUser(id);
    req.session.flash = { type: "success", message: `${user.username} deleted.` };
  }
  res.redirect("/settings/users");
});

// ─── Shop settings ────────────────────────────────────────────────────────
settingsRouter.get("/settings/shop", (req, res) => {
  res.render("settings-shop", {
    title: "Shop settings",
    values: settings.currentSettings(),
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/shop", (req, res) => {
  const b = req.body as Record<string, string>;
  try {
    const threshold = parseInt(b.low_stock_threshold ?? "", 10);
    settings.updateSettings({
      shop_name: (b.shop_name || "").trim(),
      currency_symbol: (b.currency_symbol || "₹").trim(),
      upi_vpa: (b.upi_vpa || "").trim(),
      upi_payee_name: (b.upi_payee_name || "").trim(),
      low_stock_threshold: Number.isFinite(threshold) ? String(threshold) : "5",
      owner_whatsapp: (b.owner_whatsapp || "").trim(),
      whatsapp_number: (b.whatsapp_number || "").replace(/[^\d]/g, ""),
    });
    logger.info("Shop settings updated");
    req.session.flash = { type: "success", message: "Shop settings saved." };
  } catch (err) {
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Could not save settings.",
    };
  }
  res.redirect("/settings/shop");
});

// ─── Payments (Razorpay) ────────────────────────────────────────────────────
settingsRouter.get("/settings/payments", (req, res) => {
  const base = process.env.DOMAIN ? `https://${process.env.DOMAIN}` : `${req.protocol}://${req.get("host")}`;
  res.render("settings-pay", {
    title: "Payments",
    values: settings.currentSettings(),
    configured: settings.razorpayConfigured(),
    webhookUrl: `${base}/webhooks/razorpay`,
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/payments", (req, res) => {
  const b = req.body as Record<string, string>;
  const patch: Record<string, string> = {
    razorpay_key_id: (b.razorpay_key_id || "").trim(),
    shop_address: (b.shop_address || "").trim(),
    shop_gstin: (b.shop_gstin || "").trim(),
  };
  // Secrets: only overwrite when a new value is supplied (blank keeps the stored one).
  if ((b.razorpay_key_secret || "").trim()) patch.razorpay_key_secret = b.razorpay_key_secret.trim();
  if ((b.razorpay_webhook_secret || "").trim()) patch.razorpay_webhook_secret = b.razorpay_webhook_secret.trim();
  settings.updateSettings(patch as Parameters<typeof settings.updateSettings>[0]);
  logger.info("Payment settings updated");
  req.session.flash = { type: "success", message: "Payment settings saved." };
  res.redirect("/settings/payments");
});

// ─── Delivery apps ──────────────────────────────────────────────────────────
settingsRouter.get("/settings/delivery", (req, res) => {
  res.render("settings-delivery", {
    title: "Delivery apps",
    cfg: deliveryConfig(),
    currency: settings.currencySymbol(),
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/delivery", (req, res) => {
  updateDeliveryConfig(req.body as Record<string, string>);
  logger.info("Delivery settings updated");
  req.session.flash = { type: "success", message: "Delivery settings saved." };
  res.redirect("/settings/delivery");
});

// ─── Swiggy (via UrbanPiper) ────────────────────────────────────────────────
settingsRouter.get("/settings/swiggy", (req, res) => {
  const base = process.env.DOMAIN ? `https://${process.env.DOMAIN}` : `${req.protocol}://${req.get("host")}`;
  res.render("settings-swiggy", {
    title: "Swiggy",
    token: ensureToken(),
    cfg: swiggyConfig(),
    connected: swiggyConnected(),
    webhookUrl: `${base}/webhooks/swiggy`,
    tokenHeader: TOKEN_HEADER,
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/swiggy", (req, res) => {
  try {
    updateSwiggyConfig(req.body as Record<string, string>);
    req.session.flash = { type: "success", message: "Swiggy settings saved." };
  } catch (err) {
    req.session.flash = { type: "error", message: err instanceof Error ? err.message : "Could not save." };
  }
  logger.info("Swiggy settings updated");
  res.redirect("/settings/swiggy");
});

// ─── Bulk product import ────────────────────────────────────────────────────
const DEMO_IMPORT_CSV = `# Format: Name | Price | Stock   (Stock is optional, defaults to 50)
# A line starting with # sets the category for the items under it.

# Cones
Vanilla Cone | 30
Chocolate Cone | 45 | 100

# Cups
Vanilla Cup | 10`;

settingsRouter.get("/settings/import", (req, res) => {
  res.render("settings-import", {
    title: "Import products",
    demoCsv: DEMO_IMPORT_CSV,
    fullCsv: IDEAL_CATALOGUE_CSV,
    flash: takeFlash(req),
  });
});

settingsRouter.post("/settings/import", (req, res) => {
  const text = (req.body.csv as string) || "";
  try {
    const r = importCatalogue(text);
    const parts = [`${r.created} added`, `${r.updated} updated`];
    if (r.errors.length) parts.push(`${r.errors.length} skipped`);
    req.session.flash = {
      type: r.created + r.updated > 0 ? "success" : "error",
      message: `Import complete — ${parts.join(", ")}.`,
    };
  } catch (err) {
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Import failed.",
    };
  }
  res.redirect("/settings/import");
});
