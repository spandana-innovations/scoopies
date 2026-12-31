import crypto from "crypto";
import { logger } from "../utils/logger";
import * as settings from "../services/settings";
import { isPhone, normalizePhone } from "../utils/phone";

/**
 * Razorpay integration via the REST API (no SDK). Keys are entered in the
 * dashboard (Settings → Payments), so nothing is baked into the image. We use
 * Payment Links: the customer gets a short pay URL, and Razorpay calls our
 * webhook when it's actually paid — payment is only ever confirmed by the
 * gateway, never by a screenshot.
 */

const API = "https://api.razorpay.com/v1";

function authHeader(): string {
  const id = settings.razorpayKeyId();
  const secret = settings.razorpayKeySecret();
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

export interface PaymentLink {
  id: string;
  short_url: string;
}

/** Create a Razorpay Payment Link for an order. Returns null if not configured or on error. */
export async function createPaymentLink(input: {
  amountPaise: number;
  orderId: number;
  description: string;
  customerName?: string | null;
  customerPhone?: string | null; // digits, e.g. 919845767987
  customerEmail?: string | null;
}): Promise<PaymentLink | null> {
  if (!settings.razorpayConfigured()) return null;
  const phone = normalizePhone(input.customerPhone ?? "");
  try {
    const body = {
      amount: input.amountPaise,
      currency: "INR",
      accept_partial: false,
      description: input.description,
      reference_id: `ORDER${input.orderId}`,
      reminder_enable: true,
      notify: { sms: false, email: !!input.customerEmail },
      customer: {
        name: input.customerName || undefined,
        contact: isPhone(phone) ? `+${phone}` : undefined,
        email: input.customerEmail || undefined,
      },
    };
    const res = await fetch(`${API}/payment_links`, {
      method: "POST",
      headers: { Authorization: authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      logger.error({ status: res.status, text: await res.text() }, "Razorpay payment link failed");
      return null;
    }
    const json = (await res.json()) as { id: string; short_url: string };
    return { id: json.id, short_url: json.short_url };
  } catch (err) {
    logger.error({ err }, "Razorpay payment link request errored");
    return null;
  }
}

export interface QrCode {
  id: string;
  image_url: string;
}

/**
 * Create a real Razorpay UPI QR code for an order (QR Codes API). Unlike a QR
 * of the payment-link URL, this one is scannable directly in any UPI app
 * (GPay / PhonePe / Paytm) and pays the fixed amount; Razorpay fires a
 * `qr_code.credited` webhook when it's paid. Single-use so it closes on payment.
 * Returns null if not configured or on error.
 */
export async function createQrCode(input: {
  amountPaise: number;
  orderId: number;
  description: string;
  customerName?: string | null;
}): Promise<QrCode | null> {
  if (!settings.razorpayConfigured()) return null;
  try {
    const body = {
      type: "upi_qr",
      name: (input.customerName || `Order ${input.orderId}`).slice(0, 50),
      usage: "single_use",
      fixed_amount: true,
      payment_amount: input.amountPaise,
      description: input.description,
      notes: { reference_id: `ORDER${input.orderId}` },
    };
    const res = await fetch(`${API}/payments/qr_codes`, {
      method: "POST",
      headers: { Authorization: authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      logger.error({ status: res.status, text: await res.text() }, "Razorpay QR code failed");
      return null;
    }
    const json = (await res.json()) as { id: string; image_url: string };
    if (!json.image_url) return null;
    return { id: json.id, image_url: json.image_url };
  } catch (err) {
    logger.error({ err }, "Razorpay QR code request errored");
    return null;
  }
}

/** Verify the X-Razorpay-Signature header against the raw webhook body. */
export function verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
  const secret = settings.razorpayWebhookSecret();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Pull the order reference and payment id out of a Razorpay webhook payload.
 * Handles both payment_link.paid and payment.captured shapes.
 */
export function extractPaidOrder(payload: unknown): { orderId: number; paymentId: string | null } | null {
  try {
    const p = payload as Record<string, unknown>;
    const event = p.event as string | undefined;
    const entities = (p.payload ?? {}) as Record<string, { entity?: Record<string, unknown> }>;

    let reference: string | undefined;
    let paymentId: string | null = null;

    if (event === "payment_link.paid") {
      const link = entities.payment_link?.entity as Record<string, unknown> | undefined;
      reference = link?.reference_id as string | undefined;
      const pay = entities.payment?.entity as Record<string, unknown> | undefined;
      paymentId = (pay?.id as string) ?? null;
    } else if (event === "qr_code.credited") {
      // Paid by scanning the Razorpay UPI QR.
      const qr = entities.qr_code?.entity as Record<string, unknown> | undefined;
      const notes = (qr?.notes ?? {}) as Record<string, string>;
      reference = notes.reference_id;
      const pay = entities.payment?.entity as Record<string, unknown> | undefined;
      paymentId = (pay?.id as string) ?? null;
    } else if (event === "payment.captured" || event === "order.paid") {
      const pay = entities.payment?.entity as Record<string, unknown> | undefined;
      paymentId = (pay?.id as string) ?? null;
      const notes = (pay?.notes ?? {}) as Record<string, string>;
      reference = notes.reference_id;
    }

    if (!reference) return null;
    const m = /^ORDER(\d+)$/.exec(reference);
    if (!m) return null;
    return { orderId: parseInt(m[1], 10), paymentId };
  } catch {
    return null;
  }
}
