import * as productsRepo from "../db/products";
import { resolveProduct } from "../services/orderService";
import type { IncomingOrder } from "./types";

type Line = IncomingOrder["lines"][number];

/**
 * Caps order lines at what's actually in stock. Returns the adjusted lines and
 * one customer-facing notice per item that was cut (sold-out items are removed).
 * Lines that don't match a product are left alone — staff price those by hand.
 */
export function limitToStock<T extends Line>(lines: T[]): { lines: T[]; notices: string[] } {
  const stock = new Map<number, { name: string; available: number; left: number; short: boolean }>();
  const kept: T[] = [];

  for (const line of lines) {
    const found = resolveProduct(line.productRef, line.name);
    if (!found) {
      kept.push(line);
      continue;
    }
    let s = stock.get(found.id);
    if (!s) {
      // Re-read by id so the count is always current.
      const available = Math.max(0, productsRepo.getProduct(found.id)?.stock ?? 0);
      s = { name: found.name, available, left: available, short: false };
      stock.set(found.id, s);
    }
    const quantity = Math.min(line.quantity, s.left);
    if (quantity < line.quantity) s.short = true;
    s.left -= quantity;
    if (quantity > 0) kept.push({ ...line, quantity });
  }

  const notices = [...stock.values()]
    .filter((s) => s.short)
    .map((s) =>
      s.available > 0
        ? `⚠️ We have *${s.available} × ${s.name}* in stock — this is all we have at the moment. ` +
          `I've updated your order to ${s.available}.`
        : `😔 *${s.name}* is sold out at the moment, so I've taken it off your order.`
    );
  return { lines: kept, notices };
}
