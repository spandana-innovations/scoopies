/**
 * Provider-agnostic messaging interface. The order service and dashboard talk
 * only to this — they don't know whether the underlying connector is Baileys
 * (unofficial) or the Meta Cloud API. Swapping providers means writing one new
 * implementation of Messenger; nothing else changes.
 */
export interface Messenger {
  /** True once the connector is authenticated and able to send. */
  isReady(): boolean;
  /** Send a plain text message to a WhatsApp id (E.164 without +, or full jid). */
  sendText(waId: string, text: string): Promise<void>;
  /** Send an image (e.g. a payment QR) with an optional caption. */
  sendImage(waId: string, image: Buffer, caption?: string): Promise<void>;
  /** Send a document (e.g. an invoice PDF) with a filename + optional caption. */
  sendDocument(
    waId: string,
    document: Buffer,
    fileName: string,
    mimetype?: string,
    caption?: string
  ): Promise<void>;
}

/** A normalized incoming order/cart, emitted by any connector. */
export interface IncomingOrder {
  customerWaId: string;
  customerName?: string;
  customerEmail?: string;
  contactPhone?: string | null;
  lines: {
    /** Catalogue reference the connector could resolve (product id / sku), if any. */
    productRef?: string;
    name: string;
    quantity: number;
    unitPricePaise?: number;
  }[];
  note?: string;
  fulfilment?: "pickup" | "delivery";
  deliveryAddress?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** 'pickup' means pay at the counter (no online link is sent). */
  paymentMethod?: string | null;
}
