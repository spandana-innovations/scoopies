import { Router } from "express";
import { requireAuth } from "../auth";
import { rupeesToPaise } from "../../utils/money";
import { logger } from "../../utils/logger";
import {
  listProductGroups,
  createProduct,
  updateProduct,
  adjustStock,
} from "../../db/products";

export const productsRouter = Router();
productsRouter.use(requireAuth);

productsRouter.get("/products", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  const groups = listProductGroups(true);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  res.render("products", {
    title: "Products & stock",
    groups,
    total,
    flash,
  });
});

productsRouter.post("/products", (req, res) => {
  try {
    const { sku, name, price, stock, description, category } = req.body as Record<
      string,
      string
    >;
    if (!sku || !name || !price) {
      throw new Error("SKU, name and price are required.");
    }
    createProduct({
      sku: sku.trim(),
      name: name.trim(),
      description: description?.trim() || null,
      price_paise: rupeesToPaise(price),
      stock: stock ? parseInt(stock, 10) : 0,
      category: category?.trim() || "Other",
    });
    req.session.flash = { type: "success", message: `Added ${name}.` };
  } catch (err) {
    logger.error({ err }, "Add product failed");
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Could not add product",
    };
  }
  res.redirect("/products");
});

productsRouter.post("/products/:id", (req, res) => {
  const id = Number(req.params.id);
  try {
    const { name, price, description, is_active, image_url } = req.body as Record<
      string,
      string
    >;
    updateProduct(id, {
      name: name?.trim(),
      description: description?.trim() || null,
      price_paise: price ? rupeesToPaise(price) : undefined,
      is_active: is_active === "on" || is_active === "1" || is_active === "true",
      image_url: image_url !== undefined ? image_url.trim() || null : undefined,
    });
    req.session.flash = { type: "success", message: "Product updated." };
  } catch (err) {
    req.session.flash = {
      type: "error",
      message: err instanceof Error ? err.message : "Update failed",
    };
  }
  res.redirect("/products");
});

// Restock / adjust: delta can be positive or negative.
productsRouter.post("/products/:id/stock", (req, res) => {
  const id = Number(req.params.id);
  const delta = parseInt((req.body.delta as string) ?? "0", 10);
  if (Number.isFinite(delta) && delta !== 0) {
    adjustStock(id, delta);
    req.session.flash = {
      type: "success",
      message: `Stock adjusted by ${delta > 0 ? "+" : ""}${delta}.`,
    };
  }
  res.redirect("/products");
});
