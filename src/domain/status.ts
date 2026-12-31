import { ORDER_STATUS, STATUS_LABELS, type OrderStatus } from "./types";

/**
 * Allowed forward transitions. Cancellation is handled separately (allowed from
 * any non-terminal state). This keeps the dashboard from offering nonsensical
 * jumps and documents the lifecycle in one place.
 */
export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [ORDER_STATUS.PENDING_PAYMENT]: [ORDER_STATUS.PAID, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PAID]: [ORDER_STATUS.PREPARING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PREPARING]: [
    ORDER_STATUS.READY_FOR_PICKUP,
    ORDER_STATUS.OUT_FOR_DELIVERY,
    ORDER_STATUS.CANCELLED,
  ],
  [ORDER_STATUS.READY_FOR_PICKUP]: [ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.OUT_FOR_DELIVERY]: [ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.COMPLETED]: [],
  [ORDER_STATUS.CANCELLED]: [],
};

/** How far along a status is, for ignoring late or repeated updates. */
export const STATUS_RANK: Record<OrderStatus, number> = {
  [ORDER_STATUS.PENDING_PAYMENT]: 0,
  [ORDER_STATUS.PAID]: 1,
  [ORDER_STATUS.PREPARING]: 2,
  [ORDER_STATUS.READY_FOR_PICKUP]: 3,
  [ORDER_STATUS.OUT_FOR_DELIVERY]: 3,
  [ORDER_STATUS.COMPLETED]: 4,
  [ORDER_STATUS.CANCELLED]: 5,
};

/** Statuses staff can move an order to. Swiggy orders are always collected by its rider. */
export function nextStatuses(order: { status: OrderStatus; source: string }): OrderStatus[] {
  return ALLOWED_TRANSITIONS[order.status].filter(
    (s) => s !== ORDER_STATUS.CANCELLED && !(order.source === "swiggy" && s === ORDER_STATUS.OUT_FOR_DELIVERY)
  );
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isTerminal(status: OrderStatus): boolean {
  return status === ORDER_STATUS.COMPLETED || status === ORDER_STATUS.CANCELLED;
}

/**
 * The WhatsApp message a customer receives when their order enters a status.
 * Returns null for statuses with no customer-facing notification (e.g. the
 * initial pending_payment, which is covered by the QR message instead).
 */
export function customerNotification(
  status: OrderStatus,
  ctx: { orderId: number; shopName: string }
): string | null {
  const ref = `#${ctx.orderId}`;
  switch (status) {
    case ORDER_STATUS.PAID:
      return `✅ Payment received for order ${ref}. We're getting started on it now. Thank you!`;
    case ORDER_STATUS.PREPARING:
      return `👩‍🍳 Your order ${ref} is being prepared. We'll let you know the moment it's ready.`;
    case ORDER_STATUS.READY_FOR_PICKUP:
      return `🎉 Order ${ref} is ready for pickup at ${ctx.shopName}. See you soon!`;
    case ORDER_STATUS.OUT_FOR_DELIVERY:
      return `🛵 Order ${ref} is out for delivery and on its way to you!`;
    case ORDER_STATUS.COMPLETED:
      return `🍦 Order ${ref} is complete. Thank you for ordering from ${ctx.shopName} — enjoy!`;
    case ORDER_STATUS.CANCELLED:
      return `Order ${ref} has been cancelled. If this is unexpected, please reply here and we'll help.`;
    default:
      return null;
  }
}

export { STATUS_LABELS };
