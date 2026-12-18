import type { openAppServer } from "../client/appServer.ts";
import { planEffort, readPlanModes } from "./planMode.ts";
import { requestReceipt } from "../client/requestReceipt.ts";

export async function collaborationTurnInput<T extends object>(
  request: Awaited<ReturnType<typeof openAppServer>>["request"],
  params: T,
  {
    plan,
    selectedModel,
    requestedEffort,
    currentEffort,
  }: {
    plan: boolean;
    selectedModel?: string;
    requestedEffort?: string;
    currentEffort: string | null;
  },
) {
  if (!selectedModel) throw new Error("无法确定当前模型，未发送消息。请显式选择模型。");
  let preset: ReturnType<typeof readPlanModes>;
  if (plan) {
    // Verify support on this connection rather than using discovery from another process.
    try {
      const list = await requestReceipt(request, "collaborationMode/list", {}, 10_000, {
        failure: () => new Error("Plan discovery timed out"),
      });
      preset = readPlanModes(list?.data);
    } catch {
      throw new Error("无法验证引擎的计划模式支持，未发送消息。");
    }
    if (!preset) throw new Error("当前引擎不支持计划模式，未发送消息。");
  }
  return {
    ...params,
    collaborationMode: {
      mode: plan ? ("plan" as const) : ("default" as const),
      settings: {
        model: selectedModel,
        reasoning_effort: planEffort(requestedEffort) ?? preset?.effort ?? currentEffort,
        developer_instructions: null,
      },
    },
  };
}
