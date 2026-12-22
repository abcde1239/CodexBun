import {
  ComputerObservation,
  DesktopToolError,
  isComputerAuthorizationBlocked,
  type DesktopToolRequest,
} from "../../platform/toolContract.ts";
import type { AuthorizeComputerAction } from "../../tools/computer/windowRequest.ts";
import {
  computerActionScopes,
  nativeActionPurpose,
  nativeCapabilities,
} from "../../tools/computer/actionPolicy.ts";
import {
  browserSpec,
  createBrowserRouter,
  parseBrowserToolArguments,
  type BrowserRuntime,
  type ComputerPermission,
} from "../../tools/browser/router.ts";
import type { ConfirmExtensionShare } from "../../tools/browser/extension/session.ts";
import type { ConfirmBrowserHandoff } from "../../tools/browser/protocol.ts";
import { createNativeSession } from "../../tools/computer/nativeSession.ts";
import { nativeSpec, validateNativeArguments } from "../../tools/computer/nativeProtocol.ts";

export const computerToolSpecs = [nativeSpec, browserSpec];
type Execute = (authorize: AuthorizeComputerAction, signal: AbortSignal) => Promise<void>;
type NativePointerRuntime = Pick<
  Parameters<typeof createNativeSession>[0],
  "dispatchPointer" | "dispatchBackgroundPointer" | "readPointerGeometry"
>;
export type ComputerRuntime = BrowserRuntime &
  NativePointerRuntime & {
    waitForForegroundIdle?: (signal: AbortSignal) => Promise<boolean>;
    exclusive: (
      signal: AbortSignal,
      execute: (lifetime: AbortSignal) => Promise<void>,
      windowKey?: string,
    ) => Promise<void>;
  };
type Hooks = {
  runtime: ComputerRuntime;
  confirmHandoff?: ConfirmBrowserHandoff;
  confirmExtensionShare?: ConfirmExtensionShare;
  direct: (request: DesktopToolRequest, signal: AbortSignal, execute: Execute) => Promise<void>;
};

// Only these native actions have complete coverage of their requested effects at
// the driver write boundary. A compound/drag route can enter an opaque backend.
const trackedNativeActions = new Set<unknown>([
  "wait",
  "capture",
  "launch_app",
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "scroll",
  "type",
  "key",
  "set_value",
]);

function shortLabel(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "").slice(0, 512);
}

// The turn owns its backends and reusable consent. Every action still gets a fresh owner guard.
export function createComputerTurn(hooks: Hooks) {
  const owner = new AbortController();
  const turnGrants = new Set<string>();

  const browser = createBrowserRouter(hooks.runtime);
  let native: ReturnType<typeof createNativeSession> | undefined;
  let running = false;
  function close() {
    if (owner.signal.aborted) return;
    owner.abort();
    turnGrants.clear();
    browser.close();
    native?.close();
  }
  return {
    close,
    async step(request: DesktopToolRequest, signal: AbortSignal) {
      signal.throwIfAborted();
      if (owner.signal.aborted) throw new DesktopToolError("not_allowed");
      if (running) throw new DesktopToolError("busy");
      if (
        !request.arguments ||
        typeof request.arguments !== "object" ||
        Array.isArray(request.arguments)
      )
        throw new DesktopToolError("invalid_arguments");
      const parsed = structuredClone(request.arguments) as Record<string, unknown>;
      const browserRequest =
        request.name === "browser_exec" ? parseBrowserToolArguments(parsed) : undefined;
      const userCapture =
        browserRequest?.kind === "user_capture"
          ? { pid: browserRequest.pid, window_id: browserRequest.window_id }
          : undefined;
      const args = userCapture ? { action: "capture", mode: "vision", ...userCapture } : parsed;
      const usesNative = !browserRequest || !!userCapture;
      if (usesNative) {
        if (!userCapture && (request.name !== "computer_use" || !Object.hasOwn(args, "action")))
          throw new DesktopToolError("not_allowed");
        validateNativeArguments(args, "initial");
        native ??= createNativeSession({
          resolveDriver: hooks.runtime.resolveDriver,
          waitForForegroundIdle: hooks.runtime.waitForForegroundIdle,
          dispatchPointer: hooks.runtime.dispatchPointer,
          dispatchBackgroundPointer: hooks.runtime.dispatchBackgroundPointer,
          readPointerGeometry: hooks.runtime.readPointerGeometry,
        });
      }
      const session = usesNative ? native : undefined;
      const command = JSON.stringify(parsed, null, 2);
      if (command.length > 8192 || /[\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(command))
        throw new DesktopToolError("invalid_arguments");
      running = true;
      // A batch can dispatch several components. Record the first without treating it as success.
      const reportDispatch = request.markDispatched;
      let reported = false;
      const markDispatched =
        reportDispatch &&
        (() => {
          if (reported) return;
          reported = true;
          reportDispatch();
        });
      try {
        // Scheduling, preflight and approval cannot dispatch the requested effect. Release this
        // evidence window before handing a request to any route we cannot track completely.
        const tracking = markDispatched && request.enableDispatchTracking?.();
        const releaseDispatchTracking = typeof tracking === "function" ? tracking : undefined;
        let result: ComputerObservation | undefined;
        const lifetime = AbortSignal.any([
          signal,
          owner.signal,
          ...(request.computerRecipientSignal ? [request.computerRecipientSignal] : []),
        ]);
        const windowKey = session?.backgroundWindow(args);
        const run = (operation: AbortSignal) =>
          hooks.direct(request, operation, async (authorize, stop) => {
            const permission: ComputerPermission = (
              target,
              capabilities,
              actionCommand,
              actionStop,
              { binding, scope, purpose, sessionBinding } = {},
            ) => {
              const task = !!(scope && binding);
              const scopes = computerActionScopes({ task, session: !!sessionBinding });
              return authorize(
                {
                  command: actionCommand,
                  reason: browserRequest
                    ? "允许在 Chrome 中执行这项操作？"
                    : "允许操作这个 Windows 应用？",
                  ...(binding && {
                    computerTarget: binding.target,
                    revalidate: binding.revalidate,
                  }),
                  ...(sessionBinding && { sessionBinding }),
                  ...(task && {
                    taskKey: JSON.stringify([request.threadId, request.turnId, scope]),
                    turnGrants,
                  }),
                  ...(!task && !sessionBinding && { oneShot: true as const }),
                  approval: {
                    version: 1,
                    target: shortLabel(target),
                    scopes,
                    ...(purpose && { purpose }),
                    capabilities,
                  },
                },
                actionStop,
              );
            };
            if (browserRequest && browserRequest.kind !== "user_capture") {
              result = await browser.call(
                browserRequest,
                stop,
                permission,
                hooks.confirmHandoff &&
                  ((handoffStop) => {
                    turnGrants.clear();
                    native?.close();
                    native = undefined;
                    return hooks.confirmHandoff!(handoffStop);
                  }),
                hooks.confirmExtensionShare,
                markDispatched,
                releaseDispatchTracking,
              );
            } else {
              if (!session) throw new DesktopToolError("unavailable");
              // A browser capture requires a previously confirmed page, not just a native window.
              const page = userCapture && browser.dailyVisualPage(userCapture);
              if (userCapture && page?.state !== "confirmed")
                throw new DesktopToolError("computer_screenshot_window_unverified");
              const nativeArgs = session.prepare(args);
              validateNativeArguments(nativeArgs);
              const nativeCommand =
                userCapture || nativeArgs === args ? command : JSON.stringify(nativeArgs, null, 2);
              if (nativeCommand.length > 8192 || /[\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(nativeCommand))
                throw new DesktopToolError("invalid_arguments");
              const blocked = session.preflight(nativeArgs, browser.dailyVisualPage);
              if (blocked) {
                stop.throwIfAborted();
                result = blocked;
                return;
              }
              const capabilities = nativeCapabilities(nativeArgs);
              // A failed window pin rejects here. Only unpinned actions may use a fallback label.
              const binding = capabilities.length
                ? await session.approvalBinding(nativeArgs, stop, browser.dailyVisualPage)
                : undefined;
              const daily = binding?.daily;
              if (userCapture && (daily !== page || !binding))
                throw new DesktopToolError("computer_screenshot_window_changed");
              const dailyCapture =
                daily?.state === "confirmed" &&
                args.action === "capture" &&
                capabilities.every((kind) => kind === "read" || kind === "screenshot") &&
                args.pid === binding?.pin.pid &&
                args.window_id === binding?.pin.window_id;
              // The address-bar readback is itself a read and occurs only after approval.
              if (daily?.state === "confirmed" && !capabilities.includes("read"))
                capabilities.unshift("read");
              const discovery = session.discoveryScope(args);
              const observation = capabilities.some(
                (kind) => kind === "read" || kind === "screenshot",
              );
              // Scroll has a navigation capability, which must not be deducted
              // using a session grant for native observations.
              const compound =
                nativeArgs.action === "sequence" || nativeArgs.action === "drag_path";
              const targetScope =
                !compound && !daily && args.action !== "scroll" && observation
                  ? binding?.sessionScope
                  : undefined;
              const taskScope = dailyCapture
                ? binding?.target.contextId
                : !compound &&
                    !daily &&
                    ((observation && args.action !== "scroll") ||
                      (args.action === "scroll" && !capabilities.includes("focus")))
                  ? binding?.target.contextId
                  : undefined;
              const sessionBinding = discovery
                ? { kind: "discovery" as const, scope: discovery }
                : targetScope
                  ? { kind: "target" as const, scope: targetScope }
                  : undefined;
              const purpose = nativeActionPurpose(nativeArgs);
              const guard = capabilities.length
                ? await permission(
                    binding?.target.label ??
                      (typeof args.window_title === "string"
                        ? `Windows · ${args.window_title.trim()}`
                        : typeof args.app === "string"
                          ? `Windows · ${args.app}`
                          : "Windows 桌面"),
                    capabilities,
                    nativeCommand,
                    stop,
                    {
                      binding,
                      scope: taskScope,
                      sessionBinding,
                      ...(purpose && { purpose }),
                      ...(daily?.state === "confirmed" && {
                        purpose: `核对当前页面：${daily.url}`,
                      }),
                    },
                  )
                : undefined;
              const stillSelected = () => {
                guard?.();
                if (userCapture && browser.dailyVisualPage(userCapture) !== page)
                  throw new DesktopToolError("computer_screenshot_window_changed");
              };
              stop.throwIfAborted();
              stillSelected();
              if (
                !trackedNativeActions.has(args.action) &&
                !(args.action === "focus_app" && args.raise_window === true)
              )
                releaseDispatchTracking?.();
              result = await session.call(
                nativeArgs,
                stop,
                binding,
                userCapture ? stillSelected : (guard ?? undefined),
                browser.dailyVisualPage,
                markDispatched,
              );
              guard?.();
              if (userCapture) {
                if (result.image) stillSelected();
                result = new ComputerObservation(
                  JSON.stringify({
                    ...JSON.parse(result.text),
                    action: "capture_screenshot",
                    attached: !!result.image,
                  }),
                  result.image,
                  result.screen,
                );
              }
            }
            stop.throwIfAborted();
          });
        await hooks.runtime.exclusive(lifetime, run, windowKey);
        if (!result) throw new DesktopToolError("unavailable");
        return result;
      } catch (error) {
        if (
          signal.aborted ||
          request.computerRecipientSignal?.aborted ||
          isComputerAuthorizationBlocked(error)
        )
          close();
        throw error;
      } finally {
        running = false;
      }
    },
  };
}
