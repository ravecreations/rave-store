import type { AstroCookies } from "astro";
import type { D1Database } from "@cloudflare/workers-types";
import { getSetting } from "../settings/db";
import { hashPassword } from "./password";
import { signSession } from "./session";

const HASH_KEY = "admin_password_hash";
export const ADMIN_SESSION_COOKIE = "admin_session";
const SESSION_TTL = 7 * 24 * 3600;
export const MIN_ADMIN_PASSWORD_LENGTH = 12;
export const MAX_ADMIN_PASSWORD_LENGTH = 1024;

export function adminPasswordHash(db: D1Database): Promise<string | null> {
  return getSetting(db, HASH_KEY);
}

/** Initialize a local shop without overwriting a credential from another setup attempt. */
export async function initializeAdminPassword(db: D1Database, password: string): Promise<boolean> {
  const hash = await hashPassword(password);
  const result = await db
    .prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value = ''",
    )
    .bind(HASH_KEY, hash)
    .run();
  return result.meta.changes === 1;
}

export async function setAdminSession(
  cookies: AstroCookies,
  secret: string,
  hash: string,
  secure: boolean,
): Promise<void> {
  const token = await signSession(secret, hash, SESSION_TTL, Date.now() / 1000);
  cookies.set(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL,
  });
}
