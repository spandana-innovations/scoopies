import PDFDocument from "pdfkit";
import { formatMoney } from "../utils/money";
import * as settings from "./settings";
import type { OrderWithItems } from "../domain/types";

/** A stable, human-friendly invoice number for an order. */
export function invoiceNumber(order: { id: number; invoice_no?: string | null }): string {
  return order.invoice_no || `SCP-${String(order.id).padStart(5, "0")}`;
}

/** Renders a one-page A4 invoice PDF for a paid order and resolves to a Buffer. */
export function buildInvoicePdf(order: OrderWithItems): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 48 });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pink = "#e06c97";
      const ink = "#2b2422";
      const soft = "#6c5f5a";
      const money = (p: number) => formatMoney(p).replace(/₹/g, "Rs. "); // PDF core fonts lack ₹

      // Header
      doc.fillColor(pink).fontSize(24).font("Helvetica-Bold").text(settings.shopName(), { continued: false });
      doc.moveUp(1);
      doc.fillColor(ink).fontSize(20).font("Helvetica-Bold").text("INVOICE", { align: "right" });
      doc.fillColor(soft).fontSize(9).font("Helvetica");
      if (settings.shopAddress()) doc.text(settings.shopAddress(), 48, doc.y);
      if (settings.shopGstin()) doc.text(`GSTIN: ${settings.shopGstin()}`);
      doc.moveDown(0.6);

      // Meta row
      const metaTop = doc.y;
      doc.fillColor(ink).fontSize(10).font("Helvetica-Bold").text(`Invoice: ${invoiceNumber(order)}`, 48, metaTop);
      doc.font("Helvetica").fillColor(soft).text(`Order #${order.id}`);
      doc.text(`Date: ${order.paid_at || order.created_at}`);
      doc.font("Helvetica-Bold").fillColor(ink).text("Billed to:", 320, metaTop);
      doc.font("Helvetica").fillColor(soft)
        .text(order.customer_name || "Customer", 320)
        .text(`+${order.contact_phone || order.customer_wa_id}`, 320);
      if (order.customer_email) doc.text(order.customer_email, 320);
      doc.moveDown(1);

      // Items table
      const tableTop = Math.max(doc.y, metaTop + 60) + 8;
      const cols = { item: 48, qty: 330, price: 390, total: 470 };
      doc.fillColor(ink).font("Helvetica-Bold").fontSize(10);
      doc.text("Item", cols.item, tableTop);
      doc.text("Qty", cols.qty, tableTop);
      doc.text("Unit", cols.price, tableTop);
      doc.text("Amount", cols.total, tableTop);
      doc.moveTo(48, tableTop + 15).lineTo(547, tableTop + 15).strokeColor("#e6d5cc").stroke();

      let y = tableTop + 22;
      doc.font("Helvetica").fillColor(ink).fontSize(10);
      for (const it of order.items) {
        doc.text(it.product_name, cols.item, y, { width: 270 });
        doc.text(String(it.quantity), cols.qty, y);
        doc.text(money(it.unit_price_paise), cols.price, y);
        doc.text(money(it.line_total_paise), cols.total, y);
        y += Math.max(18, doc.heightOfString(it.product_name, { width: 270 }));
      }
      doc.moveTo(48, y + 4).lineTo(547, y + 4).strokeColor("#e6d5cc").stroke();

      // Total
      y += 12;
      doc.font("Helvetica-Bold").fontSize(12).fillColor(ink);
      doc.text("Total Paid", cols.price - 60, y);
      doc.fillColor(pink).text(money(order.total_paise), cols.total, y);

      // Payment + fulfilment
      y += 30;
      doc.font("Helvetica").fontSize(9).fillColor(soft);
      const method = (order.payment_method || "online").toUpperCase();
      doc.text(`Payment method: ${method}${order.payment_ref ? ` · Ref: ${order.payment_ref}` : ""}`, 48, y);
      if (order.fulfilment_type) {
        doc.text(`Fulfilment: ${order.fulfilment_type === "delivery" ? "Delivery" : "Pickup"}`);
      }
      if (order.delivery_address && !/^https?:\/\//.test(order.delivery_address)) {
        doc.text(`Address: ${order.delivery_address}`);
      }

      // Footer
      doc.fontSize(9).fillColor(soft).text(
        `Thank you for ordering from ${settings.shopName()}!`,
        48,
        780,
        { align: "center", width: 499 }
      );

      doc.end();
    } catch (err) {
      reject(err as Error);
    }
  });
}
