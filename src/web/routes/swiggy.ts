import { Router, raw, type Request, type Response } from "express";
import { requireAuth } from "../auth";
import { logger } from "../../utils/logger";
import { ORDER_STATUS } from "../../domain/types";
import { listOrders } from "../../db/orders";
import { TOKEN_HEADER, swiggyConnected } from "../../swiggy/config";
import { parseEvent, validToken } from "../../swiggy/urbanpiper";
import { createManual, receiveOrder, receiveStatus } from "../../swiggy/service";
import { checkItems, pickerProducts, readItems } from "../itemPicker";

/** Public endpoint UrbanPiper calls. Mounted before sessions/CSRF; guarded by the token. */
export const swiggyWebhookRouter = Router();
swiggyWebhookRouter.post(
  "/webhooks/swiggy",
  (req, res, next) => {
    if (validToken(req.header(TOKEN_HEADER))) return next();
    res.status(401).json({ ok: false, error: "bad token" });
  },
  raw({ type: "*/*", limit: "1mb" }),
  async (req: Request, res: Response) => {
    let body: unknown;
    try {
      body = JSON.parse((req.body as Buffer).toString("utf8"));
    } catch {
      res.status(422).json({ ok: false, error: "not JSON" });
      return;
    }
    const event = parseEvent(body);
    // 422 tells UrbanPiper not to retry; any other error makes it try again.
    if (!event) {
      res.status(422).json({ ok: false, error: "unrecognised payload" });
      return;
    }
    try {
      if (event.kind === "order") {
        if (!event.order.channel.startsWith("swiggy")) {
          logger.warn({ channel: event.order.channel }, "Ignored order from another channel");
          res.status(422).json({ ok: false, error: "only swiggy orders are accepted" });
          return;
        }
        receiveOrder(event.order);
      } else if (!(await receiveStatus(event.aggregatorId, event.externalRef, event.state))) {
        res.status(404).json({ ok: false, error: "unknown order" });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      logger.error({ err }, "Swiggy webhook failed");
      res.status(500).json({ ok: false });
    }
  }
);

export const swiggyRouter = Router();
swiggyRouter.use("/swiggy", requireAuth);

swiggyRouter.get("/swiggy", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  const orders = listOrders({ source: "swiggy", limit: 200 });
  const done = (s: string) => s === ORDER_STATUS.COMPLETED || s === ORDER_STATUS.CANCELLED;
  res.render("swiggy", {
    title: "Swiggy orders",
    flash,
    active: orders.filter((o) => !done(o.status)),
    past: orders.filter((o) => done(o.status)),
    connected: swiggyConnected(),
    ORDER_STATUS,
  });
});

/** Orders waiting to be started, polled by the Swiggy tab's badge. */
swiggyRouter.get("/swiggy/waiting", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(listOrders({ source: "swiggy", status: ORDER_STATUS.PAID }).map((o) => ({ id: o.id, ref: o.external_ref })));
});

interface SwiggyForm {
  external_ref: string;
  customer_name: string;
  total: string;
  note: string;
  items: { id: number; qty: number }[];
}

function renderForm(res: Response, form: Partial<SwiggyForm>, message?: string): void {
  res.render("swiggy-new", {
    title: "Add Swiggy order",
    flash: message ? { type: "error", message } : undefined,
    form,
    products: pickerProducts(),
  });
}

swiggyRouter.get("/swiggy/new", (_req, res) => renderForm(res, {}));

swiggyRouter.post("/swiggy/new", (req, res) => {
  const b = req.body as Record<string, string>;
  const form: SwiggyForm = {
    // Staff copy it from the Swiggy app, sometimes with a leading "#".
    external_ref: String(b.external_ref || "").replace(/[#\s]/g, ""),
    customer_name: String(b.customer_name || "").trim(),
    total: String(b.total || "").trim(),
    note: String(b.note || "").trim(),
    items: readItems(req.body),
  };
  const fail = (message: string) => {
    res.status(400);
    renderForm(res, form, message);
  };
  if (!form.external_ref) return fail("Enter the Swiggy order number.");
  const total = form.total ? Number(form.total) : null;
  if (total !== null && !(Number.isFinite(total) && total >= 0)) return fail("The Swiggy bill total must be a number.");
  const problem = checkItems(form.items);
  if (problem) return fail(problem);
  try {
    const order = createManual({
      externalRef: form.external_ref,
      customerName: form.customer_name,
      note: form.note,
      totalPaise: total === null ? null : Math.round(total * 100),
      items: form.items,
    });
    req.session.flash = { type: "success", message: `Swiggy order ${form.external_ref} added as order #${order.id}. Stock updated.` };
    res.redirect("/swiggy");
  } catch (err) {
    logger.error({ err }, "Adding Swiggy order failed");
    fail(err instanceof Error ? err.message : "Could not add the order.");
  }
});
