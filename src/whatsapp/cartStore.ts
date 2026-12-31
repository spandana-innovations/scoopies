import type { IncomingOrder } from "./types";

type CartLine = IncomingOrder["lines"][number] & { unitPricePaise: number };

/**
 * In-memory per-customer carts for the WhatsApp ordering flow. A cart holds the
 * items a customer has added but not yet confirmed; it becomes an order only
 * when they reply CONFIRM. Kept in memory (not the DB) because carts are short
 * lived — a container restart simply clears any un-confirmed carts.
 */
const carts = new Map<string, CartLine[]>();

export function getCart(customerWaId: string): CartLine[] {
  return carts.get(customerWaId) ?? [];
}

export function addToCart(
  customerWaId: string,
  lines: IncomingOrder["lines"]
): CartLine[] {
  const cart = carts.get(customerWaId) ?? [];
  for (const line of lines) {
    const match = cart.find(
      (c) =>
        (c.productRef && line.productRef && c.productRef === line.productRef) ||
        c.name.toLowerCase() === line.name.toLowerCase()
    );
    if (match) {
      match.quantity += line.quantity;
    } else {
      cart.push({ ...line, unitPricePaise: line.unitPricePaise ?? 0 });
    }
  }
  carts.set(customerWaId, cart);
  return cart;
}

/** Replace a customer's cart (e.g. after capping quantities to stock). */
export function setCart(customerWaId: string, lines: CartLine[]): void {
  if (lines.length) carts.set(customerWaId, lines);
  else carts.delete(customerWaId);
}

export function clearCart(customerWaId: string): void {
  carts.delete(customerWaId);
}

export function cartTotalPaise(cart: CartLine[]): number {
  return cart.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0);
}
