import { logger } from "../utils/logger";
import { deliveryConfig, type ProviderConfig } from "./config";
import type { OrderWithItems } from "../domain/types";

export interface DeliveryQuote {
  id: string; // 'own' | provider id
  label: string;
  feePaise: number | null;
  etaMinutes: number | null;
  available: boolean;
  note?: string;
}

/**
 * Ask every enabled provider for a price and return them sorted cheapest-first,
 * so staff can pick the best deal. "Own staff" is always offered at your flat
 * fee. External providers are best-effort: a provider that isn't configured or
 * doesn't answer is shown as unavailable rather than breaking the comparison.
 */
export async function getQuotes(order: OrderWithItems): Promise<DeliveryQuote[]> {
  const cfg = deliveryConfig();
  const quotes: DeliveryQuote[] = [];

  if (cfg.ownEnabled) {
    quotes.push({
      id: "own",
      label: "Own delivery staff",
      feePaise: cfg.ownFeePaise,
      etaMinutes: null,
      available: true,
    });
  }

  const enabled = cfg.providers.filter((p) => p.enabled);
  const results = await Promise.all(enabled.map((p) => quoteProvider(p, order)));
  quotes.push(...results);

  // Available + cheapest first; unavailable providers sink to the bottom.
  return quotes.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    return (a.feePaise ?? Infinity) - (b.feePaise ?? Infinity);
  });
}

async function quoteProvider(p: ProviderConfig, order: OrderWithItems): Promise<DeliveryQuote> {
  const base: DeliveryQuote = { id: p.id, label: p.label, feePaise: null, etaMinutes: null, available: false };
  if (!p.key || !p.url) {
    return { ...base, note: "Add API key + quote URL to enable" };
  }
  if (order.latitude == null || order.longitude == null) {
    return { ...base, note: "Needs a drop location (customer must share a pin)" };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(p.url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${p.key}`,
        "x-api-key": p.key,
      },
      body: JSON.stringify({
        drop: { lat: order.latitude, lng: order.longitude, address: order.delivery_address },
        order_value_paise: order.total_paise,
        reference: `ORDER${order.id}`,
      }),
    }).finally(() => clearTimeout(timer));

    if (!res.ok) return { ...base, note: `Provider returned ${res.status}` };
    const json = (await res.json()) as Record<string, unknown>;
    const fee = pickFee(json);
    const eta = pickEta(json);
    if (fee == null) return { ...base, note: "Couldn't read a fee from the response" };
    return { ...base, available: true, feePaise: fee, etaMinutes: eta };
  } catch (err) {
    logger.warn({ err, provider: p.id }, "Delivery quote failed");
    return { ...base, note: "No response from provider" };
  }
}

/** Best-effort fee extraction (rupees → paise). Finalise the exact field per provider once live. */
function pickFee(j: Record<string, unknown>): number | null {
  const cands = [j.fee, j.amount, j.total_amount, j.estimated_fare, j.price, (j.quote as Record<string, unknown>)?.fee, (j.data as Record<string, unknown>)?.fee];
  for (const c of cands) {
    const n = typeof c === "string" ? parseFloat(c) : typeof c === "number" ? c : NaN;
    if (Number.isFinite(n)) return Math.round(n * 100);
  }
  return null;
}

function pickEta(j: Record<string, unknown>): number | null {
  const cands = [j.eta_minutes, j.eta, j.duration, j.tat];
  for (const c of cands) {
    const n = typeof c === "string" ? parseFloat(c) : typeof c === "number" ? c : NaN;
    if (Number.isFinite(n)) return Math.round(n);
  }
  return null;
}
