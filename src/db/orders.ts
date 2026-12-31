import { getDb } from "./index";
import {
  ORDER_STATUS,
  type FulfilmentType,
  type Order,
  type OrderItem,
  type OrderStatus,
  type OrderWithItems,
} from "../domain/types";

interface NewOrderItem {
  product_id: number | null;
  product_name: string;
  unit_price_paise: number;
  quantity: number;
}

export function createOrder(input: {
  customer_wa_id: string;
  customer_name?: string | null;
  customer_email?: string | null;
  contact_phone?: string | null;
  items: NewOrderItem[];
  note?: string | null;
  fulfilment_type?: FulfilmentType | null;
  delivery_address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  payment_method?: string | null;
}): OrderWithItems {
  const db = getDb();

  const insertOrder = db.prepare(
    `INSERT INTO orders
       (customer_wa_id, customer_name, customer_email, contact_phone, status, total_paise, note,
        fulfilment_type, delivery_address, latitude, longitude, payment_method)
     VALUES
       (@customer_wa_id, @customer_name, @customer_email, @contact_phone, @status, 0, @note,
        @fulfilment_type, @delivery_address, @latitude, @longitude, @payment_method)`
  );
  const insertItem = db.prepare(
    `INSERT INTO order_items
       (order_id, product_id, product_name, unit_price_paise, quantity, line_total_paise)
     VALUES (@order_id, @product_id, @product_name, @unit_price_paise, @quantity, @line_total_paise)`
  );

  const tx = db.transaction(() => {
    const info = insertOrder.run({
      customer_wa_id: input.customer_wa_id,
      customer_name: input.customer_name ?? null,
      customer_email: input.customer_email ?? null,
      contact_phone: input.contact_phone ?? null,
      status: ORDER_STATUS.PENDING_PAYMENT,
      note: input.note ?? null,
      fulfilment_type: input.fulfilment_type ?? null,
      delivery_address: input.delivery_address ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      payment_method: input.payment_method ?? null,
    });
    const orderId = Number(info.lastInsertRowid);

    let total = 0;
    for (const item of input.items) {
      const lineTotal = item.unit_price_paise * item.quantity;
      total += lineTotal;
      insertItem.run({
        order_id: orderId,
        product_id: item.product_id,
        product_name: item.product_name,
        unit_price_paise: item.unit_price_paise,
        quantity: item.quantity,
        line_total_paise: lineTotal,
      });
    }

    db.prepare(
      "UPDATE orders SET total_paise = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(total, orderId);

    return orderId;
  });

  const orderId = tx();
  return getOrderWithItems(orderId)!;
}

/** Tag a new order as coming from Swiggy; a given total replaces the menu-price sum. */
export function markSwiggy(
  id: number,
  opts: { externalRef: string; aggregatorId: string | null; totalPaise: number | null }
): void {
  getDb()
    .prepare(
      `UPDATE orders SET source = 'swiggy', external_ref = @ref, aggregator_id = @agg,
         total_paise = COALESCE(@total, total_paise) WHERE id = @id`
    )
    .run({ id, ref: opts.externalRef, agg: opts.aggregatorId, total: opts.totalPaise });
}

export function linkAggregator(id: number, aggregatorId: string): void {
  getDb().prepare("UPDATE orders SET aggregator_id = ? WHERE id = ?").run(aggregatorId, id);
}

export function setSyncError(id: number, message: string | null): void {
  getDb().prepare("UPDATE orders SET sync_error = ? WHERE id = ?").run(message, id);
}

/** Find a Swiggy order by UrbanPiper's id first, then by Swiggy's order number. */
export function findSwiggyOrder(by: { aggregatorId?: string | null; externalRef?: string | null }): Order | undefined {
  const find = (column: "aggregator_id" | "external_ref", value: string) =>
    getDb().prepare(`SELECT * FROM orders WHERE source = 'swiggy' AND ${column} = ?`).get(value) as Order | undefined;
  return (
    (by.aggregatorId ? find("aggregator_id", by.aggregatorId) : undefined) ??
    (by.externalRef ? find("external_ref", by.externalRef) : undefined)
  );
}

/** Save the Razorpay payment-link URL for an order. */
export function setPaymentLink(id: number, url: string): void {
  getDb()
    .prepare("UPDATE orders SET payment_link_url = ?, updated_at = datetime('now') WHERE id = ?")
    .run(url, id);
}

/** Record how an order was paid (method, gateway ref, invoice number). */
/**
 * Stamps stock_committed_at the first time an order's stock is deducted.
 * Idempotent: only sets it when still null, so callers can't double-deduct.
 * Returns true if this call did the stamping (i.e. the caller should deduct).
 */
export function markStockCommitted(id: number): boolean {
  const info = getDb()
    .prepare(
      `UPDATE orders SET stock_committed_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ? AND stock_committed_at IS NULL`
    )
    .run(id);
  return info.changes > 0;
}

/** Permanently delete an order and its line items. */
export function deleteOrderRow(id: number): void {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM order_items WHERE order_id = ?").run(id);
    db.prepare("DELETE FROM orders WHERE id = ?").run(id);
  });
  tx();
}

/** Replace an order's line items and recompute its total. Used by order editing. */
export function setOrderItems(
  id: number,
  items: {
    product_id: number | null;
    product_name: string;
    unit_price_paise: number;
    quantity: number;
  }[]
): void {
  const db = getDb();
  const insertItem = db.prepare(
    `INSERT INTO order_items
       (order_id, product_id, product_name, unit_price_paise, quantity, line_total_paise)
     VALUES (@order_id, @product_id, @product_name, @unit_price_paise, @quantity, @line_total_paise)`
  );
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM order_items WHERE order_id = ?").run(id);
    let total = 0;
    for (const it of items) {
      if (it.quantity <= 0) continue;
      const lineTotal = it.unit_price_paise * it.quantity;
      total += lineTotal;
      insertItem.run({
        order_id: id,
        product_id: it.product_id,
        product_name: it.product_name,
        unit_price_paise: it.unit_price_paise,
        quantity: it.quantity,
        line_total_paise: lineTotal,
      });
    }
    db.prepare(
      "UPDATE orders SET total_paise = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(total, id);
  });
  tx();
}

/** Update an order's customer-facing contact details. */
export function updateOrderCustomer(
  id: number,
  fields: { name?: string | null; contactPhone?: string | null; deliveryAddress?: string | null }
): void {
  getDb()
    .prepare(
      `UPDATE orders SET
         customer_name  = COALESCE(@name, customer_name),
         contact_phone  = COALESCE(@phone, contact_phone),
         delivery_address = COALESCE(@addr, delivery_address),
         updated_at = datetime('now')
       WHERE id = @id`
    )
    .run({
      id,
      name: fields.name ?? null,
      phone: fields.contactPhone ?? null,
      addr: fields.deliveryAddress ?? null,
    });
}

/** Record a deleted order in the audit log (call before deleteOrderRow). */
export function recordDeletedOrder(
  order: OrderWithItems,
  deletedBy: string | null
): void {
  getDb()
    .prepare(
      `INSERT INTO deleted_orders (order_id, snapshot, total_paise, customer, deleted_by)
       VALUES (@order_id, @snapshot, @total, @customer, @by)`
    )
    .run({
      order_id: order.id,
      snapshot: JSON.stringify(order),
      total: order.total_paise,
      customer: order.customer_name || order.customer_wa_id,
      by: deletedBy,
    });
}

export interface DeletedOrderRow {
  id: number;
  order_id: number;
  snapshot: string;
  total_paise: number;
  customer: string | null;
  deleted_by: string | null;
  deleted_at: string;
}

/** List audit rows for deleted orders (most recent first). */
export function listDeletedOrders(limit = 100): DeletedOrderRow[] {
  return getDb()
    .prepare("SELECT * FROM deleted_orders ORDER BY id DESC LIMIT ?")
    .all(limit) as DeletedOrderRow[];
}

export function recordPayment(
  id: number,
  opts: { method?: string | null; ref?: string | null; invoiceNo?: string | null }
): void {
  getDb()
    .prepare(
      `UPDATE orders SET
         payment_method = COALESCE(@method, payment_method),
         payment_ref = COALESCE(@ref, payment_ref),
         invoice_no = COALESCE(@invoiceNo, invoice_no),
         updated_at = datetime('now')
       WHERE id = @id`
    )
    .run({ id, method: opts.method ?? null, ref: opts.ref ?? null, invoiceNo: opts.invoiceNo ?? null });
}

/** Store the chosen delivery provider, fee and tracking link for an order. */
export function setDelivery(
  id: number,
  opts: { provider?: string | null; feePaise?: number | null; trackingUrl?: string | null }
): void {
  getDb()
    .prepare(
      `UPDATE orders SET
         delivery_provider = COALESCE(@provider, delivery_provider),
         delivery_fee_paise = COALESCE(@fee, delivery_fee_paise),
         delivery_tracking_url = COALESCE(@url, delivery_tracking_url),
         updated_at = datetime('now')
       WHERE id = @id`
    )
    .run({
      id,
      provider: opts.provider ?? null,
      fee: opts.feePaise ?? null,
      url: opts.trackingUrl ?? null,
    });
}

/** Find an order by its Razorpay reference id (ORDER<id>). */
export function findByReference(reference: string): Order | undefined {
  const m = /^ORDER(\d+)$/.exec(reference);
  if (!m) return undefined;
  return getOrder(parseInt(m[1], 10));
}

export function getOrder(id: number): Order | undefined {
  return getDb().prepare("SELECT * FROM orders WHERE id = ?").get(id) as
    | Order
    | undefined;
}

export function getOrderItems(orderId: number): OrderItem[] {
  return getDb()
    .prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id")
    .all(orderId) as OrderItem[];
}

export function getOrderWithItems(id: number): OrderWithItems | undefined {
  const order = getDb()
    .prepare(
      `SELECT o.*, ds.name AS delivery_staff_name
       FROM orders o
       LEFT JOIN delivery_staff ds ON ds.id = o.delivery_staff_id
       WHERE o.id = ?`
    )
    .get(id) as (Order & { delivery_staff_name: string | null }) | undefined;
  if (!order) return undefined;
  return { ...order, items: getOrderItems(id) };
}

export function listOrders(filter?: {
  status?: OrderStatus | OrderStatus[];
  paymentMethod?: string;
  source?: "shop" | "swiggy";
  limit?: number;
}): OrderWithItems[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filter?.status) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
    clauses.push(`o.status IN (${statuses.map(() => "?").join(",")})`);
    params.push(...statuses);
  }

  if (filter?.source) {
    clauses.push("o.source = ?");
    params.push(filter.source);
  }

  if (filter?.paymentMethod) {
    clauses.push("o.payment_method = ?");
    params.push(filter.paymentMethod);
  }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = filter?.limit ? `LIMIT ${filter.limit}` : "";

  const orders = db
    .prepare(
      `SELECT o.*, ds.name AS delivery_staff_name
       FROM orders o
       LEFT JOIN delivery_staff ds ON ds.id = o.delivery_staff_id
       ${where}
       ORDER BY o.created_at DESC
       ${limit}`
    )
    .all(...params) as (Order & { delivery_staff_name: string | null })[];

  return orders.map((o) => ({ ...o, items: getOrderItems(o.id) }));
}

export function updateOrderStatus(
  id: number,
  status: OrderStatus,
  extra?: { paid?: boolean; completed?: boolean }
): void {
  const db = getDb();
  db.prepare(
    `UPDATE orders SET
       status = @status,
       paid_at = CASE WHEN @setPaid = 1 THEN datetime('now') ELSE paid_at END,
       completed_at = CASE WHEN @setCompleted = 1 THEN datetime('now') ELSE completed_at END,
       updated_at = datetime('now')
     WHERE id = @id`
  ).run({
    id,
    status,
    setPaid: extra?.paid ? 1 : 0,
    setCompleted: extra?.completed ? 1 : 0,
  });
}

export function setFulfilment(
  id: number,
  fulfilment: FulfilmentType,
  opts?: { deliveryAddress?: string | null; deliveryStaffId?: number | null }
): void {
  getDb()
    .prepare(
      `UPDATE orders SET
         fulfilment_type = @fulfilment,
         delivery_address = @deliveryAddress,
         delivery_staff_id = @deliveryStaffId,
         updated_at = datetime('now')
       WHERE id = @id`
    )
    .run({
      id,
      fulfilment,
      deliveryAddress: opts?.deliveryAddress ?? null,
      deliveryStaffId: opts?.deliveryStaffId ?? null,
    });
}

export function assignDeliveryStaff(id: number, staffId: number | null): void {
  getDb()
    .prepare(
      "UPDATE orders SET delivery_staff_id = ?, updated_at = datetime('now') WHERE id = ?"
    )
    .run(staffId, id);
}

/** Simple dashboard counters. */
export function orderCounts(): Record<string, number> {
  const rows = getDb()
    .prepare("SELECT status, COUNT(*) AS n FROM orders GROUP BY status")
    .all() as { status: string; n: number }[];
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

/** Search / filter orders for the archive page. */
export function searchOrders(opts: {
  q?: string;
  status?: OrderStatus;
  limit?: number;
}): OrderWithItems[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (opts.status) {
    clauses.push("o.status = ?");
    params.push(opts.status);
  }
  const q = (opts.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) {
      clauses.push("(o.id = ? OR o.customer_wa_id LIKE ? OR o.customer_name LIKE ? OR o.external_ref LIKE ?)");
      params.push(Number(q), `%${q}%`, `%${q}%`, `%${q}%`);
    } else {
      clauses.push("(o.customer_name LIKE ? OR o.customer_email LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = opts.limit ?? 200;
  const orders = db
    .prepare(
      `SELECT o.*, ds.name AS delivery_staff_name
       FROM orders o LEFT JOIN delivery_staff ds ON ds.id = o.delivery_staff_id
       ${where} ORDER BY o.created_at DESC LIMIT ${limit}`
    )
    .all(...params) as (Order & { delivery_staff_name: string | null })[];
  return orders.map((o) => ({ ...o, items: getOrderItems(o.id) }));
}
