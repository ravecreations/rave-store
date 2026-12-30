// Cloudflare Access JWT verification using Web Crypto — no dependency.
//
// Access signs application tokens (the `Cf-Access-Jwt-Assertion` header) with
// RS256. We fetch the team's public keys (JWKS), import the one matching the
// token's `kid`, verify the signature, and validate `iss` / `aud` / `exp`.
//
// This is "Layer 2": it stops anyone bypassing the edge by hitting the origin
// (`*.workers.dev`) directly with a forged header — only a token actually signed
// by Cloudflare for YOUR application passes.

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

// Cache JWKS per team domain (keys rotate rarely). Module scope persists across
// requests in a warm isolate.
const jwksCache = new Map<string, { keys: Jwk[]; fetchedAt: number }>();
const JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour
const JWKS_FETCH_TIMEOUT_MS = 5_000;

/** Test seam: drop the in-memory JWKS cache. */
export function clearAccessCache(): void {
  jwksCache.clear();
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  // Compact JWS segments use unpadded base64url. atob alone accepts whitespace.
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new TypeError("Invalid token segment");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeSegment<T>(seg: string): T {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(seg))) as T;
}

function isRsaVerificationKey(value: unknown): value is Jwk {
  if (!value || typeof value !== "object") return false;
  const { kid, kty, n, e } = value as Partial<Record<keyof Jwk, unknown>>;
  return (
    kty === "RSA" &&
    typeof kid === "string" &&
    kid.length > 0 &&
    typeof n === "string" &&
    n.length > 0 &&
    typeof e === "string" &&
    e.length > 0
  );
}

async function fetchKeys(base: string): Promise<Jwk[]> {
  const res = await fetch(`${base}/cdn-cgi/access/certs`, {
    // Trust only the keys served by the configured Access team endpoint.
    redirect: "error",
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Access JWKS fetch failed: ${res.status}`);
  const data = (await res.json()) as { keys?: unknown } | null;
  // Keep usable entries when the provider publishes mixed key types or a
  // malformed entry alongside a valid RSA key during rotation.
  const keys = Array.isArray(data?.keys) ? data.keys.filter(isRsaVerificationKey) : [];
  if (keys.length === 0) {
    throw new Error("Access JWKS response contained no verification keys");
  }
  jwksCache.set(base, { keys, fetchedAt: Date.now() });
  return keys;
}

async function importVerifyKey(jwk: Jwk): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export interface AccessIdentity {
  email: string;
  sub?: string;
}

interface AccessHeader {
  alg?: string;
  kid?: string;
}
interface AccessPayload {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  email?: string;
  sub?: string;
}

/**
 * Verify a Cloudflare Access JWT. Returns the identity on success, or `null` if
 * the token is missing/malformed/expired, the signature doesn't verify, or the
 * `iss`/`aud` don't match. Throws only on infrastructure errors (JWKS
 * unreachable) — callers should treat a throw as "deny" (fail closed).
 */
export async function verifyAccessJwt(
  token: string,
  opts: { teamDomain: string; aud: string },
): Promise<AccessIdentity | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;

  let header: AccessHeader;
  let payload: AccessPayload;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = decodeSegment<AccessHeader>(h);
    payload = decodeSegment<AccessPayload>(p);
    signature = b64urlToBytes(s);
  } catch {
    return null;
  }
  if (header?.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || !payload) {
    return null;
  }

  // Cheap claim checks before any crypto.
  const base = opts.teamDomain.replace(/\/$/, "");
  if (payload.iss !== base && payload.iss !== `${base}/`) return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!auds.includes(opts.aud)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || now >= payload.exp)
    return null;
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || now < payload.nbf)
  )
    return null;

  const signed = new TextEncoder().encode(`${h}.${p}`);
  const verifyWith = async (keys: Jwk[]): Promise<boolean> => {
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;
    const key = await importVerifyKey(jwk);
    return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, signature, signed);
  };

  const cached = jwksCache.get(base);
  // A cache miss needs only one fetch. Refresh a warm set when its keys may
  // have rotated since it was fetched.
  const keys =
    cached &&
    Date.now() - cached.fetchedAt < JWKS_TTL_MS &&
    cached.keys.some((key) => key.kid === header.kid)
      ? cached.keys
      : await fetchKeys(base);
  if (!(await verifyWith(keys))) return null;

  return { email: payload.email ?? "", sub: payload.sub };
}
