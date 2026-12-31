import { logger } from "../utils/logger";
import { formatMoney } from "../utils/money";
import * as settings from "./settings";
import {
  ORDER_STATUS,
  FULFILMENT_TYPE,
  STATUS_LABELS,
  type FulfilmentType,
  type OrderStatus,
  type OrderWithItems,
} from "../domain/types";
import { canTransition, customerNotification, isTerminal } from "../domain/status";
import * as ordersRepo from "../db/orders";
import * as productsRepo from "../db/products";
import { upsertCustomer } from "../db/customers";
import { getDeliveryStaff } from "../db/deliveryStaff";
import QRCode from "qrcode";
import { buildUpiQrPng, buildPlaceholderQrPng } from "../payments/upi";
import { createPaymentLink, createQrCode } from "../payments/razorpay";
import { buildInvoicePdf, invoiceNumber } from "./invoice";
import { getMessenger } from "../whatsapp/registry";
import type { IncomingOrder } from "../whatsapp/types";
import { pushStatus } from "../swiggy/urbanpiper";
import { swiggyConnected } from "../swiggy/config";

/**
 * Resolves an incoming WhatsApp cart into a stored order (status: Pending
 * Payment) and immediately sends the customer a UPI payment QR for the exact
 * total. Unmatched lines are kept with the name the customer sent and a zero
 * price so staff can see and correct them in the dashboard, rather than
 * silently dropping the item.
 */
export async function createOrderFromCart(
  incoming: IncomingOrder
): Promise<OrderWithItems & { messageSent: boolean }> {
  const items = incoming.lines
    .filter((line) => line.quantity > 0)
    .map((line) => {
      const product = resolveProduct(line.productRef, line.name);
      return {
        product_id: product?.id ?? null,
        product_name: product?.name ?? line.name,
        unit_price_paise: product?.price_paise ?? line.unitPricePaise ?? 0,
        quantity: line.quantity,
      };
    });

  if (items.length === 0) {
    throw new Error("Cart contained no orderable items");
  }

  const order = ordersRepo.createOrder({
    customer_wa_id: incoming.customerWaId,
    customer_name: incoming.customerName ?? null,
    customer_email: incoming.customerEmail ?? null,
    contact_phone: incoming.contactPhone ?? null,
    items,
    note: incoming.note ?? null,
    fulfilment_type: incoming.fulfilment ?? null,
    delivery_address: incoming.deliveryAddress ?? null,
    latitude: incoming.latitude ?? null,
    longitude: incoming.longitude ?? null,
    payment_method: incoming.paymentMethod ?? null,
  });

  // Remember the customer so a returning order just needs confirmation.
  upsertCustomer({
    wa_id: incoming.customerWaId,
    name: incoming.customerName ?? undefined,
    email: incoming.customerEmail ?? undefined,
    address: incoming.deliveryAddress ?? undefined,
    latitude: incoming.latitude ?? undefined,
    longitude: incoming.longitude ?? undefined,
    contact_phone: incoming.contactPhone ?? undefined,
    incrementOrders: true,
  });

  logger.info(
    { orderId: order.id, total: order.total_paise, items: items.length },
    "Order created from cart"
  );

  // The order is already saved. If WhatsApp rejects the message, that must not
  // look like a failed order, or staff will enter it again.
  let messageSent = getMessenger().isReady();
  try {
    await sendPaymentRequest(order);
  } catch (err) {
    messageSent = false;
    logger.error({ err, orderId: order.id }, "Order saved, but the payment message failed");
  }
  return { ...order, messageSent };
}

/** Match an incoming line to a catalogue product: by SKU, then id, then name. */
export function resolveProduct(ref: string | undefined, name: string) {
  if (ref) {
    const bySku = productsRepo.getProductBySku(ref);
    if (bySku) return bySku;
    const asId = Number(ref);
    if (Number.isFinite(asId)) {
      const byId = productsRepo.getProduct(asId);
      if (byId) return byId;
    }
  }
  return productsRepo.findProductByName(name);
}

/** Sends the right payment prompt for an order: Razorpay link, UPI QR, or a pay-at-store note. */
export async function sendPaymentRequest(order: OrderWithItems): Promise<void> {
  const messenger = getMessenger();
  const summary = formatOrderSummary(order);
  const amount = formatMoney(order.total_paise);
  // Pay-at-counter pickups get the counter line AND a pay-now option, so there
  // is always a QR/link in the chat right after confirmation.
  const atCounter = order.payment_method === "pickup";
  const payNowLead = atCounter
    ? `🏪 Pay at the counter when you collect — cash, card or UPI all welcome.\n\n` +
      `Prefer to pay now? Scan the QR or tap below 👇`
    : `💳 Almost there! Pay *${amount}* to confirm your order 👇`;
  const confirmLine = atCounter
    ? `See you soon! 🍦`
    : `We'll start preparing the moment your payment lands. 🍦`;

  // 1) Razorpay (preferred when configured) — send a REAL scannable UPI QR
  //    (QR Codes API) together with a tappable Payment Link. Payment is only
  //    ever confirmed by Razorpay's webhook, never by a screenshot.
  if (settings.razorpayConfigured()) {
    const desc = `${settings.shopName()} order #${order.id}`;
    const [link, qr] = await Promise.all([
      createPaymentLink({
        amountPaise: order.total_paise,
        orderId: order.id,
        description: desc,
        customerName: order.customer_name,
        customerPhone: order.contact_phone || order.customer_wa_id,
        customerEmail: order.customer_email,
      }),
      createQrCode({
        amountPaise: order.total_paise,
        orderId: order.id,
        description: desc,
        customerName: order.customer_name,
      }),
    ]);

    if (link || qr) {
      if (link) ordersRepo.setPaymentLink(order.id, link.short_url);
      // Prefer the real Razorpay UPI QR image; fall back to a QR of the link.
      let png: Buffer | null = null;
      if (qr?.image_url) png = await fetchImageBuffer(qr.image_url);
      if (!png && link) png = await QRCode.toBuffer(link.short_url, { width: 512, margin: 2 });

      const linkLine = link ? `👉 Tap to pay: ${link.short_url}\n` : "";
      const scanLine = qr
        ? `Scan the QR with any UPI app (GPay, PhonePe, Paytm…)`
        : `Scan the QR or tap the link`;
      const caption = atCounter
        ? `${summary}\n\n${payNowLead}\n${linkLine}${scanLine}.\n\n${confirmLine}`
        : `${summary}\n\n💳 Pay *${amount}* to confirm 👇\n${linkLine}${scanLine}.\n\n${confirmLine}`;

      if (png) {
        await messenger.sendImage(order.customer_wa_id, png, caption);
      } else {
        await messenger.sendText(order.customer_wa_id, `${summary}\n\n${payNowLead}\n${linkLine}${confirmLine}`);
      }
      logger.info({ orderId: order.id, atCounter, qr: !!qr, link: !!link }, "Razorpay QR + link sent");
      return;
    }
    logger.warn({ orderId: order.id }, "Razorpay configured but QR/link failed; falling back to UPI/sample");
  }

  // 2) Real UPI QR (when a VPA is configured) — send the QR *and* a tappable
  //    pay link (the upi://pay deep link opens GPay/PhonePe/Paytm on tap).
  if (settings.upiVpa()) {
    const { uri, png } = await buildUpiQrPng({
      amountPaise: order.total_paise,
      note: `${settings.shopName()} order #${order.id}`,
      reference: `ORDER${order.id}`,
    });
    const scanLine = atCounter
      ? `${payNowLead}\n👉 Tap to pay: ${uri}`
      : `${payNowLead}\n👉 Tap to pay: ${uri}\nor scan the QR with any UPI app (GPay, PhonePe, Paytm…).`;
    const caption = `${summary}\n\n${scanLine}\n\n${confirmLine}`;
    await messenger.sendImage(order.customer_wa_id, png, caption);
    logger.info({ orderId: order.id, atCounter }, "UPI payment QR + link sent");
    return;
  }

  // 3) No real UPI configured yet — still end with a (sample) QR so the flow
  //    always shows a pay prompt. Swaps to the real QR once a VPA is set.
  const png = await buildPlaceholderQrPng(`ORDER${order.id}`);
  const caption = atCounter
    ? `${summary}\n\n🏪 Pay at the counter when you collect — cash, card or UPI all welcome.\n\n` +
      `(A pay-now QR will appear here once online payment is set up.) 🍦`
    : `${summary}\n\n💳 *Sample payment QR* — Total *${amount}*.\n` +
      `Our live UPI QR will appear here once payment is set up; for now our team ` +
      `will share payment details and confirm your order. 🍦`;
  await messenger.sendImage(order.customer_wa_id, png, caption);
  logger.warn({ orderId: order.id, atCounter }, "UPI not configured; sent sample QR image");
}

/**
 * Marks an order paid: deducts stock for each matched line, stamps paid_at, and
 * notifies the customer. Low-stock alerts are sent by changeStock.
 */
export async function markPaid(
  orderId: number,
  opts?: { method?: string | null; ref?: string | null }
): Promise<OrderWithItems> {
  const order = requireOrder(orderId);
  if (order.status !== ORDER_STATUS.PENDING_PAYMENT) {
    throw new Error(
      `Order #${orderId} is ${STATUS_LABELS[order.status]}, not awaiting payment`
    );
  }

  ordersRepo.updateOrderStatus(orderId, ORDER_STATUS.PAID, { paid: true });
  ordersRepo.recordPayment(orderId, {
    method: opts?.method ?? order.payment_method ?? "online",
    ref: opts?.ref ?? null,
    invoiceNo: invoiceNumber(order),
  });

  // Deduct stock (idempotent — a pay-at-counter pickup may have already
  // committed its stock when packing started, so this won't double-deduct).
  commitStock(order);

  await notifyStatus(orderId, ORDER_STATUS.PAID);
  await sendInvoice(requireOrder(orderId)); // #1 invoice on WhatsApp once paid

  return requireOrder(orderId);
}

/** Builds the invoice PDF and sends it to the customer on WhatsApp. */
async function sendInvoice(order: OrderWithItems): Promise<void> {
  try {
    const pdf = await buildInvoicePdf(order);
    const inv = invoiceNumber(order);
    await getMessenger().sendDocument(
      order.customer_wa_id,
      pdf,
      `Invoice-${inv}.pdf`,
      "application/pdf",
      `🧾 Invoice *${inv}* for order #${order.id} — total paid ${formatMoney(order.total_paise)}. Thank you! 🍦`
    );
    logger.info({ orderId: order.id, inv }, "Invoice sent to customer");
  } catch (err) {
    logger.error({ err, orderId: order.id }, "Failed to build/send invoice");
  }
}

/**
 * Advances an order to the next status (validated against the lifecycle) and
 * notifies the customer. Use setFulfilment first if moving into a delivery /
 * pickup state so the message is accurate.
 */
export async function advanceStatus(
  orderId: number,
  to: OrderStatus,
  opts?: { fromSwiggy?: boolean }
): Promise<OrderWithItems> {
  const order = requireOrder(orderId);

  if (to === ORDER_STATUS.PAID) {
    return markPaid(orderId);
  }

  // Pay-at-counter pickups can begin packing before they're paid — payment is
  // collected at handover. This is the one transition the strict lifecycle
  // doesn't allow, so we permit it explicitly (only for counter orders) and
  // commit stock now, since we're now making the order.
  const counterStart =
    order.status === ORDER_STATUS.PENDING_PAYMENT &&
    to === ORDER_STATUS.PREPARING &&
    isPayAtCounter(order);

  if (!counterStart && !canTransition(order.status, to)) {
    throw new Error(
      `Cannot move order #${orderId} from ${STATUS_LABELS[order.status]} to ${STATUS_LABELS[to]}`
    );
  }

  if (counterStart) {
    commitStock(order);
  }

  const completed = to === ORDER_STATUS.COMPLETED;
  // Settle a pay-at-counter pickup at handover: the customer has now paid at
  // the counter, so record it, stamp paid_at, and send the invoice.
  const settleCounter =
    completed && isPayAtCounter(order) && order.paid_at == null;

  ordersRepo.updateOrderStatus(orderId, to, { completed, paid: settleCounter });

  if (settleCounter) {
    ordersRepo.recordPayment(orderId, {
      method: "counter",
      invoiceNo: invoiceNumber(order),
    });
    await sendInvoice(requireOrder(orderId));
  }

  if (!opts?.fromSwiggy) await tellSwiggy(order, to);
  await notifyStatus(orderId, to);
  return requireOrder(orderId);
}

/** Cancels an order. If it had already been paid, stock is restored. */
export async function cancelOrder(
  orderId: number,
  opts?: { fromSwiggy?: boolean }
): Promise<OrderWithItems> {
  const order = requireOrder(orderId);
  if (isTerminal(order.status)) {
    throw new Error(`Order #${orderId} is already ${STATUS_LABELS[order.status]}`);
  }

  // Swiggy must agree first, or a rider could still arrive for a cancelled order.
  if (order.aggregator_id && !opts?.fromSwiggy) {
    try {
      if (!swiggyConnected()) throw new Error("Swiggy is not connected");
      await pushStatus(order.aggregator_id, "Cancelled");
    } catch (err) {
      logger.error({ err, orderId }, "Swiggy cancel failed");
      throw new Error("Swiggy didn't accept the cancellation, so the order is unchanged. Cancel it in the Swiggy app.");
    }
    // Swiggy may have confirmed by webhook while we waited.
    const now = requireOrder(orderId);
    if (isTerminal(now.status)) return now;
  }

  // Restore stock if it was ever committed — that's true for paid orders and
  // for pay-at-counter pickups that started packing before payment.
  const stockWasCommitted = order.stock_committed_at != null;
  ordersRepo.updateOrderStatus(orderId, ORDER_STATUS.CANCELLED);

  if (stockWasCommitted) changeStock(itemDeltas(order, 1));

  await notifyStatus(orderId, ORDER_STATUS.CANCELLED);
  return requireOrder(orderId);
}

/**
 * Passes a status on to Swiggy for relayed orders. A failure doesn't block the
 * kitchen; it's shown on the order so staff can update the Swiggy app by hand.
 */
async function tellSwiggy(order: OrderWithItems, to: OrderStatus): Promise<void> {
  if (!order.aggregator_id) return;
  const status =
    to === ORDER_STATUS.PREPARING ? "Acknowledged" : to === ORDER_STATUS.READY_FOR_PICKUP ? "Food Ready" : null;
  if (!status) return; // only Swiggy can mark its orders delivered
  try {
    if (!swiggyConnected()) throw new Error("Swiggy is not connected");
    await pushStatus(order.aggregator_id, status);
    ordersRepo.setSyncError(order.id, null);
  } catch (err) {
    logger.error({ err, orderId: order.id, status }, "Swiggy status update failed");
    ordersRepo.setSyncError(
      order.id,
      status === "Acknowledged" ? "Swiggy doesn't know this order is accepted" : "Swiggy doesn't know this order is ready"
    );
  }
}

export function setFulfilment(
  orderId: number,
  fulfilment: FulfilmentType,
  opts?: { deliveryAddress?: string | null; deliveryStaffId?: number | null }
): OrderWithItems {
  requireOrder(orderId);
  ordersRepo.setFulfilment(orderId, fulfilment, opts);
  return requireOrder(orderId);
}

export function assignDeliveryStaff(
  orderId: number,
  staffId: number | null
): OrderWithItems {
  requireOrder(orderId);
  ordersRepo.assignDeliveryStaff(orderId, staffId);
  return requireOrder(orderId);
}

// ─── helpers ──────────────────────────────────────────────────────────────

function requireOrder(orderId: number): OrderWithItems {
  const order = ordersRepo.getOrderWithItems(orderId);
  if (!order) throw new Error(`Order #${orderId} not found`);
  return order;
}

/** Download a remote image (e.g. Razorpay's hosted QR PNG) into a Buffer. */
async function fetchImageBuffer(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      logger.warn({ url, status: res.status }, "Could not fetch QR image");
      return null;
    }
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    logger.warn({ err, url }, "QR image fetch errored");
    return null;
  }
}

/**
 * Permanently delete an order. Returns committed stock to inventory unless the
 * order was completed (genuinely sold) or already cancelled (stock already
 * restored). This cannot be undone.
 */
export function deleteOrder(orderId: number, deletedBy?: string | null): void {
  const order = ordersRepo.getOrderWithItems(orderId);
  if (!order) return;
  const restock =
    order.stock_committed_at != null &&
    order.status !== ORDER_STATUS.COMPLETED &&
    order.status !== ORDER_STATUS.CANCELLED;
  if (restock) changeStock(itemDeltas(order, 1));
  // Snapshot to the audit log before the row is gone.
  ordersRepo.recordDeletedOrder(order, deletedBy ?? null);
  ordersRepo.deleteOrderRow(orderId);
  logger.info({ orderId, restocked: restock, deletedBy }, "Order deleted");
}

export interface EditItemSpec {
  product_id: number | null;
  product_name: string;
  unit_price_paise: number;
  quantity: number;
}

/**
 * Replace an order's line items and recompute its total. Blocked once the order
 * is completed or cancelled. If stock was already committed (paid / preparing),
 * inventory is reconciled by the per-product delta so counts stay correct.
 */
export function updateOrderItems(orderId: number, items: EditItemSpec[]): OrderWithItems {
  const order = requireOrder(orderId);
  if (order.source === "swiggy") throw new Error("Swiggy orders can't be edited here.");
  if (order.status === ORDER_STATUS.COMPLETED || order.status === ORDER_STATUS.CANCELLED) {
    throw new Error(`Can't edit items on a ${STATUS_LABELS[order.status]} order.`);
  }
  const clean = items.filter((it) => it.quantity > 0);
  if (clean.length === 0) {
    throw new Error("An order must have at least one item. Cancel or delete it instead.");
  }

  // Reconcile stock only if it was already committed for this order.
  if (order.stock_committed_at != null) {
    const oldQty = new Map<number, number>();
    for (const it of order.items) {
      if (it.product_id != null) oldQty.set(it.product_id, (oldQty.get(it.product_id) ?? 0) + it.quantity);
    }
    const newQty = new Map<number, number>();
    for (const it of clean) {
      if (it.product_id != null) newQty.set(it.product_id, (newQty.get(it.product_id) ?? 0) + it.quantity);
    }
    const pids = new Set<number>([...oldQty.keys(), ...newQty.keys()]);
    const deltas: StockDelta[] = [];
    for (const pid of pids) {
      // Positive delta means more units are now reserved → deduct that many.
      const delta = (newQty.get(pid) ?? 0) - (oldQty.get(pid) ?? 0);
      if (delta !== 0) deltas.push({ productId: pid, delta: -delta });
    }
    changeStock(deltas);
  }

  ordersRepo.setOrderItems(orderId, clean);
  logger.info({ orderId, lines: clean.length }, "Order items updated");
  return requireOrder(orderId);
}

/** Update an order's customer name / contact phone / delivery address. */
export function updateOrderCustomer(
  orderId: number,
  fields: { name?: string | null; contactPhone?: string | null; deliveryAddress?: string | null }
): OrderWithItems {
  requireOrder(orderId);
  ordersRepo.updateOrderCustomer(orderId, fields);
  return requireOrder(orderId);
}

/** A pay-at-counter pickup — payment is collected when the customer collects. */
function isPayAtCounter(order: { payment_method: string | null }): boolean {
  return order.payment_method === "pickup";
}

/**
 * Deducts stock for an order's matched items exactly once. The stamp is written
 * first (atomically), so concurrent calls — e.g. "start packing" racing with
 * "mark paid" — can never double-deduct.
 */
export function commitStock(order: OrderWithItems): void {
  if (!ordersRepo.markStockCommitted(order.id)) return; // already committed
  changeStock(itemDeltas(order, -1));
}

interface StockDelta {
  productId: number;
  delta: number;
}

function itemDeltas(order: OrderWithItems, sign: 1 | -1): StockDelta[] {
  return order.items.flatMap((item) =>
    item.product_id != null ? [{ productId: item.product_id, delta: sign * item.quantity }] : []
  );
}

/**
 * Applies stock changes and messages the owner about any product that just
 * became low (below the threshold) or just sold out. Alerting only on the way
 * down means one message per dip instead of one for every sale after it.
 */
export function changeStock(changes: StockDelta[]): void {
  const threshold = settings.lowStockThreshold();
  const before = new Map<number, number>();
  for (const { productId, delta } of changes) {
    const product = productsRepo.getProduct(productId);
    if (!product) continue;
    if (!before.has(productId)) before.set(productId, product.stock);
    productsRepo.adjustStock(productId, delta);
  }

  const alerts: string[] = [];
  for (const [id, was] of before) {
    const p = productsRepo.getProduct(id);
    if (!p || p.is_active !== 1) continue;
    if (p.stock === 0 && was > 0) alerts.push(`• ${p.name}: sold out`);
    else if (p.stock < threshold && was >= threshold) alerts.push(`• ${p.name}: ${p.stock} left`);
  }
  if (alerts.length > 0) void sendLowStockAlert(alerts);
}

async function notifyStatus(orderId: number, status: OrderStatus): Promise<void> {
  const order = ordersRepo.getOrder(orderId);
  if (!order || order.source === "swiggy") return; // Swiggy tells its own customers

  let message = customerNotification(status, {
    orderId,
    shopName: settings.shopName(),
  });

  // #10 On dispatch, tell the customer who's bringing it and how to reach them.
  if (status === ORDER_STATUS.OUT_FOR_DELIVERY && order.delivery_staff_id) {
    const staff = getDeliveryStaff(order.delivery_staff_id);
    if (staff) {
      const phone = staff.phone ? staff.phone.replace(/[^\d]/g, "") : null;
      message =
        `🛵 Good news! *${staff.name}* is on the way with your order #${orderId}.` +
        (phone ? `\n📞 You can reach them on +${phone}` : "") +
        (order.delivery_tracking_url ? `\n📍 Track it: ${order.delivery_tracking_url}` : "") +
        `\n\nThank you for ordering from ${settings.shopName()} — enjoy! 🍦`;
    }
  } else if (status === ORDER_STATUS.OUT_FOR_DELIVERY && order.delivery_tracking_url) {
    message = `🛵 Order #${orderId} is out for delivery!\n📍 Track it: ${order.delivery_tracking_url}\n\nThank you for ordering from ${settings.shopName()} — enjoy! 🍦`;
  }

  if (!message) return;
  try {
    await getMessenger().sendText(order.customer_wa_id, message);
  } catch (err) {
    logger.error({ err, orderId, status }, "Failed to send status notification");
  }
}

async function sendLowStockAlert(alerts: string[]): Promise<void> {
  const owner = settings.ownerWhatsapp();
  if (!owner) return;
  try {
    await getMessenger().sendText(owner, `⚠️ Low stock alert:\n${alerts.join("\n")}`);
  } catch (err) {
    logger.error({ err }, "Failed to send low-stock alert");
  }
}

export function formatOrderSummary(order: OrderWithItems): string {
  const lines = order.items.map(
    (item) =>
      `${item.quantity} × ${item.product_name} — ${formatMoney(item.line_total_paise)}`
  );
  return (
    `✅ *Order #${order.id} confirmed* — ${settings.shopName()}\n` +
    lines.join("\n") +
    `\n────────────────\n*Total: ${formatMoney(order.total_paise)}*`
  );
}

export { FULFILMENT_TYPE };
