import { getDb } from "./index";

// "Revenue" = orders that have been paid (paid_at set), excluding cancelled.
const PAID = "paid_at IS NOT NULL AND status != 'cancelled'";

export interface RevenueSummary {
  revenue_paise: number;
  paid_orders: number;
  avg_paise: number;
  pending_orders: number;
  pending_paise: number;
}

export function revenueSummary(): RevenueSummary {
  const db = getDb();
  const paid = db
    .prepare(
      `SELECT COALESCE(SUM(total_paise),0) AS rev, COUNT(*) AS n FROM orders WHERE ${PAID}`
    )
    .get() as { rev: number; n: number };
  const pending = db
    .prepare(
      "SELECT COALESCE(SUM(total_paise),0) AS rev, COUNT(*) AS n FROM orders WHERE status = 'pending_payment'"
    )
    .get() as { rev: number; n: number };
  return {
    revenue_paise: paid.rev,
    paid_orders: paid.n,
    avg_paise: paid.n ? Math.round(paid.rev / paid.n) : 0,
    pending_orders: pending.n,
    pending_paise: pending.rev,
  };
}

export function revenueByDay(limit = 14): { day: string; paise: number; count: number }[] {
  return getDb()
    .prepare(
      `SELECT date(COALESCE(paid_at, created_at)) AS day,
              COALESCE(SUM(total_paise),0) AS paise, COUNT(*) AS count
       FROM orders WHERE ${PAID}
       GROUP BY day ORDER BY day DESC LIMIT ?`
    )
    .all(limit) as { day: string; paise: number; count: number }[];
}

export function topProducts(limit = 10): { name: string; qty: number; revenue_paise: number }[] {
  return getDb()
    .prepare(
      `SELECT oi.product_name AS name, SUM(oi.quantity) AS qty,
              SUM(oi.line_total_paise) AS revenue_paise
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.${PAID}
       GROUP BY oi.product_name ORDER BY qty DESC LIMIT ?`
    )
    .all(limit) as { name: string; qty: number; revenue_paise: number }[];
}

export function topCustomers(
  limit = 10
): { wa_id: string; name: string | null; orders: number; spent_paise: number }[] {
  return getDb()
    .prepare(
      `SELECT o.customer_wa_id AS wa_id, MAX(o.customer_name) AS name,
              COUNT(*) AS orders, COALESCE(SUM(o.total_paise),0) AS spent_paise
       FROM orders o WHERE o.${PAID} AND o.source != 'swiggy'
       GROUP BY o.customer_wa_id ORDER BY spent_paise DESC LIMIT ?`
    )
    .all(limit) as { wa_id: string; name: string | null; orders: number; spent_paise: number }[];
}

export function largestOrder():
  | { id: number; customer_name: string | null; total_paise: number; created_at: string }
  | undefined {
  return getDb()
    .prepare(
      `SELECT id, customer_name, total_paise, created_at FROM orders
       WHERE status != 'cancelled' ORDER BY total_paise DESC LIMIT 1`
    )
    .get() as
    | { id: number; customer_name: string | null; total_paise: number; created_at: string }
    | undefined;
}
