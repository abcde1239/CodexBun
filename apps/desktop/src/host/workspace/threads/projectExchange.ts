import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename } from "node:path";
import type {
  CodexProjectAction,
  CodexProjectEntry,
  CodexProjectExchange,
} from "@shared/workspace/workspace.ts";
import { canonicalProjectSourceDirectory, type ThreadStore } from "./store/threadStore.ts";
import { overlapsScratch } from "../localChat/localScratch.ts";
import { openAppServer } from "../../codex/client/appServer.ts";
import { asRecord } from "../../codex/turns/planMode.ts";
import { matchesWorkspace } from "../../codex/threads/projectThreads/discovery.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];

function project(value: unknown): CodexProjectEntry {
  const p = asRecord(value);
  if (
    !p ||
    typeof p.id !== "string" ||
    !p.id ||
    typeof p.name !== "string" ||
    !Array.isArray(p.roots)
  )
    throw new Error("Codex 返回了无效的项目。");
  const roots = p.roots.map((root: unknown) => {
    const path = asRecord(root)?.path;
    if (typeof path !== "string") throw new Error("Codex 项目目录无效。");
    return path;
  });
  return { id: p.id, name: p.name, roots };
}

export async function listCodexProjects(request: Request) {
  const projects: CodexProjectEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await request("project/list", { limit: 100, ...(cursor && { cursor }) });
    if (!Array.isArray(page?.data)) throw new Error("无法读取 Codex 项目。");
    projects.push(...page.data.map(project));
    if (page.nextCursor == null) break;
    if (typeof page.nextCursor !== "string" || !page.nextCursor || seen.has(page.nextCursor))
      throw new Error("Codex 项目分页无效。");
    cursor = page.nextCursor;
    seen.add(cursor);
  } while (cursor);
  return projects;
}

// Assign only locally registered main chats corroborated by the account-scoped engine list.
// An existing assignment to another project belongs to the user.
async function shareExisting(
  request: Request,
  store: ThreadStore,
  path: string,
  projectId: string,
) {
  const catalog = store.projectThreads(path, { forNavigation: true });
  const archived = new Set(
    catalog.overrides?.filter((row) => row.archivedTitle !== undefined).map((row) => row.id),
  );
  const ids = catalog.threads.map((row) => row.id).filter((id) => !archived.has(id));
  let skipped = 0;
  for (const threadId of ids) {
    const page = await request("thread/list", {
      includedThreadIds: [threadId],
      currentAccountOnly: true,
      cwd: path,
      sourceKinds: ["appServer", "cli", "vscode"],
      modelProviders: [],
      archived: false,
      limit: 1,
    });
    if (!Array.isArray(page?.data)) throw new Error("无法核对项目内已有会话。");
    const row = asRecord(page.data[0]);
    if (
      !row ||
      row.id !== threadId ||
      row.ephemeral !== false ||
      row.parentThreadId != null ||
      !(await matchesWorkspace(row.cwd, path)) ||
      (row.projectId != null && row.projectId !== projectId)
    ) {
      skipped++;
      continue;
    }
    if (row.projectId !== projectId)
      await request("thread/metadata/update", { threadId, projectId });
  }
  return skipped;
}

const writing = new Set<string>();
export function codexProjectExchange(
  store: ThreadStore,
  binary: string | undefined,
  owner: AbortSignal,
  scratch: string,
  changed: (path: string) => void,
) {
  async function connected<T>(fn: (request: Request) => Promise<T>) {
    const server = await openAppServer({
      workspace: homedir(),
      binary,
      signal: AbortSignal.any([owner, AbortSignal.timeout(120000)]),
      onNotification() {},
      onDisconnect() {},
    });
    try {
      return await fn(server.request);
    } finally {
      await server.close();
    }
  }
  function roots(paths: string[]) {
    const resolved = paths.map(canonicalProjectSourceDirectory);
    if (
      !resolved.length ||
      new Set(resolved).size !== resolved.length ||
      resolved.some((path) => overlapsScratch(scratch, path))
    )
      throw new Error("此项目需要可访问且互不重复的本地目录。");
    return resolved;
  }
  return {
    list: (): Promise<CodexProjectExchange> =>
      connected(async (request) => ({
        codex: await listCodexProjects(request),
        local: store.savedProjectCatalog().projects.map(({ path, name, codexLink }) => ({
          path,
          name: name ?? basename(path),
          link: codexLink,
        })),
      })),
    change: (action: CodexProjectAction) =>
      connected(async (request) => {
        if (!action || !["import", "export", "sharing"].includes(action.kind))
          throw new Error("无效的项目关联操作。");
        const official = await listCodexProjects(request);
        const selected =
          action.kind === "import"
            ? official.find((entry) => entry.id === action.projectId)
            : undefined;
        const dirs = action.kind === "import" ? roots(selected?.roots ?? []) : undefined;
        const path = dirs?.[0] ?? ("workspacePath" in action ? action.workspacePath : "");
        if (!path || writing.has(path)) throw new Error("项目操作进行中，请刷新后重试。");
        writing.add(path);
        try {
          if (action.kind === "import" && selected && dirs) {
            const previous = store.savedProjectSettings(path)?.codexLink;
            store.linkCodexProject(
              path,
              selected.name,
              dirs.slice(1),
              { projectId: selected.id, shareThreads: false },
              true,
              previous && !official.some((row) => row.id === previous.projectId)
                ? previous.projectId
                : undefined,
            );
          } else {
            store.assertSourceProject(path);
            const saved = store.savedProjectSettings(path)!;
            const name = saved.name ?? basename(path);
            const localRoots = roots([path, ...(saved.sourceDirectories ?? [])]);
            const link = saved.codexLink;
            let target = official.find((entry) => entry.id === link?.projectId);
            if (link && !target && action.kind !== "export")
              throw new Error("Codex 中的关联项目已移除，请重新登记。");
            if (action.kind === "export" && !target) {
              const matching = official.filter(
                (entry) =>
                  entry.roots.length === localRoots.length &&
                  entry.roots.every((p, i) => {
                    try {
                      return canonicalProjectSourceDirectory(p) === localRoots[i];
                    } catch {
                      return false;
                    }
                  }),
              );
              if (matching.length > 1)
                throw new Error("多个 Codex 项目使用相同目录，请从 Codex 列表选择要关联的项目。");
              target =
                matching[0] ??
                project(
                  (
                    await request("project/create", {
                      name,
                      roots: localRoots.map((p) => ({ path: p })),
                      idempotencyKey: createHash("sha256")
                        .update(JSON.stringify([localRoots, link?.projectId]))
                        .digest("hex"),
                    })
                  )?.project,
                );
            }
            if (!target || canonicalProjectSourceDirectory(target.roots[0]) !== path)
              throw new Error("项目主目录已变更，请核对后重试。");
            if (action.kind === "sharing" && typeof action.enabled !== "boolean")
              throw new Error("会话共享设置无效。");
            const enabled =
              action.kind === "sharing" ? action.enabled : (link?.shareThreads ?? false);
            store.linkCodexProject(
              path,
              name,
              localRoots.slice(1),
              { projectId: target.id, shareThreads: enabled },
              false,
              link && !official.some((row) => row.id === link.projectId)
                ? link.projectId
                : undefined,
            );
            if (action.kind === "sharing" && enabled) {
              try {
                return { skipped: await shareExisting(request, store, path, target.id) };
              } finally {
                changed(path);
              }
            }
          }
          changed(path);
          return { skipped: 0 };
        } finally {
          writing.delete(path);
        }
      }),
  };
}
