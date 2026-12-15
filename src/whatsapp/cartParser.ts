import { listProducts, getProductByItemNumber } from "../db/products";
import type { Product } from "../domain/types";
import type { IncomingOrder } from "./types";
import { allTokensPresent, bestMatches } from "./match";

type CartLine = IncomingOrder["lines"][number];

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
/**
 * Expands a chunk that is only item-number tokens separated by spaces (or
 * commas handled upstream) into several order lines: "54x5 32x3 3x24" →
 * item 54 ×5, item 32 ×3, item 3 ×24. Returns null if the chunk contains
 * anything other than N×Q tokens, so name orders like "2 vanilla" are untouched.
 */
function matchItemNumberList(chunk: string): CartLine[] | null {
  const lower = chunk.toLowerCase();
  if (!/^(?:\s*\d+\s*[x*×]\s*\d+\s*)+$/.test(lower)) return null;
  // Need at least two tokens here; a single one is handled by matchItemNumber.
  const tokens = lower.match(/\d+\s*[x*×]\s*\d+/g);
  if (!tokens || tokens.length < 2) return null;

  const out: CartLine[] = [];
  for (const t of tokens) {
    const m = t.match(/(\d+)\s*[x*×]\s*(\d+)/);
    if (!m) continue;
    const itemNo = parseInt(m[1], 10);
    const qty = parseInt(m[2], 10);
    const product = getProductByItemNumber(itemNo);
    if (product && product.is_active === 1 && qty > 0) {
      out.push({
        productRef: product.sku,
        name: product.name,
        quantity: qty,
        unitPricePaise: product.price_paise,
      });
    }
  }
  return out.length ? out : null;
}

export function parseTextCart(text: string): IncomingOrder["lines"] {
  const catalogue = listProducts();
  if (catalogue.length === 0) return [];

  // Split on newlines, commas, "and", "&", "+", "plus" so a single message like
  // "2 vanilla and 1 choco cone, 3 mango kulfi" becomes separate order lines.
  const chunks = text
    .split(/[\n,]+|\s+and\s+|\s*&\s*|\s*\+\s*|\s+plus\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const lines: CartLine[] = [];
  for (const chunk of chunks) {
    // Prefer explicit item-number orders like "item 2 x 5" / "#34 x3".
    const byItem = matchItemNumber(chunk);
    if (byItem) {
      lines.push(byItem);
      continue;
    }
    // Several space-separated number orders in one chunk: "54x5 32x3 3x24".
    const byItemList = matchItemNumberList(chunk);
    if (byItemList) {
      lines.push(...byItemList);
      continue;
    }
    const byName = matchChunk(chunk, catalogue);
    if (byName) lines.push(byName);
  }
  return lines;
}

/**
 * Matches "order by item number" phrasing and resolves it to a cart line.
 * Two accepted shapes:
 *
 *   1. Prefixed: `item 2 x 5`, `itm 2 x5`, `#34 x 3`, `no. 7`, `item 12`
 *      (quantity optional, defaults to 1).
 *   2. Bare:     `4 x 5`, `4x5`, `4 * 5`, `4×5`  →  item 4, quantity 5.
 *      The bare form REQUIRES a separator (x, asterisk or ×) and a second
 *      number, so it's never confused with a name order like "2 Vanilla".
 */
function matchItemNumber(chunk: string): CartLine | null {
  const lower = chunk.toLowerCase();

  // Prefixed form (quantity optional): "item 12", "#12 x 2", "no. 7".
  const prefixed = lower.match(/^(?:item|itm|no\.?|#)\s*(\d+)\s*(?:[x*×]\s*(\d+))?$/);
  // Bare "N x Q": separator between the two numbers — "12 x 2", "12x2".
  const bareX = lower.match(/^(\d+)\s*[x*×]\s*(\d+)$/);
  // Bare number, with or without a plain-space quantity — "12" (qty 1),
  // "12 2" (item 12 × 2). Customers read numbered menus and type just the
  // number, so this must resolve to the item, never a category or a size.
  const bareNum = lower.match(/^(\d+)(?:\s+(\d+))?$/);

  const m = prefixed ?? bareX ?? bareNum;
  if (!m) return null;

  const itemNo = parseInt(m[1], 10);
  const qty = m[2] ? parseInt(m[2], 10) : 1;
  const product = getProductByItemNumber(itemNo);
  if (!product || product.is_active !== 1) return null;
  return {
    productRef: product.sku,
    name: product.name,
    quantity: qty > 0 ? qty : 1,
    unitPricePaise: product.price_paise,
  };
}

function matchChunk(
  chunk: string,
  catalogue: Product[]
): IncomingOrder["lines"][number] | null {
  const lower = chunk.toLowerCase();

  // Extract a quantity if present: "2x", "2 ", "x2", or "… 2 pieces/pcs/nos".
  // Note: numbers attached to a unit (4l, 500ml, 1.5l, 125ml) are sizes, not
  // quantities, so those patterns are deliberately not treated as quantity.
  let quantity = 1;
  const leading = lower.match(/^(\d+)\s*x?\s+/);
  const trailingX = lower.match(/\s*[x*]\s*(\d+)$/);
  const trailingUnit = lower.match(/\s+(\d+)\s*(?:pieces?|pcs|nos|qty|packs?)\.?$/);
  if (leading) quantity = parseInt(leading[1], 10);
  else if (trailingX) quantity = parseInt(trailingX[1], 10);
  else if (trailingUnit) quantity = parseInt(trailingUnit[1], 10);

  // Strip the quantity tokens to isolate the product name.
  const namePart = lower
    .replace(/^(\d+)\s*x?\s+/, "")
    .replace(/\s*[x*]\s*(\d+)$/, "")
    .replace(/\s+(\d+)\s*(?:pieces?|pcs|nos|qty|packs?)\.?$/, "")
    .trim();
  if (!namePart) return null;
  // A bare number is an item-number lookup (handled upstream), never a name:
  // guard against "12" fuzzy-matching a size like "125ml" or "1" matching "1L".
  // Also ignore a single stray character, which would otherwise substring-match.
  if (/^\d+$/.test(namePart) || namePart.length < 2) return null;

  // 1) Exact name, then a plain contains match.
  const exact = catalogue.find((p) => p.name.toLowerCase() === namePart);
  let match =
    exact ??
    catalogue.find(
      (p) =>
        p.name.toLowerCase().includes(namePart) ||
        namePart.includes(p.name.toLowerCase())
    );

  // 2) Token-overlap: every meaningful word the customer typed is in the name
  //    ("belgian choco" → "Belgian Chocolate"). Prefer the most generic (shortest).
  if (!match) {
    const candidates = catalogue
      .filter((p) => allTokensPresent(namePart, p.name))
      .sort((a, b) => a.name.length - b.name.length);
    if (candidates.length) match = candidates[0];
  }

  if (!match) return null;

  return {
    productRef: match.sku,
    name: match.name,
    quantity: quantity > 0 ? quantity : 1,
    unitPricePaise: match.price_paise,
  };
}

/** Closest catalogue items to a free-text phrase, for "did you mean…" replies. */
export function suggestProducts(text: string, limit = 4): Product[] {
  const catalogue = listProducts();
  if (catalogue.length === 0) return [];
  // Strip a leading quantity so "3 choclate" suggests on "choclate".
  const phrase = text.replace(/^\s*\d+\s*x?\s+/i, "").replace(/\s*[x*]\s*\d+$/i, "").trim();
  return bestMatches(phrase || text, catalogue, limit);
}
