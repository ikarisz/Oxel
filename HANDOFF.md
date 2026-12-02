# HANDOFF — Oxel (เดิมชื่อ Pixel) · 2026-12-02

อ่านไฟล์นี้ก่อน แล้วอ่าน `AGENTS.md`, `docs/PLAN.md`, `docs/PROGRESS.md` (สองไฟล์หลังยังพูดถึงเวอร์ชัน web app — ต้องอัปเดต ดูข้อ "งานที่เหลือ")

## เจ้าของสั่งอะไรไว้ (ล่าสุด)
1. **เปลี่ยนจาก web app → แอป desktop เขียนด้วย Rust** เน้น "ลื่นที่สุด", เป้าหลัก macOS แต่ open source/ข้ามแพลตฟอร์มได้
2. **ชื่อโปรเจกต์: Oxel** (เลือกแล้ว) + logo/icon แบบ vector (ทำแล้ว ดู `brand/`)
3. **UI/UX ตาม skill unslop** (https://github.com/heydamir/unslop — CC BY 4.0, ต้องให้เครดิต Damir Sokolovsky @heydamir) โทน **"professional"**
4. **Local-first**: ไม่ใช้ Cloudflare/Supabase แล้ว; เชื่อม agent ภายนอกผ่าน **MCP ด้วย config + มี "prompt" ให้ agent ติดตั้งเองได้**
5. **GitHub repo: https://github.com/ikarisz/Oxel** (gh CLI login เป็น `ikarisz` แล้ว) — ต้อง:
   - README สวย ๆ พร้อม GIF/ภาพ (ใช้ `examples/elf-ranger/*`, `lyra-run.mp4`, screenshot แอป)
   - ใส่ description + topics ของ repo
   - **ทำ release ของแอป** (macOS ต้อง build บน mac → ใช้ GitHub Actions `tauri-apps/tauri-action` บน macos-latest + windows-latest + ubuntu; trigger ด้วย tag `v0.1.0`)
   - **License: ห้ามนำไปใช้หารายได้** → ใช้ **PolyForm Noncommercial 1.0.0** (`LICENSE`) — บอกเจ้าของด้วยว่าแบบนี้เป็น "source-available" ไม่ใช่ OSI open source
6. ยังไม่ได้ commit อะไรเลย (repo local เป็น `master` ยังไม่มี commit) — เจ้าของสั่ง push ไป ikarisz/Oxel แล้ว ห้าม commit `.dev.vars`, `.env*`

## การตัดสินใจทางเทคนิค
- **Tauri 2** (Rust shell + WKWebView/WebView2) แทน pure-Rust UI: ใช้โค้ด TS เดิม (core, 53 AI tools, 185 tests) ได้ทั้งหมด; Rust ดูแล I/O, keychain, HTTP ไป Anthropic, MCP server. Rust toolchain 1.94 + VS Build Tools + WebView2 มีในเครื่องแล้ว
- **API key** อยู่ใน OS keychain (`keyring` crate, service "Oxel") — webview ไม่เคยเห็น key: SDK ใน webview ใช้ custom `fetch` (`apps/desktop/src/native.ts` → `claudeFetch`) ส่งไป Rust command `claude_fetch` ซึ่งเติม `x-api-key` และ stream กลับผ่าน `Channel` (อนุญาตเฉพาะ `https://api.anthropic.com/`)
- **MCP**: Rust เปิด HTTP `POST http://127.0.0.1:7428/mcp` (Bearer token, ปฏิเสธ request ที่มี `Origin` header) → emit event `mcp-request` ไป webview → `@oxel/agent-runner` `handleMcp` รัน tool บน document ที่เปิดอยู่ → `mcp_respond`. Config/token เก็บที่ `<config_dir>/Oxel/mcp.json`. **stdio bridge**: `oxel mcp` (args[1]=="mcp" ใน `main.rs`) ส่งต่อทีละบรรทัดไป HTTP และเปิดแอปให้ถ้ายังไม่รัน
- MCP tools = tool เดิมทั้งหมด (ไม่ต้องมี project_id) + `document_status`, `new_document`, `open_document`, `save_document`, `export_file`
- Package scope เปลี่ยน `@pixel/*` → `@oxel/*` แล้วทั้ง repo
- `packages/agent-runner` (ใหม่): `runner.ts` + `pricing.ts` (ย้ายมาจาก worker), `client.ts` (`anthropicClient({apiKey, fetch})`), `mcp.ts` (desktop MCP handler). `apps/worker/src/agent/runner.ts|pricing.ts` เป็น re-export shim
- `apps/web` + `apps/worker` + `supabase/` = **legacy** (ยังเก็บไว้, ยัง test/typecheck อยู่) — ไม่ใช่ทางหลักอีกต่อไป

## Brand (เสร็จแล้ว)
- `scripts/brand.mjs` → `brand/oxel-mark.svg` (12×12 วงแหวนพิกเซล + พิกเซล ember 2×2 มุมขวาบนด้านใน), `oxel-logo-on-dark.svg`, `oxel-logo-on-light.svg`, `oxel-app-icon.svg` (1024, tile 824 rx184 แบบ macOS)
- สี: graphite ramp (#0f0f10 / #141415 / #19191b / #232325, text #ededed / #a1a1a6 / #85858b), **accent ember `#f2662e`** (ใช้น้อย ๆ), ฟอนต์ Geist + Geist Mono (`@fontsource-variable/*`), ไอคอน lucide 16px stroke 1.5
- Direction (unslop): Product = local pixel-art/sprite workstation ที่คนกับ Claude วาดร่วมกัน · Character = exact, calm, workmanlike · World = โต๊ะทำงาน pixel artist/เครื่องมือวัดละเอียด · Moments = canvas + live animation preview · **Signature = ตัวเลขพิกัด mono `x 12 y 30`** (ใช้ทั้ง cursor คนและ AI, status bar)
- ไอคอนแอปทุกขนาดสร้างแล้วด้วย `pnpm tauri icon` → `apps/desktop/src-tauri/icons/`

## สถานะล่าสุด (อัปเดตท้ายรอบ)
- UI ครบทุกไฟล์ใน apps/desktop/src แล้ว (welcome, canvas, panels, preview, claude-panel, settings, app, main)
- ผ่าน: typecheck ทุก package, pnpm test 188, cargo test 4, vite build; รัน `pnpm app` บน Windows จริง + ทดสอบ MCP HTTP/stdio สำเร็จ
- Push แล้ว: https://github.com/ikarisz/Oxel (branch main, commit แรก), ตั้ง description + 18 topics แล้ว, tag v0.1.0 → workflow Release (tauri-action) — ตรวจผลใน Actions/Releases
- เหลือ: ทดสอบ Claude agent ในแอปด้วย API key จริง, ตรวจ build macOS จาก CI, code signing, ฟีเจอร์ editor ขั้นสูง (selection/transform, symmetry)

## สถานะไฟล์ apps/desktop (บันทึกระหว่างทำ)
เสร็จแล้ว:
- `src-tauri/`: `Cargo.toml`, `build.rs`, `tauri.conf.json` (identifier `dev.oxel.app`, titleBarStyle Overlay, CSP), `capabilities/default.json`, `src/{main,lib,config,files,secrets,claude,mcp}.rs` (มี unit tests ใน files/claude/mcp) — **`cargo build` รอบแรกกำลังรัน / ยังไม่ได้ยืนยันว่าคอมไพล์ผ่าน**
- `package.json`, `vite.config.ts` (port 1420), `tsconfig.json`, `index.html`, `public/{oxel-mark.svg,lyra.pxl}`, `dist/index.html` (placeholder)
- `src/native.ts` (bridge + browser fallback), `src/session.ts` (doc + undo + tool host + refs + checkpoints), `src/store.ts` (zustand + reduceAgent), `src/agent.ts` (AgentController วน runStep), `src/files.ts` (new/open/save/recent/export), `src/mcp-host.ts`

ยังไม่ได้เขียน (UI) — พอร์ตจาก `apps/web/src/*` แล้วออกแบบใหม่ตาม direction:
- `src/main.tsx` (import fonts + styles, `startMcp()`, เช็ก `keyStatus()` → `hasKey`)
- `src/styles.css` (tokens ด้านบน, 4px grid, radius control 8 / panel 12–16, ไม่มี glow/gradient/emoji/uppercase label)
- `src/app.tsx`: titlebar 40px (`data-tauri-drag-region`, เว้นซ้าย 80px บน mac สำหรับ traffic lights) · grid: tool rail 48 | canvas | inspector 280 | Claude 340 (toggle ⌘J) · timeline ใต้ canvas (มี thumbnail เฟรม) · status bar 24px (พิกัด mono, zoom, size, mode, จุดสถานะ MCP) · shortcuts (B E L R O G I H, ⌘Z/⌘⇧Z, ⌘S, ⌘⇧S, ⌘O, ⌘N, ⌘E export, [ ] , . Enter, space=hand)
- `src/welcome.tsx`: หน้าเริ่ม — New sprite presets (16/32/48/64/128, indexed/rgba), Open…, Recent, Open demo Lyra, ช่อง prompt "Describe a sprite" (สร้าง doc แล้วเริ่ม agent)
- `src/canvas-view.tsx`: พอร์ตจาก web + pan (hand/space/middle-drag), wheel zoom (⌘/ctrl หรือ pinch), hover coords → store.hover, agent cursor (ember) พร้อมป้ายพิกัด
- `src/panels.tsx`: ToolRail (lucide + keycap tooltip), Layers, Palette (+ ramps), Timeline
- `src/preview.tsx`: พอร์ตจาก web (game sandbox)
- `src/claude-panel.tsx`: แชต (agent.prompt / stop / Undo run = `session.undoTo(agent.startDepth)`), แนบ ref image (decode ด้วย canvas → `Image` RGBA + PNG base64 ลง `session.refs`, id `ref_xxx`), ค่าใช้จ่าย $ แบบ tabular
- `src/settings.tsx`: ใส่/ลบ API key (keySet/keyClear), หน้า **Connect an agent (MCP)**: คำสั่ง Claude Code `claude mcp add --transport http oxel <url> --header "Authorization: Bearer <token>"`, JSON สำหรับ Claude Desktop `{"mcpServers":{"oxel":{"command":"<exe>","args":["mcp"]}}}`, และ **"install prompt"** ให้ผู้ใช้ copy ไปวางใน agent เพื่อให้มันติดตั้งเอง (+ปุ่ม copy)

## งานที่เหลือ (ตามลำดับ)
1. เขียน UI ข้างบนให้ครบ → `pnpm --filter @oxel/desktop typecheck` + `vite build`
2. root `package.json`: `"dev": "pnpm --filter @oxel/desktop dev"`, `"app": "pnpm --filter @oxel/desktop app"`, `"app:build": ...`; `.claude/launch.json` เพิ่ม config `desktop` (port 1420); `.gitignore` เพิ่ม `apps/desktop/src-tauri/target`, `apps/desktop/src-tauri/gen`, `apps/desktop/dist`
3. เทสต์: `packages/agent-runner/test/*.test.ts` (handleMcp: initialize/tools/list/tools/call/notification/extra tool; runner ย้าย test จาก worker ได้), `cargo test` ใน `apps/desktop/src-tauri`, `pnpm test` ทั้งหมดต้องผ่าน
4. รัน `pnpm app` (tauri dev) บน Windows → screenshot ด้วย browser pane ที่ http://localhost:1420 (โหมด browser) + หน้าต่างจริง; ทดสอบ MCP ด้วย curl `POST 127.0.0.1:7428/mcp` (Bearer จาก mcp.json)
5. รัน unslop checklist (ท้าย SKILL.md) กับ UI จริง
6. อัปเดต `AGENTS.md` (stack ใหม่), `docs/PLAN.md` (หมายเหตุการเบี่ยง: desktop/Tauri, local-first), `docs/PROGRESS.md`
7. Repo: `LICENSE` (PolyForm Noncommercial 1.0.0, Required Notice: Copyright ikarisz), `README.md` (โลโก้, GIF Lyra, screenshot, ฟีเจอร์, ติดตั้ง, MCP setup, build from source, เครดิต unslop/Claude, license), `.github/workflows/release.yml` (tauri-action, matrix macos-latest [aarch64 + x86_64], windows-latest, ubuntu-22.04; draft release จาก tag), `.github/workflows/ci.yml` (pnpm test + typecheck + cargo test)
8. `git add` (ระวัง secrets) → commit → `git remote add origin https://github.com/ikarisz/Oxel.git` → ดูก่อนว่า remote มี commit อยู่แล้วไหม (`git ls-remote`) ถ้ามีให้ pull/merge ไม่ force → push
9. `gh repo edit ikarisz/Oxel --description "..." --homepage ... --add-topic pixel-art,sprite-editor,sprite-animation,tauri,rust,claude,mcp,ai-agent,gamedev,pixel-art-editor,typescript,react`
10. tag `v0.1.0` + push tag → CI สร้าง release (macOS .dmg ยังไม่ได้ sign/notarize — เขียนใน README ว่าต้องคลิกขวา Open หรือ `xattr -cr`); ถ้า CI ยังไม่พร้อม อย่างน้อยแนบ build Windows ที่ build ในเครื่อง (`pnpm app:build`)
11. รายงานเจ้าของเป็นภาษาไทย: อะไรทำแล้ว/ยังไม่ได้ทดสอบ (เช่น AI ยังไม่เคยเรียกจริงถ้าไม่มี key, mac build ทดสอบผ่าน CI เท่านั้น)
