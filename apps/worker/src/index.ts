import { authenticate, signTicket, verifyTicket, type AuthUser, type Role } from "./auth";
import { directoryFor } from "./directory-factory";
import type { Env } from "./env";
import { handleMcpBody } from "./mcp/handler";

export { ProjectRoom } from "./room/project-room";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const ticketSecret = (env: Env) => env.WS_TICKET_SECRET ?? (env.DEV_AUTH === "1" ? "dev-only-ticket-secret" : null);
const room = (env: Env, projectId: string) => env.PROJECT_ROOM.get(env.PROJECT_ROOM.idFromName(projectId));

function forward(env: Env, req: Request, projectId: string, userId: string, role: Role) {
  const h = new Headers(req.headers);
  h.set("x-user-id", userId);
  h.set("x-role", role);
  h.set("x-project-id", projectId);
  return room(env, projectId).fetch(new Request(req, { headers: h }));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;

    if (p === "/api/health") return json({ ok: true, service: "pixel", time: Date.now(), devAuth: env.DEV_AUTH === "1", agent: !!env.ANTHROPIC_API_KEY });
    if (!p.startsWith("/api/") && p !== "/mcp") return env.ASSETS.fetch(req);

    let dir;
    try {
      dir = directoryFor(env);
    } catch (e) {
      return json({ error: "server_misconfigured", message: (e as Error).message }, 500);
    }

    // WebSocket: browsers cannot send headers, so auth is a short-lived HMAC ticket.
    const ws = p.match(/^\/api\/projects\/([\w-]+)\/ws$/);
    if (ws) {
      const secret = ticketSecret(env);
      const t = secret ? await verifyTicket(url.searchParams.get("ticket") ?? "", secret) : null;
      if (!t || t.projectId !== ws[1]) return json({ error: "unauthorized" }, 401);
      return forward(env, req, t.projectId, t.userId, t.role);
    }

    const user: AuthUser | null = await authenticate(req, env, (h) => dir.findPat(h));
    if (!user) return json({ error: "unauthorized" }, 401);

    if (p === "/mcp") {
      if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
      }
      const out = await handleMcpBody(body, {
        userId: user.userId,
        listProjects: () => dir.list(user.userId),
        createProject: (name) => dir.create(user.userId, { name }),
        callTool: async (projectId, name, input) => {
          const role = await dir.role(projectId, user.userId);
          if (!role) throw new Error(`Project ${projectId} not found or not shared with you.`);
          if (role === "viewer") throw new Error("You only have view access to this project.");
          return room(env, projectId).mcpTool(projectId, user.userId, name, input);
        },
      });
      return out === null ? new Response(null, { status: 202 }) : json(out);
    }

    if (p === "/api/me") return json({ userId: user.userId, via: user.via });
    if (p === "/api/projects" && req.method === "GET") return json(await dir.list(user.userId));
    if (p === "/api/projects" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { name?: string; width?: number; height?: number; color_mode?: string };
      const name = (b.name ?? "Untitled").toString().slice(0, 120);
      return json(await dir.create(user.userId, { name, ...(b.width ? { width: b.width } : {}), ...(b.height ? { height: b.height } : {}), ...(b.color_mode ? { color_mode: b.color_mode } : {}) }), 201);
    }

    const pm = p.match(/^\/api\/projects\/([\w-]+)(\/.*)$/);
    if (pm) {
      const [, projectId, rest] = pm as unknown as [string, string, string];
      const role = await dir.role(projectId, user.userId);
      if (!role) return json({ error: "not_found" }, 404);
      if (rest === "/ws-ticket") {
        const secret = ticketSecret(env);
        if (!secret) return json({ error: "server_misconfigured", message: "WS_TICKET_SECRET is not set" }, 500);
        return json({ ticket: await signTicket({ userId: user.userId, projectId, role }, secret) });
      }
      if (rest === "/doc.pxl" || rest.startsWith("/refs")) return forward(env, req, projectId, user.userId, role);
    }
    return json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<Env>;
