import bcrypt from "bcryptjs";
import { getDb } from "./index";
import type { DashboardUser } from "../domain/types";

export function getUserByUsername(username: string): DashboardUser | undefined {
  return getDb()
    .prepare("SELECT * FROM dashboard_users WHERE username = ?")
    .get(username) as DashboardUser | undefined;
}

export function countUsers(): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM dashboard_users")
    .get() as { n: number };
  return row.n;
}

export function createUser(username: string, plainPassword: string): DashboardUser {
  const hash = bcrypt.hashSync(plainPassword, 10);
  const info = getDb()
    .prepare("INSERT INTO dashboard_users (username, password_hash) VALUES (?, ?)")
    .run(username, hash);
  return getDb()
    .prepare("SELECT * FROM dashboard_users WHERE id = ?")
    .get(Number(info.lastInsertRowid)) as DashboardUser;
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

export function getUserById(id: number): DashboardUser | undefined {
  return getDb()
    .prepare("SELECT * FROM dashboard_users WHERE id = ?")
    .get(id) as DashboardUser | undefined;
}
