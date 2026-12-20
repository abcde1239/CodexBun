import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  isExcludedProjectContent,
  readProjectFile,
  walkProjectFiles,
} from "../../platform/files/projectFiles.ts";
import type { FileIndexResult } from "@shared/workspace/fileManagement.ts";
import { createProjectPathIndex } from "./projectPathIndex.ts";

type IndexState = {
  version: number;
  updatedAt?: number;
  build?: { done: Promise<void>; owner: AbortSignal };
};
const indexes = new Map<
  string,
  {
    windows: number;
    projects: Map<string, IndexState>;
    paths: ReturnType<typeof createProjectPathIndex>;
  }
>();

export function projectFileIndex(base: string, owner: AbortSignal) {
  const shared = indexes.get(base) ?? {
    windows: 0,
    projects: new Map<string, IndexState>(),
    paths: createProjectPathIndex(),
  };
  indexes.set(base, shared);
  shared.windows++;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([owner, lifetime.signal]);
  const local = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;

  function stateFor(cwd: string) {
    let state = shared.projects.get(cwd);
    if (!state) {
      state = { version: 0 };
      shared.projects.set(cwd, state);
    }
    return state;
  }
  const file = (cwd: string) =>
    join(base, createHash("sha256").update(cwd).digest("hex") + ".sqlite");
  function database(cwd: string) {
    mkdirSync(base, { recursive: true });
    const db = new DatabaseSync(file(cwd));
    db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, revision TEXT NOT NULL, text TEXT, generation TEXT NOT NULL)",
    );
    return db;
  }
  async function rebuild(cwd: string) {
    const db = database(cwd),
      generation = crypto.randomUUID();
    try {
      const existing = db.prepare(
        "SELECT revision, text IS NOT NULL AS indexed FROM files WHERE path=?",
      );
      const touch = db.prepare("UPDATE files SET generation=?,revision=? WHERE path=?");
      const upsert = db.prepare(
        "INSERT INTO files VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET revision=excluded.revision,text=excluded.text,generation=excluded.generation",
      );
      // Never await filesystem work inside a SQLite transaction. Bound both time and retained text.
      const pending: { path: string; revision: string; text?: string | null }[] = [];
      let bytes = 0;
      function flush() {
        signal.throwIfAborted();
        if (!pending.length) return;
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const row of pending) {
            if (row.text === undefined) touch.run(generation, row.revision, row.path);
            else upsert.run(row.path, row.revision, row.text, generation);
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        pending.length = 0;
        bytes = 0;
      }
      for await (const row of walkProjectFiles(cwd, signal)) {
        const revision = "v2:" + row.revision;
        const previous = existing.get(row.path);
        if (
          previous?.revision === revision ||
          (previous?.indexed && previous.revision === row.revision)
        ) {
          pending.push({ path: row.path, revision });
        } else {
          let cachedRevision = revision;
          let text: string | null = null;
          try {
            text = (await readProjectFile(cwd, row.path)).text;
            bytes += Buffer.byteLength(text);
          } catch (error) {
            if (!isExcludedProjectContent(error)) cachedRevision = "";
          }
          pending.push({ path: row.path, revision: cachedRevision, text });
        }
        if (pending.length >= 64 || bytes >= 512 * 1024) flush();
      }
      flush();
      db.prepare("DELETE FROM files WHERE generation<>?").run(generation);
    } finally {
      db.close();
    }
  }
  function startBuild(cwd: string, state: IndexState) {
    const version = state.version;
    state.updatedAt = undefined;
    const done = rebuild(cwd)
      .then(() => {
        if (state.version === version) state.updatedAt = Date.now();
      })
      .finally(() => {
        state.build = undefined;
        local.delete(done);
      });
    local.add(done);
    return (state.build = { done, owner: signal });
  }

  return {
    invalidate(cwd: string) {
      shared.paths.invalidate(cwd);
      const state = stateFor(cwd);
      state.version++;
      state.updatedAt = undefined;
    },
    suggest: (cwd: string, query: string): Promise<FileIndexResult> =>
      shared.paths.suggest(cwd, query, signal),
    async search(
      cwd: string,
      query: string,
      contents: boolean,
      cursor = 0,
      refresh = false,
    ): Promise<FileIndexResult> {
      if (
        typeof query !== "string" ||
        query.length > 200 ||
        (contents && /[\r\n]/u.test(query)) ||
        !Number.isSafeInteger(cursor) ||
        cursor < 0 ||
        cursor > 10000000
      )
        throw new Error("搜索条件或分页无效。");
      const state = stateFor(cwd);
      for (let force = refresh; ; force = false) {
        signal.throwIfAborted();
        let build = state.build;
        if (
          !build &&
          !force &&
          state.updatedAt !== undefined &&
          Date.now() - state.updatedAt <= 15000
        )
          break;
        build ??= startBuild(cwd, state);
        try {
          await build.done;
        } catch (error) {
          // A different window may close while we are waiting on its scan.
          if (!build.owner.aborted || signal.aborted) throw error;
        }
      }
      const db = database(cwd);
      try {
        // SQLite lower() only folds ASCII. Use the same Unicode mapping as line lookup.
        const needle = query.toLowerCase();
        db.function("matches_query", (value) =>
          Number(typeof value === "string" && value.toLowerCase().includes(needle)),
        );
        const where = contents ? "text IS NOT NULL AND matches_query(text)" : "matches_query(path)";
        // Materialize matching keys only. Count and page share one Unicode scan; only the
        // returned content page needs text. The left join retains totals beyond the last page.
        const page = db
          .prepare(`WITH hits AS MATERIALIZED (SELECT path FROM files WHERE ${where}),
          slice AS (SELECT path FROM hits ORDER BY path LIMIT 200 OFFSET ?)
          SELECT totals.n, slice.path ${contents ? ",files.text" : ""}
          FROM (SELECT count(*) AS n FROM hits) AS totals LEFT JOIN slice ON 1
          ${contents ? "LEFT JOIN files ON files.path=slice.path" : ""} ORDER BY slice.path`)
          .all(cursor);
        const total = Number(page[0]?.n ?? 0);
        const rows = page.filter((row) => row.path !== null);
        const matches = rows.map((row) => {
          const path = String(row.path);
          if (!contents) return { path };
          const lines = String(row.text).split(/\r\n|\n|\r/u),
            at = lines.findIndex((line) => line.toLowerCase().includes(needle));
          return { path, line: at + 1, preview: lines[at]?.slice(0, 240) ?? "" };
        });
        const counts = db
          .prepare("SELECT count(*) AS n,sum(text IS NULL) AS skipped FROM files")
          .get();
        return {
          matches,
          total,
          indexed: Number(counts?.n ?? 0),
          excludedContents: Number(counts?.skipped ?? 0),
          updatedAt: state.updatedAt ?? 0,
          ...(cursor + rows.length < total ? { nextCursor: cursor + rows.length } : {}),
        };
      } finally {
        db.close();
      }
    },
    close() {
      if (closing) return closing;
      lifetime.abort();
      closing = Promise.all([Promise.allSettled(local), shared.paths.waitForOwner(signal)]).then(
        () => {
          if (--shared.windows === 0) {
            shared.paths.clear();
            indexes.delete(base);
          }
        },
      );
      return closing;
    },
  };
}
