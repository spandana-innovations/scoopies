/**
 * Shared, in-memory WhatsApp connection status so the dashboard can show the
 * link state and the QR to scan — no more SSH-ing to read the logs. The Baileys
 * connector writes here on every connection update; the web route reads it.
 */

export type WaState = "starting" | "qr" | "open" | "close";

export interface WaStatus {
  state: WaState;
  qr: string | null; // raw QR string to render, when awaiting a scan
  qrAt: number; // ms timestamp the current QR was issued (for the countdown)
  reason: string | null; // last disconnect reason (status code), if any
  loggedOut: boolean;
}

let status: WaStatus = { state: "starting", qr: null, qrAt: 0, reason: null, loggedOut: false };
let relinkFn: (() => Promise<void>) | null = null;

export function setWaStatus(patch: Partial<WaStatus>): void {
  status = { ...status, ...patch };
}

export function getWaStatus(): WaStatus {
  return status;
}

/** The connector registers how to force a fresh link (logout + new QR). */
export function setRelink(fn: () => Promise<void>): void {
  relinkFn = fn;
}

export async function requestRelink(): Promise<boolean> {
  if (!relinkFn) return false;
  await relinkFn();
  return true;
}
