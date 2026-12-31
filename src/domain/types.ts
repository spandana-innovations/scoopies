/**
 * Order lifecycle. Mirrors the status flow in the system spec:
 *
 *   Pending Payment → Paid → Preparing → (Out for Delivery | Ready for Pickup) → Completed
 *
 * An order can be Cancelled from any non-terminal state.
 */
export const ORDER_STATUS = {
  PENDING_PAYMENT: "pending_payment",
  PAID: "paid",
  PREPARING: "preparing",
  OUT_FOR_DELIVERY: "out_for_delivery",
  READY_FOR_PICKUP: "ready_for_pickup",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
} as const;

export type OrderStatus = (typeof ORDER_STATUS)[keyof typeof ORDER_STATUS];

export const FULFILMENT_TYPE = {
  PICKUP: "pickup",
  DELIVERY: "delivery",
} as const;

export type FulfilmentType = (typeof FULFILMENT_TYPE)[keyof typeof FULFILMENT_TYPE];

/** Human-readable labels for statuses (dashboard + customer messages). */
export const STATUS_LABELS: Record<OrderStatus, string> = {
  [ORDER_STATUS.PENDING_PAYMENT]: "Pending Payment",
  [ORDER_STATUS.PAID]: "Paid",
  [ORDER_STATUS.PREPARING]: "Preparing",
  [ORDER_STATUS.OUT_FOR_DELIVERY]: "Out for Delivery",
  [ORDER_STATUS.READY_FOR_PICKUP]: "Ready for Pickup",
  [ORDER_STATUS.COMPLETED]: "Completed",
  [ORDER_STATUS.CANCELLED]: "Cancelled",
};

export interface Product {
  id: number;
  sku: string;
  name: string;
  description: string | null;
  price_paise: number;
  stock: number;
  is_active: number; // 0 | 1
  category: string;
  sort_order: number;
  item_number: number | null;
  image_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductGroup {
  category: string;
  items: Product[];
}

export interface Order {
  id: number;
  customer_wa_id: string; // WhatsApp id / phone of the customer
  customer_name: string | null;
  customer_email: string | null;
  contact_phone: string | null; // alternate contact number, if the customer gave one
  status: OrderStatus;
  fulfilment_type: FulfilmentType | null;
  delivery_address: string | null;
  latitude: number | null;
  longitude: number | null;
  delivery_staff_id: number | null;
  total_paise: number;
  note: string | null;
  payment_method: string | null; // online | cash | card | upi | pickup
  payment_ref: string | null;
  payment_link_url: string | null;
  invoice_no: string | null;
  delivery_provider: string | null;
  delivery_fee_paise: number | null;
  delivery_tracking_url: string | null;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  completed_at: string | null;
  stock_committed_at: string | null;
  source: "shop" | "swiggy"; // shop = WhatsApp or keyed in by staff
  external_ref: string | null; // Swiggy's order number
  aggregator_id: string | null; // UrbanPiper's id; null when typed in by staff
  sync_error: string | null; // set when Swiggy couldn't be told about a status
}

export interface Customer {
  wa_id: string;
  name: string | null;
  email: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  profile_pic_url: string | null;
  contact_phone: string | null;
  chat_jid: string | null; // the exact WhatsApp jid to reply to (handles @lid chats)
  orders_count: number;
  created_at: string;
  updated_at: string;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number | null;
  product_name: string; // snapshot at time of order
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

export interface OrderWithItems extends Order {
  items: OrderItem[];
  delivery_staff_name?: string | null;
}

export type UserRole = "admin" | "staff";

export interface DashboardUser {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  is_active: number; // 0 | 1
  created_at: string;
}

export interface DeliveryStaff {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  id_type: string | null; // 'licence' | 'aadhaar' | null
  id_number: string | null;
  is_active: number;
  created_at: string;
}

export interface Message {
  id: number;
  customer_wa_id: string;
  direction: "in" | "out";
  body: string | null;
  kind: "text" | "image" | "order";
  created_at: string;
}

/** A single line parsed out of an incoming WhatsApp cart/order message. */
export interface ParsedCartLine {
  /** Matched product SKU or id reference from the catalogue, if resolvable. */
  productRef?: string;
  name: string;
  quantity: number;
  unitPricePaise?: number;
}

export interface ParsedCart {
  lines: ParsedCartLine[];
  note?: string;
}
