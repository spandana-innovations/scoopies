import QRCode from "qrcode";
import { paiseToAmountString } from "../utils/money";
import { upiVpa, upiPayeeName } from "../services/settings";

/**
 * Builds a UPI deep-link (the "upi://pay" intent) that any UPI app — GPay,
 * PhonePe, Paytm, BHIM — understands when scanned as a QR. The amount is fixed
 * to the exact order total so the customer can't accidentally underpay.
 *
 * Spec: https://www.npci.org.in/what-we-do/upi/product-overview (UPI Linking
 * Specification). Fields: pa=payee VPA, pn=payee name, am=amount, cu=currency,
 * tn=transaction note, tr=transaction reference.
 */
export function buildUpiUri(params: {
  amountPaise: number;
  note?: string;
  reference?: string;
}): string {
  const vpa = upiVpa();
  if (!vpa) {
    throw new Error("UPI VPA is not configured — cannot generate a payment QR.");
  }

  const query = new URLSearchParams({
    pa: vpa,
    pn: upiPayeeName(),
    am: paiseToAmountString(params.amountPaise),
    cu: "INR",
  });
  if (params.note) query.set("tn", params.note);
  if (params.reference) query.set("tr", params.reference);

  return `upi://pay?${query.toString()}`;
}

/** Renders the UPI URI as a PNG QR code buffer, ready to send over WhatsApp. */
export async function buildUpiQrPng(params: {
  amountPaise: number;
  note?: string;
  reference?: string;
}): Promise<{ uri: string; png: Buffer }> {
  const uri = buildUpiUri(params);
  const png = await QRCode.toBuffer(uri, {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 2,
    width: 512,
  });
  return { uri, png };
}

/**
 * A placeholder QR image used before a real UPI VPA is configured, so the
 * checkout flow still ends with a payment image. It encodes a harmless sample
 * string (not a real payment) — the caption makes clear it's a sample.
 */
export async function buildPlaceholderQrPng(reference?: string): Promise<Buffer> {
  return QRCode.toBuffer(`SAMPLE-PAYMENT-${reference ?? "SETUP-PENDING"}`, {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 2,
    width: 512,
  });
}
