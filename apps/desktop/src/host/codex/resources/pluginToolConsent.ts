import { asRecord } from "../turns/planMode.ts";
import { pluginToolPolicy, type PluginToolSource } from "./pluginToolPolicy.ts";

export type ConfirmDesktopAction = (
  request: { title: string; message: string },
  signal: AbortSignal,
) => Promise<boolean>;

export type ToolChoice = import("@shared/conversation/hostApproval.ts").HostChoice;
export type ChooseToolConsent = (
  message: string,
  signal: AbortSignal,
  snapshot: boolean,
  remember: boolean,
  route?: import("@shared/conversation/hostApproval.ts").ApprovalRoute,
) => Promise<ToolChoice>;
export type ReviewToolCall = (
  message: string,
  signal: AbortSignal,
  local: (owner: AbortSignal) => Promise<ToolChoice>,
  allowSession: boolean,
) => Promise<ToolChoice>;

export async function confirmPluginToolCall(
  params: unknown,
  current: () => boolean,
  confirm: ConfirmDesktopAction,
  signal: AbortSignal,
  options?: {
    source?: PluginToolSource;
    grants: Pick<Set<string>, "has"> & { add(key: string): unknown };
    choose?: ChooseToolConsent;
    review?: ReviewToolCall;
  },
) {
  const p = asRecord(params),
    meta = asRecord(p?._meta),
    schema = asRecord(p?.requestedSchema);
  const fields = asRecord(schema?.properties);
  const server = p?.serverName,
    tool = meta?.tool_name;
  const identifier = /^[\w.-]{1,128}$/u;
  if (
    !current() ||
    signal.aborted ||
    p?.mode !== "form" ||
    typeof server !== "string" ||
    !identifier.test(server) ||
    typeof tool !== "string" ||
    !identifier.test(tool) ||
    meta?.codex_approval_kind !== "mcp_tool_call" ||
    meta.codex_requires_user_input ||
    schema?.type !== "object" ||
    !fields ||
    Object.keys(fields).length
  )
    return false;
  const args = asRecord(meta.tool_params);
  if (!args) return false;
  const source = options?.source;
  const policy = pluginToolPolicy(source, server, meta);
  if (policy.denied || (!source && typeof p.message !== "string")) return false;
  const remember =
    !!(options?.choose || options?.review) &&
    typeof p.threadId === "string" &&
    !!p.threadId &&
    policy.remember;
  const key = remember
    ? JSON.stringify([
        p.threadId,
        source!.plugin,
        server,
        tool,
        null, // Preserve the operation slot in existing generic grant keys.
        source!.environment,
        source!.fingerprint,
      ])
    : undefined;
  const message = [
    ...(remember ? ["会话授权适用于此工具的不同参数。"] : []),
    ...(typeof p.message === "string" ? [p.message] : []),
    "服务：" + server,
    "工具：" + tool,
    "参数：" + JSON.stringify(args),
  ].join("\n");
  if (
    message.length > 16000 ||
    message.split("\n").some((line) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line))
  )
    return false;
  if (key && options?.grants.has(key)) return true;
  const local = async (owner: AbortSignal): Promise<ToolChoice> => {
    if (options?.choose) return options.choose(message, owner, false, !!key);
    const ok = await confirm({ title: "允许本次插件操作？", message }, owner);
    return ok ? "once" : "deny";
  };
  const decision = options?.review
    ? await options.review(message, signal, local, !!key)
    : await local(signal);
  if (!current() || signal.aborted) return false;
  if (decision === "session" && key && options) {
    options.grants.add(key);
  }
  return decision === "once" || (decision === "session" && !!key);
}
