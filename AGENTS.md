# AGENTS.md — กติกาสำหรับ AI coding agent ที่สร้างโปรเจกต์นี้

## โปรเจกต์คืออะไร
**Pixel** — เว็บแอปวาด pixel art / sprite sheet ที่ออกแบบให้ **AI agent (Claude Opus 5.5) เป็นผู้ใช้หลัก**
มนุษย์ใช้วาดเองได้ครบแบบโปร แต่ทุกการตัดสินใจด้านสถาปัตยกรรมให้ยึด "AI ต้องมองเห็น เข้าใจ และวาดได้แม่น" ก่อน

เอกสารที่ต้องอ่านก่อนเริ่มทุกครั้ง:
1. `docs/PLAN.md` — สถาปัตยกรรม, data model, schema, milestones + acceptance criteria
2. `docs/AI-TOOLS.md` — สเปก tools ที่ Claude ใช้วาด, system prompt, checklist คุณภาพ
3. `docs/PROGRESS.md` — สถานะล่าสุด (สร้างถ้ายังไม่มี และอัปเดตทุกครั้งที่จบงาน)

## Stack (ห้ามเปลี่ยนโดยไม่ถามเจ้าของ) — อัปเดต 2026-12-02: เปลี่ยนเป็นแอป desktop ตามคำสั่งเจ้าของ
- ชื่อโปรเจกต์ **Oxel**, package scope `@oxel/*`, repo https://github.com/ikarisz/Oxel, license PolyForm Noncommercial 1.0.0 (ห้ามใช้เชิงพาณิชย์)
- pnpm workspaces + TypeScript (strict) ทุก package
- **แอปหลัก `apps/desktop`: Tauri 2** — Rust (`src-tauri`: keychain, file I/O, transport ไป Anthropic, MCP server HTTP + `oxel mcp` stdio) + React + Vite + Zustand, renderer Canvas2D ผ่าน `composite()` ของ core
- Local-first: เอกสารเป็นไฟล์ `.pxl`, API key ของผู้ใช้อยู่ใน OS keychain (ไม่เข้า webview)
- `apps/web` + `apps/worker` (Cloudflare + Supabase) = legacy cloud version, ยังต้อง typecheck/test ผ่าน แต่ไม่ใช่ทางหลัก
- UI ตาม direction ใน `HANDOFF.md` (unslop: graphite + ember `#f2662e`, Geist, lucide)
- Claude: `@anthropic-ai/sdk`, model id **`claude-opus-5-5`** เท่านั้น (ห้ามเติม date suffix)
- Validation: zod (v4) — schema เดียวใช้ทั้ง runtime validation, Anthropic tool schema และ MCP

## กฎเหล็ก
1. **`packages/core` ต้อง pure** — ห้ามใช้ DOM, Node API, Workers API, fetch. ต้องรันได้ทั้ง browser, Worker, Node (vitest)
2. **ทุกการแก้เอกสารต้องเป็น `Command`** ผ่าน `applyCommand()` เท่านั้น (ทั้งมนุษย์และ AI) — ห้าม mutate document ตรง ๆ
3. Tool ระดับสูงของ AI (outline, shade, pixelize ฯลฯ) ต้อง **compile ลงเป็น command พื้นฐาน** (`cel.patch` เป็นหลัก) — op log มีชนิด command น้อยและเสถียร
4. **API key ของ Anthropic อยู่ใน OS keychain ฝั่ง Rust เท่านั้น** (Rust เติม header ให้ทุก request) ห้ามส่งเข้า webview/bundle; SUPABASE service role key (legacy) อยู่ฝั่ง Worker เท่านั้น
5. Agent loop: **append `response.content` ของ Claude กลับเข้า history แบบ verbatim ห้ามแก้/ลบ/ตัด message เก่าเอง** (Opus 5.5 ตรวจ history-editing ของ thinking blocks) — การลด context ใช้ context editing ของ API เท่านั้น
6. Parse tool input ด้วย zod ทุกครั้ง (เปิด `eager_input_streaming` ไว้ → input อาจไม่ครบ) — invalid ให้คืน `tool_result` แบบ `is_error: true`
7. ทำ milestone ตามลำดับใน `docs/PLAN.md` §14; ปิด milestone ได้เมื่อ acceptance criteria ผ่านครบและมีเทสต์
8. ฟีเจอร์ที่ไม่อยู่ในแผน → เขียนลง `docs/PROGRESS.md` หัวข้อ "Ideas / Deferred" ไม่ต้องทำ
9. ห้าม commit secrets (`.dev.vars`, `.env*`) — มี `.dev.vars.example` แทน

## Coding conventions
- พิกัด: origin มุมซ้ายบน, x ไปขวา, y ลงล่าง, หน่วย = พิกเซลของ sprite. Region = `{x, y, w, h}`
- Indexed mode: **index 0 = transparent เสมอ**
- ID: `nanoid(10)` ขึ้นต้นด้วย prefix (`lyr_`, `frm_`, `tag_`, `prt_`, `run_`)
- Typed arrays สำหรับพิกเซล; ห้ามเก็บพิกเซลเป็น array ของ object
- ชื่อไฟล์ kebab-case, export แบบ named, ไม่มี default export (ยกเว้น Worker entry)
- เขียนเทสต์คู่กับโค้ดใน `packages/core` เสมอ (`*.test.ts`), render เทสต์ด้วย golden PNG ใน `packages/core/test/golden/`

## คำสั่งที่ต้องรันได้
```
pnpm install
pnpm dev          # UI ของ desktop ในเบราว์เซอร์ (localhost:1420)
pnpm app          # แอป desktop จริง (tauri dev)
pnpm app:build    # สร้าง installer
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
pnpm test         # vitest ทุก package
pnpm typecheck
pnpm lint
pnpm bench:agent  # รัน benchmark ของ agent (M4+), ใช้เงินจริง — รันเมื่อเจ้าของสั่งเท่านั้น
```

## เมื่อจบงานแต่ละครั้ง
- อัปเดต `docs/PROGRESS.md`: milestone ปัจจุบัน, อะไรเสร็จ, อะไรค้าง, การตัดสินใจที่ทำเอง (พร้อมเหตุผล)
- ถ้าต้องเบี่ยงจาก PLAN.md ให้แก้ PLAN.md ด้วยและบันทึกเหตุผล
