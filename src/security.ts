import { config } from "./config";
import { getUserByUsername, verifyPassword } from "./db/users";

/**
 * Boot-time security self-check. Flags the two things that undermine everything
 * else if left at defaults: a weak/default SESSION_SECRET (forged logins) and
 * the seeded admin password never being changed. Results are cached and shown
 * to admins as a dashboard banner + logged at startup.
 */

const WEAK_SECRETS = new Set([
  "dev-insecure-session-secret",
  "change-me-to-a-long-random-string",
  "change-me",
  "changeme",
  "secret",
  "password",
]);

function isWeakPassword(pw: string): boolean {
  return (
    pw.length < 10 ||
    ["admin", "change-me", "changeme", "password", "1234", "12345678"].includes(pw.toLowerCase())
  );
}

let cached: string[] | null = null;

export function computeSecurityWarnings(): string[] {
  const warnings: string[] = [];

  if (WEAK_SECRETS.has(config.sessionSecret) || config.sessionSecret.length < 24) {
    warnings.push(
      "Login sessions use a weak or default secret — set a long, random SESSION_SECRET in the server's .env and restart."
    );
  }

  try {
    const admin = getUserByUsername(config.adminUsername);
    if (admin && isWeakPassword(config.adminPassword) && verifyPassword(admin, config.adminPassword)) {
      warnings.push(
        "The admin account is still using the default password — change it under Account → Change password."
      );
    }
  } catch {
    /* DB not ready yet — skip */
  }

  return warnings;
}

/** Cached warnings for per-request use (avoids repeating a bcrypt check). */
export function securityWarnings(): string[] {
  if (cached === null) cached = computeSecurityWarnings();
  return cached;
}

/** Recompute after something that could change the result (e.g. password change). */
export function refreshSecurityWarnings(): void {
  cached = null;
}
