import { Router } from "express";
import QRCode from "qrcode";
import { requireAuth } from "../auth";
import { getMessenger } from "../../whatsapp/registry";
import { getWaStatus, requestRelink } from "../../whatsapp/status";
import { logger } from "../../utils/logger";

export const whatsappRouter = Router();
whatsappRouter.use(requireAuth);

whatsappRouter.get("/whatsapp", async (req, res) => {
  const status = getWaStatus();
  const ready = getMessenger().isReady();
  let qrDataUrl: string | null = null;
  if (status.qr && !ready) {
    try {
      qrDataUrl = await QRCode.toDataURL(status.qr, { width: 320, margin: 2 });
    } catch {
      /* ignore */
    }
  }
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("whatsapp", { title: "WhatsApp", status, ready, qrDataUrl, flash });
});

whatsappRouter.post("/whatsapp/relink", async (req, res) => {
  try {
    const ok = await requestRelink();
    req.session.flash = ok
      ? { type: "success", message: "Re-linking… a fresh QR will appear here in a few seconds." }
      : { type: "error", message: "WhatsApp connector isn't running yet — try again shortly." };
  } catch (err) {
    logger.error({ err }, "WhatsApp relink failed");
    req.session.flash = { type: "error", message: "Couldn't start re-link. Try again." };
  }
  res.redirect("/whatsapp");
});
