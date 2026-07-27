import { getProductBySku, createProduct, updateProduct } from "../db/products";
import { rupeesToPaise } from "../utils/money";
import { logger } from "../utils/logger";

const DEFAULT_STOCK = 100;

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
}

/**
 * Parses bulk-import text. One product per line as `Name | Price | Stock`
 * (Stock optional). Commas are also accepted as separators. Blank lines and
 * lines starting with `#` are ignored. Returns parsed rows plus any errors.
 */
export function parseRows(text: string): { rows: ParsedRow[]; errors: string[] } {
  const rows: ParsedRow[] = [];
  const errors: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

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
    });
  }

  return { rows, errors };
}

/**
 * Imports products from bulk text. Idempotent: a product whose SKU already
 * exists has its name and price updated (stock is left untouched so you don't
 * clobber counts on a re-import); new SKUs are created with the given stock.
 */
export function importCatalogue(text: string): ImportResult {
  const { rows, errors } = parseRows(text);
  const result: ImportResult = { created: 0, updated: 0, errors };
  const usedSku = new Set<string>();

  for (const row of rows) {
    let sku = skuFromName(row.name);
    let base = sku;
    let n = 2;
    while (usedSku.has(sku)) sku = `${base}-${n++}`;
    usedSku.add(sku);

    const existing = getProductBySku(sku);
    if (existing) {
      updateProduct(existing.id, {
        name: row.name,
        price_paise: row.price_paise,
        is_active: true,
      });
      result.updated += 1;
    } else {
      createProduct({
        sku,
        name: row.name,
        price_paise: row.price_paise,
        stock: row.stock,
      });
      result.created += 1;
    }
  }

  logger.info(
    { created: result.created, updated: result.updated, errors: result.errors.length },
    "Catalogue import"
  );
  return result;
}
