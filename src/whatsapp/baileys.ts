import fs from "fs";
import path from "path";
import pino from "pino";
import qrcodeTerminal from "qrcode-terminal";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  type WASocket,
  type WAMessage,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import { config } from "../config";
import { logger } from "../utils/logger";
import { formatMoney } from "../utils/money";
import { normalizePhone } from "../utils/phone";
import { listProductGroups, getProductByItemNumber } from "../db/products";
import { logMessage } from "../db/messages";
import { shopName } from "../services/settings";
import { createOrderFromCart } from "../services/orderService";
import { parseNativeOrder, parseTextCart, suggestProducts, type RawOrderProduct } from "./cartParser";
import { getCart, addToCart, setCart, clearCart, cartTotalPaise } from "./cartStore";
import { limitToStock } from "./stockLimit";
import {
  isCheckingOut,
  isPlacingOrder,
  updateCheckoutLines,
  startCheckout,
  handleCheckoutText,
  handleCheckoutLocation,
  cancelCheckout,
} from "./checkout";
import { assistantReply } from "./assistant";
import {
  isDiscovering,
  handleDiscoveryText,
  startSurprise,
  startChoose,
  cancelDiscovery,
} from "./discovery";
import { getCustomer, touchCustomer, setProfilePic, setChatJid, customerOrders } from "../db/customers";
import { STATUS_LABELS } from "../domain/types";
import { ownerWhatsapp, whatsappNumber } from "../services/settings";
import { getMessenger, setMessenger } from "./registry";
import { setWaStatus, setRelink } from "./status";
import type { Messenger } from "./types";

// Baileys is chatty; keep its internal logging quiet and route real events
// through our own logger.
const baileysLogger = pino({ level: "silent" });

const GREETINGS = new Set(["hi", "hello", "hey", "start", "hey there"]);
const MENU_WORDS = new Set(["menu", "catalogue", "catalog", "list", "items", "flavours", "flavors"]);
const CONFIRM_WORDS = new Set(["confirm", "yes", "y", "place order", "checkout", "done", "order now", "confirm order"]);
const CANCEL_WORDS = new Set(["cancel", "clear", "reset", "empty", "start over"]);
const CART_WORDS = new Set(["cart", "my cart", "view cart", "basket"]);
const CATEGORY_WORDS = new Set(["categories", "category", "sections", "browse"]);

/** Convert a stored number (or full jid) into a sendable WhatsApp jid. Exported for tests. */
export function toJid(waId: string): string {
  if (waId.includes("@")) return waId;
  const digits = normalizePhone(waId);
  // Longer than any phone number: a privacy "@lid" chat id. WhatsApp answers
  // "bad-request" if one of these is addressed as a phone number.
  return digits.length > 13 ? `${digits}@lid` : `${digits}@s.whatsapp.net`;
}

/**
 * Resolve the jid to actually deliver to. Prefers the exact chat jid we saved
 * when the customer messaged us (correct for modern privacy "@lid" chats, where
 * a reconstructed number@s.whatsapp.net would not deliver); falls back to the
 * plain number. This is why manual dashboard replies now reach the phone.
 */
function toSendJid(waId: string): string {
  if (waId.includes("@")) return waId;
  try {
    const c = getCustomer(waId);
    if (c?.chat_jid) return c.chat_jid;
  } catch {
    /* fall through */
  }
  return toJid(waId);
}

/**
 * Resolves the customer's real phone number. Newer WhatsApp delivers some chats
 * with a privacy "@lid" id instead of the phone number; Baileys exposes the real
 * phone jid via remoteJidAlt / participantAlt, so we prefer any @s.whatsapp.net
 * candidate and fall back to the chat id only if none is available.
 */
function resolveNumber(msg: WAMessage): string {
  const key = msg.key as unknown as Record<string, string | undefined>;
  for (const j of [key.remoteJidAlt, key.remoteJid, key.participantAlt, key.participant]) {
    if (typeof j === "string" && j.endsWith("@s.whatsapp.net")) {
      return j.split("@")[0].split(":")[0];
    }
  }
  return (key.remoteJid ?? "").split("@")[0].split(":")[0];
}

/** Best-effort download of the customer's WhatsApp profile photo into /uploads. */
async function fetchAvatar(sock: WASocket, chatJid: string, number: string): Promise<void> {
  try {
    const url = await sock.profilePictureUrl(chatJid, "image");
    if (!url) return;
    const res = await fetch(url);
    if (!res.ok) return;
    const buf = Buffer.from(await res.arrayBuffer());
    const dir = path.join(config.uploadDir, "avatars");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${number}.jpg`), buf);
    setProfilePic(number, `/uploads/avatars/${number}.jpg`);
  } catch {
    /* profile pic unavailable / private — ignore */
  }
}

export async function startBaileys(): Promise<Messenger> {
  fs.mkdirSync(config.authDir, { recursive: true });
  let auth = await useMultiFileAuthState(config.authDir);

  let version: [number, number, number] | undefined;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch {
    logger.warn("Could not fetch latest WhatsApp version; using Baileys default");
  }

  let sock!: WASocket;
  let ready = false;

  // Wipe the stored session and re-init so the next connect() emits a fresh QR.
  // NB: authDir is a Docker volume mount point — removing the directory itself
  // fails with EBUSY, so we clear its *contents* instead.
  const resetAuth = async () => {
    try {
      fs.mkdirSync(config.authDir, { recursive: true });
      for (const entry of fs.readdirSync(config.authDir)) {
        fs.rmSync(path.join(config.authDir, entry), { recursive: true, force: true });
      }
    } catch (err) {
      logger.warn({ err }, "Could not fully clear WhatsApp auth dir");
    }
    auth = await useMultiFileAuthState(config.authDir);
  };

  // Only the newest socket is "live" — a generation token makes stale sockets'
  // events (from an old logout/reconnect) no-ops, so reconnects never stack.
  let gen = 0;

  const connect = () => {
    const myGen = ++gen;
    sock = makeWASocket({
      version,
      auth: auth.state,
      logger: baileysLogger,
      browser: [config.shopName, "Chrome", "1.0.0"],
      markOnlineOnConnect: false,
    });

    sock.ev.on("creds.update", () => auth.saveCreds());

    sock.ev.on("connection.update", async (update) => {
      if (myGen !== gen) return; // superseded by a newer socket
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        setWaStatus({ state: "qr", qr, qrAt: Date.now(), loggedOut: false });
        logger.info("New WhatsApp QR available — open the dashboard → WhatsApp to scan.");
        qrcodeTerminal.generate(qr, { small: true });
      }

      if (connection === "open") {
        ready = true;
        setWaStatus({ state: "open", qr: null, reason: null, loggedOut: false });
        logger.info("WhatsApp connected and ready");
      }

      if (connection === "close") {
        ready = false;
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output
          ?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        setWaStatus({ state: "close", qr: null, reason: statusCode ? String(statusCode) : null, loggedOut });
        logger.warn({ statusCode }, "WhatsApp connection closed");
        if (myGen !== gen) return; // a newer connect already took over
        if (loggedOut) {
          logger.warn("Logged out; clearing session and requesting a new QR.");
          await resetAuth();
          if (myGen === gen) connect();
        } else {
          setTimeout(() => {
            if (myGen === gen) connect();
          }, 3000);
        }
      }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (myGen !== gen || type !== "notify") return;
      for (const msg of messages) {
        try {
          await handleIncoming(sock, msg);
        } catch (err) {
          logger.error({ err }, "Error handling incoming WhatsApp message");
        }
      }
    });
  };

  connect();

  // Dashboard "Link / re-link": invalidate the current socket, clear the
  // session, and start a single fresh socket that emits a new QR.
  setRelink(async () => {
    gen++; // retire the current socket's handlers immediately
    try {
      sock.end(undefined as unknown as Error);
    } catch {
      /* already down */
    }
    await resetAuth();
    setWaStatus({ state: "starting", qr: null, loggedOut: false });
    connect();
  });

  const messenger: Messenger = {
    isReady: () => ready,
    async sendText(waId, text) {
      await sock.sendMessage(toSendJid(waId), { text });
      logOut(waId, text, "text");
    },
    async sendImage(waId, image, caption) {
      await sock.sendMessage(toSendJid(waId), { image, caption });
      logOut(waId, caption ?? "[image]", "image");
    },
    async sendDocument(waId, document, fileName, mimetype, caption) {
      await sock.sendMessage(toSendJid(waId), {
        document,
        fileName,
        mimetype: mimetype ?? "application/pdf",
        caption,
      });
      logOut(waId, caption ?? `[${fileName}]`, "image");
    },
  };

  setMessenger(messenger);
  return messenger;
}

async function handleIncoming(sock: WASocket, msg: WAMessage): Promise<void> {
  if (!msg.message || msg.key.fromMe) return;

  const remoteJid = msg.key.remoteJid;
  if (
    !remoteJid ||
    remoteJid.endsWith("@g.us") || // ignore group chats
    remoteJid === "status@broadcast"
  ) {
    return;
  }

  const customerWaId = resolveNumber(msg);
  const customerName = msg.pushName ?? undefined;
  const m = msg.message;

  // Remember the contact, the exact jid to reply to, and grab their photo.
  try {
    const existing = getCustomer(customerWaId);
    if (!existing) touchCustomer(customerWaId, customerName ?? null);
    setChatJid(customerWaId, remoteJid);
    if (!existing?.profile_pic_url) void fetchAvatar(sock, remoteJid, customerWaId);
  } catch {
    /* non-fatal */
  }

  // 1) Native WhatsApp catalogue order (cart checkout).
  const orderMessage = m.orderMessage;
  if (orderMessage) {
    logMessage({ customer_wa_id: customerWaId, direction: "in", body: "🛒 Sent a cart", kind: "order" });
    const lines = await extractNativeOrder(sock, orderMessage);
    if (lines.length > 0) {
      // Cap to stock first so the order and payment QR are for what we can supply.
      const limited = limitToStock(lines);
      if (limited.notices.length) {
        const outro = limited.lines.length ? "" : "\n\nSend *menu* to pick something else. 🍦";
        await sock.sendMessage(remoteJid, { text: limited.notices.join("\n") + outro });
      }
      if (limited.lines.length) {
        await createOrderFromCart({ customerWaId, customerName, lines: limited.lines });
      }
    } else {
      await sock.sendMessage(remoteJid, {
        text: "Thanks! We've received your cart and a staff member will confirm it shortly.",
      });
      logger.warn(
        { orderMessage },
        "Received an order message but could not expand its items"
      );
    }
    return;
  }

  // 2) Location share — used to capture a delivery pin during checkout.
  const loc = m.locationMessage;
  if (loc && typeof loc.degreesLatitude === "number") {
    logMessage({ customer_wa_id: customerWaId, direction: "in", body: "📍 Shared location", kind: "text" });
    const result = handleCheckoutLocation(
      customerWaId,
      loc.degreesLatitude,
      loc.degreesLongitude ?? 0
    );
    if (result) {
      for (const msg of result.replies) await sock.sendMessage(remoteJid, { text: msg });
    } else {
      await sock.sendMessage(remoteJid, {
        text: "Thanks for the location! Send *menu* to start an order, and I'll ask for it at checkout. 🍦",
      });
    }
    return;
  }

  // 3) Text: greeting/menu commands, or a free-text order.
  const text = extractText(m);
  if (text) {
    logMessage({ customer_wa_id: customerWaId, direction: "in", body: text, kind: "text" });
    await handleText(sock, remoteJid, customerWaId, customerName, text);
  }
}

/** Records an outgoing message against a customer's conversation (best-effort). */
function logOut(waId: string, body: string, kind: "text" | "image"): void {
  try {
    logMessage({
      customer_wa_id: waId.replace(/@.*$/, ""),
      direction: "out",
      body,
      kind,
    });
  } catch {
    /* logging must never break sending */
  }
}

function extractText(m: WAMessage["message"]): string | undefined {
  if (!m) return undefined;
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    undefined
  );
}

async function extractNativeOrder(
  sock: WASocket,
  orderMessage: NonNullable<WAMessage["message"]>["orderMessage"]
): Promise<ReturnType<typeof parseNativeOrder>> {
  try {
    const orderId = orderMessage?.orderId;
    const token = orderMessage?.token;
    const getOrderDetails = (
      sock as unknown as {
        getOrderDetails?: (id: string, token: string) => Promise<unknown>;
      }
    ).getOrderDetails;

    if (orderId && token && typeof getOrderDetails === "function") {
      const details = (await getOrderDetails(orderId, token as unknown as string)) as {
        products?: {
          id?: string;
          name?: string;
          quantity?: number | string;
          price?: number | string;
          currency?: string;
        }[];
      };
      const products: RawOrderProduct[] = (details?.products ?? []).map((p) => ({
        productId: p.id,
        name: p.name,
        quantity: typeof p.quantity === "string" ? parseInt(p.quantity, 10) : p.quantity,
        price1000: typeof p.price === "string" ? parseInt(p.price, 10) : p.price,
        currency: p.currency,
      }));
      return parseNativeOrder(products);
    }
  } catch (err) {
    logger.error({ err }, "Failed to expand native order details");
  }
  return [];
}

/** Cap the customer's cart to current stock; returns the notices to send, if any. */
function capCartToStock(waId: string): string[] {
  const { lines, notices } = limitToStock(getCart(waId));
  if (notices.length) setCart(waId, lines);
  return notices;
}

/** Add lines to the cart (capped to stock) and return the reply showing the result. */
function addToCartReply(waId: string, lines: Parameters<typeof addToCart>[1]): string {
  addToCart(waId, lines);
  const notices = capCartToStock(waId);
  return [...notices, cartText(getCart(waId))].join("\n\n");
}

/** Exported for tests. */
export async function handleText(
  sock: Pick<WASocket, "sendMessage">,
  remoteJid: string,
  customerWaId: string,
  customerName: string | undefined,
  text: string
): Promise<void> {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const send = (t: string) => sock.sendMessage(remoteJid, { text: t });

  // ── Mid-checkout: route everything through the checkout flow ──
  if (isCheckingOut(customerWaId)) {
    if (CANCEL_WORDS.has(lower)) {
      cancelCheckout(customerWaId);
      clearCart(customerWaId);
      await send("No problem — I've cancelled that. Send *menu* whenever you'd like to start again. 🍦");
      return;
    }
    // Stock may have sold since they built the cart: re-check before placing, and
    // have them confirm the corrected total rather than charging a different one.
    if (isPlacingOrder(customerWaId, trimmed)) {
      const notices = capCartToStock(customerWaId);
      if (notices.length) {
        const cart = getCart(customerWaId);
        if (cart.length === 0) {
          cancelCheckout(customerWaId);
          await send(`${notices.join("\n\n")}\n\nSend *menu* to pick something else. 🍦`);
        } else {
          await send(`${notices.join("\n\n")}\n\n${updateCheckoutLines(customerWaId, cart)}`);
        }
        return;
      }
    }
    const result = handleCheckoutText(customerWaId, trimmed);
    for (const msg of result.replies) await send(msg);
    if (result.done) {
      const lines = getCart(customerWaId);
      clearCart(customerWaId);
      await createOrderFromCart({
        customerWaId,
        customerName: result.done.name ?? customerName ?? undefined,
        customerEmail: result.done.email ?? undefined,
        contactPhone: result.done.contactPhone ?? undefined,
        paymentMethod: result.done.paymentMethod ?? undefined,
        lines,
        fulfilment: result.done.fulfilment,
        deliveryAddress: result.done.address,
        latitude: result.done.latitude,
        longitude: result.done.longitude,
      });
    }
    return;
  }

  // ── Mid-discovery (Surprise Me / Help me choose) ──
  if (isDiscovering(customerWaId)) {
    if (CANCEL_WORDS.has(lower)) {
      cancelDiscovery(customerWaId);
      await send("No worries — cancelled. Send *menu* whenever you're ready. 🍦");
      return;
    }
    const r = handleDiscoveryText(customerWaId, trimmed);
    for (const msg of r.replies) await send(msg);
    if (r.add && r.add.length) {
      await send(addToCartReply(customerWaId, r.add));
    }
    return;
  }

  // Greeting → friendly welcome (personalised for returning customers).
  if (GREETINGS.has(lower)) {
    const profile = getCustomer(customerWaId);
    if (profile && profile.orders_count > 0) {
      await send(
        `👋 Hey${profile.name ? ` ${profile.name}` : ""}, welcome back to *${shopName()}*! 🍦\n\n` +
          `Just tell me what you'd like — like *2 vanilla* — and say *yes* to order. ` +
          `Or send *menu* to see today's flavours.`
      );
    } else {
      await send(welcomeText());
    }
    return;
  }

  // Menu → send the catalogue (split across messages).
  // "Full menu" → the complete numbered list; plain "menu" → a category chooser.
  if (/^(full|all|everything|see all|full menu|whole menu|entire menu|complete menu)$/.test(lower)) {
    for (const msg of menuMessages()) await send(msg);
    return;
  }
  if (MENU_WORDS.has(lower)) {
    await send(categoryChooser());
    return;
  }

  // Categories → show the category list; a category name/number → its items (#4).
  if (CATEGORY_WORDS.has(lower)) {
    await send(categoriesMessage());
    return;
  }
  // "Surprise me" lane → random preference-aware recommendation.
  if (/^(surprise( me)?|random|spin( again)?|surprise me please)$/.test(lower)) {
    for (const m of startSurprise(customerWaId).replies) await send(m);
    return;
  }
  // "Help me choose" lane → guided discovery.
  if (/^(help me (choose|pick)|choose|pick( for me)?|help choose|help pick|guide me|recommend( me)?|suggest something|what do you recommend)$/.test(lower)) {
    for (const m of startChoose(customerWaId).replies) await send(m);
    return;
  }
  // "Track my order" lane.
  if (/^(track|track my order|order status|status|where('?s| is)? my order|my order)$/.test(lower)) {
    await send(trackOrderText(customerWaId));
    return;
  }
  // "Talk to a human" lane → notify the shop and reassure the customer.
  if (/^(human|agent|talk to (a )?(human|person|agent)|customer care|support|representative|help me please)$/.test(lower)) {
    await humanHandoff(send, customerWaId, customerName);
    return;
  }

  const catMsg = categorySelection(lower);
  if (catMsg) {
    await send(catMsg);
    return;
  }

  // "photo 12" / "pic 34" → send that item's picture.
  const photoReq = lower.match(/^(?:photo|pic|picture|image|show)\s*#?\s*(\d+)$/);
  if (photoReq) {
    await sendProductPhoto(sock, remoteJid, parseInt(photoReq[1], 10));
    return;
  }

  // CONFIRM → begin checkout (fulfilment → address → confirm details).
  if (CONFIRM_WORDS.has(lower)) {
    const cart = getCart(customerWaId);
    if (cart.length === 0) {
      await send("Your cart is empty. Send *menu* to browse, then add items before confirming. 🍦");
      return;
    }
    const notices = capCartToStock(customerWaId);
    if (notices.length) {
      await send([...notices, cartText(getCart(customerWaId))].join("\n\n"));
      return;
    }
    const profile = getCustomer(customerWaId);
    const result = startCheckout(customerWaId, cart, {
      name: profile?.name ?? customerName ?? null,
      email: profile?.email ?? null,
      address: profile?.address ?? null,
      latitude: profile?.latitude ?? null,
      longitude: profile?.longitude ?? null,
      returning: !!(profile && profile.orders_count > 0),
    });
    for (const msg of result.replies) await send(msg);
    return;
  }

  // CANCEL → empty the cart.
  if (CANCEL_WORDS.has(lower)) {
    clearCart(customerWaId);
    await send("🧹 Cart cleared. Send *menu* whenever you'd like to start a new order.");
    return;
  }

  // CART → show the current cart.
  if (CART_WORDS.has(lower)) {
    await send(cartText(getCart(customerWaId)));
    return;
  }

  // Try to read items (by number or name) and ADD them to the cart.
  const lines = parseTextCart(trimmed);
  if (lines.length > 0) {
    await send(addToCartReply(customerWaId, lines));
    return;
  }

  // Natural questions: "what's popular", "chocolate?", "fruit flavours", etc.
  const smart = assistantReply(trimmed);
  if (smart) {
    await send(smart);
    return;
  }

  // "Did you mean…" — fuzzy-match the phrase to real items before giving up,
  // so typos and loose names ("belgan choclate") still land somewhere useful.
  const guesses = suggestProducts(trimmed);
  if (guesses.length) {
    const list = guesses
      .map((p) => `${p.item_number ?? "•"}. ${p.name} — ${formatMoney(p.price_paise)}`)
      .join("\n");
    await send(
      `Hmm, I couldn't find *"${trimmed}"* exactly. Did you mean:\n${list}\n\n` +
        `Order by name like *2 ${guesses[0].name.split(" ")[0].toLowerCase()}*` +
        (guesses[0].item_number != null ? `, or by number like *${guesses[0].item_number} x 2*` : "") +
        ` — or say *menu* or *help me pick*.`
    );
    return;
  }

  // Fallback help — never creates an order.
  await send(
    `Sorry, I didn't quite catch that. 🍦 You can:\n\n` +
      `🍦 Tell me what you'd like — like *2 vanilla*\n` +
      `🍨 Or browse: say *menu*, a *category*, or *help me pick*\n` +
      `💬 Ask me *what's popular*, *under 50*, or *chocolate*\n` +
      `✅ When you're done, just say *yes* to place your order`
  );
}

function welcomeText(): string {
  return `👋 Hey! Welcome to *${shopName()}* — I speak fluent ice cream. 🍦\n\n` + categoriesMessage();
}

/** #4 The opening prompt: our menu categories + the quick lanes from the blueprint. */
/** A → first category, B → second, … (falls back to numbers past 26). */
function letterFor(i: number): string {
  return i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

function categoriesMessage(): string {
  const groups = listProductGroups();
  if (groups.length === 0) {
    return "Our menu is being set up — please check back shortly! 🍦";
  }
  const lines = groups.map((g, i) => `${letterFor(i)}. ${g.category} (${g.items.length})`);
  return (
    `🍨 *What are we scooping today?*\n\n` +
    lines.join("\n") +
    `\n\n🍦 *Just tell me what you'd like* — like *2 vanilla* — and I'll add it up.\n` +
    `Or reply a *letter* to browse that category.\n\n` +
    `More options: *full* (whole menu) · *help me pick* · *track* · *human*`
  );
}

/** The menu request: ask which category they'd like, lettered, + a full-menu option. */
function categoryChooser(): string {
  const groups = listProductGroups();
  if (groups.length === 0) {
    return "Our menu is being set up — please check back shortly! 🍦";
  }
  const lines = groups.map((g, i) => `${letterFor(i)}. ${g.category} (${g.items.length})`);
  return (
    `🍨 *Which would you like to see?*\n\n` +
    lines.join("\n") +
    `\n\nReply a *letter* (like *A*) to see that category.\n` +
    `Or reply *full* to see the whole menu. 🍦`
  );
}

/** "Track my order" — the customer's latest active (or most recent) order + status. */
function trackOrderText(waId: string): string {
  const orders = customerOrders(waId);
  if (!orders.length) {
    return `I don't see any orders under this number yet. Send *menu* to start one! 🍦`;
  }
  const active =
    orders.find((o) => o.status !== "completed" && o.status !== "cancelled") ?? orders[0];
  return (
    `📦 Order #${active.id}: *${STATUS_LABELS[active.status]}*\n` +
    `Total ${formatMoney(active.total_paise)} · placed ${active.created_at}\n\n` +
    `Need anything else? Reply *menu* to order more, or *human* to reach our team.` +
    (active.payment_link_url && !active.paid_at
      ? `\n💳 Pay now: ${active.payment_link_url}`
      : "")
  );
}

/** "Talk to a human" — reassure the customer and ping the shop owner with context. */
async function humanHandoff(
  send: (t: string) => Promise<unknown>,
  waId: string,
  name: string | undefined
): Promise<void> {
  const shopNum = whatsappNumber();
  await send(
    `You got it — I'm bringing in a human from our team. They'll reply right here shortly. 🍦` +
      (shopNum ? `\n\n📞 In a hurry? Tap to call us: tel:+${shopNum}` : "")
  );
  const owner = ownerWhatsapp();
  if (!owner) return;
  const cart = getCart(waId);
  const summary =
    `🙋 *Human requested*\n` +
    `Customer: ${name || "?"} (+${waId})\n` +
    `Cart: ${cart.length ? cart.map((l) => `${l.quantity}× ${l.name}`).join(", ") : "empty"}`;
  try {
    await getMessenger().sendText(owner, summary);
  } catch {
    /* non-fatal */
  }
}

/** If the text is a category name or its number, return that category's items. */
function categorySelection(lower: string): string | null {
  const groups = listProductGroups();
  if (groups.length === 0) return null;
  let g = groups.find((x) => x.category.toLowerCase() === lower);
  // Categories are chosen by LETTER (A → 1st, B → 2nd, …). Bare numbers are
  // deliberately NOT categories — they're item numbers, so "12" adds item 12
  // rather than opening category 12.
  if (!g && /^[a-z]$/.test(lower)) {
    const idx = lower.charCodeAt(0) - 97;
    if (idx >= 0 && idx < groups.length) g = groups[idx];
  }
  if (!g) return null;
  const items = g.items.map(
    (p) => `${p.item_number != null ? p.item_number + ". " : ""}${p.name} — ${formatMoney(p.price_paise)}`
  );
  const first = g.items.find((p) => p.item_number != null);
  return (
    `🍦 *${g.category}*\n\n` +
    items.join("\n") +
    `\n\nJust tell me what you'd like` +
    (first
      ? ` — by name like *2 ${first.name.split(" ")[0].toLowerCase()}*, or by number like *${first.item_number} x 2*`
      : "") +
    ` — browse another category, or say *yes* when you're done.`
  );
}

/** Renders the current cart with a confirm prompt (or an empty-cart nudge). */
function cartText(cart: ReturnType<typeof getCart>): string {
  if (cart.length === 0) {
    return "🛒 Your cart is empty. Send *menu* to browse and add items.";
  }
  const lines = cart.map(
    (l) => `• ${l.quantity} × ${l.name} — ${formatMoney(l.unitPricePaise * l.quantity)}`
  );
  return (
    `🛒 *Your cart*\n` +
    lines.join("\n") +
    `\n────────────\n*Total: ${formatMoney(cartTotalPaise(cart))}*\n\n` +
    `✅ Say *yes* to place your order\n` +
    `➕ Add more any time — like *2 vanilla*\n` +
    `🗑️ Say *cancel* to clear the cart`
  );
}

/** Sends a product's branded photo (with a caption) for "photo <n>" requests. */
async function sendProductPhoto(
  sock: Pick<WASocket, "sendMessage">,
  jid: string,
  itemNo: number
): Promise<void> {
  const p = getProductByItemNumber(itemNo);
  if (!p) {
    await sock.sendMessage(jid, {
      text: `Sorry, I couldn't find item ${itemNo}. Send *menu* to see the list.`,
    });
    return;
  }
  const caption = `${p.item_number}. ${p.name} — ${formatMoney(p.price_paise)}`;
  if (p.image_url && p.image_url.startsWith("/")) {
    const file = path.join(__dirname, "..", "..", "public", p.image_url.slice(1));
    try {
      const buf = fs.readFileSync(file);
      await sock.sendMessage(jid, { image: buf, caption });
      return;
    } catch (err) {
      logger.warn({ err, file }, "Could not read product image");
    }
  }
  await sock.sendMessage(jid, { text: `${caption}\n(No photo available yet.)` });
}

/**
 * Builds the customer-facing menu, grouped by category and numbered by item
 * number. 100+ items won't fit in a single WhatsApp message, so this returns a
 * list of message-sized chunks (kept under ~3500 chars, split on group edges).
 */
function menuMessages(): string[] {
  const groups = listProductGroups();
  if (groups.length === 0) {
    return ["Our menu is being updated — please check back shortly! 🍦"];
  }

  const header =
    `🍦 *${shopName()}* — Menu\n` +
    `To order, tell me the flavour and how many — like *2 vanilla* — ` +
    `or use the item number, like *23 x 4*.\n`;

  const chunks: string[] = [];
  let buf = header;

  for (const g of groups) {
    let section = `\n*${g.category}*\n`;
    for (const p of g.items) {
      const sold = p.stock <= 0 ? " _(sold out)_" : "";
      section += `${p.item_number ?? "•"}. ${p.name} — ${formatMoney(
        p.price_paise
      )}${sold}\n`;
    }
    if (buf.length + section.length > 3500) {
      chunks.push(buf.trimEnd());
      buf = section;
    } else {
      buf += section;
    }
  }
  if (buf.trim()) chunks.push(buf.trimEnd());
  return chunks;
}
