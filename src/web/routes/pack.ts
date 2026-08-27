import { Router } from "express";
import { requireAuth } from "../auth";
import { ORDER_STATUS } from "../../domain/types";
import { listOrders } from "../../db/orders";

export const packRouter = Router();
packRouter.use(requireAuth);

/**
 * Kitchen/packing board (KDS-style). Shows PAID orders plus pay-at-counter
 * pickups that aren't paid yet — those are collected (and paid for) at the
 * counter, so packing can start right away. Laid out in three columns so staff
 * can pack and advance orders with one tap.
 */
packRouter.get("/pack", (_req, res) => {
  const paid = listOrders({ status: ORDER_STATUS.PAID, limit: 100 });
  // Unpaid pay-at-counter pickups — pack them now, collect payment at handover.
  const counterPickups = listOrders({
    status: ORDER_STATUS.PENDING_PAYMENT,
    paymentMethod: "pickup",
    limit: 100,
  });
  const toPack = [...paid, ...counterPickups].sort((a, b) =>
    a.created_at < b.created_at ? 1 : -1
  );
  const preparing = listOrders({ status: ORDER_STATUS.PREPARING, limit: 100 });
  const ready = listOrders({
    status: [ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.OUT_FOR_DELIVERY],
    limit: 100,
  });
  res.render("pack", {
    title: "Packing",
    columns: [
      { key: "topack", label: "🧾 To pack", hint: "Paid & pay-at-counter pickups", orders: toPack },
      { key: "preparing", label: "👩‍🍳 Preparing", hint: "Being packed", orders: preparing },
      { key: "ready", label: "✅ Ready / Out", hint: "Ready for pickup or delivery", orders: ready },
    ],
    ORDER_STATUS,
  });
});
