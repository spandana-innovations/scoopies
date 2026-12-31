/**
 * Full international digits for a phone number. The shop is in India, so a bare
 * 10-digit mobile ("98450 12345", "098450 12345") gets its 91; WhatsApp and
 * Razorpay both reject it otherwise. Anything else is returned as digits.
 */
export function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, "").replace(/^0+/, "");
  return /^[6-9]\d{9}$/.test(digits) ? `91${digits}` : digits;
}

/** True for a dialable number. WhatsApp's private-chat ids are longer than this. */
export function isPhone(digits: string): boolean {
  return /^\d{11,13}$/.test(digits);
}
