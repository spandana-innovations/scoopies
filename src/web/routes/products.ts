import path from "path";
import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../auth";
import { config } from "../../config";
import { rupeesToPaise } from "../../utils/money";
import { logger } from "../../utils/logger";
import {
  listProductGroups,
  getProduct,
  createProduct,
  updateProduct,
  listLowStock,
} from "../../db/products";
import { changeStock } from "../../services/orderService";
import { lowStockThreshold } from "../../services/settings";

export const productsRouter = Router();
productsRouter.use(requireAuth);

// Image uploads land on the mounted uploads volume, named by product id.
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname) || ".jpg").toLowerCase();
      const safe = /\.(jpg|jpeg|png|webp|gif)$/.test(ext) ? ext : ".jpg";
      cb(null, `product-${req.params.id}-${Date.now()}${safe}`);
    },
  }),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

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

/** Current low-stock items, polled by the bell in the top bar. */
productsRouter.get("/products/low-stock", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(listLowStock(lowStockThreshold()).map((p) => ({ id: p.id, name: p.name, stock: p.stock })));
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
    const { name, price, description, is_active, image_url, category } =
      req.body as Record<string, string>;
    updateProduct(id, {
      name: name?.trim(),
      // Only touch description when the form actually submitted it, so a quick
      // row edit doesn't wipe an existing description.
      description:
        "description" in req.body ? description?.trim() || null : undefined,
      category: "category" in req.body ? category?.trim() || "Other" : undefined,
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

// Upload a product image (from the staff member's device).
productsRouter.post("/products/:id/image", upload.single("image"), (req, res) => {
  const id = Number(req.params.id);
  const file = req.file;
  if (!getProduct(id)) {
    req.session.flash = { type: "error", message: "Product not found." };
  } else if (!file) {
    req.session.flash = { type: "error", message: "Please choose an image file." };
  } else {
    updateProduct(id, { image_url: `/uploads/${file.filename}` });
    req.session.flash = { type: "success", message: "Image updated." };
  }
  res.redirect("/products");
});

// Restock / adjust: delta can be positive or negative.
productsRouter.post("/products/:id/stock", (req, res) => {
  const id = Number(req.params.id);
  const delta = parseInt((req.body.delta as string) ?? "0", 10);
  if (Number.isFinite(delta) && delta !== 0) {
    changeStock([{ productId: id, delta }]);
    req.session.flash = {
      type: "success",
      message: `Stock adjusted by ${delta > 0 ? "+" : ""}${delta}.`,
    };
  }
  res.redirect("/products");
});
