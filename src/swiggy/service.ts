import { getDb } from "../db";
import { logger } from "../utils/logger";
import * as ordersRepo from "../db/orders";
import { findProductByName, getProduct, getProductBySku } from "../db/products";
import { ORDER_STATUS, type OrderStatus, type OrderWithItems } from "../domain/types";
import { advanceStatus, cancelOrder, commitStock } from "../services/orderService";
import { STATUS_RANK } from "../domain/status";
import type { RelayedOrder } from "./urbanpiper";

/** Stands in for a WhatsApp id: Swiggy never shares a number we could message. */
export const SWIGGY_CUSTOMER = "swiggy";

interface NewSwiggyOrder {
  externalRef: string;
  aggregatorId?: string | null;
  customerName?: string | null;
  note?: string | null;
  totalPaise?: number | null;
  items: { product_id: number | null; product_name: string; unit_price_paise: number; quantity: number }[];
}

/**
 * Stores a Swiggy order as already paid (Swiggy collects the money) and takes
 * its stock straight away. No payment request or WhatsApp message is sent.
 */
function create(input: NewSwiggyOrder): OrderWithItems {
  return getDb().transaction(() => {
    const order = ordersRepo.createOrder({
      customer_wa_id: SWIGGY_CUSTOMER,
      customer_name: input.customerName || `Swiggy #${input.externalRef}`,
      items: input.items,
      note: input.note ?? null,
      payment_method: "swiggy",
    });
    ordersRepo.markSwiggy(order.id, {
      externalRef: input.externalRef,
      aggregatorId: input.aggregatorId ?? null,
      totalPaise: input.totalPaise ?? null,
    });
    ordersRepo.updateOrderStatus(order.id, ORDER_STATUS.PAID, { paid: true });
    commitStock(order);
    logger.info({ orderId: order.id, ref: input.externalRef, auto: !!input.aggregatorId }, "Swiggy order added");
    return ordersRepo.getOrderWithItems(order.id)!;
  })();
}

/** Staff typed the order in from the Swiggy app. */
export function createManual(input: {
  externalRef: string;
  customerName?: string;
  note?: string;
  totalPaise?: number | null;
  items: { id: number; qty: number }[];
}): OrderWithItems {
  const duplicate = ordersRepo.findSwiggyOrder({ externalRef: input.externalRef });
  if (duplicate) throw new Error(`Swiggy order ${input.externalRef} is already here as order #${duplicate.id}.`);
  return create({
    ...input,
    items: input.items.map(({ id, qty }) => {
      const p = getProduct(id)!;
      return { product_id: p.id, product_name: p.name, unit_price_paise: p.price_paise, quantity: qty };
    }),
  });
}

/** An order relayed by UrbanPiper. Safe to call again for the same order (they retry). */
export function receiveOrder(o: RelayedOrder): OrderWithItems {
  const existing = ordersRepo.findSwiggyOrder({ aggregatorId: o.aggregatorId, externalRef: o.externalRef });
  if (existing) {
    // Staff may have typed it in first: link the two instead of duplicating.
    if (!existing.aggregator_id) ordersRepo.linkAggregator(existing.id, o.aggregatorId);
    return ordersRepo.getOrderWithItems(existing.id)!;
  }
  return create({
    externalRef: o.externalRef,
    aggregatorId: o.aggregatorId,
    customerName: o.customerName,
    note: o.note,
    totalPaise: o.totalPaise,
    items: o.lines.map((l) => {
      const p = (l.sku && getProductBySku(l.sku)) || findProductByName(l.name.replace(/ \(.*\)$/, ""));
      return { product_id: p?.id ?? null, product_name: l.name, unit_price_paise: l.unitPricePaise, quantity: l.quantity };
    }),
  });
}

const FROM_SWIGGY: Record<string, OrderStatus> = {
  acknowledged: ORDER_STATUS.PREPARING,
  "food ready": ORDER_STATUS.READY_FOR_PICKUP,
  dispatched: ORDER_STATUS.COMPLETED, // the rider has collected it
  completed: ORDER_STATUS.COMPLETED,
  cancelled: ORDER_STATUS.CANCELLED,
};

/**
 * Applies a status that came from Swiggy, without echoing it back. Only ever
 * moves an order forward. Returns false if we don't have the order.
 */
export async function receiveStatus(aggregatorId: string, externalRef: string | null, state: string): Promise<boolean> {
  const order = ordersRepo.findSwiggyOrder({ aggregatorId, externalRef });
  if (!order) return false;
  const target = FROM_SWIGGY[state.toLowerCase()];
  if (!target) return true;
  if (target === ORDER_STATUS.CANCELLED) {
    if (order.status !== ORDER_STATUS.CANCELLED && order.status !== ORDER_STATUS.COMPLETED) {
      await cancelOrder(order.id, { fromSwiggy: true });
    }
    return true;
  }
  if (order.status === ORDER_STATUS.CANCELLED) return true;
  const steps: OrderStatus[] = [ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.COMPLETED];
  for (const step of steps) {
    if (STATUS_RANK[step] > STATUS_RANK[target]) break;
    if (STATUS_RANK[step] > STATUS_RANK[order.status]) await advanceStatus(order.id, step, { fromSwiggy: true });
  }
  return true;
}
