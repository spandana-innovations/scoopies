import { Router } from "express";
import { requireAuth } from "../auth";
import { logger } from "../../utils/logger";
import {
  ORDER_STATUS,
  FULFILMENT_TYPE,
  type OrderStatus,
} from "../../domain/types";
import { ALLOWED_TRANSITIONS } from "../../domain/status";
import {
  listOrders,
  getOrderWithItems,
  orderCounts,
  searchOrders,
  setDelivery,
} from "../../db/orders";
import { getQuotes } from "../../delivery/service";
import { listDeliveryStaff } from "../../db/deliveryStaff";
import { conversation } from "../../db/messages";
import { getCustomer } from "../../db/customers";
import { parseTextCart } from "../../whatsapp/cartParser";
import {
  advanceStatus,
  assignDeliveryStaff,
  cancelOrder,
  deleteOrder,
  createOrderFromCart,
  markPaid,
  sendPaymentRequest,
  setFulfilment,
} from "../../services/orderService";

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

const ACTIVE_STATUSES: OrderStatus[] = [
  ORDER_STATUS.PENDING_PAYMENT,
  ORDER_STATUS.PAID,
  ORDER_STATUS.PREPARING,
  ORDER_STATUS.READY_FOR_PICKUP,
  ORDER_STATUS.OUT_FOR_DELIVERY,
];

// Dashboard home — active orders board.
ordersRouter.get("/orders", (req, res) => {
  const filter = (req.query.status as string) || "active";
  let orders;
  if (filter === "all") {
    orders = listOrders({ limit: 100 });
  } else if (filter === "active") {
    orders = listOrders({ status: ACTIVE_STATUSES, limit: 100 });
  } else {
    orders = listOrders({ status: filter as OrderStatus, limit: 100 });
  }

  res.render("orders", {
    title: "Orders",
    orders,
    counts: orderCounts(),
    filter,
    ALLOWED_TRANSITIONS,
    ORDER_STATUS,
  });
});

// Orders archive — full history with search + status filter.
ordersRouter.get("/archive", (req, res) => {
  const q = (req.query.q as string) || "";
  const status = (req.query.status as string) || "";
  res.render("archive", {
    title: "Order archive",
    orders: searchOrders({
      q,
      status: status ? (status as OrderStatus) : undefined,
      limit: 300,
    }),
    q,
    status,
    ORDER_STATUS,
  });
});

// Manual order entry (walk-in / phone orders keyed by staff).
ordersRouter.get("/orders/new", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  const prefill = (req.query.wa as string) || "";
  res.render("order-new", {
    title: "New order",
    flash,
    prefill,
    customer: prefill ? getCustomer(prefill) : undefined,
    FULFILMENT_TYPE,
  });
});

ordersRouter.post("/orders/new", async (req, res) => {
  const b = req.body as Record<string, string>;
  const phone = (b.customer_wa_id || "").replace(/[^\d]/g, "");
  const name = (b.customer_name || "").trim();
  const email = (b.customer_email || "").trim();
  const itemsText = (b.items || "").trim();
  const fulfilment =
    b.fulfilment_type === "delivery"
      ? FULFILMENT_TYPE.DELIVERY
      : b.fulfilment_type === "pickup"
        ? FULFILMENT_TYPE.PICKUP
        : undefined;
  const address = (b.delivery_address || "").trim();

  if (!phone) {
    req.session.flash = { type: "error", message: "A customer phone number is required." };
    res.redirect("/orders/new");
    return;
  }
  const lines = parseTextCart(itemsText);
  if (lines.length === 0) {
    req.session.flash = {
      type: "error",
      message: "Couldn't match any catalogue items. Use lines like '2 x Vanilla' or 'item 12 x 3'.",
    };
    res.redirect(`/orders/new?wa=${encodeURIComponent(phone)}`);
    return;
  }
  try {
    const order = await createOrderFromCart({
      customerWaId: phone,
      customerName: name || undefined,
      customerEmail: email || undefined,
      lines,
      fulfilment,
      deliveryAddress: fulfilment === FULFILMENT_TYPE.DELIVERY ? address || null : null,
    });
    req.session.flash = {
      type: "success",
      message: `Order #${order.id} created. Payment prompt sent to the customer.`,
    };
    res.redirect(`/orders/${order.id}`);
  } catch (err) {
    logger.error({ err }, "Manual order creation failed");
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Could not create the order.",
    };
    res.redirect(`/orders/new?wa=${encodeURIComponent(phone)}`);
  }
});

// Order detail.
ordersRouter.get("/orders/:id", (req, res) => {
  const order = getOrderWithItems(Number(req.params.id));
  if (!order) {
    res.status(404).render("error", { title: "Not found", message: "Order not found" });
    return;
  }
  const nextStatuses = (ALLOWED_TRANSITIONS[order.status] || []).filter(
    (s) => s !== ORDER_STATUS.CANCELLED
  );
  const flash = req.session.flash;
  req.session.flash = undefined;
  // Delivery quotes are computed on demand and stashed for one render.
  const dq = req.session.deliveryQuotes;
  const deliveryQuotes = dq && dq.id === order.id ? dq.quotes : null;
  req.session.deliveryQuotes = undefined;
  res.render("order", {
    title: `Order #${order.id}`,
    order,
    customer: getCustomer(order.customer_wa_id),
    nextStatuses,
    deliveryStaff: listDeliveryStaff(),
    messages: conversation(order.customer_wa_id, 40),
    deliveryQuotes,
    flash,
    FULFILMENT_TYPE,
    ORDER_STATUS,
  });
});

// Confirm payment (mark paid + deduct stock + notify).
ordersRouter.post("/orders/:id/paid", async (req, res) => {
  const method = (req.body.method as string) || undefined;
  await runAction(req, res, async (id) => {
    await markPaid(id, { method });
    return "Payment confirmed — invoice sent, customer notified, stock updated.";
  });
});

// Re-send the UPI payment QR to the customer (pending orders only).
ordersRouter.post("/orders/:id/resend-qr", async (req, res) => {
  await runAction(req, res, async (id) => {
    const order = getOrderWithItems(id);
    if (!order) throw new Error("Order not found");
    if (order.status !== ORDER_STATUS.PENDING_PAYMENT) {
      throw new Error("Payment QR can only be re-sent while awaiting payment.");
    }
    await sendPaymentRequest(order);
    return "Payment QR re-sent to the customer.";
  });
});

// Advance to an arbitrary allowed status.
ordersRouter.post("/orders/:id/status", async (req, res) => {
  const to = (req.body.status as OrderStatus) ?? "";
  await runAction(req, res, async (id) => {
    await advanceStatus(id, to);
    return `Order moved to ${to.replace(/_/g, " ")}.`;
  });
});

// Set fulfilment type (pickup / delivery) + optional address & staff.
ordersRouter.post("/orders/:id/fulfilment", async (req, res) => {
  const type = req.body.fulfilment_type === "delivery"
    ? FULFILMENT_TYPE.DELIVERY
    : FULFILMENT_TYPE.PICKUP;
  const deliveryAddress = (req.body.delivery_address as string) || null;
  const staffRaw = req.body.delivery_staff_id as string;
  const deliveryStaffId = staffRaw ? Number(staffRaw) : null;

  await runAction(req, res, async (id) => {
    setFulfilment(id, type, { deliveryAddress, deliveryStaffId });
    return "Fulfilment details updated.";
  });
});

// Assign / reassign delivery staff.
ordersRouter.post("/orders/:id/assign", async (req, res) => {
  const staffRaw = req.body.delivery_staff_id as string;
  const staffId = staffRaw ? Number(staffRaw) : null;
  await runAction(req, res, async (id) => {
    assignDeliveryStaff(id, staffId);
    return "Delivery person assigned.";
  });
});

// Fetch delivery quotes from enabled providers + own staff (cheapest first).
ordersRouter.post("/orders/:id/delivery-quotes", async (req, res) => {
  const id = Number(req.params.id);
  const order = getOrderWithItems(id);
  if (order) {
    try {
      req.session.deliveryQuotes = { id, quotes: await getQuotes(order) };
    } catch (err) {
      logger.error({ err, orderId: id }, "Delivery quote fetch failed");
      req.session.flash = { type: "error", message: "Could not fetch delivery quotes." };
    }
  }
  res.redirect(`/orders/${id}`);
});

// Choose a delivery option (store provider + fee + tracking link).
ordersRouter.post("/orders/:id/delivery-choose", (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, string>;
  const feeRupees = parseFloat(b.fee ?? "");
  setDelivery(id, {
    provider: b.provider || null,
    feePaise: Number.isFinite(feeRupees) ? Math.round(feeRupees * 100) : null,
    trackingUrl: (b.tracking_url || "").trim() || null,
  });
  req.session.flash = { type: "success", message: `Delivery set to ${b.label || b.provider}.` };
  res.redirect(`/orders/${id}`);
});

// Cancel.
ordersRouter.post("/orders/:id/cancel", async (req, res) => {
  await runAction(req, res, async (id) => {
    await cancelOrder(id);
    return "Order cancelled — customer notified.";
  });
});

/** Permanently delete an order (cannot be undone). Redirects to the list. */
ordersRouter.post("/orders/:id/delete", (req, res) => {
  const id = Number(req.params.id);
  try {
    deleteOrder(id);
    req.session.flash = { type: "success", message: `Order #${id} deleted.` };
  } catch (err) {
    logger.error({ err }, "Order delete failed");
    req.session.flash = { type: "error", message: "Couldn't delete that order." };
  }
  res.redirect("/orders");
});

/** Shared action runner: parses id, runs the action, sets a flash, redirects back. */
async function runAction(
  req: import("express").Request,
  res: import("express").Response,
  action: (id: number) => Promise<string>
): Promise<void> {
  const id = Number(req.params.id);
  try {
    const message = await action(id);
    req.session.flash = { type: "success", message };
  } catch (err) {
    logger.error({ err, orderId: id }, "Order action failed");
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Action failed",
    };
  }
  // Return to wherever the action was triggered (order board, pack board…).
  const back = req.body?.redirect;
  const dest = typeof back === "string" && back.startsWith("/") ? back : `/orders/${id}`;
  res.redirect(dest);
}
