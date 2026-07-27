import { getDb } from "./index";
import type { Message } from "../domain/types";

export function logMessage(input: {
  customer_wa_id: string;
  direction: "in" | "out";
  body: string | null;
  kind?: Message["kind"];
}): void {
  getDb()
    .prepare(
      `INSERT INTO messages (customer_wa_id, direction, body, kind)
       VALUES (@customer_wa_id, @direction, @body, @kind)`
    )
    .run({
      customer_wa_id: input.customer_wa_id,
      direction: input.direction,
      body: input.body,
      kind: input.kind ?? "text",
    });
}

/** Most recent messages with a customer, returned oldest-first for display. */
export function conversation(customerWaId: string, limit = 40): Message[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM messages WHERE customer_wa_id = ? ORDER BY id DESC LIMIT ?"
    )
    .all(customerWaId, limit) as Message[];
  return rows.reverse();
}
