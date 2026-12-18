import { mkdirSync, realpathSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { MobileCreationError } from "@codexbun/mobile-protocol/chats";
import { openAppServer } from "../../codex/client/appServer.ts";
import { prepareDesktopToolSpecs } from "../../codex/turns/desktopToolProtocol.ts";
import { clarifySpec } from "../../codex/turns/clarify.ts";
import { computerToolSpecs } from "../../workspace/turns/computerTurn.ts";
import { rejectArchivedRoute } from "../../workspace/threads/threadCatalog.ts";
import { threadPolicy, verifyThreadPolicy } from "../../codex/threads/threadPolicy.ts";
import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";
import type { ThreadStore } from "../../workspace/threads/store/threadStore.ts";

export function mobileCreation(
  root: string,
  store: ThreadStore,
  binary: string | undefined,
  lifetime: AbortSignal,
) {
  return {
    project(name: string) {
      if (
        !/^[\p{L}\p{N} _-]{1,48}$/u.test(name) ||
        /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(name) ||
        name !== name.trim()
      )
        throw new MobileCreationError("invalid-name");
      let path: string;
      try {
        mkdirSync(root, { recursive: true });
        path = join(realpathSync.native(root), name);
        mkdirSync(path);
      } catch (error) {
        throw new MobileCreationError(
          (error as NodeJS.ErrnoException).code === "EEXIST" ? "project-exists" : "not-started",
        );
      }
      try {
        store.registerMobileProject(path);
      } catch {
        rmdirSync(path);
        throw new MobileCreationError("not-started");
      }
      return path;
    },
    async thread(
      path: string,
      name: string,
      checkpoint?: (id: string) => void,
      resume?: string,
      commit?: () => Promise<void>,
    ) {
      if (!name.trim() || name.length > 48 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name))
        throw new MobileCreationError("invalid-name");
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12000)]);
      let server: Awaited<ReturnType<typeof openAppServer>>;
      try {
        const local = store.projectThreads(path, { forNavigation: true });
        if (resume) {
          rejectArchivedRoute(local, resume);
          if (local.threads.some((row) => row.id === resume)) return resume;
        }
        server = await openAppServer({
          workspace: path,
          purpose: "mobile-thread-creation",
          binary,
          signal,
          onNotification() {},
          onDisconnect() {},
        });
      } catch {
        throw new MobileCreationError("not-started");
      }
      try {
        try {
          await commit?.();
          signal.throwIfAborted();
          store.projectThreads(path, { forNavigation: true });
        } catch {
          throw new MobileCreationError("not-started");
        }
        let id = resume;
        if (!id) {
          const link = store.savedProjectSettings?.(path)?.codexLink;
          const provider = server.privateProvider;
          const result = await server.request("thread/start", {
            ...(link?.shareThreads ? { projectId: link.projectId } : {}),
            cwd: path,
            ...threadPolicy(path, "read-only"),
            // The first message resumes this thread. Only thread/start persists tool schemas;
            // execution still requires a selected turn and the live desktop permission checks.
            dynamicTools: prepareDesktopToolSpecs([
              ...(process.platform === "win32" ? computerToolSpecs : []),
              clarifySpec,
            ]),
            ...(provider && { modelProvider: provider.providerId, model: provider.model }),
          });
          const verified = await verifyThreadPolicy(result, path, "read-only");
          if (!isCodexThreadId(verified)) throw Error("Invalid new thread");
          if (
            provider &&
            (result?.modelProvider !== provider.providerId || result.model !== provider.model)
          )
            throw Error("引擎未确认新会话的供应商和模型。");
          id = verified;
          checkpoint?.(id);
        }
        await server.request("thread/name/set", { threadId: id, name });
        store.registerMobileThread(path, id, name);
        return id;
      } finally {
        await server.close();
      }
    },
  };
}
