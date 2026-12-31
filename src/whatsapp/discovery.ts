import { listProducts } from "../db/products";
import { formatMoney } from "../utils/money";
import type { Product } from "../domain/types";
import type { IncomingOrder } from "./types";

/**
 * Guided discovery + "Surprise Me" flows, modelled on the Scoopies chatbot
 * blueprint. Keyword-driven (no LLM): a tiny per-customer state machine that
 * asks one short question at a time, then either lists matching items or
 * recommends a random-but-sensible pick the customer can add to their cart.
 */

type Line = IncomingOrder["lines"][number];

type Step =
  | "sm_who"
  | "sm_chaos"
  | "sm_exclude"
  | "smg_count"
  | "smg_exclude"
  | "hc_type"
  | "hc_family"
  | "offer"; // a recommendation is on the table (add / spin again)

interface Session {
  step: Step;
  mode: "surprise" | "choose";
  exclude?: string;
  groupSize?: number;
  rec?: Line[]; // the current recommendation, added on "yes"
}

const sessions = new Map<string, Session>();

export function isDiscovering(waId: string): boolean {
  return sessions.has(waId);
}
export function cancelDiscovery(waId: string): void {
  sessions.delete(waId);
}

export interface DiscoveryResult {
  replies: string[];
  add?: Line[]; // lines to push into the cart (customer accepted a rec)
  done?: boolean;
}

// ── product classification (heuristics over name + category) ────────────────

function inStock(): Product[] {
  return listProducts().filter((p) => p.stock > 0);
}
function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
function toLine(p: Product, qty = 1): Line {
  return { productRef: p.sku, name: p.name, quantity: qty, unitPricePaise: p.price_paise };
}

const FRUIT = /mango|strawberry|anana|pineapple|muskmelon|chik|sapota|black ?currant|anjeer|fig|seethaphal|custard apple|jackfruit|raspberry|watermelon|draksh|aam|fruit/i;
const NUTTY = /nut|kaju|almond|badam|pista|walnut|nutz|shahi|american/i;
const CHOCO = /choco|belgian choc|chocolate/i;
const CREAMY = /vanilla|malai|madagascar|cream|kulfi|milk/i;

function families(p: Product): string[] {
  const n = p.name;
  const fam: string[] = [];
  if (CHOCO.test(n)) fam.push("chocolate");
  if (FRUIT.test(n)) fam.push("fruit");
  if (NUTTY.test(n)) fam.push("nutty");
  if (CREAMY.test(n)) fam.push("creamy");
  if (/vanilla|butterscotch|strawberry|chocolate/i.test(n)) fam.push("classic");
  return fam;
}

function typeOf(p: Product): string {
  const s = (p.category + " " + p.name).toLowerCase();
  if (/pizza/.test(s)) return "pizza";
  if (/bulk/.test(s)) return "bulk";
  if (/family|litre|liter|\dl\b|tub/.test(s)) return "family";
  if (/kone|cone/.test(s)) return "cone";
  if (/cup/.test(s)) return "cup";
  if (/sundae/.test(s)) return "sundae";
  if (/kulfi|candy|novelt/.test(s)) return "candy";
  return "scoop";
}

const TYPE_LABELS: Record<string, string> = {
  scoop: "Scoops", sundae: "Sundaes", candy: "Candies/Kulfis", cone: "Cones",
  cup: "Cups", family: "Family Packs", bulk: "Bulk Packs", pizza: "Ice Cream Pizza",
};
const TYPE_ORDER = ["scoop", "sundae", "candy", "cone", "cup", "family", "bulk", "pizza"];

function excluded(p: Product, exclude?: string): boolean {
  if (!exclude || exclude === "none") return false;
  const fam = families(p);
  if (exclude === "nuts" && fam.includes("nutty")) return true;
  if (exclude === "chocolate" && fam.includes("chocolate")) return true;
  if (exclude === "fruit" && fam.includes("fruit")) return true;
  return false;
}

function parseExclude(t: string): string {
  if (/no ?nut|nut/.test(t)) return "nuts";
  if (/choc/.test(t)) return "chocolate";
  if (/fruit/.test(t)) return "fruit";
  if (/dairy|milk/.test(t)) return "dairy";
  return "none";
}

// ── entry points ────────────────────────────────────────────────────────────

export function startSurprise(waId: string): DiscoveryResult {
  sessions.set(waId, { step: "sm_who", mode: "surprise" });
  return { replies: [`One person, or a group? I need to know how much happiness to allocate. 🍨`] };
}

export function startChoose(waId: string): DiscoveryResult {
  sessions.set(waId, { step: "hc_type", mode: "choose" });
  return {
    replies: [
      `Let's start with the format — what are you in the mood to hold?\n\n` +
        `1. Scoop  2. Sundae  3. Candy/Kulfi  4. Cone\n5. Cup  6. Family Pack  7. Bulk Pack  8. Ice Cream Pizza`,
    ],
  };
}

// ── main handler ─────────────────────────────────────────────────────────────

export function handleDiscoveryText(waId: string, input: string): DiscoveryResult {
  const s = sessions.get(waId);
  if (!s) return { replies: [] };
  const t = input.trim().toLowerCase();

  // Accept a recommendation.
  if (s.step === "offer") {
    if (/^(yes|y|add|sure|ok|okay|go|yep|👍)/.test(t) && s.rec) {
      const add = s.rec;
      sessions.delete(waId);
      return { replies: [`Excellent choice. Adding it now 👇`], add, done: true };
    }
    if (/spin|again|another|more|no|different/.test(t)) {
      return s.mode === "surprise" && s.groupSize ? spinGroup(s) : spinSingle(s);
    }
    return { replies: [`Reply *YES* to add it, or *spin* for another pick.`] };
  }

  switch (s.step) {
    case "sm_who": {
      const num = parseInt(t.replace(/[^\d]/g, ""), 10);
      if (/group|party|family|friends|people|couple|every/.test(t) || (num && num > 1)) {
        s.groupSize = num && num > 1 ? num : undefined;
        if (s.groupSize) {
          s.step = "smg_exclude";
          return { replies: [`${s.groupSize} people — got it. Any allergies or no-go flavours? (nuts, chocolate, fruit, or none)`] };
        }
        s.step = "smg_count";
        return { replies: [`How many people are we feeding?`] };
      }
      s.step = "sm_chaos";
      return { replies: [`Choose your chaos level: 1 *Safe favourite*, 2 *Try something new*, 3 *Total surprise*.`] };
    }
    case "sm_chaos":
      s.step = "sm_exclude";
      return { replies: [`Any no-go zone? nuts, chocolate, fruit — or *none*.`] };
    case "sm_exclude":
      s.exclude = parseExclude(t);
      return spinSingle(s);
    case "smg_count": {
      const num = parseInt(t.replace(/[^\d]/g, ""), 10);
      s.groupSize = Number.isFinite(num) && num > 0 ? num : 4;
      s.step = "smg_exclude";
      return { replies: [`${s.groupSize} people. Any allergies or no-go flavours? (nuts, chocolate, fruit, or none)`] };
    }
    case "smg_exclude":
      s.exclude = parseExclude(t);
      return spinGroup(s);
    case "hc_type": {
      const type = matchType(t);
      if (!type) return { replies: [`Pick a number 1-8, or type e.g. *scoop*, *sundae*, *cup*.`] };
      // For formats where flavour matters, ask the family; otherwise list directly.
      if (type === "scoop" || type === "cup" || type === "cone") {
        s.step = "hc_family";
        (s as Session & { type?: string }).type = type;
        return { replies: [`Nice. What's the flavour mood? Reply a letter:\n\nA — 🥛 Creamy\nB — 🍓 Fruit\nC — 🍫 Chocolate\nD — 🥜 Nutty\nE — 🍦 Classic\nF — 🎲 Surprise me`] };
      }
      return listType(waId, type);
    }
    case "hc_family": {
      const type = (s as Session & { type?: string }).type || "scoop";
      if (/surprise/.test(t) || /^f$/.test(t)) {
        s.mode = "surprise";
        s.exclude = "none";
        return spinSingle(s);
      }
      const fam = matchFamily(t);
      return listTypeFamily(waId, type, fam);
    }
  }
  return { replies: [] };
}

// ── recommendation builders ──────────────────────────────────────────────────

function spinSingle(s: Session): DiscoveryResult {
  const pool = inStock().filter((p) => !excluded(p, s.exclude));
  if (pool.length === 0) {
    sessions.delete("");
    return { replies: [`Hmm, nothing in stock matches that right now. Send *menu* to browse. 🍦`], done: true };
  }
  const p = pick(pool);
  s.rec = [toLine(p)];
  s.step = "offer";
  return {
    replies: [
      `🎡 The wheel has spoken: item ${p.item_number ?? "?"}, *${p.name}* at ${formatMoney(p.price_paise)}.\n` +
        `Add it, or reply *spin* for another?`,
    ],
  };
}

function spinGroup(s: Session): DiscoveryResult {
  const size = s.groupSize || 4;
  const pool = inStock().filter((p) => !excluded(p, s.exclude));
  const singles = pool.filter((p) => ["scoop", "candy", "cone", "cup", "sundae"].includes(typeOf(p)));
  const base = singles.length ? singles : pool;
  if (base.length === 0) {
    sessions.delete("");
    return { replies: [`Nothing in stock matches that mix right now. Send *menu* to browse. 🍦`], done: true };
  }
  // Pick a spread of a few distinct flavours, ~1 per person, capped for variety.
  const chosen: Line[] = [];
  const used = new Set<number>();
  const distinct = Math.min(4, base.length);
  for (let i = 0; i < distinct; i++) {
    const p = pick(base.filter((x) => !used.has(x.id)) as Product[]);
    if (!p) break;
    used.add(p.id);
    const qty = Math.max(1, Math.round(size / distinct));
    chosen.push(toLine(p, qty));
  }
  s.rec = chosen;
  s.step = "offer";
  const lines = chosen.map((l) => `• ${l.quantity} × ${l.name} — ${formatMoney((l.unitPricePaise ?? 0) * l.quantity)}`);
  const total = chosen.reduce((n, l) => n + (l.unitPricePaise ?? 0) * l.quantity, 0);
  return {
    replies: [
      `🎉 A random crowd-pleasing mix for ${size}:\n${lines.join("\n")}\n────────────\n` +
        `Subtotal: ${formatMoney(total)}\n\nAdd this mix, or reply *spin* for a different one?`,
    ],
  };
}

// ── guided listing ───────────────────────────────────────────────────────────

function listType(waId: string, type: string): DiscoveryResult {
  const items = inStock().filter((p) => typeOf(p) === type);
  sessions.delete(waId);
  if (!items.length) return { replies: [`No ${TYPE_LABELS[type] || type} in stock right now — send *menu* to browse. 🍦`], done: true };
  return { replies: [`🍦 *${TYPE_LABELS[type] || type}*\n${fmt(items)}\n\nAdd by number, e.g. *${items[0].item_number} x 2*.`], done: true };
}

function listTypeFamily(waId: string, type: string, fam: string): DiscoveryResult {
  let items = inStock().filter((p) => typeOf(p) === type && families(p).includes(fam));
  if (!items.length) items = inStock().filter((p) => typeOf(p) === type);
  sessions.delete(waId);
  if (!items.length) return { replies: [`Nothing in stock there right now — send *menu* to browse. 🍦`], done: true };
  return { replies: [`🍦 *${fam} ${TYPE_LABELS[type] || type}*\n${fmt(items)}\n\nAdd by number, e.g. *${items[0].item_number} x 2*.`], done: true };
}

function fmt(items: Product[], limit = 14): string {
  return items.slice(0, limit).map((p) => `${p.item_number ?? "•"}. ${p.name} — ${formatMoney(p.price_paise)}`).join("\n");
}

function matchType(t: string): string | null {
  const n = parseInt(t, 10);
  if (n >= 1 && n <= TYPE_ORDER.length) return TYPE_ORDER[n - 1];
  if (/scoop/.test(t)) return "scoop";
  if (/sundae/.test(t)) return "sundae";
  if (/candy|kulfi/.test(t)) return "candy";
  if (/cone|kone/.test(t)) return "cone";
  if (/cup/.test(t)) return "cup";
  if (/family|litre|liter|pack/.test(t)) return "family";
  if (/bulk/.test(t)) return "bulk";
  if (/pizza/.test(t)) return "pizza";
  return null;
}

function matchFamily(t: string): string {
  // Letter shortcuts (A creamy, B fruit, C chocolate, D nutty, E classic).
  if (/^a$/.test(t) || /cream|milk|vanilla/.test(t)) return "creamy";
  if (/^b$/.test(t) || /fruit/.test(t)) return "fruit";
  if (/^c$/.test(t) || /choc/.test(t)) return "chocolate";
  if (/^d$/.test(t) || /nut/.test(t)) return "nutty";
  return "classic";
}
