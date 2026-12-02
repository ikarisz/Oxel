import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface AuthUser {
  userId: string;
  via: "jwt" | "pat" | "dev";
}

export interface AuthConfig {
  SUPABASE_URL: string;
  SUPABASE_JWT_SECRET?: string;
  /** "1" enables the local dev bypass (no Supabase needed). Never set in production. */
  DEV_AUTH?: string;
}

const te = new TextEncoder();
const jwksCache = new Map<string, JWTVerifyGetKey>();

/** Verify a Supabase access token: JWKS (asymmetric keys) or the legacy HS256 secret. */
export async function verifySupabaseJwt(token: string, cfg: AuthConfig): Promise<string> {
  if (cfg.SUPABASE_JWT_SECRET) {
    const { payload } = await jwtVerify(token, te.encode(cfg.SUPABASE_JWT_SECRET), { algorithms: ["HS256"] });
    if (!payload.sub) throw new Error("token has no sub");
    return payload.sub;
  }
  const url = `${cfg.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`;
  let jwks = jwksCache.get(url);
  if (!jwks) jwksCache.set(url, (jwks = createRemoteJWKSet(new URL(url))));
  const { payload } = await jwtVerify(token, jwks, { issuer: `${cfg.SUPABASE_URL.replace(/\/$/, "")}/auth/v1` });
  if (!payload.sub) throw new Error("token has no sub");
  return payload.sub;
}

export const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;

/**
 * Resolve the caller. PATs (`pxl_…`) are looked up through `findPat` (sha256 hash).
 * With DEV_AUTH=1 and no token, everyone is "dev-user".
 */
export async function authenticate(req: Request, cfg: AuthConfig, findPat: (hash: string) => Promise<string | null>): Promise<AuthUser | null> {
  const token = bearer(req);
  if (!token) return cfg.DEV_AUTH === "1" ? { userId: "dev-user", via: "dev" } : null;
  if (token.startsWith("pxl_")) {
    const userId = await findPat(await sha256Hex(token));
    return userId ? { userId, via: "pat" } : null;
  }
  if (cfg.DEV_AUTH === "1" && token === "dev") return { userId: "dev-user", via: "dev" };
  try {
    return { userId: await verifySupabaseJwt(token, cfg), via: "jwt" };
  } catch {
    return null;
  }
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", te.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- WebSocket tickets (HMAC, 30 s) ----------

export interface Ticket {
  userId: string;
  projectId: string;
  role: Role;
  exp: number;
}
export type Role = "owner" | "editor" | "viewer";

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", te.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signTicket(t: Omit<Ticket, "exp">, secret: string, ttlMs = 30_000, now = Date.now()): Promise<string> {
  const body = b64url(te.encode(JSON.stringify({ ...t, exp: now + ttlMs })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), te.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function verifyTicket(ticket: string, secret: string, now = Date.now()): Promise<Ticket | null> {
  const [body, sig] = ticket.split(".");
  if (!body || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(sig), te.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  const t = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Ticket;
  return t.exp > now ? t : null;
}
