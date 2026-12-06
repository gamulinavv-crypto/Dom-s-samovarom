import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database, type SqlValue } from "sql.js";
import { schema } from "./schema";

export type Row = Record<string, SqlValue | Uint8Array | null>;

export class PortalDb {
  private depth = 0;

  constructor(private db: Database, private file: string | null) {}

  run(sql: string, params: SqlValue[] = []): number {
    this.db.run(sql, params);
    const changed = this.db.getRowsModified();
    if (this.depth === 0) this.persist();
    return changed;
  }

  all(sql: string, params: SqlValue[] = []): Row[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: Row[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as Row);
    stmt.free();
    return rows;
  }

  one(sql: string, params: SqlValue[] = []): Row | null {
    return this.all(sql, params)[0] ?? null;
  }

  transaction(work: () => void): void {
    this.depth += 1;
    this.db.run("BEGIN");
    try {
      work();
      this.db.run("COMMIT");
      this.depth -= 1;
      this.persist();
    } catch (error) {
      this.depth -= 1;
      this.db.run("ROLLBACK");
      throw error;
    }
  }

  persist(): void {
    if (!this.file || this.depth > 0) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, Buffer.from(this.db.export()));
  }

  close(): void {
    this.db.close();
  }
}

let sqlPromise: ReturnType<typeof initSqlJs> | null = null;

async function sqlModule() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: () => path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm")
    });
  }
  return sqlPromise;
}

export async function openDatabase(file?: string): Promise<PortalDb> {
  const SQL = await sqlModule();
  const existing = file && fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : undefined;
  const db = existing ? new SQL.Database(existing) : new SQL.Database();
  db.run("PRAGMA foreign_keys = ON");
  db.exec(schema);
  return new PortalDb(db, file ?? null);
}
