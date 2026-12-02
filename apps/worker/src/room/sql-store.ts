import type { Command } from "@oxel/core";
import type { OpRow, OpStore } from "./room-core";

export const ROOM_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ops (seq INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT NOT NULL, cmd TEXT NOT NULL,
     inverse TEXT NOT NULL, undo_group TEXT, ts INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS agent_runs (run_id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS agent_messages (idx INTEGER PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL)`,
];

type Row = { seq: number; author: string; cmd: string; inverse: string; undo_group: string | null; undone: number };
const toRow = (r: Row): OpRow => ({ seq: r.seq, author: r.author, cmd: JSON.parse(r.cmd) as Command, inverse: JSON.parse(r.inverse) as Command, group: r.undo_group, undone: !!r.undone });

/** Op log in the Durable Object's SQLite. */
export class SqlOpStore implements OpStore {
  constructor(private sql: SqlStorage) {}

  append(row: Omit<OpRow, "seq">): number {
    const r = this.sql
      .exec<{ seq: number }>("INSERT INTO ops (author, cmd, inverse, undo_group, ts, undone) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq", row.author, JSON.stringify(row.cmd), JSON.stringify(row.inverse), row.group, Date.now(), row.undone ? 1 : 0)
      .one();
    return r.seq;
  }
  setUndone(seq: number, undone: boolean) {
    this.sql.exec("UPDATE ops SET undone = ? WHERE seq = ?", undone ? 1 : 0, seq);
  }
  since(seq: number): OpRow[] {
    return this.sql.exec<Row>("SELECT seq, author, cmd, inverse, undo_group, undone FROM ops WHERE seq > ? ORDER BY seq", seq).toArray().map(toRow);
  }
  get(seq: number): OpRow | null {
    const r = this.sql.exec<Row>("SELECT seq, author, cmd, inverse, undo_group, undone FROM ops WHERE seq = ?", seq).toArray()[0];
    return r ? toRow(r) : null;
  }
  lastSeq(): number {
    return this.sql.exec<{ s: number | null }>("SELECT max(seq) AS s FROM ops").one().s ?? 0;
  }
}
