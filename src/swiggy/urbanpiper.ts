import crypto from "crypto";
import { z } from "zod";
import { logger } from "../utils/logger";
import { swiggyConfig } from "./config";

/**
 * UrbanPiper relay for Swiggy orders.
 * Docs: https://api-docs.urbanpiper.com/downstream (Order Relay, Order Status Update)
 */
const API = "https://pos-int.urbanpiper.com/external/api/v1";

/** Constant-time check of the shared token sent with each webhook. */
export function validToken(given: string | undefined): boolean {
  const { token, enabled } = swiggyConfig();
  if (!enabled || !token || !given) return false;
  const hash = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(hash(token), hash(given));
}

// Only the fields we use; everything else in the payload is ignored.
const id = z.union([z.string(), z.number()]).transform(String);
const money = z.coerce.number().finite().nonnegative();
const optionalMoney = z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/).transform(Number)]).nullish().catch(null);
const optionalText = z.string().nullish().catch(null);

const relaySchema = z.object({
  customer: z.object({ name: optionalText }).nullish(),
  order: z.object({
    details: z.object({
      id,
      channel: z.string(),
      merchant_ref_id: id.nullish(),
      ext_platforms: z.array(z.object({ id: id.nullish() })).nullish(),
      order_total: optionalMoney,
      payable_amount: optionalMoney,
      instructions: optionalText,
    }),
    items: z
      .array(
        z.object({
          title: z.string(),
          merchant_id: id.nullish(),
          price: money,
          quantity: z.coerce.number().int().positive(),
          instructions: optionalText,
          options_to_add: z
            .array(z.object({ title: z.string(), price: money.catch(0), quantity: z.coerce.number().int().positive().catch(1) }))
            .nullish(),
        })
      )
      .min(1),
  }),
});

const statusSchema = z.object({
  order_id: id,
  new_state: z.string(),
  additional_info: z
    .object({ external_channel: z.object({ name: optionalText, order_id: id.nullish() }).nullish() })
    .nullish(),
});

export interface RelayedOrder {
  aggregatorId: string;
  channel: string;
  externalRef: string;
  customerName: string | null;
  note: string | null;
  totalPaise: number | null;
  lines: { sku: string | null; name: string; quantity: number; unitPricePaise: number }[];
}

export type SwiggyEvent =
  | { kind: "order"; order: RelayedOrder }
  | { kind: "status"; aggregatorId: string; externalRef: string | null; state: string };

/** Turns a webhook body into an event, or null if it isn't one we understand. */
export function parseEvent(body: unknown): SwiggyEvent | null {
  const relay = relaySchema.safeParse(body);
  if (relay.success) {
    const { details, items } = relay.data.order;
    const paise = (rupees: number) => Math.round(rupees * 100);
    const total = details.order_total ?? details.payable_amount;
    const notes = [details.instructions, ...items.map((i) => (i.instructions ? `${i.title}: ${i.instructions}` : ""))];
    return {
      kind: "order",
      order: {
        aggregatorId: details.id,
        channel: details.channel.toLowerCase(),
        externalRef: details.ext_platforms?.find((p) => p.id)?.id || details.merchant_ref_id || details.id,
        customerName: relay.data.customer?.name?.trim() || null,
        note: notes.filter(Boolean).join(" | ") || null,
        totalPaise: total != null ? paise(total) : null,
        lines: items.map((i) => {
          const options = i.options_to_add ?? [];
          return {
            sku: i.merchant_id || null,
            name: options.length ? `${i.title} (${options.map((o) => o.title).join(", ")})` : i.title,
            quantity: i.quantity,
            unitPricePaise: paise(i.price + options.reduce((n, o) => n + o.price * o.quantity, 0)),
          };
        }),
      },
    };
  }
  const status = statusSchema.safeParse(body);
  if (status.success) {
    return {
      kind: "status",
      aggregatorId: status.data.order_id,
      externalRef: status.data.additional_info?.external_channel?.order_id ?? null,
      state: status.data.new_state,
    };
  }
  logger.warn({ issues: relay.error.issues.slice(0, 5) }, "Unrecognised Swiggy webhook");
  return null;
}

/** Tells Swiggy (via UrbanPiper) about a status change. Throws if it wasn't accepted. */
export async function pushStatus(
  aggregatorId: string,
  status: "Acknowledged" | "Food Ready" | "Cancelled"
): Promise<void> {
  const c = swiggyConfig();
  const res = await fetch(`${API}/orders/${encodeURIComponent(aggregatorId)}/status/`, {
    method: "PUT",
    headers: {
      Authorization: `apikey ${c.username}:${c.apiKey}`,
      "X-UPR-Biz-Id": c.bizId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(
      status === "Cancelled" ? { new_status: status, reason_code: "unspecified" } : { new_status: status }
    ),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`UrbanPiper answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
