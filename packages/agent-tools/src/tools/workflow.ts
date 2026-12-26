import { z } from "zod";
import { getGuideText, GUIDE_TOPICS } from "../prompts/system";
import { defineTool, ok, text, ToolError } from "../registry";

export const checkpoint = defineTool({
  name: "checkpoint",
  group: "workflow",
  description: "Save a named checkpoint before a risky step. Returns an id for revert.",
  input: z.object({ name: z.string().min(1).max(40) }),
  mutates: false,
  run(host, i) {
    return ok(text(`checkpoint ${host.checkpoint(i.name)}`));
  },
});

export const revert = defineTool({
  name: "revert",
  group: "workflow",
  description: "Undo everything done since a checkpoint (your own changes only).",
  input: z.object({ checkpoint: z.string() }),
  mutates: true,
  run(host, i) {
    try {
      return ok(text(`reverted ${host.revert(i.checkpoint)} step(s)`));
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
  },
});

export const setStatus = defineTool({
  name: "set_status",
  group: "workflow",
  description: "Show a short progress line to the user (e.g. 'shading torso 3/8'). Cheap; use at each phase.",
  input: z.object({ text: z.string().max(120) }),
  mutates: false,
  run(host, i) {
    host.setStatus(i.text);
    return ok(text("ok"));
  },
});

/** The runner intercepts this tool: the run pauses until the user answers. */
export const ASK_USER = "ask_user";
export const askUser = defineTool({
  name: ASK_USER,
  group: "workflow",
  description: "Ask the user a question when a choice genuinely needs them (style, ambiguity in the reference). The run pauses until they answer. Prefer sensible defaults over asking.",
  input: z.object({ question: z.string().min(1).max(500), options: z.array(z.string().min(1).max(60)).max(4).optional() }),
  mutates: false,
  run(_host, i) {
    return ok(text(`(question shown to user: ${i.question})`));
  },
});

export const workflowTools = [checkpoint, revert, setStatus, askUser];

export const guide = defineTool({
  name: "guide",
  group: "workflow",
  description:
    "Oxel Artist Skill & Working Method for MCP agents (mirrors docs/OXEL-ARTIST-SKILL.md). Call once before drawing: topic 'all' (default) returns scope rules, vague-prompt defaults, the token-saving run_pixel_script hybrid workflow, layer/rigging architecture, all playbooks (references, editing user art, animation, tiles/maps, UI/HUD, FX, 3D-to-2D/plugins), quality checklist, and communication rules.",
  input: z.object({ topic: z.enum(GUIDE_TOPICS).default("all") }),
  mutates: false,
  run(_host, i) {
    return ok(text(getGuideText(i.topic)));
  },
});
