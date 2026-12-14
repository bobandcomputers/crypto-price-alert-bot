import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { TestContext } from "node:test";

export function database(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("CREATE TABLE cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL)");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    sql.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  function prepare(query: string, bindings: Record<string, SQLInputValue> = {}) {
    // D1 prepares each batch statement after preceding CREATE TABLE statements have run.
    return {
      bind: (...args: SQLInputValue[]) => prepare(query, Object.fromEntries(args.map((v, i) => [i + 1, v]))),
      first: async () => sql.prepare(query).get(bindings) ?? null,
      all: async () => ({ results: sql.prepare(query).all(bindings) }),
      run: async () => {
        const result = sql.prepare(query).run(bindings);
        return { meta: { changes: result.changes, last_row_id: result.lastInsertRowid } };
      },
    };
  }
  const DB = { prepare, batch: (commands: ReturnType<typeof prepare>[]) => Promise.all(commands.map(c => c.run())) };
  return { sql, DB: DB as unknown as D1Database };
}
