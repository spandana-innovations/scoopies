import { getDb } from "./index";
import { normalizePhone } from "../utils/phone";
import type { Customer } from "../domain/types";

export function getCustomer(waId: string): Customer | undefined {
  return getDb()
    .prepare("SELECT * FROM customers WHERE wa_id = ?")
    .get(waId) as Customer | undefined;
}

/** Insert a bare contact row the first time we see a number (keeps a saved name). */
export function touchCustomer(waId: string, name?: string | null): void {
  if (!getCustomer(waId)) {
    getDb()
      .prepare("INSERT INTO customers (wa_id, name) VALUES (?, ?)")
      .run(waId, name ?? null);
  }
}

export function setProfilePic(waId: string, url: string): void {
  getDb()
    .prepare(
      "UPDATE customers SET profile_pic_url = ?, updated_at = datetime('now') WHERE wa_id = ?"
    )
    .run(url, waId);
}

/** Remember the exact WhatsApp jid to reply to (so replies reach @lid chats). */
export function setChatJid(waId: string, jid: string): void {
  getDb()
    .prepare("UPDATE customers SET chat_jid = ? WHERE wa_id = ? AND (chat_jid IS NULL OR chat_jid != ?)")
    .run(jid, waId, jid);
}

/**
 * Creates or updates a customer profile. Only provided (non-undefined) fields
 * overwrite; this lets us remember a returning customer's name/email/address so
 * next time they only need to confirm.
 */
export function upsertCustomer(input: {
  wa_id: string;
  name?: string | null;
  email?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  contact_phone?: string | null;
  incrementOrders?: boolean;
}): Customer {
  const db = getDb();
  const existing = getCustomer(input.wa_id);
  if (!existing) {
    db.prepare(
      `INSERT INTO customers (wa_id, name, email, address, latitude, longitude, contact_phone, orders_count)
       VALUES (@wa_id, @name, @email, @address, @latitude, @longitude, @contact_phone, @orders_count)`
    ).run({
      wa_id: input.wa_id,
      name: input.name ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      contact_phone: input.contact_phone ?? null,
      orders_count: input.incrementOrders ? 1 : 0,
    });
  } else {
    db.prepare(
      `UPDATE customers SET
         name = @name, email = @email, address = @address,
         latitude = @latitude, longitude = @longitude, contact_phone = @contact_phone,
         orders_count = orders_count + @inc,
         updated_at = datetime('now')
       WHERE wa_id = @wa_id`
    ).run({
      wa_id: input.wa_id,
      name: input.name !== undefined ? input.name : existing.name,
      email: input.email !== undefined ? input.email : existing.email,
      address: input.address !== undefined ? input.address : existing.address,
      latitude: input.latitude !== undefined ? input.latitude : existing.latitude,
      longitude: input.longitude !== undefined ? input.longitude : existing.longitude,
      contact_phone:
        input.contact_phone !== undefined ? input.contact_phone : existing.contact_phone,
      inc: input.incrementOrders ? 1 : 0,
    });
  }
  return getCustomer(input.wa_id)!;
}

/** Quick lookup for the New order form: by part of a phone number, or by name. */
export function searchCustomers(query: string, limit = 8): Customer[] {
  const q = query.trim();
  // "+91 98450-12345" and "098450 12345" should both find 919845012345.
  const digits = /^[\d\s+()\-]+$/.test(q) ? q.replace(/\D/g, "").replace(/^0+/, "") : "";
  const where = digits
    ? "WHERE wa_id LIKE @like OR contact_phone LIKE @like"
    : q
      ? "WHERE name LIKE @like"
      : "";
  return getDb()
    .prepare(`SELECT * FROM customers ${where} ORDER BY updated_at DESC, wa_id LIMIT @limit`)
    .all({ like: `%${digits || q}%`, limit }) as Customer[];
}

/**
 * The one existing customer with this phone number, with or without the country
 * code. Returns undefined when there's no match or it's ambiguous.
 */
export function findCustomerByPhone(phone: string): Customer | undefined {
  const digits = normalizePhone(phone);
  const exact = getCustomer(digits);
  if (exact) return exact;
  const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
  if (local.length !== 10) return undefined;
  const byChat = getCustomer(local); // saved without 91 by older versions
  if (byChat) return byChat;
  const byContact = getDb()
    .prepare("SELECT * FROM customers WHERE contact_phone IN (?, ?, ?) LIMIT 2")
    .all(local, `91${local}`, `0${local}`) as Customer[];
  return byContact.length === 1 ? byContact[0] : undefined;
}

export interface CustomerRow extends Customer {
  spent_paise: number;
  last_order_at: string | null;
}

/** Customer list for the CRM page, with total spend and last-order time. */
export function listCustomers(opts?: { q?: string; sort?: string }): CustomerRow[] {
  const sortMap: Record<string, string> = {
    recent: "COALESCE(last_order_at, c.updated_at) DESC",
    spend: "spent_paise DESC",
    orders: "c.orders_count DESC",
    name: "c.name COLLATE NOCASE ASC",
  };
  const orderBy = sortMap[opts?.sort ?? "recent"] ?? sortMap.recent;
  const q = (opts?.q ?? "").trim();
  const where = q ? "WHERE c.name LIKE @like OR c.wa_id LIKE @like OR c.email LIKE @like" : "";
  return getDb()
    .prepare(
      `SELECT c.*,
         COALESCE((SELECT SUM(total_paise) FROM orders o
                   WHERE o.customer_wa_id = c.wa_id AND o.paid_at IS NOT NULL AND o.status != 'cancelled'), 0) AS spent_paise,
         (SELECT MAX(created_at) FROM orders o WHERE o.customer_wa_id = c.wa_id) AS last_order_at
       FROM customers c
       ${where}
       ORDER BY ${orderBy}
       LIMIT 300`
    )
    .all({ like: `%${q}%` }) as CustomerRow[];
}

/** All orders for one customer (newest first). */
export function customerOrders(waId: string) {
  return getDb()
    .prepare("SELECT * FROM orders WHERE customer_wa_id = ? ORDER BY created_at DESC LIMIT 100")
    .all(waId) as import("../domain/types").Order[];
}
