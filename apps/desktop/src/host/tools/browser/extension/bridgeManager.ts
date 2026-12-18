import {
  createExtensionRelay,
  isExtensionShareId,
  ExtensionRelayUnavailable,
  type ExtensionRelay,
} from "./relay.ts";

import type {
  ChromiumBridgeCommand,
  ChromiumBridgeStatus,
} from "@shared/computer/chromiumBridge.ts";
import { chromiumRegistration } from "../../../platform/windows/chromiumBridge.ts";
async function activeShare(
  relay: ExtensionRelay,
): Promise<{ shareId: string; paused?: true } | "unknown" | undefined> {
  try {
    const reply = await relay({ op: "identity" }, AbortSignal.timeout(2200));
    if (reply.ok) {
      const shareId = (reply.value as { shareId?: unknown } | null)?.shareId;
      if (isExtensionShareId(shareId)) return { shareId };
      return "unknown";
    }
    if (reply.error === "paused" && isExtensionShareId(reply.shareId))
      return { shareId: reply.shareId, paused: true };
    return reply.error === "not_shared" ? undefined : "unknown";
  } catch (error) {
    return error instanceof ExtensionRelayUnavailable ? undefined : "unknown";
  }
}

export function createChromiumBridgeManager(
  dependencies = {
    ...chromiumRegistration,
    relay: createExtensionRelay(),
  },
) {
  // Serialize bridge management across workbench windows.
  let operation = Promise.resolve();
  function ordered<T>(next: () => Promise<T>): Promise<T> {
    const result = operation.then(next);
    operation = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const { windows, relay } = dependencies;
  async function revoke() {
    const current = await activeShare(relay);
    if (current === "unknown") return "unknown";
    if (!current) return "inactive";
    try {
      const reply = await relay(
        { op: "revoke", shareId: current.shareId },
        AbortSignal.timeout(2200),
      );
      if (reply.ok && (reply.value as { revoked?: boolean } | null)?.revoked === true)
        return "inactive";
    } catch {
      // A disconnected relay may already have revoked the share; check again.
    }
    return activeShare(relay).then(shareStatus);
  }
  function shareStatus(
    current: Awaited<ReturnType<typeof activeShare>>,
  ): ChromiumBridgeStatus["share"] {
    return current === "unknown"
      ? "unknown"
      : current?.paused
        ? "paused"
        : current
          ? "active"
          : "inactive";
  }
  return {
    manage: (input: ChromiumBridgeCommand): Promise<ChromiumBridgeStatus> =>
      ordered(async () => {
        if (!windows) return { registration: "unsupported", share: "inactive" };
        if (!(await dependencies.bundled()))
          return { registration: "unbundled", share: "inactive" };
        switch (input?.action) {
          case "enable":
            return {
              registration: await dependencies.run("Enable"),
              share: shareStatus(await activeShare(relay)),
            };
          case "disable": {
            const registration = await dependencies.run("Disable");
            return { registration, share: await revoke() };
          }
          case "openExtensionDirectory":
            await dependencies.openExtensionDirectory();
            break;
          case "revoke":
            return { registration: await dependencies.run("Status"), share: await revoke() };
          case "status":
            break;
          default:
            throw Error("未知的 Chrome 桥接操作。");
        }
        const [registration, shared] = await Promise.all([
          dependencies.run("Status"),
          activeShare(relay),
        ]);
        return { registration, share: shareStatus(shared) };
      }),
  };
}

export const chromiumBridge = createChromiumBridgeManager();
