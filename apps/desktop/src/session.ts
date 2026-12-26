import { allTools, executeTool, type ToolHost, type ToolResult } from "@oxel/agent-tools";
import { applyCommand, CommandError, emptyDocument, LIMITS, newId, type Command, type Document, type Image } from "@oxel/core";
import { basename, native, readFile } from "./native";

export interface SessionEvents {
  changed(dirtyFrames?: string[] | "all"): void;
  status(text: string): void;
  cursor?(who: "human" | "agent", at: [number, number] | null): void;
}

export interface Reference {
  id: string;
  name: string;
  image: Image;
  png: string; // base64, for the model's user turn
}

export type UndoAuthor = "human" | "agent";

interface UndoEntry {
  seq: number;
  author: UndoAuthor;
  inverse: Command;
}

const MAX_UNDO = 1000;

/** Extract which frame IDs a command affects so timeline thumbnails only re-composite dirty frames. */
function affectedFrames(cmd: Command): string[] | "all" {
  switch (cmd.t) {
    case "cel.patch":
    case "cel.clear":
    case "cel.link":
      return [cmd.frameId];
    case "frame.update":
      return [cmd.id];
    case "batch": {
      const set = new Set<string>();
      for (const c of cmd.cmds) {
        const sub = affectedFrames(c);
        if (sub === "all") return "all";
        for (const f of sub) set.add(f);
      }
      return [...set];
    }
    default:
      return "all";
  }
}

/**
 * One open document. Every edit — human, in-app agent or MCP agent — is a Command through
 * applyCommand (AGENTS.md rule 2) and one undo step with monotonic sequence numbers & author tags.
 */
export class Session {
  doc: Document;
  path: string | null;
  dirty = false;
  readonly refs: Reference[] = [];
  /** Reference IDs already embedded into an LLM user turn (prevents repeated base64 bloat). */
  readonly sentRefIds = new Set<string>();

  /** Per-frame revision counter so Timeline thumbnails only re-composite changed frames. */
  readonly frameRevs = new Map<string, number>();
  private globalFrameRev = 0;

  private nextSeq = 1;
  private savedSeq = 0;
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  /** Checkpoints store monotonic seq numbers so capping undoStack at MAX_UNDO never shifts them. */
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
    return this.path ? (this.path.split(/[\\/]/).pop() ?? "Untitled").replace(/\.pxl$/i, "") : "Untitled";
  }

  /** Current monotonic sequence number of the top of the undo stack. */
  get currentSeq(): number {
    return this.undoStack.at(-1)?.seq ?? 0;
  }

  /** Backward-compatible alias returning monotonic seq (safe against MAX_UNDO shifts). */
  get undoDepth(): number {
    return this.currentSeq;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getFrameRev(frameId: string): number {
    return this.frameRevs.get(frameId) ?? this.globalFrameRev;
  }

  private bumpFrames(frames: string[] | "all") {
    if (frames === "all") {
      this.globalFrameRev++;
      const sp = this.doc.sprite;
      if (sp) {
        for (const f of sp.frames) this.frameRevs.set(f.id, this.globalFrameRev);
      }
    } else {
      for (const fid of frames) {
        this.frameRevs.set(fid, (this.frameRevs.get(fid) ?? this.globalFrameRev) + 1);
      }
    }
  }

  private pushUndo(inverse: Command, author: UndoAuthor) {
    const seq = this.nextSeq++;
    this.undoStack.push({ seq, author, inverse });
    if (this.undoStack.length > MAX_UNDO) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.dirty = this.currentSeq !== this.savedSeq;
  }

  dispatch(cmd: Command, author: UndoAuthor = "human"): boolean {
    try {
      const { inverse } = applyCommand(this.doc, cmd);
      this.pushUndo(inverse, author);
      const dirtyF = affectedFrames(cmd);
      this.bumpFrames(dirtyF);
      this.ev.changed(dirtyF);
      return true;
    } catch (e) {
      if (e instanceof CommandError) {
        this.ev.status(e.message);
        return false;
      }
      throw e;
    }
  }

  dispatchBatch(cmds: Command[], label: string, author: UndoAuthor = "human"): boolean {
    if (!cmds.length) return false;
    const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
    return this.dispatch(cmd, author);
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    try {
      const { inverse } = applyCommand(this.doc, entry.inverse);
      this.redoStack.push({ seq: entry.seq, author: entry.author, inverse });
      this.dirty = this.currentSeq !== this.savedSeq;
      const dirtyF = affectedFrames(entry.inverse);
      this.bumpFrames(dirtyF);
      this.ev.changed(dirtyF);
      return true;
    } catch (e) {
      // Put entry back or report cleanly without crashing the UI
      if (e instanceof CommandError) {
        this.ev.status(`Undo failed: ${e.message}`);
        return false;
      }
      this.ev.status(`Undo failed: ${String(e)}`);
      return false;
    }
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    try {
      const { inverse } = applyCommand(this.doc, entry.inverse);
      this.undoStack.push({ seq: entry.seq, author: entry.author, inverse });
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
      this.dirty = this.currentSeq !== this.savedSeq;
      const dirtyF = affectedFrames(entry.inverse);
      this.bumpFrames(dirtyF);
      this.ev.changed(dirtyF);
      return true;
    } catch (e) {
      if (e instanceof CommandError) {
        this.ev.status(`Redo failed: ${e.message}`);
        return false;
      }
      this.ev.status(`Redo failed: ${String(e)}`);
      return false;
    }
  }

  /**
   * Undo back to an earlier monotonic sequence number (used by checkpoints and "Undo run").
   * When `onlyAgentAfter` is true, stops before rolling back human edits if any were made after the run.
   */
  undoTo(targetSeq: number, opts?: { stopAtHuman?: boolean }): { undone: number; blockedByHuman: boolean } {
    let undone = 0;
    while (this.undoStack.length > 0) {
      const top = this.undoStack[this.undoStack.length - 1]!;
      if (top.seq <= targetSeq) break;
      if (opts?.stopAtHuman && top.author === "human") {
        return { undone, blockedByHuman: true };
      }
      if (!this.undo()) break;
      undone++;
    }
    return { undone, blockedByHuman: false };
  }

  /** Count how many human edits sit above `targetSeq` (so UI can warn before rolling them back). */
  humanEditsSince(targetSeq: number): number {
    let n = 0;
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const e = this.undoStack[i]!;
      if (e.seq <= targetSeq) break;
      if (e.author === "human") n++;
    }
    return n;
  }

  /** Tool host. `agent` hosts move the agent cursor and tag undo entries as `"agent"`. */
  host(agent: boolean): ToolHost {
    const author: UndoAuthor = agent ? "agent" : "human";
    return {
      doc: this.doc,
      apply: (cmds, label) => {
        if (!cmds.length) return;
        const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
        try {
          const { inverse } = applyCommand(this.doc, cmd);
          this.pushUndo(inverse, author);
          const dirtyF = affectedFrames(cmd);
          this.bumpFrames(dirtyF);
          this.ev.changed(dirtyF);
        } catch (e) {
          if (!agent && e instanceof CommandError) this.ev.status(e.message);
          throw e;
        }
      },
      checkpoint: (name) => {
        const id = `cp_${this.checkpoints.size + 1}_${name.replace(/\W+/g, "-").slice(0, 24)}`;
        this.checkpoints.set(id, this.currentSeq);
        return id;
      },
      revert: (id) => {
        const at = this.checkpoints.get(id);
        if (at === undefined) throw new CommandError("batch", `checkpoint ${id} not found`);
        return this.undoTo(at).undone;
      },
      listReferences: async () => this.refs.map((r) => ({ id: r.id, name: r.name, width: r.image.width, height: r.image.height })),
      getReference: async (id) => {
        const r = this.refs.find((x) => x.id === id);
        if (!r) throw new Error(`reference ${id} not found (see list_references)`);
        return r.image;
      },
      addReference: async (path, name) => {
        if (!native) throw new Error("add_reference requires the desktop app");
        const bytes = await readFile(path);
        const blob = new Blob([new Uint8Array(bytes)]);
        const bmp = await createImageBitmap(blob);
        const k = Math.min(1, LIMITS.maxSize / Math.max(bmp.width, bmp.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(bmp.width * k));
        c.height = Math.max(1, Math.round(bmp.height * k));
        const g = c.getContext("2d")!;
        g.imageSmoothingEnabled = k < 1;
        g.drawImage(bmp, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height);
        const url = c.toDataURL("image/png");
        const id = newId("ref");
        const refName = name || basename(path);
        const image: Image = { width: c.width, height: c.height, data: d.data };
        this.refs.push({ id, name: refName, image, png: url.slice(url.indexOf(",") + 1) });
        return { id, name: refName, width: c.width, height: c.height };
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
    this.savedSeq = this.currentSeq;
    this.dirty = false;
    this.ev.changed([]);
  }

  markClean() {
    this.savedSeq = this.currentSeq;
    this.dirty = false;
    this.ev.changed([]);
  }
}
