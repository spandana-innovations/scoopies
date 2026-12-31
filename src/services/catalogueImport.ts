import { getDb } from "../db";
import {
  getProductBySku,
  createProduct,
  updateProduct,
  listProducts,
} from "../db/products";
import { rupeesToPaise } from "../utils/money";
import { logger } from "../utils/logger";
import { PRODUCT_IMAGES } from "../data/productImages";
import { IDEAL_CATALOGUE_CSV } from "../data/idealCatalogue";

const DEFAULT_STOCK = 50;

export interface ImportResult {
  created: number;
  updated: number;
  errors: string[];
}

/** Turns a product name into a stable, unique-ish SKU. */
export function skuFromName(name: string): string {
  return (
    name
      .toUpperCase()
      .replace(/&/g, " AND ")
      .replace(/\+/g, " PLUS ")
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "ITEM"
  );
}

interface ParsedRow {
  name: string;
  price_paise: number;
  stock: number;
  category: string;
}

/**
 * Parses bulk-import text. One product per line as `Name | Price | Stock`
 * (Stock optional; commas also accepted). Lines starting with `#` are section
 * headers — their text (minus decoration) becomes the category for the products
 * that follow. Blank lines are ignored.
 */
export function parseRows(text: string): { rows: ParsedRow[]; errors: string[] } {
  const rows: ParsedRow[] = [];
  const errors: string[] = [];
  let category = "Other";

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const label = line.replace(/^#+\s*/, "").replace(/─+/g, "").trim();
      if (label) category = label;
      continue;
    }

    const parts = line.split(/\s*[|,]\s*/);
    const name = (parts[0] ?? "").trim();
    const priceRaw = (parts[1] ?? "").replace(/[^0-9.]/g, "");
    const price = parseFloat(priceRaw);
    const stockRaw = (parts[2] ?? "").trim();
    const stock = stockRaw === "" ? DEFAULT_STOCK : parseInt(stockRaw, 10);

    if (!name || !Number.isFinite(price)) {
      errors.push(`Couldn't read: "${line}"`);
      continue;
    }
    rows.push({
      name,
      price_paise: rupeesToPaise(price),
      stock: Number.isFinite(stock) ? stock : DEFAULT_STOCK,
      category,
    });
  }

  return { rows, errors };
}

/**
 * Imports products from bulk text. Idempotent: existing SKUs get name / price /
 * category / menu-position updates (stock is preserved); new SKUs are created.
 * Item numbers and sort order follow the order of the list (so the dashboard and
 * WhatsApp menu match the printed menu). Runs in a transaction with a two-pass
 * numbering scheme (temporary negatives) so the unique item-number index never
 * collides mid-update.
 */
export function importCatalogue(text: string): ImportResult {
  const { rows, errors } = parseRows(text);
  const result: ImportResult = { created: 0, updated: 0, errors };
  const db = getDb();

  // Resolve unique SKUs up front (same order as the list).
  const used = new Set<string>();
  const resolved = rows.map((row) => {
    let sku = skuFromName(row.name);
    const base = sku;
    let n = 2;
    while (used.has(sku)) sku = `${base}-${n++}`;
    used.add(sku);
    return { ...row, sku };
  });

  const run = db.transaction(() => {
    // Pass 1: create/update core fields, parking item_number at a temporary
    // negative value so it can't clash with existing positive numbers.
    resolved.forEach((row, i) => {
      const image = PRODUCT_IMAGES[row.name];
      const existing = getProductBySku(row.sku);
      if (existing) {
        updateProduct(existing.id, {
          name: row.name,
          price_paise: row.price_paise,
          is_active: true,
          category: row.category,
          sort_order: i + 1,
          item_number: -(i + 1),
          // Only fill from the map; never wipe an image a staff member set.
          ...(image && !existing.image_url ? { image_url: image } : {}),
        });
        result.updated += 1;
      } else {
        createProduct({
          sku: row.sku,
          name: row.name,
          price_paise: row.price_paise,
          stock: row.stock,
          category: row.category,
          sort_order: i + 1,
          item_number: -(i + 1),
          image_url: image ?? null,
        });
        result.created += 1;
      }
    });
    // Pass 2: flip to the final positive item numbers.
    resolved.forEach((row, i) => {
      const p = getProductBySku(row.sku);
      if (p) updateProduct(p.id, { item_number: i + 1 });
    });
  });

  run();

  logger.info(
    { created: result.created, updated: result.updated, errors: result.errors.length },
    "Catalogue import"
  );
  return result;
}

/**
 * Boot-time split of the old combined "Sundaes & Novelties" category, so live
 * databases get a Sundaes category without a re-import. Item numbers, prices
 * and stock are untouched, and it's a no-op once the old category is gone.
 */
export function splitSundaesCategory(): number {
  const old = listProducts(true).filter((p) => p.category === "Sundaes & Novelties");
  for (const p of old) {
    updateProduct(p.id, { category: /sundae/i.test(p.name) ? "Sundaes" : "Novelties" });
  }
  if (old.length > 0) logger.info({ moved: old.length }, "Split Sundaes into its own category");
  return old.length;
}

/**
 * Boot-time repair: fills in category / item number / image for existing
 * products that were loaded before those columns existed, by matching their
 * name against the bundled Ideal catalogue. Only fills MISSING fields, so it
 * never overrides staff edits. This means numbers and categories show up after
 * a redeploy without anyone having to re-import.
 */
export function backfillCatalogueMeta(): number {
  const { rows } = parseRows(IDEAL_CATALOGUE_CSV);
  const meta = new Map<string, { category: string; pos: number }>();
  rows.forEach((r, i) => meta.set(r.name.toLowerCase(), { category: r.category, pos: i + 1 }));

  const taken = new Set<number>();
  for (const p of listProducts(true)) {
    if (p.item_number != null) taken.add(p.item_number);
  }

  let fixed = 0;
  for (const p of listProducts(true)) {
    const m = meta.get(p.name.toLowerCase());
    const img = PRODUCT_IMAGES[p.name];
    const patch: Parameters<typeof updateProduct>[1] = {};

    if (p.item_number == null && m && !taken.has(m.pos)) {
      patch.item_number = m.pos;
      patch.sort_order = m.pos;
      taken.add(m.pos);
    }
    if ((!p.category || p.category === "Other") && m) patch.category = m.category;
    if (!p.image_url && img) patch.image_url = img;

    if (Object.keys(patch).length > 0) {
      try {
        updateProduct(p.id, patch);
        fixed += 1;
      } catch {
        /* skip on any unique-index race */
      }
    }
  }
  if (fixed > 0) logger.info({ fixed }, "Backfilled catalogue metadata");
  return fixed;
}
