import type { Role } from "./auth";

/** Project metadata + permissions (Supabase in production, R2 JSON file in local dev). */
export interface ProjectInfo {
  id: string;
  name: string;
  owner_id: string;
  width: number | null;
  height: number | null;
  color_mode: string | null;
  updated_at: string;
}

export interface RunRecord {
  id: string;
  project_id: string;
  user_id: string;
  source: "app" | "mcp";
  prompt?: string;
  status: string;
  steps: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  finished_at?: string | null;
}

export interface Directory {
  list(userId: string): Promise<ProjectInfo[]>;
  create(userId: string, input: { name: string; width?: number; height?: number; color_mode?: string }): Promise<ProjectInfo>;
  role(projectId: string, userId: string): Promise<Role | null>;
  findPat(hash: string): Promise<string | null>;
  recordRun(run: RunRecord): Promise<void>;
}

/** Supabase REST with the service-role key (Worker-side only). */
export class SupabaseDirectory implements Directory {
  private cache = new Map<string, { role: Role | null; at: number }>();
  constructor(
    private url: string,
    private key: string,
    private f: typeof fetch = fetch,
  ) {}

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.f(`${this.url.replace(/\/$/, "")}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: this.key, authorization: `Bearer ${this.key}`, "content-type": "application/json", prefer: "return=representation", ...init.headers },
    });
    if (!res.ok) throw new Error(`supabase ${path.split("?")[0]}: ${res.status} ${await res.text()}`);
    return (res.status === 204 ? null : await res.json()) as T;
  }

  async list(userId: string) {
    const own = await this.rest<ProjectInfo[]>(`projects?owner_id=eq.${encodeURIComponent(userId)}&select=*&order=updated_at.desc`);
    const mem = await this.rest<{ project_id: string }[]>(`project_members?user_id=eq.${encodeURIComponent(userId)}&select=project_id`);
    const shared = mem.length ? await this.rest<ProjectInfo[]>(`projects?id=in.(${mem.map((m) => m.project_id).join(",")})&select=*`) : [];
    return [...own, ...shared];
  }

  async create(userId: string, input: { name: string; width?: number; height?: number; color_mode?: string }) {
    const [p] = await this.rest<ProjectInfo[]>("projects", { method: "POST", body: JSON.stringify({ owner_id: userId, ...input }) });
    return p!;
  }

  async role(projectId: string, userId: string): Promise<Role | null> {
    const k = `${projectId}:${userId}`;
    const c = this.cache.get(k);
    if (c && Date.now() - c.at < 60_000) return c.role;
    let role: Role | null = null;
    const [p] = await this.rest<{ owner_id: string }[]>(`projects?id=eq.${encodeURIComponent(projectId)}&select=owner_id`);
    if (p?.owner_id === userId) role = "owner";
    else if (p) {
      const [m] = await this.rest<{ role: Role }[]>(`project_members?project_id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(userId)}&select=role`);
      role = m?.role ?? null;
    }
    this.cache.set(k, { role, at: Date.now() });
    return role;
  }

  async findPat(hash: string) {
    const [t] = await this.rest<{ id: string; user_id: string }[]>(`api_tokens?token_hash=eq.${hash}&revoked_at=is.null&select=id,user_id`);
    if (!t) return null;
    await this.rest(`api_tokens?id=eq.${t.id}`, { method: "PATCH", body: JSON.stringify({ last_used_at: new Date().toISOString() }), headers: { prefer: "return=minimal" } });
    return t.user_id;
  }

  async recordRun(run: RunRecord) {
    await this.rest("agent_runs", { method: "POST", body: JSON.stringify(run), headers: { prefer: "resolution=merge-duplicates,return=minimal" } });
  }
}

/** Local dev: everything in one JSON object in R2; the dev user owns every project. */
export class DevDirectory implements Directory {
  constructor(private r2: Pick<R2Bucket, "get" | "put">) {}

  private async load(): Promise<{ projects: ProjectInfo[]; runs: RunRecord[] }> {
    const o = await this.r2.get("dev/directory.json");
    return o ? ((await o.json()) as { projects: ProjectInfo[]; runs: RunRecord[] }) : { projects: [], runs: [] };
  }
  private save(d: { projects: ProjectInfo[]; runs: RunRecord[] }) {
    return this.r2.put("dev/directory.json", JSON.stringify(d));
  }

  async list(userId: string) {
    return (await this.load()).projects.filter((p) => p.owner_id === userId);
  }
  async create(userId: string, input: { name: string; width?: number; height?: number; color_mode?: string }) {
    const d = await this.load();
    const p: ProjectInfo = { id: crypto.randomUUID(), name: input.name, owner_id: userId, width: input.width ?? null, height: input.height ?? null, color_mode: input.color_mode ?? null, updated_at: new Date().toISOString() };
    d.projects.unshift(p);
    await this.save(d);
    return p;
  }
  async role(projectId: string, userId: string): Promise<Role | null> {
    const p = (await this.load()).projects.find((x) => x.id === projectId);
    return p && p.owner_id === userId ? "owner" : null;
  }
  async findPat(hash: string) {
    return hash ? "dev-user" : null;
  }
  async recordRun(run: RunRecord) {
    const d = await this.load();
    d.runs = [run, ...d.runs.filter((r) => r.id !== run.id)].slice(0, 200);
    await this.save(d);
  }
}
