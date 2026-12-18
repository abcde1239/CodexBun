import type { MainChatPermissionMode } from "@shared/settings/permissions.ts";
import type { AutoReviewPrerequisites } from "@shared/settings/autoReviewPrerequisites.ts";

const sendPolicies = [
  "read-only",
  "request-approval",
  "auto-review",
  "full-access",
] as const satisfies readonly MainChatPermissionMode[];
export type SendPolicy = (typeof sendPolicies)[number];

export function availableSendPolicies(fullAccessAvailable = true): SendPolicy[] {
  return sendPolicies.filter((mode) => mode !== "full-access" || fullAccessAvailable);
}
export function assertFullAccessAvailable(mode: SendPolicy, available?: () => boolean) {
  if (mode === "full-access" && available && !available())
    throw new Error("CodexBun 已关闭完全访问，请选择其他权限模式。");
}
export function resolveSendPolicy(intent: unknown): SendPolicy {
  if (intent === undefined) return "read-only";
  const policy = sendPolicies.find((mode) => mode === intent);
  if (!policy) throw new Error("未知权限模式，未发送消息。");
  return policy;
}

type ProbeRequest = (
  method: "config/read" | "windowsSandbox/readiness",
  params: object,
) => Promise<unknown>;
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
// Diagnostic only: no thread, setup, execution, policy installation or provider call.
// Fixed protocol 0.172.0: RestrictedToken also reports ready. Even elevated + ready
// only describes provisioning; neither reply attests effective exec rules or tool confinement.
export async function inspectAutoReviewPrerequisites(
  platform: NodeJS.Platform,
  cwd: string,
  request: ProbeRequest,
): Promise<AutoReviewPrerequisites> {
  const blocked = (reason: AutoReviewPrerequisites["reason"]): AutoReviewPrerequisites => ({
    available: false,
    reason,
  });
  if (platform !== "win32") return blocked("unsupported-platform");
  try {
    const config = await request("config/read", { cwd, includeLayers: false });
    const backend = field(field(field(config, "config"), "windows"), "sandbox");
    const readiness = field(await request("windowsSandbox/readiness", {}), "status");
    if (readiness === "updateRequired" || readiness === "notConfigured") return blocked(readiness);
    if (readiness !== "ready" || typeof backend !== "string") return blocked("unknown");
    if (backend !== "elevated") return blocked("sandbox-not-elevated");
    return blocked("execution-boundary-unverified");
  } catch {
    return blocked("unknown");
  }
}
