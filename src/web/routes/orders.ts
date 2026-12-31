import { Router } from "express";
import { requireAuth } from "../auth";
import { logger } from "../../utils/logger";
import {
  ORDER_STATUS,
  FULFILMENT_TYPE,
  type OrderStatus,
} from "../../domain/types";
import { nextStatuses } from "../../domain/status";
import {
  listOrders,
  getOrderWithItems,
  orderCounts,
  searchOrders,
  setDelivery,
  listDeletedOrders,
} from "../../db/orders";
import { getQuotes } from "../../delivery/service";
import { listDeliveryStaff } from "../../db/deliveryStaff";
import { conversation } from "../../db/messages";
import { getMessenger } from "../../whatsapp/registry";
import { getCustomer, findCustomerByPhone } from "../../db/customers";
import { listProducts, getProduct } from "../../db/products";
import { checkItems, pickerProducts, readItems, type PickedItem } from "../itemPicker";
import { formatMoney } from "../../utils/money";
import { isPhone, normalizePhone } from "../../utils/phone";
import {
  advanceStatus,
  assignDeliveryStaff,
  cancelOrder,
  deleteOrder,
  updateOrderItems,
  updateOrderCustomer,
  createOrderFromCart,
  markPaid,
  sendPaymentRequest,
  setFulfilment,
  type EditItemSpec,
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
    nextStatuses,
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
interface NewOrderForm {
  selected_wa_id: string;
  customer_wa_id: string;
  customer_name: string;
  customer_email: string;
  fulfilment_type: string;
  delivery_address: string;
  items: PickedItem[];
}

/** Renders the form; on an error it keeps everything staff already entered. */
function renderNewOrder(
  res: import("express").Response,
  form: Partial<NewOrderForm>,
  flash?: { type: "success" | "error"; message: string }
): void {
  res.render("order-new", {
    title: "New order",
    flash,
    form,
    products: pickerProducts(),
  });
}

ordersRouter.get("/orders/new", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  const prefill = (req.query.wa as string) || "";
  const c = prefill ? getCustomer(prefill) : undefined;
  renderNewOrder(
    res,
    c
      ? {
          selected_wa_id: c.wa_id,
          // Privacy (@lid) chats have a long opaque id; show the contact number.
          customer_wa_id: (c.wa_id.length > 13 && c.contact_phone) || c.wa_id,
          customer_name: c.name ?? "",
          customer_email: c.email ?? "",
          delivery_address: c.address ?? "",
        }
      : { customer_wa_id: prefill },
    flash
  );
});

ordersRouter.post("/orders/new", async (req, res) => {
  const b = req.body as Record<string, string>;
  const form: NewOrderForm = {
    selected_wa_id: b.selected_wa_id || "",
    customer_wa_id: b.customer_wa_id || "",
    customer_name: (b.customer_name || "").trim(),
    customer_email: (b.customer_email || "").trim(),
    fulfilment_type: b.fulfilment_type || "",
    delivery_address: (b.delivery_address || "").trim(),
    items: readItems(req.body),
  };
  const fail = (message: string) => {
    res.status(400);
    renderNewOrder(res, form, { type: "error", message });
  };

  const phone = normalizePhone(form.customer_wa_id);
  if (!phone) return fail("A customer phone number is required.");
  const problem = checkItems(form.items);
  if (problem) return fail(problem);
  const lines = form.items.map(({ id, qty }) => {
    const p = getProduct(id)!;
    return { productRef: p.sku, name: p.name, quantity: qty };
  });

  // Reuse the existing customer's chat id so their order history stays together
  // and the payment prompt reaches their WhatsApp chat.
  const existing =
    (form.selected_wa_id && getCustomer(form.selected_wa_id)) || findCustomerByPhone(phone);
  if (!existing && !isPhone(phone)) {
    return fail("That phone number doesn't look complete. Enter 10 digits, or include the country code for a number outside India.");
  }
  const delivery = form.fulfilment_type === "delivery";
  try {
    const order = await createOrderFromCart({
      customerWaId: existing?.wa_id ?? phone,
      contactPhone: existing?.contact_phone ?? undefined,
      customerName: form.customer_name || undefined,
      customerEmail: form.customer_email || undefined,
      lines,
      fulfilment: delivery ? FULFILMENT_TYPE.DELIVERY : FULFILMENT_TYPE.PICKUP,
      deliveryAddress: delivery ? form.delivery_address || null : null,
    });
    req.session.flash = order.messageSent
      ? { type: "success", message: `Order #${order.id} created. Payment prompt sent to the customer.` }
      : {
          type: "error",
          message:
            `Order #${order.id} is created, so don't enter it again. The WhatsApp payment message wasn't sent. ` +
            `Check the customer's number and that WhatsApp is connected, then tap “Re-send payment QR & link”.`,
        };
    res.redirect(`/orders/${order.id}`);
  } catch (err) {
    logger.error({ err }, "Manual order creation failed");
    fail(err instanceof Error ? err.message : "Could not create the order.");
  }
});

// Order detail.
/** Audit log of deleted orders. Registered before /orders/:id so "deleted" isn't read as an id. */
ordersRouter.get("/orders/deleted", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("deleted-orders", {
    title: "Deleted orders",
    rows: listDeletedOrders(100),
    flash,
  });
});

ordersRouter.get("/orders/:id", (req, res) => {
  const order = getOrderWithItems(Number(req.params.id));
  if (!order) {
    res.status(404).render("error", { title: "Not found", message: "Order not found" });
    return;
  }
  const flash = req.session.flash;
  req.session.flash = undefined;
  // Delivery quotes are computed on demand and stashed for one render.
  const dq = req.session.deliveryQuotes;
  const deliveryQuotes = dq && dq.id === order.id ? dq.quotes : null;
  req.session.deliveryQuotes = undefined;
  const editable =
    order.source !== "swiggy" &&
    order.status !== ORDER_STATUS.COMPLETED && order.status !== ORDER_STATUS.CANCELLED;
  res.render("order", {
    title: `Order #${order.id}`,
    order,
    customer: getCustomer(order.customer_wa_id),
    nextStatuses: nextStatuses(order),
    deliveryStaff: listDeliveryStaff(),
    messages: order.source === "swiggy" ? [] : conversation(order.customer_wa_id, 40),
    deliveryQuotes,
    editable,
    products: editable ? listProducts() : [],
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
    if (!getMessenger().isReady()) throw new Error("WhatsApp isn't connected, so the payment message wasn't sent.");
    try {
      await sendPaymentRequest(order);
    } catch (err) {
      logger.error({ err, orderId: id }, "Re-sending payment message failed");
      throw new Error("WhatsApp couldn't deliver to this number. Check that it's correct and on WhatsApp.");
    }
    return "Payment QR re-sent to the customer.";
  });
});

// Advance to an arbitrary allowed status.
ordersRouter.post("/orders/:id/status", async (req, res) => {
  const to = (req.body.status as OrderStatus) ?? "";
  await runAction(req, res, async (id) => {
    const order = await advanceStatus(id, to);
    if (order.sync_error) throw new Error(`Order updated here, but ${order.sync_error}. Update it in the Swiggy app too.`);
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
    const order = await cancelOrder(id);
    return order.source === "swiggy" ? "Swiggy order cancelled. Stock restored." : "Order cancelled — customer notified.";
  });
});

/** Permanently delete an order (snapshotted to the audit log first). */
ordersRouter.post("/orders/:id/delete", (req, res) => {
  const id = Number(req.params.id);
  try {
    deleteOrder(id, req.session.username ?? null);
    req.session.flash = { type: "success", message: `Order #${id} deleted.` };
  } catch (err) {
    logger.error({ err }, "Order delete failed");
    req.session.flash = { type: "error", message: "Couldn't delete that order." };
  }
  res.redirect("/orders");
});

/** Edit an order's line items (quantities, removals, additions). */
ordersRouter.post("/orders/:id/items", (req, res) => {
  const id = Number(req.params.id);
  const order = getOrderWithItems(id);
  if (!order) {
    req.session.flash = { type: "error", message: "Order not found." };
    res.redirect("/orders");
    return;
  }
  try {
    // Fields are posted as pid[]/qty[]/name[]/price[]; the qs body-parser
    // (extended urlencoded) exposes them under the keys pid/qty/name/price.
    const b = req.body as Record<string, string | string[]>;
    const arr = (v: string | string[] | undefined): string[] =>
      v === undefined ? [] : Array.isArray(v) ? v : [v];
    const pids = arr(b.pid);
    const qtys = arr(b.qty);
    const names = arr(b.name);
    const prices = arr(b.price);

    const items: EditItemSpec[] = [];
    for (let i = 0; i < qtys.length; i++) {
      const quantity = parseInt(qtys[i], 10);
      if (!Number.isFinite(quantity) || quantity <= 0) continue; // 0 = removed
      const pid = pids[i] ? Number(pids[i]) : null;
      items.push({
        product_id: pid,
        product_name: names[i] ?? `Item ${pid ?? ""}`.trim(),
        unit_price_paise: parseInt(prices[i] ?? "0", 10) || 0,
        quantity,
      });
    }

    // Optional "add product" row.
    const addPid = b["add_pid"] ? Number(b["add_pid"]) : null;
    const addQty = b["add_qty"] ? parseInt(String(b["add_qty"]), 10) : 0;
    if (addPid && addQty > 0) {
      const p = getProduct(addPid);
      if (p) {
        items.push({
          product_id: p.id,
          product_name: p.name,
          unit_price_paise: p.price_paise,
          quantity: addQty,
        });
      }
    }

    const updated = updateOrderItems(id, items);
    const pendingNote =
      updated.status === ORDER_STATUS.PENDING_PAYMENT
        ? " New total — tap “Re-send payment QR & link” so the customer pays the right amount."
        : "";
    req.session.flash = {
      type: "success",
      message: `Items updated — new total ${formatMoney(updated.total_paise)}.${pendingNote}`,
    };
  } catch (err) {
    logger.error({ err }, "Order item edit failed");
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Couldn't update items.",
    };
  }
  res.redirect(`/orders/${id}`);
});

/** Edit an order's customer name / phone / delivery address. */
ordersRouter.post("/orders/:id/customer", (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, string>;
  try {
    updateOrderCustomer(id, {
      name: b.customer_name !== undefined ? b.customer_name.trim() || null : undefined,
      contactPhone: b.contact_phone !== undefined ? b.contact_phone.replace(/[^\d]/g, "") || null : undefined,
      deliveryAddress: b.delivery_address !== undefined ? b.delivery_address.trim() || null : undefined,
    });
    req.session.flash = { type: "success", message: "Customer details updated." };
  } catch (err) {
    logger.error({ err }, "Order customer edit failed");
    req.session.flash = { type: "error", message: "Couldn't update customer details." };
  }
  res.redirect(`/orders/${id}`);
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
