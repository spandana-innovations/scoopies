/**
 * Seeds a starter ice cream catalogue so you can try the dashboard and ordering
 * flow immediately. Safe to run more than once — existing SKUs are skipped.
 *
 *   npm run seed
 */
import { getDb } from "../src/db";
import { getProductBySku, createProduct } from "../src/db/products";
import { rupeesToPaise } from "../src/utils/money";
import { logger } from "../src/utils/logger";

const CATALOGUE: {
  sku: string;
  name: string;
  price: number;
  stock: number;
  description: string;
}[] = [
  { sku: "VAN", name: "Vanilla", price: 60, stock: 30, description: "Classic Madagascar vanilla" },
  { sku: "CHOC", name: "Chocolate", price: 70, stock: 30, description: "Rich Belgian chocolate" },
  { sku: "STRAW", name: "Strawberry", price: 70, stock: 25, description: "Fresh strawberry" },
  { sku: "MANGO", name: "Mango", price: 80, stock: 20, description: "Alphonso mango" },
  { sku: "BUTSC", name: "Butterscotch", price: 80, stock: 20, description: "Butterscotch crunch" },
  { sku: "PISTA", name: "Pistachio", price: 90, stock: 15, description: "Roasted pistachio" },
  { sku: "COOKIE", name: "Cookies & Cream", price: 90, stock: 15, description: "Cookies and cream" },
];

function seed(): void {
  getDb();
  let added = 0;
  for (const item of CATALOGUE) {
    if (getProductBySku(item.sku)) continue;
    createProduct({
      sku: item.sku,
      name: item.name,
      description: item.description,
      price_paise: rupeesToPaise(item.price),
      stock: item.stock,
    });
    added += 1;
  }
  logger.info(`Seed complete — ${added} new product(s) added.`);
}

seed();
