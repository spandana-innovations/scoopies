import { formatMoney } from "../utils/money";
import { shopName } from "../services/settings";
import type { IncomingOrder } from "./types";

type CartLine = IncomingOrder["lines"][number] & { unitPricePaise: number };

interface Session {
  step: "fulfilment" | "address" | "confirm";
  lines: CartLine[];
  name: string | null;
  email: string | null;
  fulfilment?: "pickup" | "delivery";
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  savedAddress?: string | null;
}

export interface CheckoutDone {
  fulfilment: "pickup" | "delivery";
  name: string | null;
  email: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface CheckoutResult {
  replies: string[];
  done?: CheckoutDone;
}

const sessions = new Map<string, Session>();
const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

export function isCheckingOut(waId: string): boolean {
  return sessions.has(waId);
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
    returning?: boolean;
  }
): CheckoutResult {
  const s: Session = {
    step: "fulfilment",
    lines,
    name: profile.name ?? null,
    email: profile.email ?? null,
    savedAddress: profile.address ?? null,
  };
  sessions.set(waId, s);

  const hello = profile.returning
    ? `Welcome back${s.name ? `, ${s.name}` : ""}! 🍦\n\n`
    : "";
  return {
    replies: [
      `${hello}How would you like to get your order?\n\n` +
        `1️⃣ *PICKUP* — collect from our store (or send your own delivery person)\n` +
        `2️⃣ *DELIVERY* — we'll deliver it to you\n\n` +
        `Reply *PICKUP* or *DELIVERY*.`,
    ],
  };
}

export function handleCheckoutText(waId: string, input: string): CheckoutResult {
  const s = sessions.get(waId);
  if (!s) return { replies: [] };
  const lower = input.trim().toLowerCase();

  if (s.step === "fulfilment") {
    if (/^(1|pickup|pick up|collect|self|store)/.test(lower)) {
      s.fulfilment = "pickup";
      s.step = "confirm";
      return { replies: [confirmPrompt(s, waId)] };
    }
    if (/^(2|delivery|deliver|send|drop)/.test(lower)) {
      s.fulfilment = "delivery";
      s.step = "address";
      const saved = s.savedAddress
        ? `\n\nUse your saved address?\n🏠 ${s.savedAddress}\nReply *YES*, or send a new one.`
        : "";
      return {
        replies: [
          `Great — please share your *delivery address*. Type it out, or tap 📎 → *Location* to send your 📍 live location.${saved}`,
        ],
      };
    }
    return { replies: ["Please reply *PICKUP* or *DELIVERY* so we know how to get it to you. 🙂"] };
  }

  if (s.step === "address") {
    if (/^(yes|y|same|use saved)$/.test(lower) && s.savedAddress) {
      s.address = s.savedAddress;
    } else {
      s.address = input.trim();
    }
    s.step = "confirm";
    return { replies: [confirmPrompt(s, waId)] };
  }

  // confirm step
  if (/^(yes|y|confirm|place order|ok|okay|go ahead)$/.test(lower)) {
    const done: CheckoutDone = {
      fulfilment: s.fulfilment ?? "pickup",
      name: s.name,
      email: s.email,
      address: s.address ?? null,
      latitude: s.latitude ?? null,
      longitude: s.longitude ?? null,
    };
    sessions.delete(waId);
    return { replies: [], done };
  }
  const nameMatch = input.match(/name\s*[:\-]\s*(.+)/i);
  if (nameMatch) {
    s.name = nameMatch[1].trim();
    return { replies: [confirmPrompt(s, waId)] };
  }
  const emailMatch = input.match(/email\s*[:\-]?\s*(\S+@\S+)/i) || input.match(EMAIL_RE);
  if (emailMatch) {
    s.email = (emailMatch[1] ?? emailMatch[0]).trim();
    return { replies: [confirmPrompt(s, waId)] };
  }
  return {
    replies: [
      `Just reply *YES* to place your order.\nTo change something, send e.g. *name: Priya* or *email: priya@email.com*.`,
    ],
  };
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
  if (!s.address) s.address = "(pinned location shared)";
  s.step = "confirm";
  return { replies: [`📍 Got your location, thanks!`, confirmPrompt(s, waId)] };
}

function confirmPrompt(s: Session, waId: string): string {
  const total = s.lines.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0);
  const items = s.lines
    .map((l) => `• ${l.quantity} × ${l.name} — ${formatMoney(l.unitPricePaise * l.quantity)}`)
    .join("\n");
  const fulfil =
    s.fulfilment === "delivery"
      ? `🛵 Delivery${s.latitude ? " (📍 location shared)" : ""}${
          s.address && s.address !== "(pinned location shared)" ? `\n🏠 ${s.address}` : ""
        }`
      : `🏪 Pickup at ${shopName()}`;
  return (
    `📋 *Please confirm your order*\n\n` +
    `${items}\n────────────\n*Total: ${formatMoney(total)}*\n\n` +
    `${fulfil}\n\n` +
    `👤 ${s.name || "—"}\n📞 +${waId}\n📧 ${s.email || "not set"}\n\n` +
    `Reply *YES* to place the order.\n` +
    `To change: *name: Your Name* or *email: you@email.com*.`
  );
}
