import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";

// The engine does not export a resumable native balance. This registry only
// denies re-opening a managed tree; it never grants budget or thread access.
export function managedBudgetStore(root: string) {
  const dir = join(root, "managed-rollout-roots");
  const marker = (id: string) => join(dir, createHash("sha256").update(id).digest("hex"));
  function exists() {
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (!entry) return false;
    if (!entry.isDirectory()) throw new Error("本地预算记录无法读取，未发送消息。");
    return true;
  }
  function refuseMarked(id: string) {
    if (lstatSync(marker(id), { throwIfNoEntry: false }))
      throw new Error(
        "该会话树使用了共享预算。重新连接后无法核实余额；可查看历史，但不能在此树内继续发送。",
      );
  }
  return {
    exists,
    refuseMarked,
    checkOwner: (metadata: unknown) => {
      if (
        !metadata ||
        typeof metadata !== "object" ||
        !("id" in metadata) ||
        typeof metadata.id !== "string" ||
        !("sessionId" in metadata) ||
        typeof metadata.sessionId !== "string" ||
        !metadata.sessionId.trim()
      )
        throw new Error("无法确认会话所属的预算根，未发送消息。");
      refuseMarked(metadata.id);
      refuseMarked(metadata.sessionId);
      if ("parentThreadId" in metadata && typeof metadata.parentThreadId === "string")
        refuseMarked(metadata.parentThreadId);
    },
  };
}
