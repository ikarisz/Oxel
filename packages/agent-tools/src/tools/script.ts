import {
  applyCommand,
  deserializeSprite,
  serializeSprite,
  type Command,
  type Document,
  type Grid,
  type Image,
  type Sprite,
} from "@oxel/core";
import { z } from "zod";
import { commitGrids, drawableLayer, frame, readGrid, sprite } from "../helpers";
import type { ToolHost } from "../host";
import { defineTool, ok, text, ToolError, type ToolDef, type ToolResult } from "../registry";
import { animationTools } from "./animation";
import { documentTools } from "./document";
import { drawingTools } from "./drawing";
import { handmadeTools } from "./handmade";
import { lightingTools } from "./lighting";
import { mapTools } from "./map";
import { contactSheetTool, view } from "./perception";
import { smartTools } from "./smart";

// ---------- safe deterministic math expression evaluator (zero eval / Function) ----------

const MAX_EXPR_LEN = 256;

const SAFE_FUNCS: Record<string, (...args: number[]) => number> = {
  abs: (x) => Math.abs(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  sqrt: (x) => Math.sqrt(Math.max(0, x)),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
};

type Token =
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "op"; v: string };

function tokenize(src: string): Token[] {
  if (src.length > MAX_EXPR_LEN) throw new ToolError(`Expression exceeds ${MAX_EXPR_LEN} chars.`);
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const n = Number(src.slice(i, j));
      if (!Number.isFinite(n)) throw new ToolError(`Invalid number "${src.slice(i, j)}" in expression.`);
      out.push({ t: "num", v: n });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Z0-9_]/.test(src[j]!)) j++;
      out.push({ t: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ("+-*/%(),".includes(ch)) {
      out.push({ t: "op", v: ch });
      i++;
      continue;
    }
    throw new ToolError(`Disallowed character "${ch}" in expression "${src}".`);
  }
  return out;
}

/** Pure, sandboxed arithmetic expression evaluator. Zero eval, zero Function, zero prototype access. */
export function evalSafeExpr(expr: number | string, vars: Record<string, number>): number {
  if (typeof expr === "number") {
    if (!Number.isFinite(expr)) throw new ToolError("Non-finite number in script.");
    return expr;
  }
  const tokens = tokenize(expr);
  if (!tokens.length) throw new ToolError("Empty expression.");
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseAdd = (): number => {
    let left = parseMul();
    while (peek()?.t === "op" && (peek()!.v === "+" || peek()!.v === "-")) {
      const op = (consume() as { t: "op"; v: string }).v;
      const right = parseMul();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseMul = (): number => {
    let left = parseUnary();
    while (peek()?.t === "op" && (peek()!.v === "*" || peek()!.v === "/" || peek()!.v === "%")) {
      const op = (consume() as { t: "op"; v: string }).v;
      const right = parseUnary();
      if ((op === "/" || op === "%") && right === 0) throw new ToolError(`Division by zero in "${expr}".`);
      left = op === "*" ? left * right : op === "/" ? left / right : left % right;
    }
    return left;
  };

  const parseUnary = (): number => {
    if (peek()?.t === "op" && (peek()!.v === "-" || peek()!.v === "+")) {
      const op = (consume() as { t: "op"; v: string }).v;
      const val = parseUnary();
      return op === "-" ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = consume();
    if (!tok) throw new ToolError(`Unexpected end of expression "${expr}".`);
    if (tok.t === "num") return tok.v;
    if (tok.t === "op" && tok.v === "(") {
      const v = parseAdd();
      const close = consume();
      if (!close || close.t !== "op" || close.v !== ")") throw new ToolError(`Missing ")" in "${expr}".`);
      return v;
    }
    if (tok.t === "id") {
      if (peek()?.t === "op" && peek()!.v === "(") {
        const fn = Object.prototype.hasOwnProperty.call(SAFE_FUNCS, tok.v) ? SAFE_FUNCS[tok.v] : undefined;
        if (!fn) throw new ToolError(`Unknown function "${tok.v}" in expression.`);
        consume(); // '('
        const args: number[] = [];
        if (!(peek()?.t === "op" && peek()!.v === ")")) {
          args.push(parseAdd());
          while (peek()?.t === "op" && peek()!.v === ",") {
            consume();
            args.push(parseAdd());
          }
        }
        const close = consume();
        if (!close || close.t !== "op" || close.v !== ")") throw new ToolError(`Missing ")" after ${tok.v}(...) in "${expr}".`);
        if (!args.length) throw new ToolError(`Function "${tok.v}" requires at least 1 argument.`);
        const res = fn(...args);
        if (!Number.isFinite(res)) throw new ToolError(`Function "${tok.v}" produced non-finite result.`);
        return res;
      }
      if (tok.v === "PI") return Math.PI;
      if (Object.prototype.hasOwnProperty.call(vars, tok.v)) return vars[tok.v]!;
      throw new ToolError(`Unknown variable "${tok.v}" in expression "${expr}".`);
    }
    throw new ToolError(`Unexpected token in expression "${expr}".`);
  };

  const res = parseAdd();
  if (pos !== tokens.length) throw new ToolError(`Unexpected trailing tokens in expression "${expr}".`);
  if (!Number.isFinite(res)) throw new ToolError(`Expression "${expr}" evaluated to non-finite value.`);
  return res;
}

/** Recursively resolve string math expressions (`"$expr"` or numeric fields inside point/region/step args). */
function resolveExprValues(val: unknown, vars: Record<string, number>, key?: string): unknown {
  if (typeof val === "string") {
    // Strings starting with "=" are always evaluated as math expressions (e.g. "=cx - 4 + i * 2").
    if (val.startsWith("=")) return Math.round(evalSafeExpr(val.slice(1), vars));
    // Known numeric keys can be plain math expressions without "=" prefix.
    if (
      key &&
      ["x", "y", "w", "h", "dx", "dy", "rot", "deg", "angle", "axis", "from", "to", "step", "count", "startFrame", "durationMs", "index", "steps", "scale", "seed", "amount", "width", "height"].includes(
        key,
      ) &&
      !/^#/.test(val) &&
      !/^frm_|^lyr_|^tag_|^prt_|^slc_/.test(val) &&
      val !== "all"
    ) {
      // Only treat as expr if it contains a variable, operator, or function call
      if (/^[0-9a-zA-Z_+\-*/%().,\s]+$/.test(val) && /[a-zA-Z_+\-*/%()]/.test(val)) {
        // Avoid evaluating layer/frame names if key is "from"/"to" on copy_cel/split_layer/inbetween
        return Math.round(evalSafeExpr(val, vars));
      }
    }
    return val;
  }
  if (Array.isArray(val)) {
    // Evaluate [x, y] tuples when elements are numeric or "=..." / pure math expressions
    return val.map((item) => {
      if (typeof item === "string" && item.startsWith("=")) return Math.round(evalSafeExpr(item.slice(1), vars));
      return resolveExprValues(item, vars);
    });
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === "op" || k === "layer" || k === "target" || k === "name" || k === "ramp" || k === "tag" || k === "rows" || k === "legend" || k === "text" || k === "material" || k === "kind" || k === "template" || k === "var") {
        out[k] = v;
      } else {
        out[k] = resolveExprValues(v, vars, k);
      }
    }
    return out;
  }
  return val;
}

// ---------- symmetry mirroring helper ----------

function applyMirrorToLayer(
  host: ToolHost,
  layerRef: string,
  frameRef: string | number | undefined,
  mirror: "x" | "y" | "xy",
  axisX?: number,
  axisY?: number,
): void {
  const s = sprite(host);
  const l = drawableLayer(s, layerRef);
  const f = frame(s, frameRef);
  const before = readGrid(s, l.id, f.id);
  const after = before.slice() as Grid;
  const W = s.width, H = s.height;
  const ax = axisX !== undefined ? axisX : (W - 1) / 2;
  const ay = axisY !== undefined ? axisY : (H - 1) / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = before[y * W + x]!;
      if (!v) continue;
      if (mirror === "x" || mirror === "xy") {
        const mx = Math.round(2 * ax - x);
        if (mx >= 0 && mx < W && !after[y * W + mx]) after[y * W + mx] = v;
      }
      if (mirror === "y" || mirror === "xy") {
        const my = Math.round(2 * ay - y);
        if (my >= 0 && my < H && !after[my * W + x]) after[my * W + x] = v;
      }
      if (mirror === "xy") {
        const mx = Math.round(2 * ax - x);
        const my = Math.round(2 * ay - y);
        if (mx >= 0 && mx < W && my >= 0 && my < H && !after[my * W + mx]) after[my * W + mx] = v;
      }
    }
  }
  commitGrids(host, `mirror ${mirror} ${l.name}`, [{ layer: l, frameId: f.id, before, after }], false);
}

// ---------- atomic staging host ----------

class StagingHost implements ToolHost {
  readonly cmds: Command[] = [];
  private maxCommands: number;
  constructor(readonly doc: Document, private readonly parent: ToolHost, maxCommands = 1200) {
    this.maxCommands = maxCommands;
  }
  apply(cmds: Command[], label: string): void {
    if (!cmds.length) return;
    if (this.cmds.length + cmds.length > this.maxCommands) {
      throw new ToolError(`Script exceeded command limit (${this.maxCommands}). Break into smaller calls.`);
    }
    const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
    applyCommand(this.doc, cmd);
    this.cmds.push(...cmds);
  }
  checkpoint(_name: string): string {
    throw new ToolError("checkpoint is not supported inside run_pixel_script.");
  }
  revert(_checkpointId: string): number {
    throw new ToolError("revert is not supported inside run_pixel_script.");
  }
  listReferences() {
    return this.parent.listReferences();
  }
  getReference(refId: string): Promise<Image> {
    return this.parent.getReference(refId);
  }
  setStatus(s: string) {
    this.parent.setStatus(s);
  }
  cursor(_x: number, _y: number) {
    // Updated once on final commit
  }
}

// ---------- allowed inner tool map ----------

const SCRIPT_ALLOWED_TOOLS: Map<string, ToolDef> = new Map(
  [
    ...documentTools,
    ...drawingTools,
    ...smartTools,
    ...mapTools,
    ...animationTools,
    ...lightingTools,
    ...handmadeTools,
  ].map((t) => [t.name, t as unknown as ToolDef]),
);

const MAX_EXECUTED_STEPS = 2500;
const MAX_LOOP_DEPTH = 4;
const MAX_LOOP_ITERS = 512;
const MAX_SCRIPT_MS = 3000;

interface ExecBudget {
  steps: number;
  startMs: number;
  logs: string[];
}

const NumExpr = z.union([z.number(), z.string()]);

const ScriptStepSchema: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z.object({ op: z.string().min(1) }).passthrough(),
);

/** Run one step; every failure names the step, so a long script can be fixed without guessing. */
async function runStep(...args: Parameters<typeof runStepNode>): Promise<void> {
  try {
    await runStepNode(...args);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError(msg.includes("steps[") ? msg : `Step ${args[5]} (${String(args[0].op)}): ${msg}`);
  }
}

async function runStepNode(
  node: Record<string, unknown>,
  stage: StagingHost,
  vars: Record<string, number>,
  budget: ExecBudget,
  depth: number,
  path: string,
): Promise<void> {
  if (Date.now() - budget.startMs > MAX_SCRIPT_MS) {
    throw new ToolError(`Script exceeded ${MAX_SCRIPT_MS}ms time limit at ${path}.`);
  }
  if (++budget.steps > MAX_EXECUTED_STEPS) {
    throw new ToolError(`Script exceeded ${MAX_EXECUTED_STEPS} executed steps limit at ${path}.`);
  }

  const op = String(node.op ?? "");
  if (!op) throw new ToolError(`Missing "op" at ${path}.`);

  // Built-in control flow: set_var
  if (op === "set_var") {
    const name = String(node.name ?? "");
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || name === "__proto__" || name === "constructor" || name === "prototype") {
      throw new ToolError(`Invalid variable name "${name}" at ${path}.`);
    }
    const rawVal = node.value;
    if (typeof rawVal !== "number" && typeof rawVal !== "string") {
      throw new ToolError(`set_var "${name}" requires a numeric or expression value at ${path}.`);
    }
    vars[name] = evalSafeExpr(rawVal.toString().startsWith("=") ? rawVal.toString().slice(1) : rawVal, vars);
    return;
  }

  // Built-in control flow: repeat loop
  if (op === "repeat") {
    if (depth >= MAX_LOOP_DEPTH) throw new ToolError(`Max loop nesting depth (${MAX_LOOP_DEPTH}) exceeded at ${path}.`);
    const varName = typeof node.var === "string" && node.var ? node.var : "i";
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(varName) || varName === "__proto__" || varName === "constructor" || varName === "prototype") {
      throw new ToolError(`Invalid loop variable "${varName}" at ${path}.`);
    }
    const body = node.body;
    if (!Array.isArray(body)) throw new ToolError(`repeat requires "body" array at ${path}.`);

    let start: number, end: number, stepVal: number;
    if (node.count !== undefined) {
      const cnt = Math.round(evalSafeExpr(String(node.count).startsWith("=") ? String(node.count).slice(1) : (node.count as number | string), vars));
      if (cnt < 0 || cnt > MAX_LOOP_ITERS) throw new ToolError(`repeat count ${cnt} out of bounds 0..${MAX_LOOP_ITERS} at ${path}.`);
      start = 0;
      end = cnt - 1;
      stepVal = 1;
    } else {
      start = Math.round(evalSafeExpr(String(node.from ?? 0).replace(/^=/, ""), vars));
      end = Math.round(evalSafeExpr(String(node.to ?? 0).replace(/^=/, ""), vars));
      stepVal = Math.round(evalSafeExpr(String(node.step ?? (end >= start ? 1 : -1)).replace(/^=/, ""), vars));
      if (stepVal === 0) throw new ToolError(`repeat step cannot be 0 at ${path}.`);
    }

    const prevHad = Object.prototype.hasOwnProperty.call(vars, varName);
    const prevVal = vars[varName];
    let iters = 0;
    for (let v = start; stepVal > 0 ? v <= end : v >= end; v += stepVal) {
      if (++iters > MAX_LOOP_ITERS) throw new ToolError(`repeat exceeded ${MAX_LOOP_ITERS} iterations at ${path}.`);
      vars[varName] = v;
      for (let bi = 0; bi < body.length; bi++) {
        const child = body[bi];
        if (!child || typeof child !== "object") throw new ToolError(`Invalid step in repeat body at ${path}[${bi}].`);
        await runStep(child as Record<string, unknown>, stage, vars, budget, depth + 1, `${path}[${v}].${bi}`);
      }
    }
    if (prevHad && prevVal !== undefined) vars[varName] = prevVal;
    else delete vars[varName];
    return;
  }

  // Built-in symmetry mirror step
  if (op === "mirror") {
    const resolved = resolveExprValues(node, vars) as Record<string, unknown>;
    const layerRef = String(resolved.layer ?? "");
    const axis = (resolved.mode ?? resolved.axis_mode ?? "x") as "x" | "y" | "xy";
    if (!["x", "y", "xy"].includes(axis)) throw new ToolError(`mirror mode must be "x", "y", or "xy" at ${path}.`);
    const axX = typeof resolved.axisX === "number" ? resolved.axisX : typeof resolved.axis === "number" ? resolved.axis : undefined;
    const axY = typeof resolved.axisY === "number" ? resolved.axisY : undefined;
    applyMirrorToLayer(stage, layerRef, resolved.frame as string | number | undefined, axis, axX, axY);
    return;
  }

  // Shorthand primitive ops compile cleanly to `draw`
  const DRAW_SHORTHANDS = new Set(["px", "line", "polyline", "rect", "ellipse", "polygon", "curve", "clean_curve", "capsule", "blade", "smear_arc", "draped_ribbon", "gradient"]);
  if (DRAW_SHORTHANDS.has(op)) {
    const resolved = resolveExprValues(node, vars) as Record<string, unknown>;
    const { layer: lyr, frame: frm, frames: frms, mirror, axisX, axisY, ...prim } = resolved;
    const drawInput = { layer: lyr, ...(frm !== undefined ? { frame: frm } : {}), ...(frms !== undefined ? { frames: frms } : {}), ops: [{ op, ...prim }], preview: false };
    const drawTool = SCRIPT_ALLOWED_TOOLS.get("draw")!;
    const parsed = drawTool.input.safeParse(drawInput);
    if (!parsed.success) {
      throw new ToolError(`Step ${path} (${op}): ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
    }
    await drawTool.run(stage, parsed.data);
    if (mirror === "x" || mirror === "y" || mirror === "xy") {
      applyMirrorToLayer(stage, String(lyr), frm as string | number | undefined, mirror, typeof axisX === "number" ? axisX : undefined, typeof axisY === "number" ? axisY : undefined);
    }
    return;
  }

  // Standard Oxel tool dispatch
  const tool = SCRIPT_ALLOWED_TOOLS.get(op);
  if (!tool) {
    throw new ToolError(`Unknown script op "${op}" at ${path}. Allowed: create_sprite, palette_*, ramp_set, layer_*, merge_layers, paint_grid, draw, px/line/rect/ellipse/polygon/curve/clean_curve/capsule/blade/smear_arc/draped_ribbon/gradient, fill, erase_region, transform, copy_cel, shade, auto_outline, dither, texture, roughen, cleanup, ramp_shift, recolor, text, stamp, select_region, split_layer, frame_*, tag_set, slice_*, cel_link, rig_define, motion_template, rig_pose, rig_bake, inbetween, follow_chain, subpixel_shift, fx_generate, mirror, set_var, repeat.`);
  }

  const resolved = resolveExprValues(node, vars) as Record<string, unknown>;
  const { op: _op, mirror, axisX, axisY, ...rawArgs } = resolved;
  // Disable per-step previews inside the script; a single preview is returned at the end.
  if ("preview" in rawArgs || op === "paint_grid" || op === "draw" || op === "fill" || op === "transform" || op === "copy_cel" || op === "shade" || op === "auto_outline" || op === "dither" || op === "cleanup" || op === "ramp_shift" || op === "restyle" || op === "texture" || op === "stamp" || op === "text" || op === "roughen" || op === "merge_layers" || op === "select_region" || op === "follow_chain" || op === "subpixel_shift") {
    rawArgs.preview = false;
  }

  const parsed = tool.input.safeParse(rawArgs);
  if (!parsed.success) {
    throw new ToolError(`Step ${path} (${op}): ${parsed.error.issues.slice(0, 5).map((x) => `${x.path.join(".") || "(input)"}: ${x.message}`).join("; ")}`);
  }

  const res: ToolResult = await tool.run(stage, parsed.data);
  if (res.isError) {
    const msg = res.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join(" ");
    throw new ToolError(`Step ${path} (${op}): ${msg}`);
  }
  // Collect warnings from rig_bake / auto_outline / paint_grid
  for (const c of res.content) {
    if (c.type === "text" && /WARNING|warning:/i.test(c.text)) budget.logs.push(`${path}(${op}): ${c.text.split("\n")[0]}`);
  }

  if ((mirror === "x" || mirror === "y" || mirror === "xy") && typeof rawArgs.layer === "string") {
    applyMirrorToLayer(
      stage,
      rawArgs.layer,
      rawArgs.frame as string | number | undefined,
      mirror,
      typeof axisX === "number" ? axisX : undefined,
      typeof axisY === "number" ? axisY : undefined,
    );
  }
}

export const runPixelScript = defineTool({
  name: "run_pixel_script",
  group: "workflow",
  description:
    'Execute a compact, deterministic, sandboxed pixel-art & animation batch script in ONE atomic tool call (1 undo group; zero partial changes on error). Cuts token usage by 70–90%: build palette/ramps, layers, geometric primitives and hand-drawn shapes (clean_curve, capsule, blade, draped_ribbon, smear_arc; same fields as in `draw`, with optional `mirror:"x"|"y"|"xy"`), char-grids, `repeat` loops + safe math expressions (`"=cx + i * 2"`), shading/selout, rigging, motion templates, and rig_bake all in 1–2 calls, then inspect visually and hand-refine pixels with paint_grid/draw. Supports preview: "frame" (default), "contact_sheet", or "none".',
  input: z.object({
    label: z.string().min(1).max(60).default("pixel script").describe("Undo label for this atomic batch"),
    vars: z.record(z.string(), z.number()).optional().describe("Named numeric variables usable in '=expr' expressions (e.g. { cx: 24, groundY: 42 })"),
    steps: z.array(ScriptStepSchema).min(1).max(400).describe("Ordered list of drawing/rigging/control-flow steps"),
    preview: z.union([z.enum(["frame", "contact_sheet", "none"]), z.boolean()]).default("frame"),
    previewFrame: z.union([z.string(), z.number().int().min(0)]).optional(),
    previewTag: z.string().optional(),
  }),
  mutates: true,
  async run(host, i) {
    const vars: Record<string, number> = {};
    if (i.vars) {
      for (const [k, v] of Object.entries(i.vars)) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") {
          throw new ToolError(`Invalid variable name "${k}".`);
        }
        if (!Number.isFinite(v)) throw new ToolError(`Variable "${k}" must be finite.`);
        vars[k] = v;
      }
    }

    // Clone current document into an isolated staging document so any error leaves host.doc 100% untouched!
    const clonedSprite: Sprite | null = host.doc.sprite ? deserializeSprite(serializeSprite(host.doc.sprite)) : null;
    const stageDoc: Document = { id: host.doc.id, version: host.doc.version, sprite: clonedSprite };
    const stage = new StagingHost(stageDoc, host);
    const budget: ExecBudget = { steps: 0, startMs: Date.now(), logs: [] };

    for (let idx = 0; idx < i.steps.length; idx++) {
      await runStep(i.steps[idx]!, stage, vars, budget, 0, `steps[${idx}]`);
    }

    if (stage.cmds.length > 0) {
      host.apply(stage.cmds, i.label);
    }

    const s = host.doc.sprite;
    const summaryParts = [
      `run_pixel_script "${i.label}": ${budget.steps} step(s) executed, ${stage.cmds.length} command(s) committed atomically.`,
    ];
    if (s) {
      summaryParts.push(
        `Sprite ${s.width}x${s.height} (${s.colorMode}), ${s.palette.colors.length - 1} colors, ${s.palette.ramps.length} ramps, ${s.layers.length} layers [${s.layers.map((l) => l.name).join(", ")}], ${s.frames.length} frame(s), tags [${s.tags.map((t) => `${t.name}:${t.from}-${t.to}`).join(", ") || "none"}].`,
      );
    }
    if (budget.logs.length) {
      summaryParts.push(`Warnings:\n${budget.logs.slice(0, 8).join("\n")}`);
    }

    const blocks = [text(summaryParts.join("\n"))];
    const mode = i.preview === true ? "frame" : i.preview === false ? "none" : i.preview;
    if (s && mode === "contact_sheet") {
      const cs = await contactSheetTool.run(host, {
        ...(i.previewTag ? { tag: i.previewTag } : {}),
        guides: ["baseline"],
      });
      blocks.push(...cs.content);
    } else if (s && mode === "frame") {
      const v = await view.run(host, {
        ...(i.previewFrame !== undefined ? { frame: i.previewFrame } : {}),
      });
      blocks.push(...v.content);
    }
    return ok(...blocks);
  },
});

export const scriptTools = [runPixelScript];
