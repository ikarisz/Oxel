import { applyCommand, CommandError, type Command, type Document, type Image } from "@oxel/core";

/** What tools need from their environment (the Durable Object room, an MCP session, or a local script). */
export interface ToolHost {
  readonly doc: Document;
  /** Apply commands as one undo group. Throws CommandError (document unchanged) on failure. */
  apply(cmds: Command[], label: string): void;
  checkpoint(name: string): string;
  revert(checkpointId: string): number;
  listReferences(): Promise<{ id: string; name: string; width: number; height: number }[]>;
  getReference(refId: string): Promise<Image>;
  addReference?(path: string, name?: string): Promise<{ id: string; name: string; width: number; height: number }>;
  setStatus(text: string): void;
  cursor(x: number, y: number): void;
}

/**
 * In-memory host: applies commands to a document, keeps an inverse stack for checkpoints.
 * Used by tests, local scripts and as the base of the room host.
 */
export class LocalHost implements ToolHost {
  readonly history: { label: string; cmds: Command[]; inverse: Command }[] = [];
  private checkpoints = new Map<string, number>();
  readonly refs = new Map<string, { name: string; image: Image }>();
  status = "";
  lastCursor: [number, number] | null = null;
  onApply?: (cmds: Command[], label: string) => void;

  constructor(readonly doc: Document) {}

  apply(cmds: Command[], label: string): void {
    if (!cmds.length) return;
    const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
    const { inverse } = applyCommand(this.doc, cmd);
    this.history.push({ label, cmds, inverse });
    this.onApply?.(cmds, label);
  }

  checkpoint(name: string): string {
    const id = `cp_${this.checkpoints.size + 1}_${name.replace(/\W+/g, "-").slice(0, 24)}`;
    this.checkpoints.set(id, this.history.length);
    return id;
  }

  revert(checkpointId: string): number {
    const at = this.checkpoints.get(checkpointId);
    if (at === undefined) throw new CommandError("batch", `checkpoint ${checkpointId} not found`);
    let n = 0;
    while (this.history.length > at) {
      const h = this.history.pop()!;
      applyCommand(this.doc, h.inverse);
      this.onApply?.([h.inverse], `revert ${h.label}`);
      n++;
    }
    return n;
  }

  async listReferences() {
    return [...this.refs].map(([id, r]) => ({ id, name: r.name, width: r.image.width, height: r.image.height }));
  }

  async getReference(refId: string): Promise<Image> {
    const r = this.refs.get(refId);
    if (!r) throw new Error(`reference ${refId} not found; call list_references`);
    return r.image;
  }

  setStatus(text: string) {
    this.status = text;
  }

  cursor(x: number, y: number) {
    this.lastCursor = [x, y];
  }
}
