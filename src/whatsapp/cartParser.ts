import { listProducts } from "../db/products";
import type { Product } from "../domain/types";
import type { IncomingOrder } from "./types";

/**
 * WhatsApp delivers a native catalogue cart as an "order" message. Depending on
 * the connector, the concrete product list may arrive already expanded, or as a
 * reference that must be fetched. This module normalizes whatever shape we get
 * into IncomingOrder lines, and also provides a text fallback so a customer can
 * simply type their order (Phase 2 "free-text ordering", useful for testing now).
 */

export interface RawOrderProduct {
  name?: string;
  quantity?: number;
  /** price per unit in the smallest currency unit (paise), if provided. */
  price1000?: number; // WhatsApp order products express price × 1000
  currency?: string;
  productId?: string;
}

/** Convert WhatsApp's native order products (price expressed ×1000) to lines. */
export function parseNativeOrder(products: RawOrderProduct[]): IncomingOrder["lines"] {
  return products
    .filter((p) => (p.quantity ?? 0) > 0 && (p.name || p.productId))
    .map((p) => ({
      productRef: p.productId,
      name: (p.name ?? "").trim() || `Item ${p.productId}`,
      quantity: p.quantity ?? 1,
      // WhatsApp encodes price as an integer of (currency units × 1000).
      // paise = (price1000 / 1000) rupees × 100 = price1000 / 10.
      unitPricePaise:
        p.price1000 != null ? Math.round(p.price1000 / 10) : undefined,
    }));
}

/**
 * Parse a free-text order against the live catalogue. Supports lines / commas
 * like: "2x Vanilla", "2 Vanilla", "Vanilla x2", "3 choco chip". Quantity
 * defaults to 1 when a known flavour is named with no number. Returns only
 * lines that matched a catalogue product.
 */
export function parseTextCart(text: string): IncomingOrder["lines"] {
  const catalogue = listProducts();
  if (catalogue.length === 0) return [];

  const chunks = text
    .split(/[\n,]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const lines: IncomingOrder["lines"] = [];
  for (const chunk of chunks) {
    const match = matchChunk(chunk, catalogue);
    if (match) lines.push(match);
  }
  return lines;
}

function matchChunk(
  chunk: string,
  catalogue: Product[]
): IncomingOrder["lines"][number] | null {
  const lower = chunk.toLowerCase();

  // Extract a quantity if present: "2x", "2 ", or "x2" / "* 2".
  let quantity = 1;
  const leading = lower.match(/^(\d+)\s*x?\s+/);
  const trailing = lower.match(/\s*[x*]\s*(\d+)$/);
  if (leading) quantity = parseInt(leading[1], 10);
  else if (trailing) quantity = parseInt(trailing[1], 10);

  // Strip the quantity tokens to isolate the product name.
  const namePart = lower
    .replace(/^(\d+)\s*x?\s+/, "")
    .replace(/\s*[x*]\s*(\d+)$/, "")
    .trim();
  if (!namePart) return null;

  // Prefer an exact (case-insensitive) name match, then a contains match.
  const exact = catalogue.find((p) => p.name.toLowerCase() === namePart);
  const partial =
    exact ??
    catalogue.find(
      (p) =>
        p.name.toLowerCase().includes(namePart) ||
        namePart.includes(p.name.toLowerCase())
    );
  if (!partial) return null;

  return {
    productRef: partial.sku,
    name: partial.name,
    quantity: quantity > 0 ? quantity : 1,
    unitPricePaise: partial.price_paise,
  };
}
