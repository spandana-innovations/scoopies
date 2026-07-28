import { Router } from "express";
import { requireAuth } from "../auth";
import { ORDER_STATUS } from "../../domain/types";
import { listOrders } from "../../db/orders";

export const packRouter = Router();
packRouter.use(requireAuth);

/**
 * Kitchen/packing board (KDS-style). Shows only orders that have been PAID —
 * nothing enters the packing flow until payment is confirmed — laid out in
 * three columns so staff can pack and advance orders with one tap.
 */
packRouter.get("/pack", (_req, res) => {
  const toPack = listOrders({ status: ORDER_STATUS.PAID, limit: 100 });
  const preparing = listOrders({ status: ORDER_STATUS.PREPARING, limit: 100 });
  const ready = listOrders({
    status: [ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.OUT_FOR_DELIVERY],
    limit: 100,
  });
  res.render("pack", {
    title: "Packing",
    columns: [
      { key: "topack", label: "🧾 To pack", hint: "Paid — start packing", orders: toPack },
      { key: "preparing", label: "👩‍🍳 Preparing", hint: "Being packed", orders: preparing },
      { key: "ready", label: "✅ Ready / Out", hint: "Ready for pickup or delivery", orders: ready },
    ],
    ORDER_STATUS,
  });
});
