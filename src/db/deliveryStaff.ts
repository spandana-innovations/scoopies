import { getDb } from "./index";
import type { DeliveryStaff } from "../domain/types";

export function listDeliveryStaff(includeInactive = false): DeliveryStaff[] {
  const sql = includeInactive
    ? "SELECT * FROM delivery_staff ORDER BY name"
    : "SELECT * FROM delivery_staff WHERE is_active = 1 ORDER BY name";
  return getDb().prepare(sql).all() as DeliveryStaff[];
}

export function getDeliveryStaff(id: number): DeliveryStaff | undefined {
  return getDb()
    .prepare("SELECT * FROM delivery_staff WHERE id = ?")
    .get(id) as DeliveryStaff | undefined;
}

export function createDeliveryStaff(name: string, phone?: string | null): DeliveryStaff {
  const info = getDb()
    .prepare("INSERT INTO delivery_staff (name, phone) VALUES (?, ?)")
    .run(name, phone ?? null);
  return getDeliveryStaff(Number(info.lastInsertRowid))!;
}

export function setDeliveryStaffActive(id: number, active: boolean): void {
  getDb()
    .prepare("UPDATE delivery_staff SET is_active = ? WHERE id = ?")
    .run(active ? 1 : 0, id);
}
