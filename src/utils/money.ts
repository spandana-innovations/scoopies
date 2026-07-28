import { currencySymbol } from "../services/settings";

/**
 * All money is stored and handled as integer paise (1 rupee = 100 paise) to
 * avoid floating-point rounding errors. Format helpers convert to a display
 * string only at the edges (messages, dashboard, UPI amount).
 */

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

/** Rupees as a decimal string, e.g. 12500 paise -> "125.00" (for UPI am= field). */
export function paiseToAmountString(paise: number): string {
  return (paise / 100).toFixed(2);
}

/** Display string with currency symbol and Indian grouping, e.g. "₹125" or "₹1,250". */
export function formatMoney(paise: number): string {
  const rupees = paise / 100;
  const hasPaise = paise % 100 !== 0;
  const body = rupees.toLocaleString("en-IN", {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: hasPaise ? 2 : 0,
  });
  return `${currencySymbol()}${body}`;
}

/** Parse a rupee value (number or string like "125" / "125.50") into paise. */
export function rupeesToPaise(rupees: number | string): number {
  const n = typeof rupees === "string" ? parseFloat(rupees) : rupees;
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}
