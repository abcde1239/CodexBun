import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ThreadStore } from "./store/threadStore.ts";
import { openAppServer } from "../../codex/client/appServer.ts";
import { listProjectThreads } from "../../codex/threads/projectThreads/discovery.ts";
import { threadPolicy, verifyThreadPolicy } from "../../codex/threads/threadPolicy.ts";

export async function changeStoredThread(
  path: string,
  threadId: string,
  kind: "fork" | "delete",
  store: ThreadStore,
  binary: string | undefined,
  lifetime: AbortSignal,
  check: () => boolean,
) {
  const bound = store.projectThreads(path).threads.some((row) => row.id === threadId);
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(45000)]);
  const server = await openAppServer({
    workspace: path,
    binary,
    signal,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const [row] = await listProjectThreads(server, path, signal, threadId, bound);
    if (!row || row.id !== threadId)
      throw new Error("Codex 尚未列出该项目中的这条会话。空会话可先发送一条消息后重试。");
    const clearSelection = check();
    if (kind === "delete") {
      await store.deleteThread(
        path,
        threadId,
        async () => {
          await server.request("thread/delete", { threadId });
        },
        clearSelection,
      );
    } else {
      const result = await server.request("thread/fork", {
        threadId,
        cwd: path,
        ...threadPolicy(path, "read-only"),
      });
      const id = await verifyThreadPolicy(result, path, "read-only");
      if (id === threadId || !isCodexThreadId(id)) throw new Error("无法确认新分支的会话标识。");
      store.registerMobileThread(path, id, "分支 · " + row.title);
    }
  } finally {
    await server.close();
  }
}
