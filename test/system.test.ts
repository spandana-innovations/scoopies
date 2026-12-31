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

import { upsertCustomer, searchCustomers, findCustomerByPhone, customerOrders } from "../src/db/customers";
import { listProductGroups, updateProduct, listProducts } from "../src/db/products";
import { importCatalogue, splitSundaesCategory, parseRows } from "../src/services/catalogueImport";
import { IDEAL_CATALOGUE_CSV } from "../src/data/idealCatalogue";
import { handleText } from "../src/whatsapp/baileys";
import { getCart } from "../src/whatsapp/cartStore";

test("customer lookup: partial number, local format, contact number, ambiguity", () => {
  upsertCustomer({ wa_id: "919845012345", name: "Priya", email: "p@example.com", address: "12 MG Road" });
  upsertCustomer({ wa_id: "219874563210987", name: "Lid Person", contact_phone: "9900112233" });
  assert.equal(searchCustomers("98450")[0]?.name, "Priya");
  assert.equal(searchCustomers("+91 98450-12345")[0]?.name, "Priya");
  assert.equal(searchCustomers("priy")[0]?.name, "Priya");
  for (const n of ["9845012345", "09845012345", "+91 98450 12345", "919845012345"]) {
    assert.equal(findCustomerByPhone(n)?.name, "Priya", n);
  }
  assert.equal(findCustomerByPhone("919900112233")?.wa_id, "219874563210987");
  assert.equal(findCustomerByPhone("98450"), undefined, "partial numbers never auto-match");
  upsertCustomer({ wa_id: "219874563210988", name: "Same phone", contact_phone: "9900112233" });
  assert.equal(findCustomerByPhone("9900112233"), undefined, "shared number is ambiguous");
});

/** Drives the real WhatsApp text handler and returns the bot's replies. */
async function chat(waId: string, text: string): Promise<string> {
  const out: string[] = [];
  const sock = { sendMessage: async (_jid: string, m: { text?: string }) => { out.push(m.text ?? ""); return undefined; } };
  await handleText(sock as never, `${waId}@s.whatsapp.net`, waId, "Tester", text);
  return out.join("\n");
}

test("WhatsApp: asking for more than stock reports the stock and caps the cart", async () => {
  createProduct({ sku: "LOW", name: "Lowstock Swirl", price_paise: 5000, stock: 3 });
  const wa = "919811111111";
  const r = await chat(wa, "10 lowstock swirl");
  assert.match(r, /3 × Lowstock Swirl/);
  assert.match(r, /this is all we have at the moment/);
  assert.match(r, /Total: ₹150/);
  assert.equal(getCart(wa)[0].quantity, 3);
  // Adding on top of a full cart is capped too; within stock there's no notice.
  assert.match(await chat(wa, "1 lowstock swirl"), /all we have/);
  assert.equal(getCart(wa)[0].quantity, 3);
  assert.doesNotMatch(await chat("919811111112", "3 lowstock swirl"), /all we have/);
});

test("WhatsApp: sold-out item is refused", async () => {
  createProduct({ sku: "GONE", name: "Goneberry Dream", price_paise: 5000, stock: 0 });
  assert.match(await chat("919822222222", "2 goneberry dream"), /sold out/);
  assert.equal(getCart("919822222222").length, 0);
});

test("WhatsApp: stock dropping during checkout re-confirms before placing", async () => {
  const p = createProduct({ sku: "RACE", name: "Racing Ripple", price_paise: 5000, stock: 5 });
  const wa = "919833333333";
  await chat(wa, "5 racing ripple");
  await chat(wa, "yes");              // start checkout (name comes from the WhatsApp profile)
  await chat(wa, "yes");              // phone
  assert.match(await chat(wa, "A"), /Total: ₹250/);
  updateProduct(p.id, { stock: 2 });
  const r = await chat(wa, "yes");
  assert.match(r, /2 × Racing Ripple/);
  assert.match(r, /Total: ₹100/);
  assert.equal(customerOrders(wa).length, 0, "not placed until they confirm the new total");
  await chat(wa, "yes");
  assert.equal(customerOrders(wa).length, 1);
  assert.equal(customerOrders(wa)[0].total_paise, 10000);
});

test("Sundaes is its own category and menu numbers don't move", () => {
  const rows = parseRows(IDEAL_CATALOGUE_CSV).rows;
  assert.equal(rows[20].name, "Tripple Sundae"); // item 21, as before the split
  // Free up the low item numbers held by the products other tests created.
  for (const p of listProducts(true)) updateProduct(p.id, { item_number: null });
  importCatalogue(IDEAL_CATALOGUE_CSV.split("# ── Cups 125ml")[0]);
  const numbers = () => listProducts(true).map((p) => `${p.item_number}:${p.name}`).join();
  const before = numbers();
  // Simulate a live database that still has the old combined category.
  for (const p of listProducts(true)) {
    if (["Sundaes", "Novelties"].includes(p.category)) updateProduct(p.id, { category: "Sundaes & Novelties" });
  }
  assert.equal(splitSundaesCategory(), 7);
  assert.equal(splitSundaesCategory(), 0, "runs once");
  assert.equal(numbers(), before);
  createProduct({ sku: "NEW-SUN", name: "Hot Fudge Sundae", price_paise: 9000, stock: 5, category: "Sundaes" });
  const groups = listProductGroups().filter((g) => g.category === "Sundaes");
  assert.equal(groups.length, 1, "one Sundaes section");
  assert.deepEqual(groups[0].items.map((p) => p.name).sort(),
    ["Hot Fudge Sundae", "Mini Sundae Chocolate", "Mini Sundae Strawberry", "Tripple Sundae"]);
});

import { changeStock } from "../src/services/orderService";
import { listLowStock } from "../src/db/products";
import { setMessenger, getMessenger } from "../src/whatsapp/registry";
import { updateSettings } from "../src/services/settings";

test("low stock: owner is told once when an item drops below 5, and again when it sells out", async () => {
  const sent: string[] = [];
  const old = getMessenger();
  setMessenger({ ...old, isReady: () => true, sendImage: async () => {}, sendDocument: async () => {},
    sendText: async (to: string, text: string) => { if (to === "919999999999") sent.push(text); } });
  updateSettings({ owner_whatsapp: "919999999999", low_stock_threshold: "5" });
  try {
    const p = createProduct({ sku: "ALERT", name: "Alert Almond", price_paise: 5000, stock: 7 });
    const low = () => listLowStock(5).some((x) => x.id === p.id);

    changeStock([{ productId: p.id, delta: -2 }]); // exactly 5 is not low
    assert.equal(sent.length, 0); assert.equal(low(), false);

    // Pay-at-counter orders deduct when packing starts, and must alert too.
    const o = await createOrderFromCart({ customerWaId: "971231231231", paymentMethod: "pickup", fulfilment: "pickup",
      lines: [{ productRef: "ALERT", name: "Alert Almond", quantity: 1 }] });
    await advanceStatus(o.id, ORDER_STATUS.PREPARING);
    assert.equal(sent.length, 1); assert.match(sent[0], /Alert Almond: 4 left/); assert.equal(low(), true);

    changeStock([{ productId: p.id, delta: -1 }]); // already low: no repeat
    assert.equal(sent.length, 1);
    changeStock([{ productId: p.id, delta: -3 }]);
    assert.equal(sent.length, 2); assert.match(sent[1], /sold out/);
  } finally {
    updateSettings({ owner_whatsapp: "" });
    setMessenger(old);
  }
});

import http from "node:http";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import { createServer } from "../src/web/server";
import { migrate } from "../src/db/schema";
import { ensureToken, updateSwiggyConfig } from "../src/swiggy/config";
import { createManual } from "../src/swiggy/service";
import { findSwiggyOrder } from "../src/db/orders";

/** Runs with the real webhook endpoint, a stand-in UrbanPiper, and no way to message WhatsApp unnoticed. */
async function withSwiggy(
  run: (ctx: {
    hook: (body: unknown, token?: string) => Promise<number>;
    pushed: { url: string; auth: string; biz: string; body: { new_status: string } }[];
    api: { ok: boolean };
    whatsapp: string[];
  }) => Promise<void>
): Promise<void> {
  const realFetch = globalThis.fetch;
  const old = getMessenger();
  const whatsapp: string[] = [];
  setMessenger({ isReady: () => true, sendText: async (to) => void whatsapp.push(to), sendImage: async (to) => void whatsapp.push(to), sendDocument: async (to) => void whatsapp.push(to) });
  const pushed: Parameters<typeof run>[0]["pushed"] = [];
  const api = { ok: true };
  updateSwiggyConfig({ enabled: "on", username: "shop", api_key: "k3y", biz_id: "77" });
  const token = ensureToken();
  const server = http.createServer(createServer()).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const h = init.headers as Record<string, string>;
    pushed.push({ url, auth: h.Authorization, biz: h["X-UPR-Biz-Id"], body: JSON.parse(String(init.body)) });
    return new Response("{}", { status: api.ok ? 200 : 400 });
  }) as typeof fetch;
  try {
    await run({
      pushed, api, whatsapp,
      hook: async (body, t = token) =>
        (await realFetch(`${base}/webhooks/swiggy`, { method: "POST", headers: { "Content-Type": "application/json", "X-Scoopies-Token": t }, body: JSON.stringify(body) })).status,
    });
  } finally {
    globalThis.fetch = realFetch;
    setMessenger(old);
    server.close();
    updateSwiggyConfig({ username: "", biz_id: "" });
  }
}

const relay = (id: number, ref: string, sku: string, quantity = 2, channel = "swiggy") => ({
  customer: { name: "Asha", phone: "+910000000000" },
  order: {
    details: { id, channel, order_total: 125.5, instructions: "No cone", ext_platforms: [{ id: ref, name: "swiggy" }] },
    items: [{ id: 1, title: "Swig Scoop", merchant_id: sku, price: 60, quantity, options_to_add: [{ title: "Nuts", price: 5, quantity: 1 }] }],
  },
});

test("Swiggy automatic: relayed order is stored paid, takes stock once, and status flows both ways", async () => {
  createProduct({ sku: "SWG", name: "Swig Scoop", price_paise: 5000, stock: 20 });
  const stock = () => getProductBySku("SWG")!.stock;
  await withSwiggy(async ({ hook, pushed, whatsapp }) => {
    assert.equal(await hook(relay(9001, "S-1", "SWG"), "wrong"), 401, "needs the token");
    assert.equal(findSwiggyOrder({ externalRef: "S-1" }), undefined);

    assert.equal(await hook(relay(9001, "S-1", "SWG")), 200);
    assert.equal(await hook(relay(9001, "S-1", "SWG")), 200, "retry is accepted");
    assert.equal(stock(), 18, "but only counted once");
    const o = getOrderWithItems(findSwiggyOrder({ aggregatorId: "9001" })!.id)!;
    assert.equal(o.status, ORDER_STATUS.PAID);
    assert.equal(o.total_paise, 12550);
    assert.equal(o.items[0].product_name, "Swig Scoop (Nuts)");
    assert.equal(o.items[0].unit_price_paise, 6500);

    await advanceStatus(o.id, ORDER_STATUS.PREPARING);
    assert.equal(pushed[0].url, "https://pos-int.urbanpiper.com/external/api/v1/orders/9001/status/");
    assert.equal(pushed[0].auth, "apikey shop:k3y"); assert.equal(pushed[0].biz, "77");
    assert.equal(pushed[0].body.new_status, "Acknowledged");
    await hook({ order_id: 9001, new_state: "Acknowledged" });
    assert.equal(getOrderWithItems(o.id)!.status, ORDER_STATUS.PREPARING, "echo changes nothing");
    await hook({ order_id: "9001", new_state: "Completed" });
    assert.equal(getOrderWithItems(o.id)!.status, ORDER_STATUS.COMPLETED);
    assert.equal(pushed.length, 1, "Swiggy's own updates aren't sent back to it");

    await hook(relay(9002, "S-2", "SWG"));
    await hook({ order_id: 9002, new_state: "Cancelled" });
    assert.equal(findSwiggyOrder({ aggregatorId: "9002" })!.status, ORDER_STATUS.CANCELLED);
    assert.equal(stock(), 18, "cancelled stock returned");
    await hook(relay(9002, "S-2", "SWG"));
    assert.equal(findSwiggyOrder({ aggregatorId: "9002" })!.status, ORDER_STATUS.CANCELLED, "late retry doesn't revive it");

    assert.equal(await hook({ order_id: 555, new_state: "Completed" }), 404, "unknown order is retried");
    assert.equal(await hook({ hello: 1 }), 422);
    assert.equal(await hook(relay(9003, "Z-1", "SWG", 1, "zomato")), 422);
    assert.deepEqual(whatsapp, [], "Swiggy customers are never messaged");
  });
});

test("Swiggy: failed updates are shown, and a failed cancel leaves the order alone", async () => {
  await withSwiggy(async ({ hook, api }) => {
    await hook(relay(9010, "S-10", "SWG"));
    const o = findSwiggyOrder({ externalRef: "S-10" })!;
    const before = getProductBySku("SWG")!.stock;
    api.ok = false;
    await assert.rejects(() => cancelOrder(o.id), /Swiggy app/);
    assert.equal(getOrderWithItems(o.id)!.status, ORDER_STATUS.PAID);
    assert.equal(getProductBySku("SWG")!.stock, before);
    assert.match((await advanceStatus(o.id, ORDER_STATUS.PREPARING)).sync_error ?? "", /accepted/);
    api.ok = true;
    assert.equal((await advanceStatus(o.id, ORDER_STATUS.READY_FOR_PICKUP)).sync_error, null);
    assert.equal((await cancelOrder(o.id)).status, ORDER_STATUS.CANCELLED);
  });
});

test("Swiggy manual: no push, no duplicates, and a later automatic copy links up", async () => {
  await withSwiggy(async ({ hook, pushed, whatsapp }) => {
    const p = getProductBySku("SWG")!;
    const o = createManual({ externalRef: "M-1", items: [{ id: p.id, qty: 1 }] });
    assert.equal(o.total_paise, 5000);
    assert.throws(() => createManual({ externalRef: "M-1", items: [{ id: p.id, qty: 1 }] }), /already here/);
    await advanceStatus(o.id, ORDER_STATUS.PREPARING);
    assert.equal(pushed.length, 0);
    await hook(relay(9020, "M-1", "SWG"));
    assert.equal(getOrderWithItems(o.id)!.aggregator_id, "9020");
    assert.equal(getProductBySku("SWG")!.stock, p.stock - 1);
    assert.deepEqual(whatsapp, []);
  });
});

test("upgrading an existing database keeps its orders and marks them as shop orders", () => {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("DROP INDEX idx_orders_external_ref; DROP INDEX idx_orders_aggregator_id");
  for (const c of ["source", "external_ref", "aggregator_id", "sync_error"]) db.exec(`ALTER TABLE orders DROP COLUMN ${c}`);
  db.exec("INSERT INTO orders (customer_wa_id) VALUES ('91'), ('92')");
  migrate(db);
  migrate(db);
  assert.deepEqual(db.prepare("SELECT source FROM orders").all(), [{ source: "shop" }, { source: "shop" }]);
});

import { toJid } from "../src/whatsapp/baileys";
import { normalizePhone } from "../src/utils/phone";

test("phone numbers are sent to WhatsApp in a form it accepts", () => {
  for (const n of ["9845012345", "098450 12345", "+91 98450-12345", "919845012345"]) {
    assert.equal(normalizePhone(n), "919845012345", n);
  }
  assert.equal(normalizePhone("+971 50 123 4567"), "971501234567");
  assert.equal(toJid("9845012345"), "919845012345@s.whatsapp.net", "customers saved without 91");
  assert.equal(toJid("219874563210987"), "219874563210987@lid");
  assert.equal(toJid("123@g.us"), "123@g.us");
});

test("a WhatsApp rejection doesn't make a saved order look failed", async () => {
  const old = getMessenger();
  setMessenger({ ...old, isReady: () => true, sendImage: async () => { throw new Error("bad-request"); } });
  try {
    const o = await createOrderFromCart({ customerWaId: "919844444444", lines: parseTextCart("1 Vanilla") });
    assert.equal(o.messageSent, false);
    assert.equal(customerOrders("919844444444").length, 1);
  } finally {
    setMessenger(old);
  }
});
