import { basename } from "node:path";
import type { ChatEntry } from "@codexbun/mobile-protocol/chats";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ThreadStore } from "../../workspace/threads/store/threadStore.ts";

export class IncompleteDirectory extends Error {}
export type MobileChatRoute = { path: string; id: string; project: string; approvalOnly?: true };

type Listing = { threads: { id: string; title: string }[]; partialReason?: string };

export function mobileChatDirectory({
  store,
  identity,
  loadThreads,
  sideApprovalThreads,
}: {
  store: Pick<ThreadStore, "projectThreads" | "savedPaths">;
  identity: (...parts: string[]) => string;
  loadThreads: (path: string, repair?: boolean) => Promise<Listing>;
  sideApprovalThreads: (path: string) => Iterable<string>;
}) {
  const routes = new Map<string, MobileChatRoute>();
  const projects = new Map<string, string>(); // canonical path -> opaque desktop id
  const listings = new Map<string, Promise<ChatEntry[]>>();
  function threadEntry(
    path: string,
    project: string,
    id: string,
    title: string,
    existing?: string,
  ) {
    const route = existing ?? identity("thread", project, id);
    if (!existing) routes.set(route, { path, id, project });
    return { id: route, name: title.slice(0, 100) };
  }
  function directory() {
    const paths = new Set(store.savedPaths());
    for (const [path, id] of projects)
      if (!paths.has(path)) {
        projects.delete(path);
        for (const [key, r] of routes) if (r.project === id) routes.delete(key);
      }
    return [...paths].map((path) => {
      const id = projects.get(path) ?? identity("project", path);
      projects.set(path, id);
      return { id, name: (basename(path) || "项目").slice(0, 80) };
    });
  }
  async function listThreads(project: unknown): Promise<ChatEntry[]> {
    if (typeof project !== "string") throw Error();
    const path = projectPath(project);
    if (!path) throw Error();
    const pending = listings.get(project);
    if (pending) return pending;
    const listing = loadThreads(path).then((result) => {
      const ids = new Set(result.threads.map((t) => t.id));
      // Index omissions alone must not retire an existing phone route.
      if (
        !ids.size ||
        result.partialReason === "engine_discovery_failed" ||
        [...routes.values()].some((r) => r.project === project && !r.approvalOnly && !ids.has(r.id))
      )
        return loadThreads(path, true);
      return result;
    });
    const list: Promise<ChatEntry[]> = listing
      .then((result) => {
        const { threads } = result;
        if (listings.get(project) !== list) return listThreads(project);
        const cat = store.projectThreads(path); // registration, availability and archive state after discovery
        if (projects.get(path) !== project) throw Error();
        const old = new Map(
          [...routes].filter(([, r]) => r.project === project).map(([key, r]) => [r.id, key]),
        );
        const archived = new Set(
          cat.overrides?.filter((t) => t.archivedTitle !== undefined).map((t) => t.id),
        );
        const listed = new Set(threads.map((t) => t.id));
        if (
          "partialReason" in result &&
          result.partialReason &&
          ((result.partialReason === "engine_discovery_failed" && !listed.size) ||
            [...old].some(
              ([id, route]) =>
                !routes.get(route)?.approvalOnly && !archived.has(id) && !listed.has(id),
            ))
        ) {
          throw new IncompleteDirectory();
        }
        const rows = threads
          .filter((t) => isCodexThreadId(t.id) && !archived.has(t.id))
          .map((t) => {
            const entry = threadEntry(path, project, t.id, t.title, old.get(t.id));
            old.delete(t.id);
            return entry;
          });
        for (const id of sideApprovalThreads(path)) {
          if (!isCodexThreadId(id) || listed.has(id) || archived.has(id)) continue;
          const route = identity("side-approval", project, id);
          // A commit checks route identity again after awaiting the relay ticket.
          if (!routes.has(route)) routes.set(route, { path, id, project, approvalOnly: true });
          rows.push({ id: route, name: "侧聊审批" });
          old.delete(id);
        }
        for (const key of old.values()) routes.delete(key);
        return rows;
      })
      .finally(() => {
        if (listings.get(project) === list) listings.delete(project);
      });
    listings.set(project, list);
    return list;
  }

  function projectPath(project: unknown) {
    return [...projects].find(([, id]) => id === project)?.[0];
  }

  return {
    route: (id: string) => routes.get(id),
    projectId: (path: string) => projects.get(path),
    projectPath,
    directory,
    listThreads,
    registerThread(path: string, project: string, id: string, name: string) {
      listings.delete(project);
      const existing = [...routes].find(([, r]) => r.project === project && r.id === id)?.[0];
      return threadEntry(path, project, id, name, existing);
    },
  };
}
