# AI-TOOLS — สเปก tools ที่ Claude ใช้วาด

> ใช้คู่กับ `docs/PLAN.md` §10 (runner) และ §11 (MCP)
> โค้ด: `packages/agent-tools/src/tools/*.ts` — 1 ไฟล์ต่อกลุ่ม, schema ด้วย zod, handler คืน `ToolResult`
> Tool description ที่ส่งให้ Claude ให้เขียนเป็นภาษาอังกฤษ สั้น ชัด บอกว่าเมื่อไรควรใช้ (ตัวอย่างอยู่ใน `description` ของแต่ละ tool)

---

## 1. Conventions (ต้องเขียนอยู่ใน system prompt ด้วย)

- พิกัด: (0,0) = มุมซ้ายบน, x→ขวา, y→ลง. Region `{x,y,w,h}`
- อ้างเลเยอร์ด้วย `id` หรือ `name` (unique ภายในสไปรต์); อ้างเฟรมด้วย `id` หรือ index (0-based)
- สี: indexed → ใช้ **index ของพาเลต**; rgba → `"#rrggbb"` หรือ `"#rrggbbaa"`. Index 0 = transparent
- **Char-grid**: `rows: string[]` ทุกแถวยาวเท่ากัน; `legend` แปลงอักขระ → สี; อักขระ `.` = transparent (ถ้าไม่ได้ map), อักขระ `_` = "ไม่แตะพิกเซลนี้" (mask)
  - จำกัด ≤ 64 คอลัมน์ × 64 แถว ต่อ call; ภาพใหญ่กว่าให้แบ่ง region
- ทุก tool ที่แก้เอกสารเป็น **1 undo group** ต่อ call

## 2. รูปแบบผลลัพธ์ & งบภาพ

- Tool ที่แก้เอกสาร คืน: ข้อความสรุป 1 บรรทัด (`"patched lyr_base f0 region 8,4 8x4: 26 px changed"`) + **ภาพย่อของ region ที่เปลี่ยน** (scale อัตโนมัติ, ด้านยาว ≤ 256px) เว้นแต่ส่ง `preview: false`
- `view` คืนภาพด้านยาว ≤ 768px (ค่าเริ่ม) — ประมาณ token ของภาพ ≈ w×h/750
- Error: `isError: true` + ข้อความบอกสาเหตุและวิธีแก้ (เช่น `"layer 'shade' is locked; call layer_update {locked:false}"`)

---

## 3. Tools

### 3.1 Perception (M4)

| Tool | Input | Output |
|---|---|---|
| `view` | `{ frame?, layers?: string[] \| "all" \| "exportable", region?, scale?: "auto"\|int, overlay?: ("grid"\|"coords"\|"onion"\|"checker")[], bg?: color }` | PNG + บรรทัดบอก scale/region. ค่าเริ่ม overlay = grid+coords เมื่อ scale≥6 |
| `view_layers` | `{ frame?, region? }` | ภาพ contact sheet: แต่ละเลเยอร์แยกช่อง พร้อมชื่อ — ใช้ตรวจการแยกเลเยอร์ |
| `read_pixels` | `{ layer, frame?, region }` (≤64×64) | char-grid + legend (สร้าง legend อัตโนมัติจาก index ที่ใช้) |
| `analyze` | `{ frame?, layer?, checks?: ("colors"\|"orphans"\|"jaggies"\|"doubles"\|"silhouette"\|"contrast"\|"banding"\|"ramps")[] }` | JSON: สีที่ใช้+จำนวน, รายการพิกัดปัญหา (≤50), bbox silhouette, คะแนน contrast ระหว่างสีติดกัน |
| `compare` | `{ a: Target, b: Target, mode: "side"\|"diff"\|"overlay" }` | PNG. Target = `{frame, layers?}` หรือ `{ref: refId, fit}` |
| `get_document` | `{}` | JSON สรุป: ขนาด, โหมด, palette+ramps, layers (id/name/role/props), frames, tags, rig — **ไม่มีพิกเซล** |

### 3.2 Document (M4)

| Tool | Input |
|---|---|
| `create_sprite` | `{ width, height, colorMode, palette?: color[], ramps?: {name, colors[]}[] }` — ใช้ได้เมื่อเอกสารว่างหรือ `replace:true` |
| `palette_set` | `{ colors: color[] }` (index 0 ถูกบังคับเป็น transparent) |
| `ramp_set` | `{ ramps: { name, indices: int[], note? }[] }` |
| `palette_generate` | `{ base: color[], stepsPerRamp: 3..7, hueShift: deg, satShift }` → สร้าง ramp แบบ hue-shift ให้ (M5 แต่เรียบง่ายพอทำใน M4) |
| `layer_add` | `{ name, role, index?, kind?, parent?, opacity?, blend?, clipToBelow? }` |
| `layer_update` | `{ layer, patch }` |
| `layer_move` / `layer_remove` / `layer_duplicate` | |
| `frame_add` | `{ index?, copyFrom?, durationMs? }` · `frame_update` · `frame_remove` · `frame_duplicate` |
| `tag_set` | `{ name, from, to, direction }` |

### 3.3 Drawing (M4)

| Tool | Input | หมายเหตุ |
|---|---|---|
| `paint_grid` | `{ layer, frame?, origin:[x,y], legend: Record<char, color\|null>, rows: string[] }` | **เครื่องมือหลัก** สำหรับวาดละเอียด |
| `draw` | `{ layer, frame?, ops: DrawOp[] }` (≤200 ops) | batch primitives |
| `fill` | `{ layer, frame?, at:[x,y], color, contiguous?: bool, sampleAllLayers?: bool }` | |
| `erase_region` | `{ layer, frame?, region \| mask_grid }` | |
| `select_*` + `transform` | `{ layer, frame?, region\|colorIndex, action: "move"\|"flipX"\|"flipY"\|"rotate"\|"scale", dx?, dy?, deg?, factor?, algo?: "rotsprite"\|"nearest" }` | rotate ใช้ RotSprite (M6, ใน M4 รองรับแค่ 90°/flip/move) |
| `copy_cel` | `{ from:{layer,frame}, to:{layer,frame}, region?, offset? }` | ใช้ทำเฟรมถัดไปจากเฟรมเดิม |

```ts
type DrawOp =
  | { op: "px"; at: [number, number][]; color: Color }
  | { op: "line"; from: [x,y]; to: [x,y]; color; pixelPerfect?: boolean }
  | { op: "polyline"; points: [x,y][]; color; closed?: boolean }
  | { op: "rect"; region; color; filled?: boolean }
  | { op: "ellipse"; region; color; filled?: boolean }
  | { op: "polygon"; points: [x,y][]; color; filled: true }
  | { op: "curve"; points: [x,y][] /*bezier control*/; color }
  | { op: "gradient"; region; ramp: string; angle: number; dither?: "none"|"bayer2"|"bayer4"|"checker" };
```

### 3.4 Smart ops (M5)

| Tool | Input | ทำอะไร |
|---|---|---|
| `auto_outline` | `{ source: layer\|layers[], target: layer, frame?\|"all", color \| "ramp-darkest", mode: "outside"\|"inside", corners: bool, selective?: { lightDir } }` | สร้างเส้นขอบรอบ silhouette; selective = ขอบด้านรับแสงใช้สีสว่างกว่า |
| `shade` | `{ base: layer, target: layer, frame?\|"all", lightDir: [dx,dy] \| "tl"\|"t"\|..., levels: 1..3, style: "cel"\|"dither"\|"soft", ao?: bool, rim?: bool, heightLayer?: layer }` | ลงเงา/ไฮไลต์ตาม ramp ของสี base; ใช้ distance field ของ silhouette หรือ heightmap ที่ AI ระบาย (เลเยอร์ role=normal ระบายด้วยค่าความสูงเป็น index 0..N) |
| `dither` | `{ layer, frame?, region\|mask, from: color, to: color, pattern, ratio }` | |
| `cleanup` | `{ layer, frame?\|"all", rules: ("orphans"\|"jaggies"\|"doubles"\|"banding")[], dryRun?: bool }` | dryRun คืนรายการพิกัดเหมือน analyze |
| `recolor` | `{ layers?, frames?, map: Record<from,to> }` | |
| `ramp_shift` | `{ layer, frame?, region\|mask, steps: -2..2 }` | เลื่อนสีตาม ramp (เข้ม/สว่าง) — แปรงเงาของ AI |

### 3.5 Reference (M5)

| Tool | Input | ทำอะไร |
|---|---|---|
| `list_references` | `{}` | refId, ขนาด, ชื่อ |
| `view_reference` | `{ refId, region?: normalized [0..1], maxSide? }` | ภาพ ref (crop ได้) |
| `extract_palette` | `{ refId, colors: 4..64, region? }` | สีที่สกัด (OKLab k-means) + ข้อเสนอ ramps — ไม่แก้เอกสารจนกว่าจะเรียก `palette_set` |
| `pixelize_reference` | `{ refId, targetLayer, frame?, fit: {width,height,mode:"contain"\|"cover"}, region?, method: "majority"\|"edge-aware"\|"nearest", dither: "none"\|"bayer2"\|"bayer4", removeBackground?: bool }` | วางผลบนเลเยอร์ (ค่าแนะนำ role=sketch หรือ base) |
| `place_reference_layer` | `{ refId, opacity, fit }` | เลเยอร์ reference (ไม่ export) ไว้ให้มนุษย์/AI เทียบ |

### 3.6 Animation (M4 บางส่วน, M7 ครบ)

| Tool | Input | ทำอะไร |
|---|---|---|
| `contact_sheet` (M4) | `{ tag? \| frames?, layers?, scale?, onion?: bool, guides?: ("baseline"\|"center"\|"bbox")[] }` | ภาพเฟรมเรียงกันพร้อมเลขเฟรม/duration + เส้น guide — **Claude ดู GIF เคลื่อนไหวไม่ได้ ใช้ตัวนี้แทน** |
| `motion_report` (M7) | `{ tag, layer?, part? }` | JSON: bbox/centroid ของแต่ละเฟรม, dx/dy ระหว่างเฟรม, จำนวนพิกเซลที่เปลี่ยน — ใช้จับ "ภาพไหล/สั่น" |
| `rig_define` (M7) | `{ parts: { name, layer, pivot:[x,y], parent? }[] }` | |
| `rig_pose` (M7) | `{ frame, poses: Record<part, {dx,dy,rot,flipX?}> }` | |
| `rig_bake` (M7) | `{ frames\|tag, target: "new-layers"\|"in-place", cleanup: bool }` | render pose ด้วย RotSprite ลงพิกเซลจริง |
| `inbetween` (M7) | `{ layer, fromFrame, toFrame, count, method: "rig"\|"blend" }` | สร้างเฟรมกลางคร่าว ๆ ให้ AI เกลาต่อ |
| `motion_template` (M7) | `{ name: "idle"\|"walk8"\|"run8"\|"attack"\|"hurt"\|"death"\|"jump", size }` | คืนข้อแนะนำจังหวะ: จำนวนเฟรม, duration, ตาราง offset ต่อ part (ข้อความ/JSON — ไม่แก้เอกสาร) |

### 3.7 Lighting & FX (M8)

| Tool | ทำอะไร |
|---|---|
| `normal_map` `{ source, target, frame\|"all", from: "auto"\|heightLayer, strength }` | สร้างเลเยอร์ normal (RGBA) สำหรับ export |
| `light_preview` `{ frame, lights: {pos, color, radius}[] }` | ภาพจำลองแสง dynamic จาก normal map — ให้ AI ตรวจ |
| `fx_generate` `{ kind: "burst"\|"slash"\|"smoke"\|"spark"\|"glow"\|"magic-circle", layer, frames, region, ramp, seed }` | ร่าง FX แบบ procedural (quantize เข้า ramp) ให้ AI เกลา |

### 3.8 Safety / workflow (M4)

| Tool | ทำอะไร |
|---|---|
| `checkpoint` `{ name }` | บันทึกจุด (seq) — คืน id |
| `revert` `{ checkpointId }` | ย้อนงานของ run นี้กลับไปที่จุดนั้น (เฉพาะ op ของ agent) |
| `set_status` `{ text }` | ข้อความสั้นแสดงใน UI ว่ากำลังทำอะไร (เช่น "Shading the body") |
| `ask_user` `{ question, options? }` | จบ turn เพื่อถามผู้ใช้ (runner เปลี่ยน status=waiting) |

### 3.9 MCP เท่านั้น (M8)
`list_projects`, `create_project {name,width,height,colorMode}`, `open_project {projectId}` — ทุก tool อื่นต้องมี project เปิดอยู่ใน MCP session

---

## 4. System prompt (ร่าง — `packages/agent-tools/src/prompts/system.md`)

> เขียนเป็นภาษาอังกฤษ ไม่ใส่ข้อมูลที่เปลี่ยนทุกครั้ง (วันที่, id) เพื่อให้ cache ได้

```
You are the lead pixel artist inside Pixel, a sprite and animation workstation for 2D games.
You work only through the tools. The user watches your canvas live.

## How you work
1. Understand: read the request and any reference. Call get_document. Decide size, palette size,
   camera angle, light direction (default top-left) and the asset's in-game scale.
2. Set up like a professional: palette as ramps (3–6 steps, hue-shift shadows toward cool and
   highlights toward warm), then layers by role: sketch → base → shade → highlight → outline → fx.
   Keep the reference/sketch layers non-exportable.
3. Silhouette first: block the shape in one color, view it at 1x and zoomed. It must read at 1x.
4. Base colors, then shading with a single consistent light, then highlights, then outline
   (selective outline when the style allows).
5. Clean: run analyze and cleanup (orphans, jaggies, doubles, banding, pillow shading).
6. Critique before you finish: view at 1x and at zoom, compare with the reference, go through
   the quality checklist, and fix what fails. Use checkpoint before risky changes.
7. Animation: keep a stable silhouette and volume. Prefer rig_define/rig_pose/rig_bake or copy_cel
   plus edits over redrawing frames. Always check contact_sheet and motion_report.

## Precision
- Coordinates: origin top-left, x right, y down. Use the coordinate labels in view images,
  and read_pixels when you need exact values. Never guess pixel positions from a small image.
- Prefer paint_grid for detailed work (≤64×64 per call), draw for primitives, fill for areas.
- Work region by region on large canvases.

## Communication
- Use set_status for short progress notes. Do not narrate every tool call.
- When the request is ambiguous in a way that changes the result a lot (style, size, view angle),
  use ask_user once at the start; otherwise choose sensible defaults and say what you chose.
- When finished, give a short summary: what you made, layers, palette, tags, and anything to review.
```

---

## 5. Playbooks (ใส่ใน system prompt เป็นภาคผนวก หรือคืนจาก `motion_template`)

- **Character from reference**: view_reference → extract_palette → palette_set/ramp_set → layer setup → pixelize_reference ลง sketch (opacity 40%) → วาด silhouette บน base เอง (อย่าใช้ผล pixelize เป็นงานสุดท้าย) → shade → auto_outline selective → cleanup → compare กับ ref
- **Item icon set**: ใช้พาเลตร่วม, วาดทีละไอคอนในกรอบเท่ากัน, มุมมอง/แสงเดียวกัน, contact_sheet เทียบทั้งชุด
- **Seamless tile**: วาดแล้ว `view {overlay:["grid"], tiled: 3x3}` ตรวจรอยต่อ (เพิ่ม option `tiled` ใน view)
- **Walk cycle 8f**: contact pose (0,4) → passing (2,6) → ส่วนที่เหลือ; หัวขึ้นลง 1px, ลำตัวไม่เปลี่ยนรูป; ตรวจ motion_report ว่าเท้าที่แตะพื้นไม่ไถล
- **FX**: anticipation สั้น → peak ใหญ่สว่างสุด → สลายด้วยสีเข้มลง; ใช้ ramp เดียว + 1 สีเน้น; frame duration ไม่เท่ากัน (peak สั้น)

## 6. Quality checklist (AI ต้องไล่ก่อนจบ, `analyze` ช่วยได้หลายข้อ)

1. อ่านออกที่ขนาด 1x (silhouette ชัด, ไม่มีรายละเอียดเกินความละเอียด)
2. ทิศแสงเดียวกันทั้งภาพ/ทุกเฟรม, ไม่มี pillow shading
3. ใช้สีตาม ramp, จำนวนสีเหมาะสม, contrast ระหว่างวัตถุกับพื้นหลังพอ
4. เส้นไม่มี jaggies/doubles, ไม่มี orphan pixels ที่ไม่ตั้งใจ, ไม่มี banding
5. เลเยอร์แยกตามหน้าที่ ตั้งชื่อชัด, reference/sketch ไม่ export
6. อนิเมชัน: volume คงที่, ไม่สั่น, จังหวะตาม template, tag + duration ถูกต้อง
7. ตรงตาม prompt/ref (สัดส่วน, สี, รายละเอียดสำคัญ)

## 7. ตัวอย่างลำดับ tool calls (B1: slime 32×32 idle 4f)

```
get_document
create_sprite {32,32,indexed}
palette_set / ramp_set {green: [..5], outline, eye}
layer_add base(role=base) · shade(role=shade, clipToBelow) · outline(role=outline) · eyes(role=other)
paint_grid base f0 (silhouette)           → view f0 scale auto
shade {base, target: shade, lightDir: tl, levels: 2, style: cel}
paint_grid eyes · auto_outline {selective}
cleanup {dryRun} → แก้ → checkpoint "f0 done"
frame_duplicate ×3 → transform/paint_grid squash-stretch ต่อเฟรม
tag_set idle 0–3 pingpong
contact_sheet idle · motion_report idle → แก้
view 1x + zoom → checklist → สรุปให้ผู้ใช้
```
