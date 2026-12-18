import type { AccountQuota, RemainingWindow } from "@shared/app/usageStats.ts";
import { openAppServer } from "../client/appServer.ts";
import { officialProvider } from "./accountLogin.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Project only the account-wide bucket. Never return account identifiers or raw diagnostics.
export function projectQuota(value: unknown, allowed: unknown): AccountQuota {
  if (!object(value)) return { status: "unavailable" };
  const windows: RemainingWindow[] = [];
  for (const entry of [value.primary, value.secondary]) {
    if (!object(entry)) continue;
    const { usedPercent, windowDurationMins, resetsAt } = entry;
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0)
      continue;
    const row: RemainingWindow = { remaining: Math.max(0, 100 - Math.round(usedPercent)) };
    if (
      typeof windowDurationMins === "number" &&
      Number.isSafeInteger(windowDurationMins) &&
      windowDurationMins > 0
    )
      row.minutes = windowDurationMins;
    if (
      typeof resetsAt === "number" &&
      Number.isSafeInteger(resetsAt) &&
      resetsAt > 0 &&
      resetsAt < 1e11
    )
      row.resetsAt = resetsAt * 1000;
    windows.push(row);
  }
  const credits = object(value.credits) ? value.credits : undefined;
  const balance =
    credits?.unlimited === true
      ? "不限量"
      : typeof credits?.balance === "string" && /^-?\d{1,16}(\.\d{1,12})?$/.test(credits.balance)
        ? credits.balance
        : undefined;
  const plan =
    typeof value.planType === "string" && /^[a-z0-9_-]{1,32}$/i.test(value.planType)
      ? value.planType
      : undefined;
  const blocked = allowed === false || value.spendControlReached === true;
  if (!windows.length && !balance && !blocked) return { status: "unavailable" };
  return { status: "ready", windows, plan, credits: balance, blocked };
}

export async function readAccountQuota(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  current: () => boolean,
): Promise<AccountQuota> {
  if (!current()) return { status: "unsupported" };
  const signal = AbortSignal.any([owner, AbortSignal.timeout(12000)]);
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  try {
    server = await openAppServer({
      workspace,
      binary,
      signal,
      onNotification() {},
      onDisconnect() {},
    });
    const config = (await server.request("config/read", { cwd: workspace, includeLayers: false }))
      ?.config;
    if (!config) return { status: "unavailable" };
    if (!current() || !officialProvider(config)) return { status: "unsupported" };
    const account = (await server.request("account/read", { refreshToken: false }))?.account;
    if (!current()) return { status: "unsupported" };
    if (account === null) return { status: "signed-out" };
    if (!object(account)) return { status: "unavailable" };
    if (account.type !== "chatgpt") return { status: "unsupported" };
    const result = await server.request("account/rateLimits/read", {});
    if (!current()) return { status: "unsupported" };
    return projectQuota(result?.rateLimits, result?.ordinaryUsageAllowed);
  } catch {
    return { status: "unavailable" };
  } finally {
    await server?.close();
  }
}
