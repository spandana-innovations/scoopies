import { Router } from "express";
import { requireAuth } from "../auth";
import {
  getCustomer,
  listCustomers,
  customerOrders,
  searchCustomers,
  findCustomerByPhone,
} from "../../db/customers";
import { conversation } from "../../db/messages";

export const customersRouter = Router();
customersRouter.use(requireAuth);

const SORTS = [
  { key: "recent", label: "Recent" },
  { key: "spend", label: "Top spend" },
  { key: "orders", label: "Most orders" },
  { key: "name", label: "Name" },
];

/** CRM list — searchable, sortable client directory. */
customersRouter.get("/customers", (req, res) => {
  const q = (req.query.q as string) || "";
  const sort = (req.query.sort as string) || "recent";
  res.render("customers", {
    title: "Customers",
    customers: listCustomers({ q, sort }),
    q,
    sort,
    sorts: SORTS,
  });
});

/** JSON lookup for the New order form. Before /customers/:waId so "search" isn't read as an id. */
customersRouter.get("/customers/search", (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  res.setHeader("Cache-Control", "no-store");
  res.json({
    // Set only when the number typed is a complete match for one customer.
    match: findCustomerByPhone(q)?.wa_id ?? null,
    customers: searchCustomers(q).map((c) => ({
      wa_id: c.wa_id,
      // Privacy (@lid) chats have a long opaque id, so show the contact number.
      phone: c.wa_id.length > 13 ? c.contact_phone : c.wa_id,
      name: c.name,
      email: c.email,
      address: c.address,
      orders: c.orders_count,
    })),
  });
});

/** Single customer profile with order history + recent chat. */
customersRouter.get("/customers/:waId", (req, res) => {
  const waId = req.params.waId;
  const customer = getCustomer(waId);
  if (!customer) {
    res.status(404).render("error", { title: "Not found", message: "Customer not found" });
    return;
  }
  const orders = customerOrders(waId);
  const spent = orders
    .filter((o) => o.paid_at && o.status !== "cancelled")
    .reduce((sum, o) => sum + o.total_paise, 0);
  res.render("customer", {
    title: customer.name || waId,
    customer,
    orders,
    spent,
    messages: conversation(waId, 20),
  });
});
