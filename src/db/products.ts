import { getDb } from "./index";
import type { Product } from "../domain/types";

export function listProducts(includeInactive = false): Product[] {
  const db = getDb();
  const sql = includeInactive
    ? "SELECT * FROM products ORDER BY name"
    : "SELECT * FROM products WHERE is_active = 1 ORDER BY name";
  return db.prepare(sql).all() as Product[];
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

/** Best-effort lookup by name (case-insensitive, trimmed). Used for cart matching. */
export function findProductByName(name: string): Product | undefined {
  return getDb()
    .prepare(
      "SELECT * FROM products WHERE name = ? COLLATE NOCASE AND is_active = 1"
    )
    .get(name.trim()) as Product | undefined;
}

export function createProduct(input: {
  sku: string;
  name: string;
  description?: string | null;
  price_paise: number;
  stock?: number;
  is_active?: boolean;
}): Product {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO products (sku, name, description, price_paise, stock, is_active)
       VALUES (@sku, @name, @description, @price_paise, @stock, @is_active)`
    )
    .run({
      sku: input.sku,
      name: input.name,
      description: input.description ?? null,
      price_paise: input.price_paise,
      stock: input.stock ?? 0,
      is_active: input.is_active === false ? 0 : 1,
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
