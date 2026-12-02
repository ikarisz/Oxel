import type { ProjectRoom } from "./room/project-room";

export interface Env {
  PROJECT_ROOM: DurableObjectNamespace<ProjectRoom>;
  BLOBS: R2Bucket;
  ASSETS: Fetcher;
  SUPABASE_URL: string;
  AGENT_MAX_STEPS: string;
  AGENT_MAX_COST_USD: string;
  ANTHROPIC_API_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  WS_TICKET_SECRET?: string;
  SUPABASE_JWT_SECRET?: string;
  /** "1" = local dev without Supabase (never in production). */
  DEV_AUTH?: string;
}
