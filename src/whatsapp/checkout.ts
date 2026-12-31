import { formatMoney } from "../utils/money";
import { shopName } from "../services/settings";
import type { IncomingOrder } from "./types";

type CartLine = IncomingOrder["lines"][number] & { unitPricePaise: number };

type Step = "review" | "name" | "phone" | "email" | "fulfilment" | "address" | "pay" | "confirm";

interface Session {
  step: Step;
  waId: string;
  lines: CartLine[];
  name: string | null;
  email: string | null;
  contactPhone: string | null;
  phoneConfirmed: boolean;
  emailAsked: boolean;
  returning: boolean;
  fulfilment?: "pickup" | "delivery";
  address?: string | null;
  addressResolved: boolean;
  latitude?: number | null;
  longitude?: number | null;
  savedAddress?: string | null;
  savedLat?: number | null;
  savedLng?: number | null;
  payChosen: boolean;
  paymentMethod?: string | null; // 'pickup' = pay at counter; undefined = online
}

export interface CheckoutDone {
  fulfilment: "pickup" | "delivery";
  name: string | null;
  email: string | null;
  contactPhone: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  paymentMethod: string | null;
}

export interface CheckoutResult {
  replies: string[];
  done?: CheckoutDone;
}

const sessions = new Map<string, Session>();
const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

/**
 * True for a valid Indian mobile: a bare 10-digit number starting 6–9
 * (e.g. 9145012345), the same with a 91 country code (919145012345), or a
 * leading 0 (09145012345). The old version wrongly rejected 10-digit mobiles
 * that happened to start with the digits "91".
 */
function isIndianNumber(n: string): boolean {
  const d = n.replace(/\D/g, "");
  if (d.length === 10) return /^[6-9]/.test(d);
  if (d.length === 12 && d.startsWith("91")) return /^91[6-9]/.test(d);
  if (d.length === 11 && d.startsWith("0")) return /^0[6-9]/.test(d);
  return false;
}

/**
 * Whether waId is actually a phone number we can show/use. WhatsApp privacy
 * "@lid" chats give a long opaque id (15–16 digits) instead of the phone, so
 * we must not display it as "+<number>" or treat it as a foreign number.
 */
function looksLikePhone(waId: string): boolean {
  const d = waId.replace(/\D/g, "");
  return d.length >= 10 && d.length <= 13;
}

/** The phone to show the customer: their entered contact, else their WA number if it's a real one. */
function displayPhone(s: Session): string {
  if (s.contactPhone) return `+${s.contactPhone}`;
  if (looksLikePhone(s.waId)) return `+${s.waId}`;
  return "the number you share";
}
const YES_RE = /^(yes|y|yep|yeah|correct|right|sure|ok|okay|confirm|all good|good|👍|✅)$/i;
const SKIP_RE = /^(skip|no|nope|later|na|n\/?a|not now|no thanks)$/i;

export function isCheckingOut(waId: string): boolean {
  return sessions.has(waId);
}

/** True when this message would place the order (a YES on the final summary). */
export function isPlacingOrder(waId: string, input: string): boolean {
  return sessions.get(waId)?.step === "confirm" && isPlaceOrder(input.trim());
}

/** Swap in adjusted lines mid-checkout and return the new summary to confirm. */
export function updateCheckoutLines(waId: string, lines: CartLine[]): string {
  const s = sessions.get(waId);
  if (!s) return "";
  s.lines = lines;
  return confirmPrompt(s);
}

function isPlaceOrder(text: string): boolean {
  return YES_RE.test(text) || /^(place order|go ahead|order now)$/i.test(text);
}

export function cancelCheckout(waId: string): void {
  sessions.delete(waId);
}

/** Begin checkout for a confirmed cart. `profile` prefills returning customers. */
export function startCheckout(
  waId: string,
  lines: CartLine[],
  profile: {
    name?: string | null;
    email?: string | null;
    address?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    returning?: boolean;
  }
): CheckoutResult {
  const s: Session = {
    step: "name",
    waId,
    lines,
    name: profile.name ?? null,
    email: profile.email ?? null,
    contactPhone: null,
    phoneConfirmed: false,
    emailAsked: false,
    returning: !!profile.returning,
    addressResolved: false,
    payChosen: false,
    savedAddress: profile.address ?? null,
    savedLat: profile.latitude ?? null,
    savedLng: profile.longitude ?? null,
  };
  sessions.set(waId, s);

  const replies: string[] = [];
  if (s.returning) {
    // #5 returning customer: greet by name, then confirm/update saved details.
    replies.push(
      `Hey${s.name ? ` ${s.name}` : ""}! 👋 Lovely to see you again at ${shopName()}. 🍦`
    );
    s.step = "review";
    replies.push(reviewPrompt(s));
  } else {
    replies.push(`Yay, let's get your order sorted! 🍦 Just a couple of quick details first.`);
    s.step = nextPendingStep(s);
    replies.push(promptFor(s));
  }
  return { replies };
}

export function handleCheckoutText(waId: string, input: string): CheckoutResult {
  const s = sessions.get(waId);
  if (!s) return { replies: [] };
  const raw = input.trim();
  const lower = raw.toLowerCase();

  switch (s.step) {
    case "review":
      return handleReview(s, raw, lower);
    case "name":
      return handleName(s, raw);
    case "phone":
      return handlePhone(s, raw, lower);
    case "email":
      return handleEmail(s, raw, lower);
    case "fulfilment":
      return handleFulfilment(s, lower);
    case "address":
      return handleAddress(s, raw, lower);
    case "pay":
      return handlePay(s, lower);
    case "confirm":
      return handleConfirm(s, waId, raw, lower);
  }
}

function handlePay(s: Session, lower: string): CheckoutResult {
  if (/^(online|now|link|pay online|pay now|1)/.test(lower)) {
    s.payChosen = true;
    s.paymentMethod = null;
    return proceed(s, "Great — I'll send a secure payment link. 💳");
  }
  if (/^(store|counter|cash|card|upi|at store|pickup|later|2)/.test(lower)) {
    s.payChosen = true;
    s.paymentMethod = "pickup";
    return proceed(s, "Perfect — pay at the counter when you collect. 🏪");
  }
  return { replies: [`Reply *ONLINE* to pay now, or *STORE* to pay at the counter.`] };
}

export function handleCheckoutLocation(
  waId: string,
  latitude: number,
  longitude: number
): CheckoutResult | null {
  const s = sessions.get(waId);
  if (!s || s.step !== "address") return null;
  s.latitude = latitude;
  s.longitude = longitude;
  // Store a clickable Google Maps link so staff can open the drop point directly.
  if (!s.address) s.address = `https://maps.google.com/?q=${latitude},${longitude}`;
  s.addressResolved = true;
  s.step = nextPendingStep(s);
  return { replies: [`📍 Got your location, thank you!`, promptFor(s)] };
}

// ── step handlers ───────────────────────────────────────────────────────────

function handleReview(s: Session, raw: string, lower: string): CheckoutResult {
  if (YES_RE.test(lower)) {
    // They confirmed everything — no need to re-ask name/phone/email.
    s.phoneConfirmed = true;
    s.emailAsked = true;
    return proceed(s, "Great, thanks for confirming! ✅");
  }
  if (applyDetailUpdates(s, raw)) {
    return { replies: [`Updated 👍\n\n${reviewPrompt(s)}`] };
  }
  return {
    replies: [
      `Reply *YES* if those are still correct, or update any detail — ` +
        `e.g. *name: Priya*, *email: priya@email.com*, *phone: 98450 00000*.`,
    ],
  };
}

function handleName(s: Session, raw: string): CheckoutResult {
  const name = raw
    .replace(/^(my name is|i am|i'?m|name is|name|it'?s|this is)\s*[:\-]?\s*/i, "")
    .trim();
  if (!name) {
    return { replies: [`Sorry, what should I call you? 😊`] };
  }
  s.name = name;
  return proceed(s, `Thanks, ${s.name}! 😊`);
}

function handlePhone(s: Session, raw: string, lower: string): CheckoutResult {
  const digits = raw.replace(/[^\d]/g, "");

  // We don't have a usable Indian number yet when: the chat is a privacy @lid
  // (waId isn't a phone), or the WA number is genuinely foreign. In both cases
  // ask for an Indian mobile and accept it — never show the opaque @lid id.
  const haveIndianWa = looksLikePhone(s.waId) && isIndianNumber(s.waId);
  if (!haveIndianWa && !s.contactPhone) {
    if (isIndianNumber(digits)) {
      s.contactPhone = digits;
      s.phoneConfirmed = true;
      return proceed(s, "Thank you — we'll reach you on that number. 👍");
    }
    return {
      replies: [
        `Could you share your *10-digit mobile number* so our team can reach you about this order? 📱`,
      ],
    };
  }

  // We have their Indian WA number: confirm it, or accept a different one.
  if (YES_RE.test(lower)) {
    s.phoneConfirmed = true;
    return proceed(s, "Perfect. 👍");
  }
  if (isIndianNumber(digits)) {
    s.contactPhone = digits;
    s.phoneConfirmed = true;
    return proceed(s, "Got it — I'll use that number to reach you. 👍");
  }
  return {
    replies: [
      `Just reply *YES* to confirm *${displayPhone(s)}*, or send a valid 10-digit mobile number.`,
    ],
  };
}

function handleEmail(s: Session, raw: string, lower: string): CheckoutResult {
  if (SKIP_RE.test(lower)) {
    s.emailAsked = true;
    return proceed(s, "No problem! 🙂");
  }
  const m = raw.match(EMAIL_RE);
  if (m) {
    s.email = m[0];
    s.emailAsked = true;
    return proceed(s, "Great — I'll email your bill there. 📧");
  }
  return { replies: [`Please send a valid email like *you@email.com*, or reply *SKIP*.`] };
}

function handleFulfilment(s: Session, lower: string): CheckoutResult {
  if (/^(a|1|pickup|pick up|collect|self|store)/.test(lower)) {
    s.fulfilment = "pickup";
    return proceed(s, "🏪 Pickup it is.");
  }
  if (/^(b|2|delivery|deliver|send|drop|home)/.test(lower)) {
    s.fulfilment = "delivery";
    return proceed(s, "🛵 We'll deliver it to you.");
  }
  return { replies: [`Please reply *A* for pickup or *B* for delivery. 🙂`] };
}

function handleAddress(s: Session, raw: string, lower: string): CheckoutResult {
  // #7 offer the saved location first.
  if (YES_RE.test(lower) && (s.savedAddress || s.savedLat != null)) {
    s.address = s.savedAddress ?? "(saved location)";
    s.latitude = s.savedLat ?? null;
    s.longitude = s.savedLng ?? null;
    s.addressResolved = true;
    return proceed(s, "Perfect, delivering to your usual spot. 🛵");
  }
  s.address = raw;
  s.addressResolved = true;
  return proceed(s, "Got it. 🛵");
}

function handleConfirm(
  s: Session,
  waId: string,
  raw: string,
  lower: string
): CheckoutResult {
  if (isPlaceOrder(lower)) {
    const fulfilment = s.fulfilment ?? "pickup";
    const done: CheckoutDone = {
      fulfilment,
      name: s.name,
      email: s.email,
      contactPhone: s.contactPhone,
      address: s.address ?? null,
      latitude: s.latitude ?? null,
      longitude: s.longitude ?? null,
      // Pickup defaults to pay-at-counter; the payment message still offers a
      // pay-now QR/link. Delivery is paid online.
      paymentMethod: s.paymentMethod ?? (fulfilment === "pickup" ? "pickup" : null),
    };
    sessions.delete(waId);
    // #8/#9 confirm → ask for payment (QR follows) → thank you.
    return {
      replies: ["🎉 Wonderful — your order is confirmed! Sending your payment details now 👇"],
      done,
    };
  }
  if (applyDetailUpdates(s, raw)) {
    return { replies: [`Updated 👍\n\n${confirmPrompt(s)}`] };
  }
  return {
    replies: [
      `Reply *YES* to place your order.\n` +
        `To change something: *name: Your Name*, *email: you@email.com*, or *phone: 98450 00000*.`,
    ],
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────

/** Figure out the next detail we still need, in a natural order. */
function nextPendingStep(s: Session): Step {
  if (!s.name) return "name";
  if (!s.phoneConfirmed) return "phone";
  if (!s.fulfilment) return "fulfilment";
  if (s.fulfilment === "delivery" && !s.addressResolved) return "address";
  return "confirm";
}

/** Advance to the next pending step and return a friendly acknowledgement + prompt. */
function proceed(s: Session, prefix: string): CheckoutResult {
  s.step = nextPendingStep(s);
  const p = promptFor(s);
  return { replies: [prefix ? `${prefix}\n\n${p}` : p] };
}

function promptFor(s: Session): string {
  switch (s.step) {
    case "name":
      // #2
      return `First up — I don't have your name yet. What should I call you? 😊`;
    case "phone":
      // Privacy @lid chat or a foreign WA number → ask for an Indian mobile
      // plainly; otherwise confirm the number we already have.
      if (!(looksLikePhone(s.waId) && isIndianNumber(s.waId)) && !s.contactPhone) {
        return `What's the best *10-digit mobile number* to reach you on for this order? 📱`;
      }
      return (
        `Quick check — is *${displayPhone(s)}* the best number to reach you on?\n` +
        `Reply *YES*, or send a different mobile number.`
      );
    case "email":
      // #4
      return (
        `Would you like to share your email? I'll send a copy of your bill there. 📧\n\n` +
        `Send your email, or reply *SKIP*.`
      );
    case "fulfilment":
      return (
        `How would you like to get your order? Reply a letter:\n\n` +
        `🏪 *A* — Pickup (collect from our store)\n` +
        `🛵 *B* — Delivery (we'll bring it to you)`
      );
    case "address":
      if (s.savedAddress || s.savedLat != null) {
        return (
          `Shall I deliver to your usual spot?\n` +
          `${s.savedAddress ? `🏠 ${s.savedAddress}\n` : ""}` +
          `${s.savedLat != null ? `📍 (saved location)\n` : ""}` +
          `\nReply *YES*, or send a new address (or tap 📎 → *Location* for your 📍 live location).`
        );
      }
      return (
        `Please share your *delivery address* — type it out, ` +
        `or tap 📎 → *Location* to send your 📍 live location.`
      );
    case "pay":
      return (
        `Pickup it is! 🏪 Would you like to *pay now online*, or *pay at the store* ` +
        `(cash / card / UPI at the counter)?\n\nReply *ONLINE* or *STORE*.`
      );
    case "confirm":
      return confirmPrompt(s);
    case "review":
      return reviewPrompt(s);
  }
}

/** #6 returning-customer detail review. */
function reviewPrompt(s: Session): string {
  return (
    `Here's what I have for you:\n\n` +
    `👤 ${s.name || "—"}\n` +
    `📞 ${displayPhone(s)}\n` +
    `📧 ${s.email || "not set"}\n\n` +
    `All still correct? Reply *YES*, or update any of them — ` +
    `e.g. *name: Priya*, *email: priya@email.com*, *phone: 98450 00000*.`
  );
}

function confirmPrompt(s: Session): string {
  const total = s.lines.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0);
  const items = s.lines
    .map((l) => `• ${l.quantity} × ${l.name} — ${formatMoney(l.unitPricePaise * l.quantity)}`)
    .join("\n");
  const fulfil =
    s.fulfilment === "delivery"
      ? `🛵 Delivery${s.latitude != null ? " (📍 location shared)" : ""}${
          s.address && !/^https?:\/\//.test(s.address) && s.address !== "(saved location)"
            ? `\n🏠 ${s.address}`
            : ""
        }`
      : `🏪 Pickup at ${shopName()}`;
  return (
    `📋 *Please confirm your order*\n\n` +
    `${items}\n────────────\n*Total: ${formatMoney(total)}*\n\n` +
    `${fulfil}\n\n` +
    `👤 ${s.name || "—"}\n📞 ${displayPhone(s)}\n📧 ${s.email || "not set"}\n\n` +
    `Reply *YES* to place the order.\n` +
    `To change: *name: Your Name*, *email: you@email.com*, or *phone: 98450 00000*.`
  );
}

/** Applies *name:* / *email:* / *phone:* (or a bare email) updates. Returns true if anything changed. */
function applyDetailUpdates(s: Session, raw: string): boolean {
  let changed = false;
  const nameM = raw.match(/name\s*[:\-]\s*(.+)/i);
  if (nameM) {
    s.name = nameM[1].trim();
    changed = true;
  }
  const emailM = raw.match(/email\s*[:\-]?\s*(\S+@\S+)/i);
  if (emailM) {
    s.email = emailM[1].trim();
    changed = true;
  } else if (!/name\s*[:\-]/i.test(raw)) {
    const bare = raw.match(EMAIL_RE);
    if (bare) {
      s.email = bare[0];
      changed = true;
    }
  }
  const phoneM = raw.match(/phone\s*[:\-]?\s*([\d+][\d\s\-]{8,})/i);
  if (phoneM) {
    s.contactPhone = phoneM[1].replace(/[^\d]/g, "");
    changed = true;
  }
  return changed;
}
