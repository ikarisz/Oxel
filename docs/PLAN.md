# Pixel — แผนการสร้าง (Handoff สำหรับ AI coding agent)

> สถานะ: v1 draft · 2026-12-02
> อ่านคู่กับ `AGENTS.md` (กติกา) และ `docs/AI-TOOLS.md` (สเปก tools ของ Claude)

---

## 0. การตัดสินใจที่ล็อกแล้ว (ค่าเริ่มต้น — เจ้าของเปลี่ยนได้)

| เรื่อง | ตัดสินใจ |
|---|---|
| ผู้ใช้ | Multi-user พร้อมเป็น SaaS: login ด้วย Supabase Auth, โปรเจกต์เป็นของผู้ใช้, แชร์ให้สมาชิกได้ |
| API key ของ Claude | Key ของแพลตฟอร์ม (Worker secret) + บันทึก usage/cost ต่อผู้ใช้ — BYOK เป็นงานภายหลัง |
| ความละเอียด | สูงสุด 1024×1024 ต่อ sprite. ≤128 ถือว่า "low-res" (AI ใช้ char-grid ได้ทั้งภาพ), >128 ใช้ region + primitives |
| Color mode | **Indexed เป็นค่าเริ่มต้น** (สูงสุด 256 สี, index 0 = transparent) + โหมด RGBA สำหรับงาน hi-res |
| Export | PNG sheet + JSON (Aseprite-compatible hash/array), Godot `SpriteFrames` (.tres), Phaser atlas, Unity (sheet + JSON slice), GIF/APNG |
| ลำดับงาน | Agent-first: core → backend realtime → viewer ขั้นต่ำ → **agent v1** → ค่อยขยาย editor ให้ครบ |
| Hosting | Cloudflare Worker ตัวเดียว (static assets + API + DO) + R2; Supabase (Auth + Postgres) |

---

## 1. เป้าหมาย / ไม่ใช่เป้าหมาย

**เป้าหมาย**
- Claude วาด pixel art คุณภาพใช้ในเกมได้ จาก (ก) คำสั่งข้อความ (ข) ภาพอ้างอิง — รวมถึง sprite sheet อนิเมชัน, แสงเงา, FX
- AI สร้าง workspace แบบมือโปร: แยกเลเยอร์ตามหน้าที่ (lineart/base/shade/highlight/outline/fx), palette เป็น ramp
- มนุษย์ดู AI วาด **สด** บน canvas, หยุด/สั่งต่อ/แก้มือร่วมได้
- ดูอนิเมชันของ sprite sheet ได้ทันที (preview + game sandbox)
- ภายนอกสั่งงานผ่าน **MCP** ได้ (Claude Code / Claude Desktop)

**ไม่ใช่เป้าหมาย (v1)**: วาดแบบ painting ความละเอียดสูงแบบ Photoshop, 3D, tilemap editor เต็มรูปแบบ, แอปมือถือ, การทำงานพร้อมกันหลายคนแบบ CRDT (ใช้ server-ordered op log แทน)

---

## 2. สถาปัตยกรรมบน Cloudflare + Supabase

```
Browser (React/Vite, WebGL2)
  │  ① HTTPS  /api/*  (JWT ของ Supabase)
  │  ② WSS    /api/projects/:id/ws
  ▼
Cloudflare Worker  (apps/worker)
  ├─ static assets (build ของ apps/web)
  ├─ REST: projects CRUD, upload reference, export, tokens   ──► Supabase Postgres (RLS)
  ├─ /mcp  (MCP streamable HTTP, PAT auth)
  └─ route WS/RPC ──► Durable Object  ProjectRoom  (1 ตัว ต่อ 1 project)
                        ├─ เอกสารใน memory (core Document)
                        ├─ SQLite: op log, agent messages, run state
                        ├─ WebSocket hibernation: broadcast ops / agent events
                        ├─ Agent runner (state machine ขับด้วย alarm)
                        │     └─► api.anthropic.com  (claude-opus-5-5)
                        └─ R2: snapshots (.pxl), reference images, exports, blobs
```

| ส่วน | หน้าที่ | ทำไม |
|---|---|---|
| **Durable Object `ProjectRoom`** | แหล่งความจริงของเอกสาร, เรียงลำดับ command, broadcast, รัน agent | single-threaded → ไม่มี race, อยู่ใกล้ข้อมูล, WebSocket hibernation ประหยัด |
| **DO SQLite** | op log, ประวัติ agent, สถานะ run | durable ทันที, query ได้ |
| **R2** | snapshot เอกสาร, ภาพ ref, ไฟล์ export, payload ใหญ่ | blob ถูกและเร็ว, อยู่บน CF |
| **Supabase Auth** | login (email magic link + OAuth Google/GitHub) | เจ้าของใช้อยู่แล้ว |
| **Supabase Postgres** | users, projects metadata, members, references index, agent_runs/usage, PAT | relational + RLS + dashboard |
| **Worker** | auth gate, REST, MCP, routing ไป DO | |

> **ไม่ใช้** Supabase Realtime (DO ทำแทน) และ Supabase Storage (R2 ทำแทน)

---

## 3. โครงสร้าง repo

```
pixel/
├─ AGENTS.md  CLAUDE.md
├─ docs/  PLAN.md  AI-TOOLS.md  PROGRESS.md
├─ package.json  pnpm-workspace.yaml  tsconfig.base.json  vitest.workspace.ts
├─ packages/
│  ├─ core/            # pure TS: model, commands, raster, render, codecs
│  │  └─ src/
│  │     ├─ model/         document.ts, palette.ts, layer.ts, frame.ts, cel.ts, tiles.ts, rig.ts
│  │     ├─ commands/      types.ts, apply.ts, invert.ts, validate.ts
│  │     ├─ raster/        line.ts (bresenham + pixel-perfect), ellipse.ts, polygon.ts, fill.ts,
│  │     │                 bezier.ts, rotsprite.ts, scale.ts, outline.ts, cleanup.ts, dither.ts
│  │     ├─ color/         oklab.ts, quantize.ts (k-means OKLab), ramps.ts
│  │     ├─ render/        composite.ts, blend.ts, png.ts (encode/decode), overlay.ts (grid+labels), sheet.ts
│  │     ├─ codec/         chargrid.ts, patch.ts (base64+deflate), pxl.ts (ไฟล์ zip)
│  │     ├─ analyze/       stats.ts, orphans.ts, silhouette.ts, diff.ts
│  │     └─ export/        aseprite-json.ts, godot.ts, phaser.ts, gif.ts
│  ├─ agent-tools/     # tool registry: zod schema + handler → Command[] + content
│  │  └─ src/  registry.ts, context.ts, tools/*.ts, to-anthropic.ts, to-mcp.ts, prompts/system.md
│  ├─ protocol/        # ชนิดข้อความ WS + REST DTO (zod) ใช้ร่วม web/worker
│  └─ ui/              # (ถ้าจำเป็น) component กลาง
├─ apps/
│  ├─ web/             # React + Vite
│  │  └─ src/  app/, canvas/ (webgl renderer), panels/ (layers, palette, timeline, preview, chat),
│  │           tools/ (pencil, brush, fill, select...), store/ (zustand), net/ (ws client), auth/
│  └─ worker/          # Cloudflare Worker + DO
│     ├─ wrangler.jsonc
│     └─ src/  index.ts (router), auth.ts, routes/*.ts, room/project-room.ts,
│              room/agent-runner.ts, room/persistence.ts, mcp/server.ts, supabase.ts, pricing.ts
├─ supabase/
│  └─ migrations/  0001_init.sql
└─ bench/            # benchmark ของ agent: tasks/*.json, refs/*.png, run.ts, rubric.md
```

---

## 4. Data model (`packages/core/src/model`)

```ts
export type ColorMode = "indexed" | "rgba";

export interface Document {
  id: string;
  version: number;              // = seq ของ op ล่าสุดที่ apply
  sprite: Sprite;
}

export interface Sprite {
  width: number; height: number;     // 1..1024
  colorMode: ColorMode;
  palette: Palette;                  // ใช้ทั้งสองโหมด (rgba ใช้เป็น swatches)
  layers: Layer[];                   // ลำดับ: index 0 = ล่างสุด
  frames: Frame[];
  cels: Record<CelKey, Cel>;         // CelKey = `${layerId}:${frameId}`
  tags: Tag[];
  rig?: Rig;
  slices: Slice[];                   // pivot/hitbox สำหรับ export
  gridSize?: { w: number; h: number }; // สำหรับ sprite sheet ที่ import
}

export interface Palette {
  colors: number[];                  // RGBA packed uint32; colors[0] = transparent
  ramps: Ramp[];
}
export interface Ramp { id: string; name: string; indices: number[]; note?: string } // มืด → สว่าง

export type LayerRole = "reference" | "sketch" | "lineart" | "base" | "shade" | "highlight"
  | "outline" | "fx" | "normal" | "emissive" | "other";

export interface Layer {
  id: string; name: string; role: LayerRole;
  kind: "raster" | "group" | "reference";
  parentId?: string;                 // group
  visible: boolean; locked: boolean; alphaLock: boolean;
  opacity: number;                   // 0..1
  blend: "normal" | "multiply" | "screen" | "add" | "overlay";
  clipToBelow: boolean;
  exportable: boolean;               // reference/sketch = false
}

export interface Frame { id: string; durationMs: number }
export interface Tag { id: string; name: string; from: number; to: number; direction: "forward" | "reverse" | "pingpong"; color?: string }

export interface Cel {
  layerId: string; frameId: string;
  tiles: Map<number, Tile>;          // key = ty * tilesX + tx, tile 64×64, ไม่มี = ว่าง
  linkedTo?: CelKey;                 // linked cel (ใช้พิกเซลร่วม)
}
export type Tile = Uint8Array /* indexed */ | Uint32Array /* rgba */;

export interface Rig {
  parts: { id: string; name: string; layerId: string; pivot: [number, number]; parentId?: string }[];
  poses: Record<string /*frameId*/, Record<string /*partId*/, { dx: number; dy: number; rot: number; flipX?: boolean }>>;
}
export interface Slice { id: string; name: string; kind: "pivot" | "hitbox" | "nine"; rect: Region; frameId?: string }
export interface Region { x: number; y: number; w: number; h: number }
```

ขีดจำกัด (ตรวจใน `validate.ts`): ≤1024×1024, ≤64 layers, ≤256 frames, ≤256 สี, ≤64 tags

---

## 5. ระบบ Command (`packages/core/src/commands`)

ชนิด command **มีน้อยและเสถียร** — tool ระดับสูงทุกตัว compile ลงมาเป็นชุดนี้

```ts
export type Command =
  | { t: "sprite.create"; width: number; height: number; colorMode: ColorMode; palette: number[] }
  | { t: "sprite.resize"; width: number; height: number; anchor: "tl" | "c" }
  | { t: "palette.set"; colors: number[] }                 // ทั้งพาเลต
  | { t: "palette.ramps"; ramps: Ramp[] }
  | { t: "layer.add"; layer: Layer; index: number }
  | { t: "layer.update"; id: string; patch: Partial<Omit<Layer, "id">> }
  | { t: "layer.move"; id: string; index: number; parentId?: string }
  | { t: "layer.remove"; id: string }
  | { t: "frame.add"; frame: Frame; index: number; copyFrom?: string }
  | { t: "frame.update"; id: string; patch: Partial<Omit<Frame, "id">> }
  | { t: "frame.move"; id: string; index: number }
  | { t: "frame.remove"; id: string }
  | { t: "tag.set"; tag: Tag } | { t: "tag.remove"; id: string }
  | { t: "cel.patch"; layerId: string; frameId: string; region: Region; data: PatchData; mask?: string }
  | { t: "cel.clear"; layerId: string; frameId: string }
  | { t: "cel.link"; layerId: string; frameId: string; to: CelKey | null }
  | { t: "rig.set"; rig: Rig | null }
  | { t: "slice.set"; slice: Slice } | { t: "slice.remove"; id: string }
  | { t: "batch"; label: string; cmds: Command[] };       // undo เป็นก้อนเดียว

// PatchData: base64 ของ deflate(Uint8Array|Uint32Array) ขนาด w*h; หรือ { blob: "r2key" } ถ้า >256KB
```

- `applyCommand(doc, cmd) → { inverse: Command }` — **แก้ `doc` แบบ in-place** (เร็วกว่าการ copy เอกสาร) แล้วคืน inverse ที่คำนวณตอน apply; ถ้า command ไม่ถูกต้องจะ throw `CommandError` และเอกสารไม่เปลี่ยน (batch rollback อัตโนมัติ)
- มี `doc.restore` (แทนทั้งสไปรต์) เป็น inverse ของ `sprite.create` / `sprite.resize`
- `cel.patch` + `mask` (bitmask base64) = เขียนเฉพาะบางพิกเซลใน region (ใช้กับ paint_grid ที่มีช่อง "ไม่แตะ")
- Undo/redo **แยกตาม author** (`user:<uid>` / `agent:<runId>`) — undo ของคนไม่ไปย้อนงานของ AI
- เทสต์บังคับ: property test `apply(apply(doc, c).inverse) ≡ doc` สำหรับทุกชนิด command

---

## 6. Rendering (`packages/core/src/render`)

- `composite(doc, frameId, opts) → Uint32Array RGBA` — เคารพ visible/opacity/blend/clip/group; opts: `{ layers?, includeNonExportable?, onion?: {prev, next, tint} }`
- `encodePng(rgba, w, h)` / `decodePng` — pure TS (ใช้ `fast-png` หรือเขียนเองด้วย `fflate`) ใช้ได้ใน Worker
- `scaleNearest(rgba, w, h, k)`
- `overlay.ts` — สำหรับ AI: เส้น grid ทุกพิกเซลเมื่อ scale ≥ 6, เส้นเข้มทุก 8 px, **ตัวเลขพิกัดตามขอบบน/ซ้าย** (bitmap font 3×5 ฝังในโค้ด), พื้นหลัง checker หรือสีที่กำหนด
- `sheet.ts` — pack เฟรมเป็น sheet (grid / packed + trim) + metadata
- ฝั่ง web ใช้ WebGL2 แยก (ดู §12) แต่ golden tests ใช้ core composite เป็นความจริง

---

## 7. Realtime protocol (`packages/protocol`)

```ts
// client → room
type C2S =
  | { t: "hello"; lastSeq: number | null }
  | { t: "cmd"; cid: string; cmd: Command }              // cid = client op id
  | { t: "undo" } | { t: "redo" }
  | { t: "presence"; cursor?: [number, number]; layerId?: string; frameId?: string; selection?: Region }
  | { t: "agent.prompt"; text: string; attachments?: { refId: string }[]; context: UiContext }
  | { t: "agent.stop"; runId: string };

// room → client
type S2C =
  | { t: "snapshot"; seq: number; url: string }           // signed URL ไปยัง .pxl ใน R2 (หรือ inline ถ้าเล็ก)
  | { t: "ops"; from: number; ops: { seq: number; author: string; cmd: Command }[] }
  | { t: "ack"; cid: string; seq: number } | { t: "reject"; cid: string; reason: string }
  | { t: "presence"; peers: Peer[] }                       // รวม AI cursor: { id: "agent", cursor, label }
  | { t: "agent"; runId: string; ev: AgentEvent };

type AgentEvent =
  | { k: "status"; status: "queued" | "running" | "waiting" | "done" | "stopped" | "error"; message?: string }
  | { k: "text"; delta: string }                           // ข้อความถึงผู้ใช้
  | { k: "progress"; text: string }                        // progress update ระหว่าง tool calls
  | { k: "tool"; id: string; name: string; summary: string; phase: "start" | "end"; ok?: boolean; thumb?: string }
  | { k: "usage"; inputTokens: number; outputTokens: number; cacheRead: number; costUsd: number };
```

- ฝั่ง client apply command แบบ optimistic → ถ้า `reject` ให้ rebase/ย้อน (เรียบง่าย: ขอ snapshot ใหม่)
- การลากเส้นของมนุษย์: preview ใน local ระหว่างลาก แล้วส่ง `cel.patch` ก้อนเดียวตอน pointerup
- AI cursor: runner ส่ง presence ของ `agent` ไปยังจุดศูนย์กลางของ region ที่เพิ่งแก้

---

## 8. Persistence

### 8.1 DO SQLite (`room/persistence.ts`)
```sql
CREATE TABLE ops (seq INTEGER PRIMARY KEY, author TEXT NOT NULL, cmd TEXT NOT NULL,
                  inverse TEXT NOT NULL, undo_group TEXT, ts INTEGER NOT NULL, undone INTEGER DEFAULT 0);
CREATE TABLE snapshots (seq INTEGER PRIMARY KEY, r2_key TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE agent_runs (run_id TEXT PRIMARY KEY, user_id TEXT, status TEXT, step INTEGER DEFAULT 0,
                         stop_requested INTEGER DEFAULT 0, started_at INTEGER, updated_at INTEGER,
                         usage TEXT, error TEXT);
CREATE TABLE agent_messages (run_id TEXT, idx INTEGER, role TEXT, content TEXT, PRIMARY KEY (run_id, idx));
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);   -- project_id, owner, settings
```
- โหลด: snapshot ล่าสุดจาก R2 → replay ops หลังจากนั้น
- Snapshot ทุก 200 ops หรือ idle 60 วินาที → `R2: projects/{pid}/snap/{seq}.pxl`, เก็บ 10 อันล่าสุด
- ops เก่ากว่า snapshot ที่ 3 ย้อนหลัง → ลบได้ (เก็บ history ย้อนหลังพอสมควร)
- ประวัติ agent ทั้งบทสนทนา (agent_messages) อยู่ใน DO เพราะต้อง append-only และอ่านทุก step

### 8.2 R2 layout
```
projects/{pid}/snap/{seq}.pxl
projects/{pid}/refs/{refId}.{png|jpg|webp}
projects/{pid}/blobs/{sha256}            # PatchData ขนาดใหญ่
projects/{pid}/exports/{exportId}/...    # sheet.png, sheet.json, .tres, .gif
projects/{pid}/thumb.png
```

### 8.3 ไฟล์ `.pxl`
zip (ใช้ `fflate`) ที่มี `document.json` ไฟล์เดียว: `{ format: 1, id, version, sprite: SerializedSprite }` โดยพิกเซลของแต่ละ cel เก็บเป็น patch ที่เข้ารหัสแล้ว (bbox + base64(deflate)) — export/import ให้ผู้ใช้ได้ด้วย. ถ้าวันหลังไฟล์ใหญ่จนเป็นปัญหาค่อยแยกเป็น `cels/*.bin` (เพิ่ม `format: 2`)

### 8.4 Supabase (`supabase/migrations/0001_init.sql`)
```sql
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text, created_at timestamptz default now()
);
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade,
  name text not null, width int, height int, color_mode text,
  thumb_key text, last_seq bigint default 0,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create table public.project_members (
  project_id uuid references public.projects on delete cascade,
  user_id uuid references auth.users on delete cascade,
  role text not null check (role in ('editor','viewer')),
  primary key (project_id, user_id)
);
create table public.references (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects on delete cascade,
  r2_key text not null, mime text, width int, height int, created_at timestamptz default now()
);
create table public.agent_runs (
  id text primary key, project_id uuid references public.projects on delete cascade,
  user_id uuid references auth.users, source text check (source in ('app','mcp')),
  prompt text, status text, steps int default 0,
  input_tokens bigint default 0, output_tokens bigint default 0,
  cache_read_tokens bigint default 0, cache_write_tokens bigint default 0,
  cost_usd numeric(10,4) default 0,
  started_at timestamptz default now(), finished_at timestamptz
);
create table public.api_tokens (            -- PAT สำหรับ MCP
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users on delete cascade,
  name text, token_hash text not null unique, last_used_at timestamptz,
  created_at timestamptz default now(), revoked_at timestamptz
);
-- RLS: เปิดทุกตาราง; projects/references/agent_runs อ่านได้เมื่อเป็น owner หรือ member;
-- เขียน projects ได้เฉพาะ owner; agent_runs เขียนโดย service role (จาก DO) เท่านั้น;
-- api_tokens เห็นเฉพาะของตัวเอง
```
- Helper SQL function `public.can_access_project(pid uuid, need text)` ใช้ใน RLS และเรียกจาก Worker

---

## 9. Auth

- Web: `@supabase/supabase-js` (publishable/anon key) → ได้ access token (JWT)
- Worker: ตรวจ JWT ด้วย `jose` + JWKS ของโปรเจกต์ Supabase (`{SUPABASE_URL}/auth/v1/.well-known/jwks.json`, cache ใน memory) → ได้ `userId`
  - ถ้าโปรเจกต์ Supabase ยังใช้ legacy HS256 secret ให้รองรับผ่าน env `SUPABASE_JWT_SECRET` (สำรอง)
- WebSocket: browser ส่ง header ไม่ได้ → ขอ `GET /api/projects/:id/ws-ticket` (ได้ ticket อายุ 30 วิ, HMAC ลงชื่อ) แล้วต่อ `wss://…/ws?ticket=…`
- ตรวจสิทธิ์โปรเจกต์ใน Worker ก่อน forward ไป DO (query Supabase ด้วย service role + cache 60 วิ) แล้วแนบ `userId, role` ไปกับ request
- MCP: `Authorization: Bearer pxl_<token>` → hash SHA-256 → หาใน `api_tokens`

---

## 10. Agent runner (ใน `ProjectRoom`)

### 10.1 State machine (ทนต่อการถูก evict)
```
agent.prompt ─► สร้าง run (agent_runs) + append user message ─► setAlarm(now)
alarm() ─► step(run):
   1. ถ้า stop_requested → status=stopped, จบ
   2. เรียก Claude (stream) — forward text/progress ไป WS, สะสม usage
   3. append response.content **ตามที่ได้มาเป๊ะ ๆ** ลง agent_messages
   4. stop_reason:
        tool_use  → รันทุก tool_use ตามลำดับ (อ่านอย่างเดียวรันขนานได้) → apply commands → broadcast ops
                    → รวม tool_result ทุกตัวไว้ใน user message เดียว → append → setAlarm(now)
        end_turn  → status=done
        refusal   → status=error (แสดงข้อความ), fallback ทำงานฝั่ง server แล้ว
        max_tokens/pause_turn → append แล้วเดินต่อ
   5. guard: step ≤ 150, cost ≤ งบต่อ run (ค่าเริ่ม $5), เวลารวม ≤ 45 นาที
```
- ข้อความใหม่จากผู้ใช้ระหว่าง run: ถ้ากำลังรอผลจาก Claude ให้ queue ไว้ แล้วใส่เป็น text block ต่อท้าย tool_result รอบถัดไป ("ผู้ใช้พูดว่า: …")
- 1 run ต่อ project ในเวลาเดียวกัน
- Agent ใช้ undo stack ของตัวเอง; ผู้ใช้กด "ย้อนงานของ AI ทั้ง run" ได้ (undo ทุก op ที่ author = agent:runId)

### 10.2 คำขอที่ส่งไป Claude
```ts
client.beta.messages.stream({
  model: "claude-opus-5-5",
  max_tokens: 64000,
  thinking: { type: "adaptive", display: "updates" },     // ได้ progress notes ระหว่าง tool calls
  output_config: { effort: "high" },                      // ค่าเริ่มของ Opus 5.5 คือ medium — ตั้งเอง
  system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
  tools: TOOLS,                                           // strict: true, eager_input_streaming: true, cache_control บนตัวสุดท้าย
  tool_choice: { type: "auto" },                          // Opus 5.5 ไม่รองรับ forced tool_choice
  messages,
  context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },  // ล้าง tool result เก่า (ภาพ) ฝั่ง API
  fallbacks: "default",
  betas: ["context-management-2025-06-27", "server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"],
}).finalMessage();
```
- **ก่อนเขียนโค้ดส่วนนี้ ให้ตรวจชื่อพารามิเตอร์/beta กับเอกสารล่าสุดของ Anthropic** (API เปลี่ยนเร็ว) — ห้ามเดา
- ภาพใน tool_result: `{ type: "image", source: { type: "base64", media_type: "image/png", data } }`
- ภาพอ้างอิงที่ผู้ใช้แนบ: ใส่เป็น image block ใน user message แรก (ย่อด้านยาวไม่เกิน 1568px)
- Context ของ UI (layer/frame/selection ปัจจุบัน) แนบเป็น text block ใน user message ของ prompt นั้น
- usage → คิดเงินด้วยตารางราคาใน `pricing.ts` (Opus 5.5: $4 in / $20 out ต่อ 1M token; cache read $0.20/M) → อัปเดต `agent_runs` ใน Supabase ทุก step

### 10.3 Tool execution context
```ts
interface ToolContext {
  doc: Readonly<Document>;
  run: { id: string; userId: string };
  apply(cmds: Command[], label: string): void;   // ผ่าน applyCommand + log + broadcast
  r2: R2Bucket;                                   // อ่าน ref, เขียน blob
  snapshot(name: string): string; revert(id: string): void;
  emitCursor(x: number, y: number): void;
}
type ToolResult = { content: (TextBlock | ImageBlock)[]; isError?: boolean };
```
สเปกแต่ละ tool อยู่ใน `docs/AI-TOOLS.md`

---

## 11. MCP endpoint (`apps/worker/src/mcp`)

- `POST /mcp` — MCP streamable HTTP; ใช้ `McpAgent` จากแพ็กเกจ `agents` ของ Cloudflare หรือ `@modelcontextprotocol/sdk` (เลือกตัวที่ docs ปัจจุบันแนะนำสำหรับ Workers)
- Tools = registry เดียวกับ agent ในแอป **ลบ** tools ที่ต้องมี run context ภายใน + **เพิ่ม** `list_projects`, `open_project`, `create_project`
- ทุก tool call ถูก forward ไปยัง `ProjectRoom` ผ่าน DO RPC (`room.executeTool(name, input, actor)`) → ผู้ใช้ที่เปิดเว็บอยู่จะเห็น AI จากภายนอกวาดสดเหมือนกัน
- บันทึก `agent_runs.source = 'mcp'`

---

## 12. Frontend (`apps/web`)

**Renderer WebGL2**
- แต่ละ cel → texture `R8UI` (indexed) หรือ `RGBA8` (rgba) อัปโหลดเฉพาะ tile ที่เปลี่ยน
- palette → texture 256×1; shader lookup → เปลี่ยนสี palette แล้วทั้งภาพอัปเดตทันที
- composite ใน shader ตามลำดับเลเยอร์ (blend/opacity/clip) + onion skin + grid + checker
- กล้อง: zoom 1–64x แบบจำนวนเต็ม, pan, pixel snapping

**Layout** (dockview): Canvas กลาง · ซ้าย: Tools · ขวา: Layers, Palette/Ramps, AI Chat · ล่าง: Timeline · ลอย: Preview

**Tools ของมนุษย์**: pencil (pixel-perfect), brush (ขนาด/รูปทรง), eraser, line, rect, ellipse, fill (contiguous/global), eyedropper, select (rect/lasso/magic), move, dither brush, shade brush (เลื่อนสีใน ramp), symmetry X/Y, tiled view

**Animation Preview**: เล่นตาม tag, loop/pingpong, ความเร็ว 0.25–4x, scale 1/2/4x, พื้นหลังเลือกได้, **game sandbox** (พื้น tile + ตัวละครเดินด้วยความเร็วที่ตั้งได้)

**AI Chat panel**: ช่องพิมพ์ + แนบภาพ ref, รายการ event (tool cards มีภาพย่อ), ปุ่ม Stop, ตัวนับค่าใช้จ่าย, ปุ่ม "Undo AI run", ข้อความระบุว่ากำลังใช้ context อะไร (selection/layer/frame)

**Shortcuts**: B pencil, E eraser, G fill, M select, V move, I eyedropper, Ctrl+Z/Y, [ ] ขนาดแปรง, , . เปลี่ยนเฟรม, Enter เล่น/หยุด

---

## 13. Export

| รูปแบบ | ไฟล์ |
|---|---|
| PNG sheet + JSON (Aseprite hash & array) | `sheet.png`, `sheet.json` (frames, frameTags, slices, meta.size) |
| Godot 4 | `sheet.png` + `name.tres` (SpriteFrames, แยกตาม tag, fps จาก duration) |
| Phaser 3 | atlas JSON + anims JSON |
| Unity | `sheet.png` + JSON slice (เขียน README วิธี import) |
| GIF / APNG | ต่อ tag |
| Normal map | `sheet_n.png` ตำแหน่งตรงกับ sheet หลัก |
| `.pxl` | ไฟล์โปรเจกต์ |
ตัวเลือก: scale 1–8x, padding, trim, เลือก tags/layers, รวม/แยก layer

---

## 14. Milestones (ทำตามลำดับ — ปิดได้เมื่อ AC ผ่านครบ)

### M0 — Scaffold
- monorepo, tsconfig, eslint/prettier, vitest, wrangler.jsonc (DO `ProjectRoom` แบบ sqlite + R2 binding + assets), Vite proxy ไป wrangler dev, `.dev.vars.example`, migration Supabase
- **AC**: `pnpm dev` เปิดเว็บ hello + `/api/health` ตอบ 200; `pnpm test`, `pnpm typecheck` ผ่าน

### M1 — Core engine
- model, commands (apply/invert/validate), tiles, raster primitives (line/pixel-perfect, rect, ellipse, polygon, flood fill, bezier), composite + blend, PNG codec, scaleNearest, overlay (grid+labels), chargrid codec, patch codec, `.pxl` codec, analyze (stats/orphans/silhouette/diff)
- **AC**: coverage ≥ 85% ใน core; property test inverse ผ่านทุก command; golden PNG ≥ 20 เคส; benchmark: composite 256×256×16 layers < 15ms ใน Node

### M2 — Backend realtime + persistence + auth
- Supabase auth (web), JWT verify (worker), projects CRUD, ws-ticket, `ProjectRoom` (hello/cmd/ack/ops/undo/redo/presence), op log, snapshot→R2, โหลดกลับ, upload reference
- **AC**: เปิด 2 แท็บ วาดฝั่งหนึ่งอีกฝั่งเห็น < 200ms (local); ปิด/เปิดใหม่ได้เอกสารเดิม; ผู้ใช้อื่นเข้าโปรเจกต์ที่ไม่ใช่ของตัวเองไม่ได้ (เทสต์ RLS + worker); integration test ด้วย `@cloudflare/vitest-pool-workers`

### M3 — Viewer + editor ขั้นต่ำ
- WebGL renderer, zoom/pan, pencil, eraser, fill, eyedropper, layers panel (add/hide/reorder/opacity), palette panel, timeline (เพิ่ม/ลบ/duration), animation preview, export PNG sheet + Aseprite JSON
- **AC**: วาด sprite 32×32 4 เฟรมด้วยมือ ดูอนิเมชัน แล้ว export ได้ JSON ที่เปิดใน Godot/Phaser ได้ถูกต้อง

### M4 — Agent v1 ★ (หัวใจของโปรเจกต์)
- `agent-tools` registry + tools กลุ่ม Perception, Document, Drawing, Safety (ดู AI-TOOLS.md §3.1–3.3, 3.8)
- agent runner state machine, streaming events, chat panel, AI cursor, stop, undo AI run, usage/cost → Supabase
- `bench/` + task B1–B6 (§15)
- **AC**: B1–B4 ผ่าน rubric ≥ 3/5 ตามการประเมินของเจ้าของ; run ถูก evict กลางทางแล้วเดินต่อได้; cost ถูกบันทึกตรงกับ usage

### M5 — Ref→Pixel + smart ops
- palette extraction (k-means OKLab + จัด ramp + hue shift), pixelize (edge-aware downscale + quantize + dither), auto_outline, shade (ตามทิศแสง จาก silhouette distance field หรือ heightmap ที่ AI ระบาย), dither, cleanup, recolor
- **AC**: B5 (ref → 48×48) ผ่าน ≥ 3/5; ทุก smart op มี golden test

### M6 — Editor ระดับโปร
- เครื่องมือที่เหลือใน §12, selection + transform (RotSprite), symmetry, onion skin, groups/blend/clip, tags UI, shortcuts, linked cels, import sprite sheet (slice grid / auto-detect)
- **AC**: checklist ฟีเจอร์ §12 ครบ, ใช้งานด้วยคีย์บอร์ดได้

### M7 — Animation AI
- rig (define/pose/bake ด้วย RotSprite + cleanup), inbetween, contact_sheet + motion graph, motion templates (idle, walk 8f, run 8f, attack, hurt, death)
- **AC**: B6 (walk cycle 8 เฟรมจากตัวละครที่มี) ผ่าน ≥ 3/5; เฟรมไม่ "ไหล" (silhouette diff ของหัว/ลำตัวคงที่ตามที่ rig กำหนด)

### M8 — แสง, FX, MCP, Sandbox
- normal map (จาก heightmap/อัตโนมัติ) + export, emissive layer, fx generators, `/mcp` + PAT UI, game sandbox พร้อมแสง dynamic (ใช้ normal map)
- **AC**: Claude Code ต่อ MCP แล้ววาด B1 ได้ และผู้ใช้เห็นสดบนเว็บ; B7 (FX ระเบิด 8 เฟรม) ผ่าน ≥ 3/5

### M9 — Interop & polish
- import/export `.aseprite` (ตามสเปกไฟล์ที่เปิดเผย), Godot .tres, Phaser, GIF/APNG, thumbnails, หน้า dashboard โปรเจกต์, ตั้งงบรายเดือนต่อผู้ใช้

### หมายเหตุการเบี่ยงจากแผน (2026-12-02, รายละเอียดและเหตุผลใน PROGRESS.md)
- M3: renderer ใช้ Canvas2D + `composite()` ของ core ก่อน (WebGL2 เลื่อนไปเมื่อมีปัญหาความเร็วจริง)
- M8/§11: MCP เขียนเองแบบ JSON-RPC stateless; ทุก document tool รับ `project_id` แทนการ open_project แบบมี session
- §10.2: ไม่ใช้ `strict: true` (schema มี union/record) — ตรวจด้วย zod ทุกครั้ง; ใช้ automatic prompt caching (top-level `cache_control`) + marker บน system prompt
- §9: เพิ่มโหมด `DEV_AUTH=1` สำหรับ local dev โดยไม่ต้องมี Supabase
- §13: export ทำในเบราว์เซอร์ด้วยโค้ด core

---

## หมายเหตุการเบี่ยงจากแผน (2026-12-02 รอบที่ 2): Desktop
เจ้าของเปลี่ยนเป้าหมายจาก web app เป็นแอป desktop ที่เขียนด้วย Rust (เน้นลื่น, macOS ก่อน) ชื่อ **Oxel**, local-first, เชื่อม agent ภายนอกผ่าน MCP. เลือก **Tauri 2** แทน pure-Rust UI เพื่อใช้ core/agent-tools/runner ภาษา TS เดิมได้ทั้งหมด (คงความถูกต้องที่มีเทสต์ 188 ตัว) ส่วน Rust ดูแล I/O, keychain, network และ MCP. ส่วน Cloudflare/Supabase (M2) กลายเป็น legacy. รายละเอียดใน `HANDOFF.md`.

## 15. Testing & Agent benchmark

- Unit/property: vitest ใน core
- Worker integration: `@cloudflare/vitest-pool-workers` (DO, R2, alarms)
- Golden images: `packages/core/test/golden/*.png` — ถ้าต่างให้เทสต์เขียน `*.actual.png` + diff ไว้ดู
- E2E (M3+): Playwright 3–5 เส้นทางหลัก

**Benchmark ของ agent** (`bench/tasks/*.json`: prompt, ref?, size, rubric) — รันด้วย `pnpm bench:agent` (ใช้เงินจริง ต้องให้เจ้าของสั่ง)
| ID | งาน |
|---|---|
| B1 | สไลม์สีเขียว 32×32 idle 4 เฟรม แสงจากซ้ายบน |
| B2 | ไอคอนไอเทม 16×16 x3 (ขวดยา, ดาบ, กุญแจ) พาเลตร่วมกัน |
| B3 | ต้นไม้ 64×64 มีแสงเงา 3 ระดับ + selective outline |
| B4 | tile หญ้า 16×16 ต่อกันได้ไร้รอยต่อ (tiled view) |
| B5 | อัศวินจากภาพอ้างอิง → 48×48 |
| B6 | walk cycle 8 เฟรมจากอัศวิน B5 |
| B7 | FX ระเบิด 64×64 8 เฟรม |
ผลลัพธ์: `bench/out/{date}/{task}/` (sheet.png, preview.gif, transcript.json, usage.json) + `report.md` รวมคะแนน/ค่าใช้จ่าย/จำนวน step

Rubric (1–5 ต่อข้อ): อ่านออกที่ 1x · silhouette ชัด · พาเลต/ramp สม่ำเสมอ · ทิศแสงสม่ำเสมอ · ไม่มี orphan/jaggies · ความสม่ำเสมอข้ามเฟรม · ตรงตาม ref/prompt · แยกเลเยอร์ถูกหน้าที่

---

## 16. Config & secrets

`apps/worker/wrangler.jsonc` (ร่าง)
```jsonc
{
  "name": "pixel",
  "main": "src/index.ts",
  "compatibility_date": "<วันที่ปัจจุบันตอนสร้าง>",
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "directory": "../web/dist", "not_found_handling": "single-page-application", "run_worker_first": ["/api/*", "/mcp"] },
  "durable_objects": { "bindings": [{ "name": "PROJECT_ROOM", "class_name": "ProjectRoom" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["ProjectRoom"] }],
  "r2_buckets": [{ "binding": "BLOBS", "bucket_name": "pixel-blobs" }],
  "vars": { "SUPABASE_URL": "", "AGENT_MAX_STEPS": "150", "AGENT_MAX_COST_USD": "5" }
}
```
> ตรวจรูปแบบ config กับเอกสาร Cloudflare ล่าสุดก่อนใช้

Secrets (`wrangler secret put` / `.dev.vars`): `ANTHROPIC_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `WS_TICKET_SECRET`, (`SUPABASE_JWT_SECRET` ถ้าใช้ legacy)
Web env: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

---

## 17. ความเสี่ยงและวิธีรับมือ

| ความเสี่ยง | รับมือ |
|---|---|
| Vision ชี้พิกัดคลาดเคลื่อน | overlay grid+เลขพิกัด, `view` แบบ crop+zoom, `read_pixels` เป็นความจริง, `analyze` ชี้จุดปัญหาเป็นพิกัด |
| เฟรมไม่สม่ำเสมอ | rig/pose/bake, inbetween, contact sheet + diff, motion templates |
| ค่าใช้จ่ายต่อ asset สูง | prompt caching, context editing, ภาพที่ส่งให้ AI จำกัดด้านยาว ≤ 768px, งบต่อ run, แสดง cost สด |
| Run ยาว / DO ถูก evict | state machine ขับด้วย alarm, เก็บทุกอย่างใน SQLite ทุก step |
| CPU limit ของ Worker กับ op หนัก (pixelize 1024²) | จำกัดขนาด input, ทำ quantize บน ภาพย่อก่อน, ถ้าไม่พอย้ายเป็น WASM (Rust) ใน M5 |
| API ของ Claude เปลี่ยน | รวมการเรียกไว้ที่ `agent-runner.ts` ที่เดียว, ตรวจ docs ก่อนแก้ |
