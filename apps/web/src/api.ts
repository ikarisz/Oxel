import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** Supabase client with the public anon key only (service-role key never reaches the browser). */
export const supabase: SupabaseClient | null = url && anon ? createClient(url, anon) : null;

async function token(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const t = await token();
  const res = await fetch(path, { ...init, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(init.body && !(init.body instanceof Blob) ? { "content-type": "application/json" } : {}), ...init.headers } });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export interface Health {
  ok: boolean;
  devAuth: boolean;
  agent: boolean;
}
