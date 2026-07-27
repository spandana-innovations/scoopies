import bcrypt from "bcryptjs";
import { getDb } from "./index";
import type { DashboardUser, UserRole } from "../domain/types";

export function getUserByUsername(username: string): DashboardUser | undefined {
  return getDb()
    .prepare("SELECT * FROM dashboard_users WHERE username = ?")
    .get(username) as DashboardUser | undefined;
}

export function getUserById(id: number): DashboardUser | undefined {
  return getDb()
    .prepare("SELECT * FROM dashboard_users WHERE id = ?")
    .get(id) as DashboardUser | undefined;
}

export function listUsers(): DashboardUser[] {
  return getDb()
    .prepare("SELECT * FROM dashboard_users ORDER BY role = 'admin' DESC, username")
    .all() as DashboardUser[];
}

export function countUsers(): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM dashboard_users")
    .get() as { n: number };
  return row.n;
}

/** Number of active admins — used to prevent locking yourself out. */
export function countActiveAdmins(): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM dashboard_users WHERE role = 'admin' AND is_active = 1")
    .get() as { n: number };
  return row.n;
}

export function createUser(
  username: string,
  plainPassword: string,
  role: UserRole = "staff"
): DashboardUser {
  const hash = bcrypt.hashSync(plainPassword, 10);
  const info = getDb()
    .prepare(
      "INSERT INTO dashboard_users (username, password_hash, role) VALUES (?, ?, ?)"
    )
    .run(username, hash, role);
  return getUserById(Number(info.lastInsertRowid))!;
}

export function verifyPassword(user: DashboardUser, plainPassword: string): boolean {
  return bcrypt.compareSync(plainPassword, user.password_hash);
}

export function updatePassword(userId: number, newPlainPassword: string): void {
  const hash = bcrypt.hashSync(newPlainPassword, 10);
  getDb()
    .prepare("UPDATE dashboard_users SET password_hash = ? WHERE id = ?")
    .run(hash, userId);
}

export function setUserRole(userId: number, role: UserRole): void {
  getDb().prepare("UPDATE dashboard_users SET role = ? WHERE id = ?").run(role, userId);
}

export function setUserActive(userId: number, active: boolean): void {
  getDb()
    .prepare("UPDATE dashboard_users SET is_active = ? WHERE id = ?")
    .run(active ? 1 : 0, userId);
}

export function deleteUser(userId: number): void {
  getDb().prepare("DELETE FROM dashboard_users WHERE id = ?").run(userId);
}
