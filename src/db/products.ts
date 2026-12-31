import { getDb } from "./index";
import type { Product, ProductGroup } from "../domain/types";

const MENU_ORDER = "sort_order, item_number, name";

export function listProducts(includeInactive = false): Product[] {
  const db = getDb();
  const sql = includeInactive
    ? `SELECT * FROM products ORDER BY ${MENU_ORDER}`
    : `SELECT * FROM products WHERE is_active = 1 ORDER BY ${MENU_ORDER}`;
  return db.prepare(sql).all() as Product[];
}

/**
 * Products grouped by category, preserving menu order. A category appears once,
 * at its first item's position, even if its items aren't adjacent in the menu
 * (e.g. a sundae added later still joins the Sundaes group).
 */
export function listProductGroups(includeInactive = false): ProductGroup[] {
  const groups: ProductGroup[] = [];
  const byCategory = new Map<string, ProductGroup>();
  for (const p of listProducts(includeInactive)) {
    let group = byCategory.get(p.category);
    if (!group) {
      group = { category: p.category, items: [] };
      byCategory.set(p.category, group);
      groups.push(group);
    }
    group.items.push(p);
  }
  return groups;
}

/** Active products with fewer than `threshold` in stock, lowest first. */
export function listLowStock(threshold: number): Product[] {
  return getDb()
    .prepare(`SELECT * FROM products WHERE is_active = 1 AND stock < ? ORDER BY stock, ${MENU_ORDER}`)
    .all(threshold) as Product[];
}

export function getProduct(id: number): Product | undefined {
  return getDb().prepare("SELECT * FROM products WHERE id = ?").get(id) as
    | Product
    | undefined;
}

export function getProductBySku(sku: string): Product | undefined {
  return getDb()
    .prepare("SELECT * FROM products WHERE sku = ? COLLATE NOCASE")
    .get(sku) as Product | undefined;
}

export function getProductByItemNumber(n: number): Product | undefined {
  return getDb()
    .prepare("SELECT * FROM products WHERE item_number = ?")
    .get(n) as Product | undefined;
}

/** Best-effort lookup by name (case-insensitive, trimmed). Used for cart matching. */
export function findProductByName(name: string): Product | undefined {
  return getDb()
    .prepare(
      "SELECT * FROM products WHERE name = ? COLLATE NOCASE AND is_active = 1"
    )
    .get(name.trim()) as Product | undefined;
}

function nextOrdinals(): { item: number; sort: number } {
  const row = getDb()
    .prepare(
      "SELECT COALESCE(MAX(item_number),0) AS mi, COALESCE(MAX(sort_order),0) AS ms FROM products"
    )
    .get() as { mi: number; ms: number };
  return { item: row.mi + 1, sort: row.ms + 1 };
}

export function createProduct(input: {
  sku: string;
  name: string;
  description?: string | null;
  price_paise: number;
  stock?: number;
  is_active?: boolean;
  category?: string;
  sort_order?: number;
  item_number?: number | null;
  image_url?: string | null;
}): Product {
  const db = getDb();
  const next = nextOrdinals();
  const info = db
    .prepare(
      `INSERT INTO products
         (sku, name, description, price_paise, stock, is_active, category, sort_order, item_number, image_url)
       VALUES
         (@sku, @name, @description, @price_paise, @stock, @is_active, @category, @sort_order, @item_number, @image_url)`
    )
    .run({
      sku: input.sku,
      name: input.name,
      description: input.description ?? null,
      price_paise: input.price_paise,
      stock: input.stock ?? 0,
      is_active: input.is_active === false ? 0 : 1,
      category: input.category ?? "Other",
      sort_order: input.sort_order ?? next.sort,
      item_number: input.item_number ?? next.item,
      image_url: input.image_url ?? null,
    });
  return getProduct(Number(info.lastInsertRowid))!;
}

export function updateProduct(
  id: number,
  fields: Partial<{
    name: string;
    description: string | null;
    price_paise: number;
    stock: number;
    is_active: boolean;
    category: string;
    sort_order: number;
    item_number: number | null;
    image_url: string | null;
  }>
): Product | undefined {
  const db = getDb();
  const existing = getProduct(id);
  if (!existing) return undefined;

  db.prepare(
    `UPDATE products SET
       name = @name,
       description = @description,
       price_paise = @price_paise,
       stock = @stock,
       is_active = @is_active,
       category = @category,
       sort_order = @sort_order,
       item_number = @item_number,
       image_url = @image_url,
       updated_at = datetime('now')
     WHERE id = @id`
  ).run({
    id,
    name: fields.name ?? existing.name,
    description:
      fields.description !== undefined ? fields.description : existing.description,
    price_paise: fields.price_paise ?? existing.price_paise,
    stock: fields.stock ?? existing.stock,
    is_active:
      fields.is_active !== undefined
        ? fields.is_active
          ? 1
          : 0
        : existing.is_active,
    category: fields.category ?? existing.category,
    sort_order: fields.sort_order ?? existing.sort_order,
    item_number:
      fields.item_number !== undefined ? fields.item_number : existing.item_number,
    image_url: fields.image_url !== undefined ? fields.image_url : existing.image_url,
  });
  return getProduct(id);
}

/** Adjust stock by a delta (positive = restock, negative = deduct). Never below 0. */
export function adjustStock(id: number, delta: number): void {
  getDb()
    .prepare(
      `UPDATE products
       SET stock = MAX(0, stock + @delta), updated_at = datetime('now')
       WHERE id = @id`
    )
    .run({ id, delta });
}
