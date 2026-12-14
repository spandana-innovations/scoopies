import { listProducts } from "../db/products";
import { formatMoney } from "../utils/money";
import type { Product } from "../domain/types";

/**
 * Lightweight, keyword-based conversational helper so the bot can answer casual
 * questions like "what's nice in chocolate?", "any fruit flavours?", "what's
 * popular?" or "do you have kaju malai?" — without any external AI. Returns a
 * friendly reply, or null if the message isn't a browse/question it can handle
 * (so it falls through to the ordering logic).
 */

// A curated set of crowd-pleasers, matched by exact name where they exist.
const POPULAR = [
  "Butterscotch Konero",
  "Chocolate Konero",
  "Kaju Malai Konero",
  "Matka Kulfi",
  "Cassata Slice",
  "Belgian Chocolate 800ml",
  "Alphonso Mango Family Pack 4L",
  "Tripple Sundae",
];

const FRUIT_WORDS = [
  "mango", "strawberry", "ananaas", "pineapple", "muskmelon", "chikku",
  "sapota", "black currant", "blackcurrant", "anjeer", "fig", "seethaphal",
  "custard apple", "jackfruit", "raspberry", "fruit",
];

function fmt(products: Product[], limit = 12): string {
  return products
    .slice(0, limit)
    .map((p) => `${p.item_number ?? "•"}. ${p.name} — ${formatMoney(p.price_paise)}`)
    .join("\n");
}

function orderHint(): string {
  return `\n\nTo add one, reply with its item number and quantity, e.g. *12 x 1*.`;
}

export function assistantReply(text: string): string | null {
  const lower = text.trim().toLowerCase();
  if (!lower) return null;
  // Leave explicit orders ("2 vanilla", "item 5 x 3") to the ordering logic.
  if (/^\d/.test(lower) || lower.startsWith("item")) return null;

  const isQuestion =
    lower.includes("?") ||
    /^(what|which|whats|what's|do you|any|got|have|show|tell|recommend|suggest|is there|hows|how's)\b/.test(lower);
  const catalogue = listProducts();
  if (catalogue.length === 0) return null;

  const has = (re: RegExp) => re.test(lower);

  // Price queries: "under 50", "below 100", "less than 80".
  const priceM = lower.match(/(?:under|below|less than|upto|up to|within|max)\s*(?:rs\.?|₹|inr)?\s*(\d{2,4})/);
  if (priceM) {
    const cap = parseInt(priceM[1], 10) * 100;
    const items = catalogue
      .filter((p) => p.price_paise <= cap)
      .sort((a, b) => a.price_paise - b.price_paise);
    return items.length
      ? `Here's what's ${formatMoney(cap)} or under:\n${fmt(items)}${orderHint()}`
      : `Hmm, I don't have anything under ${formatMoney(cap)} right now — send *menu* to see everything. 🍦`;
  }
  // Cheapest / premium.
  if (has(/\b(cheap|cheapest|budget|affordable|lowest|pocket)\b/)) {
    const items = [...catalogue].sort((a, b) => a.price_paise - b.price_paise);
    return `💰 Our most wallet-friendly picks:\n${fmt(items, 8)}${orderHint()}`;
  }
  if (has(/\b(premium|expensive|priciest|luxury|fancy|top end|best quality)\b/)) {
    const items = [...catalogue].sort((a, b) => b.price_paise - a.price_paise);
    return `✨ Our premium range:\n${fmt(items, 8)}${orderHint()}`;
  }

  // Recommendations / popular / best.
  if (has(/\b(popular|best|bestsell|recommend|suggest|nice|good|top|favourite|favorite|what should|whats good|what's good|speciality|specialty)\b/)) {
    const picks = POPULAR.map((n) => catalogue.find((p) => p.name.toLowerCase() === n.toLowerCase())).filter(
      (p): p is Product => Boolean(p)
    );
    const list = picks.length ? picks : catalogue.slice(0, 8);
    return `😋 Our most-loved picks:\n${fmt(list)}${orderHint()}`;
  }

  // New / latest / special.
  if (has(/\b(new|latest|special|season|seasonal)\b/)) {
    return `✨ Fresh favourites right now:\n${fmt(catalogue.filter((p) => /konero|ideo|belgian|madagascar|persian|cassata/i.test(p.name)), 8)}${orderHint()}`;
  }

  // Chocolate.
  if (has(/\b(chocolate|choco|chocolatey|chocolaty)\b/) && (isQuestion || lower === "chocolate" || lower === "choco")) {
    const items = catalogue.filter((p) => /choco|chocolate|belgian/i.test(p.name));
    if (items.length) return `🍫 Our chocolate range:\n${fmt(items)}${orderHint()}`;
  }

  // Fruit / fruity.
  if (has(/\b(fruit|fruity|fruits)\b/) && (isQuestion || /^(fruit|fruity|fruits)$/.test(lower))) {
    const items = catalogue.filter((p) => FRUIT_WORDS.some((w) => p.name.toLowerCase().includes(w)));
    if (items.length) return `🍓 Our fruit flavours:\n${fmt(items)}${orderHint()}`;
  }

  // Flavour keyword search (only for questions or single/short phrases).
  if (isQuestion || lower.split(/\s+/).length <= 3) {
    const words = lower.replace(/[?.!]/g, "").split(/\s+/).filter((w) => w.length >= 4);
    for (const w of words) {
      const items = catalogue.filter((p) => p.name.toLowerCase().includes(w));
      if (items.length) {
        return `Here's what we have for "${w}":\n${fmt(items)}${orderHint()}`;
      }
    }
    if (isQuestion) {
      return `Send *menu* to see everything, or ask me for something like *chocolate*, *fruit* or *what's popular*. 🍦`;
    }
  }

  return null;
}
