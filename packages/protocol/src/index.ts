// Wire protocol shared by apps/web and apps/worker (docs/PLAN.md §7).
// Runtime zod validation is added in M2; these types are the contract.
import type { Command, Region } from "@oxel/core";

export interface UiContext {
  layerId?: string;
  frameId?: string;
  selection?: Region;
}

export type C2S =
  | { t: "hello"; lastSeq: number | null }
  | { t: "cmd"; cid: string; cmd: Command }
  | { t: "undo" }
  | { t: "redo" }
  | { t: "presence"; cursor?: [number, number]; layerId?: string; frameId?: string; selection?: Region }
  | { t: "agent.prompt"; text: string; attachments?: { refId: string }[]; context: UiContext }
  | { t: "agent.stop"; runId: string }
  | { t: "agent.undo"; runId: string };

export interface Peer {
  id: string;
  label: string;
  cursor?: [number, number];
  isAgent?: boolean;
}

export type AgentEvent =
  | { k: "status"; status: "queued" | "running" | "waiting" | "done" | "stopped" | "error"; message?: string }
  | { k: "text"; delta: string }
  | { k: "progress"; text: string }
  | { k: "tool"; id: string; name: string; summary: string; phase: "start" | "end"; ok?: boolean; thumb?: string }
  | { k: "usage"; inputTokens: number; outputTokens: number; cacheRead: number; costUsd: number };

export type S2C =
  | { t: "snapshot"; seq: number; url: string }
  | { t: "ops"; from: number; ops: { seq: number; author: string; cmd: Command }[] }
  | { t: "ack"; cid: string; seq: number }
  | { t: "reject"; cid: string; reason: string }
  | { t: "presence"; peers: Peer[] }
  | { t: "agent"; runId: string; ev: AgentEvent }
  | { t: "hello"; peerId: string; userId: string; role: "owner" | "editor" | "viewer"; agent: { runId: string; status: string } | null };

// ---------- runtime validation (M2) ----------
import { z } from "zod";

const RegionZ = z.object({ x: z.number().int(), y: z.number().int(), w: z.number().int().positive(), h: z.number().int().positive() });
const UiContextZ = z.object({ layerId: z.string().optional(), frameId: z.string().optional(), selection: RegionZ.optional() });
/** Commands are validated in depth by applyCommand; here we only check the envelope. */
const CommandZ = z.custom<Command>((v) => typeof v === "object" && v !== null && typeof (v as { t?: unknown }).t === "string");

export const C2SSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), lastSeq: z.number().int().nullable() }),
  z.object({ t: z.literal("cmd"), cid: z.string().max(64), cmd: CommandZ }),
  z.object({ t: z.literal("undo") }),
  z.object({ t: z.literal("redo") }),
  z.object({ t: z.literal("presence"), cursor: z.tuple([z.number(), z.number()]).optional(), layerId: z.string().optional(), frameId: z.string().optional(), selection: RegionZ.optional() }),
  z.object({ t: z.literal("agent.prompt"), text: z.string().min(1).max(20000), attachments: z.array(z.object({ refId: z.string() })).optional(), context: UiContextZ }),
  z.object({ t: z.literal("agent.stop"), runId: z.string() }),
  z.object({ t: z.literal("agent.undo"), runId: z.string() }),
]);

export function parseC2S(raw: string): C2S | null {
  try {
    const r = C2SSchema.safeParse(JSON.parse(raw));
    return r.success ? (r.data as C2S) : null;
  } catch {
    return null;
  }
}
