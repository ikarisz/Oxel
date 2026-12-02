# PROGRESS

## สถานะปัจจุบัน (2026-12-02, รอบ desktop)
- **โปรเจกต์เปลี่ยนชื่อเป็น Oxel และเปลี่ยนจาก web app เป็นแอป desktop (Tauri 2 + Rust)** ตามคำสั่งเจ้าของ — ดู `HANDOFF.md` สำหรับการตัดสินใจทั้งหมด
- `apps/desktop`: Rust (keychain, file I/O, transport ไป Anthropic, MCP HTTP 127.0.0.1:7428 + stdio `oxel mcp`) + UI ใหม่ตาม unslop (graphite + ember, Geist, lucide)
- ทดสอบแล้ว: typecheck ผ่านทุก package, `pnpm test` 188 tests ผ่าน, `cargo test` 4 tests ผ่าน, `vite build` ผ่าน, รันแอปจริงบน Windows (`pnpm app`) แล้ว drive ผ่าน MCP ทั้ง HTTP และ stdio สำเร็จ (token ผิด → 401, มี Origin → 403)
- ยังไม่ได้ทดสอบ: Claude agent ในแอปกับ API จริง (ไม่มี key ในเครื่อง), build บน macOS (ทำผ่าน GitHub Actions เท่านั้น), code signing/notarization
- เดิม (web/worker) ยังอยู่ใน repo เป็น legacy

## สถานะรอบก่อน (web app)
- **M0, M1 — เสร็จ** (AC ครบ)
- **M2–M9 — โค้ดหลักครบและผ่านเทสต์ แต่ยังปิด milestone ไม่ได้** เพราะ AC หลายข้อต้องใช้ของจริงที่ยังไม่มี: โปรเจกต์ Supabase จริง, `ANTHROPIC_API_KEY`, และการรัน benchmark ที่เสียเงิน (ต้องให้เจ้าของสั่ง)
- เดโม: ตัวละคร **Lyra, elf ranger** 48×48 พร้อมท่าวิ่ง 8 เฟรม สร้างด้วย tools ชุดเดียวกับที่ Claude ใช้ (`pnpm demo:character` → `examples/elf-ranger/`; เปิดในเว็บได้ที่ปุ่ม "Open demo")
- เทสต์: **185 tests ผ่าน** (`pnpm test`), `pnpm typecheck` ผ่านทั้ง 5 แพ็กเกจ, `vite build` ผ่าน

## วิธีรันแบบ local (ไม่ต้องมี Supabase)
1. `apps/worker/.dev.vars` มี `DEV_AUTH=1` และ `WS_TICKET_SECRET=...` (สร้างให้แล้ว; ไฟล์นี้ถูก gitignore)
2. ใส่ `ANTHROPIC_API_KEY=...` ใน `apps/worker/.dev.vars` เองถ้าจะใช้ AI agent (มีค่าใช้จ่ายจริง)
3. `pnpm dev` แล้วเปิด http://localhost:5173

## ตาราง Acceptance criteria
| Milestone | ทำแล้ว | ยังขาด / ยังไม่ได้ตรวจ |
|---|---|---|
| M2 Backend | auth (JWKS + HS256 สำรอง + PAT + `DEV_AUTH`), projects REST, ws-ticket (HMAC 30 วิ), `ProjectRoom`: op log SQLite, hello/cmd/ack/reject/ops/undo/redo/presence, undo แยกตามผู้เขียน, snapshot ทุก 200 ops → R2, โหลดกลับ (snapshot + replay), อัปโหลด ref (PNG). Smoke test บน `wrangler dev` จริงผ่าน: สร้างโปรเจกต์, WS, reject, `.pxl`, ticket ปลอม → 401; วาดผ่าน MCP แล้วเว็บที่เปิดอยู่เห็นสดทันที | ยังไม่ได้ต่อ Supabase จริง (RLS ยังไม่ได้เทสต์), ยังไม่ได้วัด latency 2 แท็บ, ยังไม่มี integration test ด้วย `@cloudflare/vitest-pool-workers` (ตอนนี้เทสต์ logic แบบ pure ใน Node + smoke test ด้วยมือ) |
| M3 Editor ขั้นต่ำ | canvas, zoom, grid, pencil/eraser/line/rect/ellipse/fill/eyedropper, brush size, layers (add/dup/hide/lock/reorder/opacity/blend/rename/delete), palette + ramps, timeline (add/dup/delete/duration/tags), animation preview, export PNG sheet/GIF/Aseprite JSON/Godot/Phaser/Unity/.pxl | renderer เป็น Canvas2D ไม่ใช่ WebGL2 (ดูการตัดสินใจ), ยังไม่มี pan ด้วยการลาก (ใช้ scroll), ยังไม่ได้เปิดไฟล์ export ใน Godot/Phaser จริง |
| M4 Agent v1 | `packages/agent-tools`: **53 tools** (perception, document, drawing, smart, reference, animation, lighting, workflow), zod validation, ผลเป็นภาพ PNG พร้อม grid/พิกัด; runner แบบ alarm state machine (append history แบบ verbatim, eager_input_streaming, context editing, fallbacks, thinking `display: "updates"`, effort high, งบ $/step/เวลา, ask_user, คิวข้อความผู้ใช้ระหว่างรัน); chat panel, AI cursor, Stop, Undo AI run; บันทึก usage/cost ลง `agent_runs` | **ยังไม่เคยเรียก Claude จริง** (ไม่มี API key ในเครื่อง; การรันมีค่าใช้จ่าย) — เทสต์ด้วย fake client เท่านั้น; benchmark B1–B6 ยังไม่ได้รัน (`pnpm bench:agent` ยังไม่ได้เขียน); การ evict กลางทางยังไม่ได้ทดสอบจริง |
| M5 Ref→Pixel | extract palette (k-means OKLab) + จัด ramp, hue-shift ramps, pixelize (nearest/majority/edge-aware + dither + ลบพื้นหลัง), auto_outline (+selout), shade (cel/dither/soft, rim, AO, volume), dither, cleanup, recolor, ramp_shift — มีเทสต์ทุกตัว | B5 ยังไม่ได้รัน; smart ops มี unit test แต่ยังไม่มี golden PNG |
| M6 Editor โปร | shortcuts (B/E/L/R/O/G/I, Ctrl+Z/Y, [ ], , . Enter), onion skin, tags UI, blend | selection/move/transform UI, lasso/magic wand, symmetry, dither/shade brush, groups UI, linked cels UI, import sprite sheet |
| M7 Animation AI | rig_define/rig_pose/rig_bake (RotSprite), parent chain, inbetween, motion_template run8/walk8/idle4 + **ground lock** (เท้าแตะพื้น), contact_sheet, motion_report | template attack/hurt/death, B6 ยังไม่ได้รัน |
| M8 Light/FX/MCP | normal map, light_preview, fx_generate (burst/slash/smoke/spark/glow/magic-circle), `/mcp` (initialize, tools/list, tools/call, list/create project; ทุก tool รับ `project_id`), game sandbox (พื้นเลื่อน + ความเร็ว) | หน้า UI สร้าง PAT, แสง dynamic ใน sandbox, emissive layer, B7 |
| M9 Interop | GIF, Godot `.tres`, Phaser, Unity, Aseprite JSON, `.pxl` import/export | ไฟล์ `.aseprite` แบบ binary, APNG, thumbnails, งบรายเดือนต่อผู้ใช้ |

## การตัดสินใจที่ทำเอง (พร้อมเหตุผล)
- **Renderer Canvas2D + `composite()` ของ core** แทน WebGL2: ใช้โค้ด composite ชุดเดียวกับที่ AI และ export ใช้ ภาพจึงตรงกันทุกที่ และเร็วพอสำหรับ ≤256² (วัดแล้ว 12–14ms ที่ 256²×16 layers). จะย้ายไป WebGL2 เมื่อมีงาน 512²+ ที่ช้าจริง
- **MCP เขียนเอง** (JSON-RPC แบบ stateless ตอบ JSON, ไม่มี session/SSE): tools ทั้งหมดเป็น request/response ไม่ต้องใช้ stream และไม่ต้องเพิ่ม dependency
- **ไม่ใช้ `strict: true` บน tool schema**: schema ของเรามี union/record ที่ strict mode รับไม่ได้; ใช้ zod ตรวจทุก input แทน (กฎข้อ 6)
- **`DEV_AUTH=1`** สำหรับ local dev: ทุกคนเป็น `dev-user`, รายชื่อโปรเจกต์เก็บใน R2 local — ทำให้ทดสอบ M2–M8 ได้ทั้งหมดโดยไม่ต้องมี Supabase. ห้ามตั้งใน production (worker ตอบ 500 ถ้าไม่มีทั้ง service key และ DEV_AUTH)
- **บทสนทนากับ agent ต่อเนื่องในโปรเจกต์** (คุยต่อได้) จนกว่าจะยาวเกิน 200 messages แล้วเริ่มใหม่ — ตัวเอกสารคือความจำหลัก (`get_document`)
- **ภาพ ref ต้องเป็น PNG**: เว็บแปลงทุกฟอร์แมตเป็น PNG และย่อด้านยาว ≤1568px ก่อนอัปโหลด (decoder ใน core รองรับแค่ PNG)
- **Export ทำในเบราว์เซอร์** ด้วยโค้ด core ชุดเดียวกัน แทน endpoint ฝั่ง worker
- **Command ใหญ่เกิน 1.8MB ถูกปฏิเสธ** (ขีดจำกัด 2MB ต่อแถวของ DO SQLite) — tool จะบอกให้ทำทีละส่วน
- **motion_template ไม่มี mirror**: flip ทั้ง rig รอบ pivot ของแต่ละชิ้นทำให้ชิ้นส่วนหลุดตำแหน่ง → ให้ flip ตอนใช้ในเกม; เฟรม 0 เป็นท่ายืนต้นแบบ แยกออกจาก cycle เพื่อ bake ซ้ำได้โดยไม่ทำลายต้นฉบับ
- **ground lock** ใน motion_template: เลื่อนทั้ง rig ต่อเฟรมให้เท้าต่ำสุดแตะเส้นพื้นของท่าต้นแบบ (วิ่งลอย 1px ในเฟรมลอย) — แก้ปัญหาเท้าจม/ลอยจากการหมุนขา
- ลำดับ milestone: ทำ M2–M9 คู่ขนานในรอบเดียวตามคำสั่งเจ้าของ แต่ยังไม่ประกาศปิด milestone ใดเพราะ AC ที่ต้องใช้ของจริงยังไม่ผ่าน (ดูตาราง)

## สิ่งที่เจ้าของต้องทำเพื่อปิด milestone
1. สร้างโปรเจกต์ Supabase → รัน `supabase/migrations/0001_init.sql` → ใส่ `SUPABASE_URL` (wrangler vars), `SUPABASE_SERVICE_ROLE_KEY` (`.dev.vars`/secret), และ `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` (`apps/web/.env.local`)
2. ใส่ `ANTHROPIC_API_KEY` ใน `apps/worker/.dev.vars` แล้วลองสั่ง agent ในเว็บ
3. สั่งให้เขียน/รัน `pnpm bench:agent` (B1–B7) เมื่อพร้อมจ่ายค่า API

## Ideas / Deferred
- code signing + notarization สำหรับ macOS/Windows, auto-update (tauri-plugin-updater)
- selection/transform UI, symmetry, dither/shade brush ในแอป desktop
- `pnpm bench:agent` + rubric (M4)
- integration test ด้วย `@cloudflare/vitest-pool-workers` (M2)
- pruning ops เก่าหลัง snapshot, เก็บ patch ใหญ่ใน R2 แทน SQLite
- WebGL2 renderer, pan ด้วยการลาก, selection/transform UI, symmetry, dither/shade brush (M6)
- motion templates: attack, hurt, death, jump (M7)
- PAT UI, sandbox lighting, emissive (M8)
- `.aseprite` binary import/export, APNG, thumbnails, งบรายเดือน (M9)
- conflict ระหว่างผู้ใช้หลายคนแก้จุดเดียวกันพร้อมกัน: ตอนนี้ client ขอ snapshot ใหม่เมื่อ apply ไม่ได้ (เรียบง่ายตามแผน)
