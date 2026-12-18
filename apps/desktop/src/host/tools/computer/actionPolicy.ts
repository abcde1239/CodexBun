import { DesktopToolError } from "../../platform/toolContract.ts";
import type {
  ComputerApprovalCapability,
  ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import type { DailyBrowserRequest } from "../browser/userProfile/protocol.ts";
import type { BrowserAction } from "../browser/createBrowserAutomation.ts";

const nativeActions: Record<string, ComputerApprovalCapability[]> = {
  list_apps: ["discover-apps"],
  list_windows: ["discover-titles"],
  capture: [],
  launch_app: ["launch", "discover-apps"],
  focus_app: ["read"],
  scroll: ["navigate"],
  click: ["submit"],
  double_click: ["submit"],
  right_click: ["submit"],
  middle_click: ["submit"],
  drag: ["submit"],
  drag_path: ["submit"],
  wait_until: ["read"],
  sequence: [],
  key: ["submit"],
};

export function nativeCapabilities(args: Record<string, unknown>): ComputerApprovalCapability[] {
  if (args.action === "wait") return [];
  if (args.action === "sequence" && !Array.isArray(args.steps))
    throw new DesktopToolError("invalid_arguments");
  const text = args.action === "type" ? args.text : args.value;
  const result: ComputerApprovalCapability[] =
    args.action === "type" || args.action === "set_value"
      ? [typeof text === "string" && /[\r\n\p{Zl}\p{Zp}]/u.test(text) ? "submit" : "draft"]
      : [
          ...(Object.hasOwn(nativeActions, String(args.action))
            ? nativeActions[String(args.action)]!
            : ["submit" as const]),
        ];
  if (args.action === "sequence" && Array.isArray(args.steps)) {
    for (const step of args.steps as Record<string, unknown>[]) {
      result.push(...nativeCapabilities(step));
      if (step.selector !== undefined) result.push("read");
    }
  }
  if (args.raise_window === true || args.bring_to_front || args.delivery_mode === "foreground")
    result.push("focus");
  if (args.action === "capture" || args.capture_after === true) {
    if (args.mode !== "vision") result.push("read");
    if (args.mode !== "ax") result.push("screenshot");
  }
  return [...new Set(result)];
}

export function nativeActionPurpose(args: Record<string, unknown>) {
  const steps = Array.isArray(args.steps) ? (args.steps as Record<string, unknown>[]) : [];
  if (
    args.action !== "drag" &&
    args.action !== "drag_path" &&
    !steps.some(({ action }) => action === "drag" || action === "drag_path")
  )
    return;
  if (args.delivery_mode === "foreground")
    return args.action === "drag_path"
      ? "核验所选窗口并等待桌面输入空闲后，使用前台合成笔执行路径；此操作会移动系统鼠标。"
      : "核验所选窗口并等待桌面输入空闲后，在前台执行拖动。";
  return "仅向已核验的窗口发送后台拖动；若无法确认后台路线，本次不会切到前台。";
}

const dedicatedActions = {
  list_tabs: ["read"],
  page_info: ["read"],
  extract: ["read"],
  dialog_info: ["read"],
  handoff: [],
  handle_dialog: ["submit"],
  wait_for_load: ["read"],
  wait_for_element: ["read"],
  capture_screenshot: ["screenshot"],
  select_tab: ["navigate"],
  new_tab: ["navigate"],
  goto_url: ["navigate"],
  fill_input: ["draft"],
  js: ["read", "submit"],
  workflow: ["read"],
  click: ["submit"],
  click_at_xy: ["submit"],
  drag: ["submit"],
  move_path: ["submit"],
  diagnostics: ["read"],
  inspect_styles: ["read"],
} satisfies Record<BrowserAction["action"], ComputerApprovalCapability[]>;

export function dedicatedCapabilities(
  entries: readonly BrowserAction[],
  launch = false,
): ComputerApprovalCapability[] {
  return [
    ...new Set<ComputerApprovalCapability>([
      ...(launch ? ["launch" as const] : []),
      ...entries.flatMap(({ action }) => dedicatedActions[action]),
    ]),
  ];
}

const dailyActions = {
  discover: ["discover-titles"],
  shared_metadata: ["read"],
  page_info: ["read"],
  launch: ["launch", "discover-titles"],
  open_url: ["navigate", "focus", "read"],
} satisfies Record<DailyBrowserRequest["action"], ComputerApprovalCapability[]>;

export function dailyApproval(
  action: DailyBrowserRequest,
  profile?: { id: string; name: string },
  picker?: { pid: number; window_id: number },
) {
  const capabilities: ComputerApprovalCapability[] = [...dailyActions[action.action]];
  const browser = "Chrome · 本机用户资料";
  if (action.action === "open_url") {
    return {
      capabilities:
        action.delivery_mode === "background"
          ? capabilities.filter((capability) => capability !== "focus")
          : capabilities,
      target: `${browser} · PID ${action.pid} · HWND ${action.window_id} · ${new URL(action.url).origin}`,
      // Both approval surfaces display purpose. Receipts retain only the target above.
      purpose: `打开网址：${action.url}。${
        action.delivery_mode === "background"
          ? "只在后台提交。"
          : action.delivery_mode === "foreground"
            ? "等待桌面输入空闲后在前台提交。"
            : "优先在后台提交；只有明确拒绝时才等待桌面输入空闲并在前台提交。"
      }`,
    };
  }
  if (action.action === "page_info") {
    return {
      capabilities,
      target: `${browser} · PID ${action.pid} · HWND ${action.window_id}`,
      purpose: "只读核验这个 Chrome 窗口中当前选中的页面。",
    };
  }
  if (action.action === "launch") {
    if (profile) {
      return {
        capabilities,
        target: `${browser} · ${profile.id} · ${profile.name}`,
        purpose: `使用设置中的资料 ${profile.name}（${profile.id}）打开新的本机 Chrome 窗口。`,
      };
    }
    const selection =
      action.profileIndex !== undefined
        ? `第 ${action.profileIndex} 项个人资料`
        : action.profileSide === "left"
          ? "左侧个人资料"
          : "右侧个人资料";
    return {
      capabilities,
      target: picker
        ? `${browser} · ${selection} · PID ${picker.pid} · HWND ${picker.window_id}`
        : browser,
      purpose: picker
        ? `在已核验的本机 Chrome 资料选择器中选择${selection}。`
        : "启动本机 Chrome；如果出现资料选择器，将报告可选资料。",
    };
  }

  if (action.action === "discover") {
    if (action.pid !== undefined) {
      return {
        capabilities,
        target: `${browser} · PID ${action.pid} · HWND ${action.window_id}`,
        purpose: "仅复核这个本机 Chrome 窗口，并报告其原生资料菜单已显示的登录状态。",
      };
    }
    return {
      capabilities,
      target: browser,
      purpose: "查找本机 Chrome 窗口，并报告已显示在原生资料菜单中的登录状态。",
    };
  }
  return { capabilities, target: browser };
}

export function computerActionScopes({
  task,
  session,
}: {
  task: boolean;
  session: boolean;
}): ComputerApprovalRequest["scopes"] {
  return ["once", ...(task ? ["task" as const] : []), ...(session ? ["session" as const] : [])];
}
