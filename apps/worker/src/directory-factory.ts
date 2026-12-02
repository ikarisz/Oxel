import { DevDirectory, SupabaseDirectory, type Directory } from "./directory";
import type { Env } from "./env";

/** Supabase when the service-role key is configured, otherwise the local dev directory (DEV_AUTH only). */
export function directoryFor(env: Env): Directory {
  if (env.SUPABASE_SERVICE_ROLE_KEY) return new SupabaseDirectory(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  if (env.DEV_AUTH === "1") return new DevDirectory(env.BLOBS);
  throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured (set DEV_AUTH=1 for local development)");
}
