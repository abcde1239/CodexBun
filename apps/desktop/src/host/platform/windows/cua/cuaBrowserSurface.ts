import { randomUUID } from "node:crypto";
import {
  chromeOriginTarget,
  type ComputerApprovalGuard,
  type ComputerSurface,
} from "../../computer/browserSurface.ts";

type BrowserBinding = { targetId: string; tabId: string; origin: string };

const lostMessage = "共享的 Chrome 标签页已更改或不可用，请重新连接。";

function safeTitle(value: unknown, origin: string) {
  if (typeof value !== "string" || value.length > 512) return origin;
  const safe = value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/(?:\b[\w.-]+:\/\/|\bwww\.)\S+|(?:^|\s)\/\S+/giu, " ")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, " ")
    .replace(/\b(?:authorization|access[_ -]?token|password|cookie)\s*[:=].*$/iu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 160)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return safe || origin;
}

/** Exposes one shared tab through the caller's metadata-only client. */
export function createCuaBrowserSurface(
  readTab: (assertAuthorized: ComputerApprovalGuard) => Promise<Record<string, unknown>>,
  binding: BrowserBinding,
  signal: AbortSignal,
  check: () => void,
  onLost?: () => void,
): ComputerSurface {
  const { targetId, tabId, origin } = binding;
  const scope = chromeOriginTarget(origin);
  if (!scope || !targetId || !tabId) throw new Error(lostMessage);
  const id = randomUUID();
  let closed = false;
  let opened = false;

  function assertAvailable(guard?: ComputerApprovalGuard) {
    signal.throwIfAborted();
    if (closed) throw new Error(lostMessage);
    check();
    guard?.();
  }

  function assertTarget(other: string, guard?: ComputerApprovalGuard) {
    assertAvailable(guard);
    if (other !== id) throw new Error(lostMessage);
  }

  function lost(): never {
    closed = true;
    onLost?.();
    throw new Error(lostMessage);
  }

  async function metadata(guard?: ComputerApprovalGuard) {
    assertAvailable(guard);
    const state = await readTab(() => assertAvailable(guard));
    assertAvailable(guard);
    if (state.targetId !== targetId || state.tabId !== tabId || state.origin !== origin)
      return lost();
    return safeTitle(state.label, origin);
  }

  return {
    readonlyPage: true,
    async list() {
      assertAvailable();
      return [{ id, label: "共享 Chrome 标签页 · " + origin }];
    },
    async targetScope(other) {
      assertTarget(other);
      return scope;
    },
    async open(other, guard) {
      assertTarget(other, guard);
      // The first approved read performs the driver round trip and projects that same reply.
      opened = true;
    },
    async currentOrigin() {
      // This checks the host lease. Fresh browser identity is verified by read().
      if (!opened) throw new Error(lostMessage);
      assertAvailable();
      return origin;
    },
    async read(expectedOrigin, guard) {
      assertAvailable(guard);
      if (!opened || expectedOrigin !== origin) throw new Error(lostMessage);
      const title = await metadata(guard);
      return { text: `来源：${origin}\n标题：${title}`, controls: [] };
    },
    close() {
      // Task closure cannot shut down a settings-owned connection.
      closed = true;
    },
  };
}
