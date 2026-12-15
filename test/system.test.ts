import "./env";
import { test } from "node:test";
import assert from "node:assert/strict";

import { formatMoney, rupeesToPaise, paiseToAmountString } from "../src/utils/money";
import { canTransition, customerNotification, isTerminal } from "../src/domain/status";
import { ORDER_STATUS } from "../src/domain/types";
import { parseNativeOrder, parseTextCart } from "../src/whatsapp/cartParser";
import { createProduct, getProductBySku } from "../src/db/products";
import { getOrderWithItems } from "../src/db/orders";
import {
  createOrderFromCart,
  markPaid,
  advanceStatus,
  cancelOrder,
  deleteOrder,
  updateOrderItems,
} from "../src/services/orderService";
import { listDeletedOrders } from "../src/db/orders";

// Seed a small catalogue once for the DB-backed tests.
createProduct({ sku: "VAN", name: "Vanilla", price_paise: 6000, stock: 30 });
createProduct({ sku: "CHOC", name: "Chocolate", price_paise: 7000, stock: 30 });
createProduct({ sku: "MANGO", name: "Mango", price_paise: 8000, stock: 20 });

test("money formatting and parsing", () => {
  assert.equal(formatMoney(19000), "₹190");
  assert.equal(formatMoney(12550), "₹125.50");
  assert.equal(rupeesToPaise("125.50"), 12550);
  assert.equal(rupeesToPaise(60), 6000);
  assert.equal(paiseToAmountString(19000), "190.00");
});

test("status transitions", () => {
  assert.equal(canTransition(ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.PAID), true);
  assert.equal(
    canTransition(ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.COMPLETED),
    false
  );
  assert.equal(canTransition(ORDER_STATUS.PAID, ORDER_STATUS.PREPARING), true);
  assert.equal(isTerminal(ORDER_STATUS.COMPLETED), true);
  assert.equal(isTerminal(ORDER_STATUS.PREPARING), false);

  const note = customerNotification(ORDER_STATUS.PAID, { orderId: 7, shopName: "S" });
  assert.match(note ?? "", /Payment received/);
  assert.equal(customerNotification(ORDER_STATUS.PENDING_PAYMENT, { orderId: 1, shopName: "S" }), null);
});

test("native order price mapping (price ×1000 -> paise)", () => {
  const lines = parseNativeOrder([
    { name: "Vanilla", quantity: 2, price1000: 600 },
    { name: "Skip", quantity: 0, price1000: 100 }, // dropped: qty 0
  ]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].unitPricePaise, 60); // 600 / 10
});

test("free-text cart parsing against catalogue", () => {
  const lines = parseTextCart("2 Vanilla, 1 Chocolate");
  assert.equal(lines.length, 2);
  const van = lines.find((l) => l.name === "Vanilla");
  const choc = lines.find((l) => l.name === "Chocolate");
  assert.equal(van?.quantity, 2);
  assert.equal(choc?.quantity, 1);
  // Unknown items are ignored.
  assert.equal(parseTextCart("5 Unicorn Swirl").length, 0);
});

test("order lifecycle: create → paid (stock deduction) → completed", async () => {
  const vanBefore = getProductBySku("VAN")!.stock;

  const order = await createOrderFromCart({
    customerWaId: "911111111111",
    customerName: "Test",
    lines: parseTextCart("2 Vanilla, 1 Chocolate"),
  });

  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);
  assert.equal(order.total_paise, 2 * 6000 + 7000); // ₹190
  assert.equal(order.items.length, 2);

  await markPaid(order.id);
  const paid = getOrderWithItems(order.id)!;
  assert.equal(paid.status, ORDER_STATUS.PAID);
  assert.ok(paid.paid_at, "paid_at should be set");
  assert.equal(getProductBySku("VAN")!.stock, vanBefore - 2);

  await advanceStatus(order.id, ORDER_STATUS.PREPARING);
  await advanceStatus(order.id, ORDER_STATUS.READY_FOR_PICKUP);
  await advanceStatus(order.id, ORDER_STATUS.COMPLETED);
  const done = getOrderWithItems(order.id)!;
  assert.equal(done.status, ORDER_STATUS.COMPLETED);
  assert.ok(done.completed_at, "completed_at should be set");
});

test("cancel after payment restores stock", async () => {
  const mangoBefore = getProductBySku("MANGO")!.stock;
  const order = await createOrderFromCart({
    customerWaId: "922222222222",
    lines: parseTextCart("3 Mango"),
  });
  await markPaid(order.id);
  assert.equal(getProductBySku("MANGO")!.stock, mangoBefore - 3);

  await cancelOrder(order.id);
  assert.equal(getProductBySku("MANGO")!.stock, mangoBefore); // restocked
  assert.equal(getOrderWithItems(order.id)!.status, ORDER_STATUS.CANCELLED);
});

test("invalid status transition is rejected", async () => {
  const order = await createOrderFromCart({
    customerWaId: "933333333333",
    lines: parseTextCart("1 Vanilla"),
  });
  // pending_payment cannot jump straight to completed
  await assert.rejects(() => advanceStatus(order.id, ORDER_STATUS.COMPLETED));
});

test("bare 'N x Q' orders by item number (4 x 5 = 5 of item 4)", () => {
  // Item numbers are assigned in creation order: Vanilla=1, Chocolate=2, Mango=3.
  const van = getProductBySku("VAN")!;
  const line = parseTextCart(`${van.item_number} x 5`);
  assert.equal(line.length, 1);
  assert.equal(line[0].name, "Vanilla");
  assert.equal(line[0].quantity, 5);

  // Separators, spacing and case all work: "5x6", "5 X 6", "item 5 x 6".
  assert.equal(parseTextCart(`${van.item_number}x2`)[0]?.quantity, 2);
  assert.equal(parseTextCart(`${van.item_number} X 4`)[0]?.name, "Vanilla");
  assert.equal(parseTextCart(`${van.item_number} X 4`)[0]?.quantity, 4);
  assert.equal(parseTextCart(`item ${van.item_number} x 3`)[0]?.quantity, 3);

  // Several space-separated number orders in one message.
  const choc = getProductBySku("CHOC")!;
  const multi = parseTextCart(`${van.item_number}x2 ${choc.item_number}x3`);
  assert.equal(multi.length, 2);
  assert.equal(multi[0].name, "Vanilla"); assert.equal(multi[0].quantity, 2);
  assert.equal(multi[1].name, "Chocolate"); assert.equal(multi[1].quantity, 3);

  // A quantity-first name order is NOT treated as an item number.
  const byName = parseTextCart("2 Vanilla");
  assert.equal(byName[0]?.name, "Vanilla");
  assert.equal(byName[0]?.quantity, 2);

  // A BARE number is the item (customers type menu numbers): "1" → item 1 ×1,
  // "1 3" → item 1 ×3. And a non-existent number must NOT fuzzy-match a name.
  const bare = parseTextCart(`${van.item_number}`);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].name, "Vanilla");
  assert.equal(bare[0].quantity, 1);
  assert.equal(parseTextCart(`${van.item_number} 3`)[0]?.quantity, 3);
  assert.equal(parseTextCart("99999").length, 0, "unknown number matches nothing");
});

test("pay-at-counter pickup: packs before payment, settles at handover, no double stock hit", async () => {
  const vanBefore = getProductBySku("VAN")!.stock;
  const order = await createOrderFromCart({
    customerWaId: "944444444444",
    lines: parseTextCart("2 Vanilla"),
    fulfilment: "pickup",
    paymentMethod: "pickup", // pay at the counter
  });
  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);
  assert.equal(getProductBySku("VAN")!.stock, vanBefore, "stock untouched while pending");

  // Start packing while still unpaid — allowed for pay-at-counter pickups.
  await advanceStatus(order.id, ORDER_STATUS.PREPARING);
  const packing = getOrderWithItems(order.id)!;
  assert.equal(packing.status, ORDER_STATUS.PREPARING);
  assert.ok(packing.stock_committed_at, "stock committed when packing started");
  assert.equal(packing.paid_at, null, "not paid yet");
  assert.equal(getProductBySku("VAN")!.stock, vanBefore - 2, "stock deducted once");

  // Handover: ready → completed settles the counter payment.
  await advanceStatus(order.id, ORDER_STATUS.READY_FOR_PICKUP);
  await advanceStatus(order.id, ORDER_STATUS.COMPLETED);
  const done = getOrderWithItems(order.id)!;
  assert.equal(done.status, ORDER_STATUS.COMPLETED);
  assert.ok(done.paid_at, "paid_at stamped at handover");
  assert.equal(done.payment_method, "counter");
  assert.equal(getProductBySku("VAN")!.stock, vanBefore - 2, "no double deduction");
});

test("cancelling an unpaid pay-at-counter pickup mid-pack restores stock", async () => {
  const chocBefore = getProductBySku("CHOC")!.stock;
  const order = await createOrderFromCart({
    customerWaId: "955555555555",
    lines: parseTextCart("2 Chocolate"),
    fulfilment: "pickup",
    paymentMethod: "pickup",
  });
  await advanceStatus(order.id, ORDER_STATUS.PREPARING); // commits stock, still unpaid
  assert.equal(getProductBySku("CHOC")!.stock, chocBefore - 2);

  await cancelOrder(order.id);
  assert.equal(getProductBySku("CHOC")!.stock, chocBefore, "stock restored on cancel");
  assert.equal(getOrderWithItems(order.id)!.status, ORDER_STATUS.CANCELLED);
});

test("deleting an in-progress order restores its stock; deleting a completed one does not", async () => {
  const before = getProductBySku("VAN")!.stock;
  const o1 = await createOrderFromCart({ customerWaId: "961111111111", lines: parseTextCart("2 Vanilla"), fulfilment: "pickup", paymentMethod: "pickup" });
  await advanceStatus(o1.id, ORDER_STATUS.PREPARING); // commits stock
  assert.equal(getProductBySku("VAN")!.stock, before - 2);
  deleteOrder(o1.id);
  assert.equal(getOrderWithItems(o1.id), undefined, "order row gone");
  assert.equal(getProductBySku("VAN")!.stock, before, "stock restored on delete");

  // A completed (sold) order: delete must NOT restore stock.
  const o2 = await createOrderFromCart({ customerWaId: "962222222222", lines: parseTextCart("1 Vanilla") });
  await markPaid(o2.id);                       // deducts 1
  await advanceStatus(o2.id, ORDER_STATUS.PREPARING);
  await advanceStatus(o2.id, ORDER_STATUS.READY_FOR_PICKUP);
  await advanceStatus(o2.id, ORDER_STATUS.COMPLETED);
  const afterSold = getProductBySku("VAN")!.stock;
  deleteOrder(o2.id);
  assert.equal(getProductBySku("VAN")!.stock, afterSold, "sold stock not restored");
});

import { startCheckout, handleCheckoutText } from "../src/whatsapp/checkout";

test("checkout accepts lettered fulfilment choice (A=pickup, B=delivery)", () => {
  const van = getProductBySku("VAN")!;
  const line = { productRef: van.sku, name: van.name, quantity: 1, unitPricePaise: van.price_paise };

  startCheckout("919000000001", [line], { returning: false });
  handleCheckoutText("919000000001", "Asha");        // name
  handleCheckoutText("919000000001", "yes");          // confirm phone
  const r = handleCheckoutText("919000000001", "A");  // A = pickup
  assert.match(r.replies.join("\n"), /Pickup/);

  startCheckout("919000000002", [line], { returning: false });
  handleCheckoutText("919000000002", "Ravi");
  handleCheckoutText("919000000002", "yes");
  const d = handleCheckoutText("919000000002", "B");  // B = delivery
  assert.match(d.replies.join("\n"), /deliver/i);
});

test("phone detection: 91-prefixed 10-digit mobile accepted; @lid asks plainly", () => {
  const van = getProductBySku("VAN")!;
  const line = { productRef: van.sku, name: van.name, quantity: 1, unitPricePaise: van.price_paise };

  // 10-digit mobile starting '91' (was wrongly rejected before).
  startCheckout("9145012345", [line], { returning: false });
  handleCheckoutText("9145012345", "Asha");
  const r = handleCheckoutText("9145012345", "yes"); // confirm their number
  assert.match(r.replies.join("\n"), /Perfect|Pickup|Delivery|how would you/i);

  // Privacy @lid (long opaque id): must ask for a mobile, not show "+<id>".
  startCheckout("219874563210987", [line], { returning: false });
  const afterName = handleCheckoutText("219874563210987", "Ravi");
  assert.doesNotMatch(afterName.replies.join("\n"), /\+219874563210987/, "never shows the @lid id");
  const ok = handleCheckoutText("219874563210987", "9845012345"); // give a real mobile
  assert.match(ok.replies.join("\n"), /reach you on that number|how would you/i);
});

test("editing items on a committed order reconciles stock and re-totals", async () => {
  const vanBefore = getProductBySku("VAN")!.stock;
  const chocBefore = getProductBySku("CHOC")!.stock;
  const van = getProductBySku("VAN")!, choc = getProductBySku("CHOC")!;

  // Create + pay (commits stock): 2 Vanilla.
  const o = await createOrderFromCart({ customerWaId: "971111111111", lines: parseTextCart("2 Vanilla") });
  await markPaid(o.id);
  assert.equal(getProductBySku("VAN")!.stock, vanBefore - 2);

  // Edit → 3 Vanilla + 1 Chocolate. Stock: Vanilla -1 more, Chocolate -1.
  const updated = updateOrderItems(o.id, [
    { product_id: van.id, product_name: van.name, unit_price_paise: van.price_paise, quantity: 3 },
    { product_id: choc.id, product_name: choc.name, unit_price_paise: choc.price_paise, quantity: 1 },
  ]);
  assert.equal(updated.total_paise, 3 * van.price_paise + 1 * choc.price_paise);
  assert.equal(getProductBySku("VAN")!.stock, vanBefore - 3, "vanilla reduced by 1 more");
  assert.equal(getProductBySku("CHOC")!.stock, chocBefore - 1, "chocolate deducted");

  // Remove chocolate (qty 0) → its stock returns.
  updateOrderItems(o.id, [
    { product_id: van.id, product_name: van.name, unit_price_paise: van.price_paise, quantity: 3 },
    { product_id: choc.id, product_name: choc.name, unit_price_paise: choc.price_paise, quantity: 0 },
  ]);
  assert.equal(getProductBySku("CHOC")!.stock, chocBefore, "chocolate restored on removal");
});

test("deleting an order writes an audit row", async () => {
  const o = await createOrderFromCart({ customerWaId: "972222222222", customerName: "Audit Test", lines: parseTextCart("1 Vanilla") });
  const before = listDeletedOrders(100).length;
  deleteOrder(o.id, "tester");
  const rows = listDeletedOrders(100);
  assert.equal(rows.length, before + 1);
  assert.equal(rows[0].order_id, o.id);
  assert.equal(rows[0].deleted_by, "tester");
});
