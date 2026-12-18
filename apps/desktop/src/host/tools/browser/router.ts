import type { ComputerApprovalCapability } from "@codexbun/mobile-protocol/computerApproval";
import type { DesktopToolSpec } from "../../platform/toolContract.ts";
import type { ComputerTarget } from "../../platform/computer/target.ts";
import { dailyApproval, dedicatedCapabilities } from "../computer/actionPolicy.ts";
import type { AuthorizeComputerAction, ComputerActionRequest } from "../computer/windowRequest.ts";
import { createDailyBrowser } from "./userProfile/session.ts";
import type { DailyBrowserRequest, DailyWindowId } from "./userProfile/protocol.ts";
import { prepareDailyLaunch } from "./userProfile/launchPlan.ts";
import { stopped } from "./errors.ts";
import {
  browserDefinition,
  isPageObservation,
  type BrowserRequest,
  type BrowserApprovals,
  type ConfirmBrowserHandoff,
} from "./protocol.ts";
import { createBrowser } from "./session.ts";
import { createExtensionBrowser, type ConfirmExtensionShare } from "./extension/session.ts";
import type { ExtensionRelay } from "./extension/relay.ts";

export const browserSpec: DesktopToolSpec = {
  name: "browser_exec",
  ...browserDefinition,
};

export { parseBrowserToolArguments } from "./protocol.ts";

export type ComputerPermission = (
  target: string,
  capabilities: ComputerApprovalCapability[],
  command: string,
  signal: AbortSignal,
  options?: {
    binding?: { target: ComputerTarget; revalidate?: () => Promise<void> };
    scope?: string;
    purpose?: string;
    sessionBinding?: ComputerActionRequest["sessionBinding"];
  },
) => ReturnType<AuthorizeComputerAction>;

export type BrowserRuntime = Parameters<typeof createDailyBrowser>[0] & {
  extensionRelay?: ExtensionRelay;
};

export type DailyVisualPage = {
  state: "confirmed";
  generation: string;
  instance: string;
  url: string;
  revalidate: (signal: AbortSignal, guard: () => void) => Promise<void>;
  matchesCapture?: (state: Record<string, unknown>) => boolean;
};
export type DailyVisualLookup = (
  window: DailyWindowId,
) => DailyVisualPage | { state: "unverified" } | undefined;

function dedicatedApprovals(permission: ComputerPermission): BrowserApprovals {
  const chromeLabel = ({ profile, headed, session }: Parameters<BrowserApprovals["launch"]>[0]) =>
    `Chrome · ${profile === "saved" ? "CodexBun 保存的资料" : "无资料"} · ${headed ? "可见" : "无头"} · ${session}`;
  return {
    launch: (settings, entries, origin, signal) =>
      permission(
        [chromeLabel(settings), origin].filter(Boolean).join(" · "),
        dedicatedCapabilities(entries, true),
        entries.length ? JSON.stringify(entries, null, 2) : "启动 Chrome",
        signal,
      ),
    action: (settings, entries, binding, signal) =>
      permission(
        [chromeLabel(settings), binding?.target.label].filter(Boolean).join(" · "),
        dedicatedCapabilities(entries),
        JSON.stringify(entries, null, 2),
        signal,
        {
          binding,
          // Dedicated pages are destroyed with their turn. Verified reads and tab selection can reuse consent within it.
          ...(!binding?.oneShot &&
            entries.every(
              (action) => action.action === "select_tab" || isPageObservation(action),
            ) && {
              scope: JSON.stringify([
                "chrome",
                settings.session,
                settings.profile,
                settings.headed,
              ]),
            }),
        },
      ),
  };
}

function navigationCommand({
  page_info,
  ...navigation
}: Extract<DailyBrowserRequest, { action: "open_url" }>) {
  const goto = { ...navigation, action: "goto_url" };
  return page_info
    ? [goto, { action: "page_info", pid: navigation.pid, window_id: navigation.window_id }]
    : goto;
}

export function createBrowserRouter(runtime: BrowserRuntime) {
  let dedicated: ReturnType<typeof createBrowser> | undefined;
  let daily: ReturnType<typeof createDailyBrowser> | undefined;
  let extension: ReturnType<typeof createExtensionBrowser> | undefined;
  let closed = false;
  return {
    dailyVisualPage: (window: DailyWindowId): ReturnType<DailyVisualLookup> =>
      daily?.dailyVisualPage(window),
    close() {
      if (closed) return;
      closed = true;
      dedicated?.close();
      dedicated = undefined;
      daily?.close();
      daily = undefined;
      extension?.close();
      extension = undefined;
    },
    async call(
      request: Exclude<BrowserRequest, { kind: "user_capture" }>,
      signal: AbortSignal,
      permission: ComputerPermission,
      confirmHandoff?: ConfirmBrowserHandoff,
      confirmExtensionShare?: ConfirmExtensionShare,
    ) {
      signal.throwIfAborted();
      if (closed) throw stopped();
      if (request.kind === "dedicated") {
        dedicated ??= createBrowser();
        return dedicated.call(request.request, signal, {
          ...dedicatedApprovals(permission),
          confirmHandoff,
        });
      }

      if (request.kind === "extension") {
        extension ??= createExtensionBrowser(runtime.extensionRelay);
        return extension.call(request.action, signal, permission, confirmExtensionShare);
      }

      const browser = (daily ??= createDailyBrowser(runtime));
      const action = request.action;
      const plan = browser.preflight(action);
      const launchPlan =
        action.action === "launch"
          ? await prepareDailyLaunch(runtime.readChromeProfile, plan.choice !== undefined, signal)
          : undefined;
      plan.revalidate();
      const { target, capabilities, purpose } = dailyApproval(
        action,
        launchPlan?.profile,
        plan.picker,
      );
      const readAfterNavigation = action.action === "open_url" && action.page_info === true;
      const command = JSON.stringify(
        action.action === "open_url" ? navigationCommand(action) : action,
        null,
        2,
      );
      if (action.action === "shared_metadata")
        return plan.run(signal, {
          authorizeShared: async (shared) =>
            (await permission(`${target} · ${shared.label}`, capabilities, command, signal)) ??
            undefined,
        });
      const scope =
        action.action === "discover" && action.pid === undefined
          ? browser.discoveryScope()
          : undefined;
      const approval = await permission(target, capabilities, command, signal, {
        purpose: readAfterNavigation ? `${purpose}核验后读取所选页面。` : purpose,
        ...(scope && { sessionBinding: { kind: "discovery", scope } }),
      });
      const guard = () => {
        signal.throwIfAborted();
        if (closed) throw stopped();
        approval?.();
      };
      guard();
      const result = await plan.run(signal, { guard, launchPlan });
      approval?.();
      return result;
    },
  };
}
