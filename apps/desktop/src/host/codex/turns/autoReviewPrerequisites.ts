import type { AutoReviewPrerequisites } from "@shared/settings/autoReviewPrerequisites.ts";
import { openAppServer, UnsupportedDiagnosticEngineVersion } from "../client/appServer.ts";
import { inspectAutoReviewPrerequisites } from "./permissionAdapter.ts";

export async function readAutoReviewPrerequisites(
  workspace: string,
  owner: AbortSignal,
  binary?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<AutoReviewPrerequisites> {
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), 10_000);
  const signal = AbortSignal.any([owner, deadline.signal]);
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  let unsupportedVersion = false;
  try {
    // The adapter never calls this on unsupported platforms, so they never open the engine.
    const result = await inspectAutoReviewPrerequisites(
      platform,
      workspace,
      async (method, params) => {
        signal.throwIfAborted();
        if (!server) {
          try {
            server = await openAppServer({
              binary,
              workspace,
              purpose: "auto-review-prerequisites",
              signal,
              onNotification() {},
              onDisconnect() {},
            });
          } catch (error) {
            unsupportedVersion = error instanceof UnsupportedDiagnosticEngineVersion;
            throw error;
          }
        }
        signal.throwIfAborted();
        return server.request(method, params);
      },
    );
    if (deadline.signal.aborted && !owner.aborted) return { available: false, reason: "timed-out" };
    if (unsupportedVersion) return { available: false, reason: "unsupported-engine-version" };
    return result;
  } finally {
    clearTimeout(timeout);
    await server?.close();
  }
}
