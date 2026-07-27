import { getDb } from "./index";
import type { Customer } from "../domain/types";

export function getCustomer(waId: string): Customer | undefined {
  return getDb()
    .prepare("SELECT * FROM customers WHERE wa_id = ?")
    .get(waId) as Customer | undefined;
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
  incrementOrders?: boolean;
}): Customer {
  const db = getDb();
  const existing = getCustomer(input.wa_id);
  if (!existing) {
    db.prepare(
      `INSERT INTO customers (wa_id, name, email, address, latitude, longitude, orders_count)
       VALUES (@wa_id, @name, @email, @address, @latitude, @longitude, @orders_count)`
    ).run({
      wa_id: input.wa_id,
      name: input.name ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      orders_count: input.incrementOrders ? 1 : 0,
    });
  } else {
    db.prepare(
      `UPDATE customers SET
         name = @name, email = @email, address = @address,
         latitude = @latitude, longitude = @longitude,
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
      inc: input.incrementOrders ? 1 : 0,
    });
  }
  return getCustomer(input.wa_id)!;
}
