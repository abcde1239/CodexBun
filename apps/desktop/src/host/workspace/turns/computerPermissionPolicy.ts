import type { ComputerAutoReviewState } from "./computerApprovalGate.ts";
import type { ComputerPermissionPolicy } from "./computerTaskController.ts";
import type { DesktopToolRequest } from "../../platform/toolContract.ts";
import type { ConfirmDesktopAction } from "../../codex/resources/pluginToolConsent.ts";
import { assertFullAccessAvailable, type SendPolicy } from "../../codex/turns/permissionAdapter.ts";

export function createComputerPermissionPolicy(options: {
  confirmDesktopAction?: ConfirmDesktopAction;
  fullAccessAvailable?: () => boolean;
  mobileComputerReviewerBinding?: () => Promise<string | undefined>;
}) {
  const computerReviewStates = new WeakMap<
    NonNullable<DesktopToolRequest["computerActionReview"]>["run"],
    ComputerAutoReviewState
  >();

  return function computerPermissionPolicy(
    call: DesktopToolRequest,
    mode: SendPolicy,
    confirm: ConfirmDesktopAction | undefined = options.confirmDesktopAction,
    channel: "desktop" | "mobile" = "desktop",
  ): ComputerPermissionPolicy | undefined {
    // The conversation attaches this field after verifying the engine's thread receipt.
    if (mode !== call.computerPermissionMode) return;
    if (mode === "full-access")
      return { fullAccess: () => assertFullAccessAvailable(mode, options.fullAccessAvailable) };
    const observeApproval = call.observeComputerApproval;
    const review = call.computerActionReview;
    if (mode === "auto-review" && confirm && review) {
      let state = computerReviewStates.get(review.run);
      if (!state) computerReviewStates.set(review.run, (state = {}));
      return {
        observeApproval,
        autoReview: {
          review: review.run,
          model: review.model,
          channel,
          ...(channel === "mobile" && { binding: options.mobileComputerReviewerBinding }),
          state,
          confirm: (recipient, signal) =>
            confirm(
              {
                title: "委托自动审核当前聊天的电脑操作？",
                message:
                  (channel === "mobile"
                    ? "选择「允许一次」将确认本聊天在当前连接内的委托，涵盖当前和后续的 @Computer 操作。"
                    : "本次委托仅限此聊天的当前连接，涵盖当前和后续的 @Computer 操作。") +
                  `任务模型：${recipient}。审核模型：${review.model}。` +
                  "每项操作都交给审核模型。审核允许后可执行，无法判定时仍会询问你，拒绝则不会执行。切换接收方、断开连接或关闭电脑操控会结束委托。",
              },
              signal,
            ),
        },
      };
    }
    return { observeApproval };
  };
}
