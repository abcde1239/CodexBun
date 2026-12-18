import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute } from "node:path";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import {
  maxChatBodyQuery,
  type ChatBodyHit,
  type ChatBodySearchPage,
  type ChatBodySearchRequest,
} from "@shared/conversation/chatBodySearch.ts";
import { projectlessProtectedPaths, readSearchableLocalChat } from "../localChat/localScratch.ts";
import type { ThreadStore } from "./store/threadStore.ts";
import { openAppServer } from "../../codex/client/appServer.ts";
import { readHistory } from "../../codex/threads/history.ts";
import { asRecord } from "../../codex/turns/planMode.ts";
import { readRow } from "../../codex/threads/projectThreads/discovery.ts";

const sources = ["cli", "vscode", "appServer"];
const catalogSize = 30;
const turnPageSize = 20;
const maxCatalogPages = 10;
const maxTurnPages = 25;
const maxHits = 200;
const maxText = 256_000;

type Target = Omit<ChatBodyHit, "turnId" | "snippet"> & {
  cwd: string;
  bound: boolean;
  projectId?: string;
};
type Page = NonNullable<ChatBodySearchPage>;
type Engine = Awaited<ReturnType<typeof openAppServer>>;
type Scan = {
  id: string;
  controller: AbortController;
  literal: RegExp;
  working: boolean;
  catalogCursor: string | undefined;
  catalogPages: number;
  catalogDone: boolean;
  queue: Target[];
  threads: Set<string>;
  turnCursor: string | undefined;
  turnPages: number;
  turns: Set<string>;
  cursors: Set<string>;
  catalogCursors: Set<string>;
  partial: Set<Page["partial"][number]>;
  hits: number;
};

function advanceCursor(value: unknown, seen: Set<string>, rows: number) {
  if (value == null) return;
  if (typeof value !== "string" || !value || value.length > 4096 || !rows || seen.has(value))
    throw new Error("Invalid conversation search cursor");
  seen.add(value);
  return value;
}

function snippet(text: string, literal: RegExp): ChatBodyHit["snippet"] | undefined {
  const match = literal.exec(text);
  if (!match) return;
  const start = match.index;
  const end = start + match[0].length;
  const left = Math.max(0, start - 56);
  const right = Math.min(text.length, end + 72);
  return {
    before: (left ? "…" : "") + text.slice(left, start),
    match: match[0],
    after: text.slice(end, right) + (right < text.length ? "…" : ""),
  };
}

export function createThreadBodySearch({
  store,
  scratchBase,
  binary,
  owner,
  open = openAppServer,
}: {
  store: Pick<
    ThreadStore,
    "savedProjectCatalog" | "projectThreads" | "registeredPaths" | "savedProjectSettings"
  >;
  scratchBase: string;
  binary?: string;
  owner: AbortSignal;
  open?: typeof openAppServer;
}) {
  let scan: Scan | undefined;
  function cancel() {
    scan?.controller.abort();
    scan = undefined;
  }

  async function target(
    value: unknown,
    projects: ReturnType<ThreadStore["savedProjectCatalog"]>["projects"],
  ): Promise<Target | undefined> {
    const row = asRecord(value);
    const id = row?.id;
    if (
      !row ||
      !isCodexThreadId(id) ||
      row.ephemeral !== false ||
      row.parentThreadId != null ||
      (row.archived !== undefined && row.archived !== false) ||
      typeof row.cwd !== "string" ||
      !isAbsolute(row.cwd)
    )
      return;
    const cwd = await realpath(row.cwd).catch(() => undefined);
    if (!cwd) return;
    const project = projects.find(({ path }) => path === cwd);
    if (project) {
      const local = store.projectThreads(cwd, { forNavigation: true });
      if (local.overrides?.some((entry) => entry.id === id && entry.archivedTitle !== undefined))
        return;
      const bound = local.threads.some((thread) => thread.id === id);
      const link = store.savedProjectSettings(cwd)?.codexLink;
      // Search hits use the normal project route: unbound chats must follow the
      // same sharing and official-project rules as sidebar discovery.
      if (
        !bound &&
        link &&
        (!link.shareThreads ||
          (row.projectId !== link.projectId &&
            (row.projectId != null || row.originator === "codexBun")))
      )
        return;
      const listed = await readRow(row, cwd, bound);
      if (!listed) return;
      return {
        cwd,
        bound,
        projectId: !bound && link?.shareThreads ? link.projectId : undefined,
        workspacePath: cwd,
        threadId: id,
        projectName: project.name ?? basename(cwd),
        title:
          local.overrides?.find((entry) => entry.id === id)?.title ??
          local.threads.find((entry) => entry.id === id)?.title ??
          listed.title,
      };
    }
    if (row.source !== "appServer" || row.originator !== "codexBun") return;
    const saved = (() => {
      try {
        return readSearchableLocalChat(scratchBase, projectlessProtectedPaths(store), id);
      } catch {
        return undefined;
      }
    })();
    if (saved?.cwd === cwd)
      return {
        cwd,
        bound: true,
        workspacePath: "local-chat:",
        projectName: "无项目",
        threadId: id,
        title: saved.title,
      };
  }

  async function authorize(engine: Engine, next: Target, signal: AbortSignal) {
    // The global list supplies candidates. Recheck the account and route with
    // the exact ID before reading history and before releasing snippets.
    const verified = await engine.request("thread/list", {
      cwd: next.cwd,
      includedThreadIds: [next.threadId],
      archived: false,
      currentAccountOnly: true,
      sourceKinds: sources,
      limit: 1,
      ...(next.bound || next.projectId ? { modelProviders: [] } : {}),
    });
    signal.throwIfAborted();
    if (!Array.isArray(verified?.data) || verified.data.length !== 1)
      throw new Error("Conversation no longer available");
    const fresh = await target(verified.data[0], store.savedProjectCatalog().projects);
    if (
      !fresh ||
      fresh.threadId !== next.threadId ||
      fresh.cwd !== next.cwd ||
      fresh.workspacePath !== next.workspacePath
    )
      throw new Error("Conversation route changed");
    return fresh;
  }

  function finishThread(current: Scan) {
    current.queue.shift();
    current.turnCursor = undefined;
    current.turnPages = 0;
    current.turns.clear();
    current.cursors.clear();
  }

  return async function search(params: ChatBodySearchRequest): Promise<ChatBodySearchPage> {
    if (!params || typeof params.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(params.id))
      throw new Error("Invalid conversation search session");
    if (params.kind === "cancel") {
      if (scan?.id === params.id) cancel();
      return null;
    }
    if (params.kind === "start") {
      if (
        typeof params.query !== "string" ||
        params.query.length > maxChatBodyQuery ||
        !params.query.trim()
      )
        throw new Error("Invalid conversation search query");
      cancel();
      scan = {
        id: params.id,
        controller: new AbortController(),
        literal: new RegExp(params.query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"),
        working: false,
        catalogCursor: undefined,
        catalogPages: 0,
        catalogDone: false,
        queue: [],
        threads: new Set(),
        turnCursor: undefined,
        turnPages: 0,
        turns: new Set(),
        cursors: new Set(),
        catalogCursors: new Set(),
        partial: new Set(),
        hits: 0,
      };
    } else if (params.kind !== "next") throw new Error("Invalid conversation search action");
    const current = scan;
    if (!current || params.id !== current.id || current.working || owner.aborted) return null;
    current.working = true;
    const timeout = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([owner, timeout, current.controller.signal]);
    const hits: ChatBodyHit[] = [];
    let engine: Engine | undefined;
    try {
      const { projects, registeredCount } = store.savedProjectCatalog();
      if (registeredCount > projects.length) current.partial.add("unavailable");
      engine = await open({
        workspace: homedir(),
        binary,
        signal,
        purpose: "thread-body-search",
        onNotification() {},
        onDisconnect() {},
      });
      for (let step = 0; step < 5 && hits.length < turnPageSize && current.hits < maxHits; step++) {
        signal.throwIfAborted();
        const next = current.queue[0];
        if (!next) {
          if (current.catalogDone) break;
          const page = await engine.request("thread/list", {
            archived: false,
            currentAccountOnly: true,
            sourceKinds: sources,
            // New turns do not reorder conversations around the catalog cursor.
            sortKey: "created_at",
            modelProviders: [],
            limit: catalogSize,
            ...(current.catalogCursor ? { cursor: current.catalogCursor } : {}),
          });
          if (!Array.isArray(page?.data) || page.data.length > catalogSize)
            throw new Error("Invalid conversation search catalog");
          for (const row of page.data) {
            signal.throwIfAborted();
            try {
              const candidate = await target(row, projects);
              if (!candidate || current.threads.has(candidate.threadId)) continue;
              current.threads.add(candidate.threadId);
              current.queue.push(candidate);
            } catch {
              current.partial.add("unavailable");
            }
          }
          current.catalogCursor = advanceCursor(
            page.nextCursor,
            current.catalogCursors,
            page.data.length,
          );
          current.catalogDone = !current.catalogCursor || ++current.catalogPages >= maxCatalogPages;
          if (current.catalogDone && current.catalogCursor) current.partial.add("limit");
          continue;
        }
        try {
          await authorize(engine, next, signal);
          signal.throwIfAborted();
          const page = await engine.request("thread/turns/list", {
            threadId: next.threadId,
            sortDirection: "desc",
            itemsView: "full",
            limit: turnPageSize,
            ...(current.turnCursor ? { cursor: current.turnCursor } : {}),
          });
          if (!Array.isArray(page?.data) || page.data.length > turnPageSize)
            throw new Error("Invalid conversation history page");
          const cursor = advanceCursor(page.nextCursor, current.cursors, page.data.length);
          const { workspacePath, projectName, threadId, title } = await authorize(
            engine,
            next,
            signal,
          );
          for (const raw of page.data) {
            signal.throwIfAborted();
            const [turn] = readHistory(threadId, [raw]);
            if (current.turns.has(turn.turnId)) {
              current.partial.add("unavailable");
              continue;
            }
            current.turns.add(turn.turnId);
            const bodies = [
              turn.prompt,
              ...turn.events.flatMap((event) => (event.type === "message" ? [event.text] : [])),
            ];
            let match: ChatBodyHit["snippet"] | undefined;
            for (const body of bodies) {
              if (body.length > maxText) current.partial.add("limit");
              match = snippet(body.slice(0, maxText), current.literal);
              if (match) break;
            }
            if (match) {
              hits.push({
                workspacePath,
                projectName,
                threadId,
                turnId: turn.turnId,
                title,
                snippet: match,
              });
              if (++current.hits === maxHits) break;
            }
          }
          if (++current.turnPages >= maxTurnPages && cursor) current.partial.add("limit");
          if (!cursor || current.turnPages >= maxTurnPages) finishThread(current);
          else current.turnCursor = cursor;
        } catch {
          signal.throwIfAborted();
          current.partial.add("unavailable");
          finishThread(current);
        }
      }
    } catch {
      if (owner.aborted || current.controller.signal.aborted) return null;
      current.partial.add(timeout.aborted ? "timeout" : "unavailable");
      current.catalogDone = true;
      current.queue.length = 0;
    } finally {
      current.working = false;
      if (engine) void engine.close();
    }
    if (owner.aborted || scan !== current) return null;
    const pending = !current.catalogDone || current.queue.length > 0;
    if (current.hits >= maxHits) current.partial.add("limit");
    const more = pending && current.hits < maxHits;
    if (!more) cancel();
    return { hits, more, partial: [...current.partial] };
  };
}
