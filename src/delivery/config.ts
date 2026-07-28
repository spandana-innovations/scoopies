import { getSetting, setSetting } from "../db/settings";

/**
 * Delivery is provider-agnostic. "Own staff" is always available (a flat fee you
 * set); external hyperlocal providers (Porter, Shadowfax, Shiprocket) are opt-in
 * — enable one, paste its API key and quote endpoint, and it joins the price
 * comparison. Config lives in the settings table so it's editable from the
 * dashboard with nothing baked into the image.
 */

export interface ProviderMeta {
  id: string;
  label: string;
  defaultUrl: string;
  docs: string;
}

export const PROVIDER_META: ProviderMeta[] = [
  {
    id: "porter",
    label: "Porter",
    defaultUrl: "https://pfe-apigw.porter.in/v1/get_quote",
    docs: "Porter for Business → API",
  },
  {
    id: "shadowfax",
    label: "Shadowfax",
    defaultUrl: "",
    docs: "Shadowfax partner API",
  },
  {
    id: "shiprocket",
    label: "Shiprocket Quick",
    defaultUrl: "",
    docs: "Shiprocket Quick hyperlocal API",
  },
];

export interface ProviderConfig extends ProviderMeta {
  enabled: boolean;
  key: string;
  url: string;
}

export interface DeliveryConfig {
  ownEnabled: boolean;
  ownFeePaise: number;
  providers: ProviderConfig[];
}

function bool(v: string | undefined): boolean {
  return v === "1" || v === "true" || v === "on";
}

export function deliveryConfig(): DeliveryConfig {
  const ownFee = parseInt(getSetting("delivery_own_fee") ?? "", 10);
  return {
    ownEnabled: getSetting("delivery_own_enabled") !== "0", // on by default
    ownFeePaise: Number.isFinite(ownFee) ? ownFee : 3000, // ₹30 default
    providers: PROVIDER_META.map((m) => ({
      ...m,
      enabled: bool(getSetting(`delivery_${m.id}_enabled`)),
      key: getSetting(`delivery_${m.id}_key`) ?? "",
      url: getSetting(`delivery_${m.id}_url`) || m.defaultUrl,
    })),
  };
}

export function updateDeliveryConfig(body: Record<string, string>): void {
  setSetting("delivery_own_enabled", body.own_enabled ? "1" : "0");
  const ownFeeRupees = parseFloat(body.own_fee ?? "");
  if (Number.isFinite(ownFeeRupees)) setSetting("delivery_own_fee", String(Math.round(ownFeeRupees * 100)));
  for (const m of PROVIDER_META) {
    setSetting(`delivery_${m.id}_enabled`, body[`${m.id}_enabled`] ? "1" : "0");
    setSetting(`delivery_${m.id}_url`, (body[`${m.id}_url`] ?? "").trim());
    // Only overwrite the key when a new value is supplied (blank keeps existing).
    const key = (body[`${m.id}_key`] ?? "").trim();
    if (key) setSetting(`delivery_${m.id}_key`, key);
  }
}
