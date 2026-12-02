import { allTools, executeTool, type ToolHost, type ToolResult } from "@oxel/agent-tools";
import { applyCommand, CommandError, emptyDocument, type Command, type Document, type Image } from "@oxel/core";

export interface SessionEvents {
  changed(): void;
  status(text: string): void;
  cursor?(who: "human" | "agent", at: [number, number] | null): void;
}

export interface Reference {
  id: string;
  name: string;
  image: Image;
  png: string; // base64, for the model's user turn
}

/**
 * One open document. Every edit — human, in-app agent or MCP agent — is a Command through
 * applyCommand (AGENTS.md rule 2) and one undo step.
 */
export class Session {
  doc: Document;
  path: string | null;
  dirty = false;
  readonly refs: Reference[] = [];
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private checkpoints = new Map<string, number>();

  constructor(
    private ev: SessionEvents,
    doc?: Document,
    path: string | null = null,
  ) {
    this.doc = doc ?? emptyDocument("local");
    this.path = path;
  }

  /** Display name for documents without a file (e.g. the bundled example). */
  title: string | null = null;

  get name() {
    if (!this.path && this.title) return this.title;
    return this.path ?(this.path.split(/[\\/]/).pop() ?? "Untitled").replace(/\.pxl$/i, "") : "Untitled";
  }
  get undoDepth() {
    return this.undoStack.length;
  }

  dispatch(cmd: Command): boolean {
    try {
      const { inverse } = applyCommand(this.doc, cmd);
      this.undoStack.push(inverse);
      if (this.undoStack.length > 1000) this.undoStack.shift();
      this.redoStack = [];
      this.dirty = true;
      this.ev.changed();
      return true;
    } catch (e) {
      if (e instanceof CommandError) {
        this.ev.status(e.message);
        return false;
      }
      throw e;
    }
  }
  undo() {
    const c = this.undoStack.pop();
    if (!c) return false;
    this.redoStack.push(applyCommand(this.doc, c).inverse);
    this.dirty = true;
    this.ev.changed();
    return true;
  }
  redo() {
    const c = this.redoStack.pop();
    if (!c) return;
    this.undoStack.push(applyCommand(this.doc, c).inverse);
    this.dirty = true;
    this.ev.changed();
  }
  /** Undo back to an earlier depth (used by "Undo AI run" and checkpoints). Returns steps undone. */
  undoTo(depth: number) {
    let n = 0;
    while (this.undoStack.length > depth && this.undo()) n++;
    return n;
  }

  /** Tool host. `agent` hosts move the agent cursor and can use checkpoints and references. */
  host(agent: boolean): ToolHost {
    return {
      doc: this.doc,
      apply: (cmds, label) => {
        if (!cmds.length) return;
        const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
        try {
          const { inverse } = applyCommand(this.doc, cmd);
          this.undoStack.push(inverse);
          this.redoStack = [];
          this.dirty = true;
          this.ev.changed();
        } catch (e) {
          if (!agent && e instanceof CommandError) this.ev.status(e.message);
          throw e;
        }
      },
      checkpoint: (name) => {
        const id = `cp_${this.checkpoints.size + 1}_${name.replace(/\W+/g, "-").slice(0, 24)}`;
        this.checkpoints.set(id, this.undoStack.length);
        return id;
      },
      revert: (id) => {
        const at = this.checkpoints.get(id);
        if (at === undefined) throw new CommandError("batch", `checkpoint ${id} not found`);
        return this.undoTo(at);
      },
      listReferences: async () => this.refs.map((r) => ({ id: r.id, name: r.name, width: r.image.width, height: r.image.height })),
      getReference: async (id) => {
        const r = this.refs.find((x) => x.id === id);
        if (!r) throw new Error(`reference ${id} not found (see list_references)`);
        return r.image;
      },
      setStatus: (t) => this.ev.status(t),
      cursor: (x, y) => agent && this.ev.cursor?.("agent", [x, y]),
    };
  }

  /** Run one of the agent's tools as the human (same validated code path as Claude). */
  async tool(name: string, input: unknown): Promise<ToolResult> {
    const r = await executeTool(allTools, this.host(false), name, input);
    if (r.isError) this.ev.status(r.content.map((c) => (c.type === "text" ? c.text : "")).join(" "));
    return r;
  }

  markSaved(path: string) {
    this.path = path;
    this.dirty = false;
    this.ev.changed();
  }
}
