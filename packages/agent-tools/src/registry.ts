import { CharGridError, CommandError, encodePng, toBase64, type Image } from "@oxel/core";
import { z } from "zod";
import type { ToolHost } from "./host";

export type ContentBlock = { type: "text"; text: string } | { type: "image"; png: Uint8Array };

export interface ToolResult {
  content: ContentBlock[];
  isError?: boolean;
}

export type ToolGroup = "perception" | "document" | "drawing" | "smart" | "reference" | "animation" | "lighting" | "workflow";

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  group: ToolGroup;
  description: string;
  input: S;
  /** True when the tool can change the document. */
  mutates: boolean;
  run(host: ToolHost, input: z.infer<S>): Promise<ToolResult> | ToolResult;
}

export const defineTool = <S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> => def;

/** Error the model can act on (bad input, missing layer…). */
export class ToolError extends Error {}

export const text = (t: string): ContentBlock => ({ type: "text", text: t });
export const image = (img: Image): ContentBlock => ({ type: "image", png: encodePng(img) });
export const ok = (...content: ContentBlock[]): ToolResult => ({ content });

/** Validate input, run the tool, and turn expected failures into is_error results. */
export async function executeTool(tools: ToolDef[], host: ToolHost, name: string, input: unknown): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { isError: true, content: [text(`Unknown tool "${name}".`)] };
  const parsed = tool.input.safeParse(input ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`);
    return { isError: true, content: [text(`Invalid input for ${name}:\n${issues.join("\n")}`)] };
  }
  try {
    return await tool.run(host, parsed.data);
  } catch (e) {
    if (e instanceof ToolError || e instanceof CommandError || e instanceof CharGridError) {
      return { isError: true, content: [text(e.message)] };
    }
    throw e;
  }
}

/** Anthropic Messages API tool definitions. */
export function toAnthropicTools(tools: ToolDef[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: jsonSchema(t.input),
  }));
}

/** MCP tools/list entries. */
export function toMcpTools(tools: ToolDef[]) {
  return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t.input) }));
}

function jsonSchema(s: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

/** Anthropic tool_result content blocks. */
export function toAnthropicContent(r: ToolResult) {
  return r.content.map((c) =>
    c.type === "text"
      ? { type: "text" as const, text: c.text }
      : { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: toBase64(c.png) } },
  );
}

/** MCP tools/call result content. */
export function toMcpContent(r: ToolResult) {
  return r.content.map((c) => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: toBase64(c.png), mimeType: "image/png" }));
}
