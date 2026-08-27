import { Router } from "express";
import { requireAuth } from "../auth";
import { logger } from "../../utils/logger";
import { getMessenger } from "../../whatsapp/registry";
import { conversation, logMessage } from "../../db/messages";
import { getCustomer } from "../../db/customers";
import { customerOrders } from "../../db/customers";

export const chatRouter = Router();
chatRouter.use(requireAuth);

/** Pop-out chat page for one customer. */
chatRouter.get("/chat/:waId", (req, res) => {
  const waId = req.params.waId;
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("chat", {
    title: `Chat · ${waId}`,
    waId,
    customer: getCustomer(waId),
    messages: conversation(waId, 100),
    orders: customerOrders(waId),
    flash,
  });
});

/** Send a manual reply to the customer over WhatsApp and log it. */
chatRouter.post("/chat/:waId/reply", async (req, res) => {
  const waId = req.params.waId;
  const body = (req.body.body as string || "").trim();
  const redirectTo = (req.body.redirect as string) || `/chat/${waId}`;
  if (!body) {
    req.session.flash = { type: "error", message: "Type a message first." };
    res.redirect(redirectTo);
    return;
  }
  try {
    await getMessenger().sendText(waId, body);
    logMessage({ customer_wa_id: waId, direction: "out", body, kind: "text" });
    req.session.flash = { type: "success", message: "Reply sent." };
  } catch (err) {
    logger.error({ err, waId }, "Manual reply failed");
    req.session.flash = {
      type: "error",
      message: getMessenger().isReady()
        ? "Could not send — please try again."
        : "WhatsApp isn't linked right now, so the message wasn't sent.",
    };
  }
  res.redirect(redirectTo);
});

/** Export the whole conversation as a plain-text transcript. */
chatRouter.get("/chat/:waId/export", (req, res) => {
  const waId = req.params.waId;
  const customer = getCustomer(waId);
  const msgs = conversation(waId, 1000);
  const header =
    `Conversation with ${customer?.name || waId} (${waId})\n` +
    `Exported ${new Date().toISOString()}\n` +
    `${"=".repeat(48)}\n\n`;
  const lines = msgs.map((m) => {
    const who = m.direction === "in" ? "Customer" : "Scoopie's";
    return `[${m.created_at}] ${who}: ${m.body ?? "(" + m.kind + ")"}`;
  });
  const safe = (customer?.name || waId).replace(/[^a-z0-9]+/gi, "-");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chat-${safe}.txt"`
  );
  res.send(header + lines.join("\n") + "\n");
});
