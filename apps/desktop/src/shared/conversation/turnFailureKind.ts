export type TurnFailureKind =
  | "quota"
  | "authorization"
  | "rateLimit"
  | "context"
  | "model"
  | "endpoint"
  | "request"
  | "provider"
  | "network";

const transportCodes = [
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
] as const;

// A provider may wrap the actual cause in a generic 403/429. Only use narrow
// phrases for causes that have a different resolution from their outer status.
export function classifyTurnFailure(message: string, info?: unknown): TurnFailureKind | undefined {
  const text = message.slice(0, 4096);
  switch (info) {
    case "usageLimitExceeded":
    case "apiKeySpendLimitExceeded":
    case "projectSpendLimitExceeded":
    case "organizationSpendLimitExceeded":
      return "quota";
    case "contextWindowExceeded":
      return "context";
    case "modelNotFound":
      return "model";
  }
  if (
    /\binsufficient[_ ]quota\b|\binsufficient (?:account )?(?:balance|credits)\b|账户余额不足|额度已用尽/iu.test(
      text,
    )
  )
    return "quota";
  if (info === "rateLimitExceeded") return "rateLimit";
  if (info === "unauthorized") return "authorization";
  if (info === "serverOverloaded" || info === "internalServerError" || info === "flexUnavailable")
    return "provider";
  if (typeof info === "string" && info !== "other" && info !== "badRequest") return;
  let transport = false;
  let status: unknown;
  if (info && typeof info === "object") {
    const details = info as Record<string, { httpStatusCode?: unknown } | undefined>;
    const key = transportCodes.find((code) => Object.hasOwn(details, code));
    transport = key !== undefined;
    if (key) status = details[key]?.httpStatusCode;
  }
  if (!Number.isInteger(status)) {
    status = Number(
      /\b(?:unexpected status|http(?: status)?|status code)\s*[:=]?\s*([45][0-9]{2})\b/iu.exec(
        text,
      )?.[1],
    );
  }
  if (
    /\bcontext_(?:length|window)_exceeded\b|\bmaximum context length\b|上下文长度超限/iu.test(text)
  )
    return "context";
  if (/\bmodel_not_found\b|\bmodel (?:was )?not found\b/iu.test(text)) return "model";
  if (status === 401 || status === 403) return "authorization";
  if (status === 402) return "quota";
  if (status === 404) return "endpoint";
  if (status === 429) return "rateLimit";
  if (status === 407 || status === 408 || status === 504) return "network";
  if (typeof status === "number" && status >= 500 && status <= 599) return "provider";
  if (status === 400 || status === 413 || status === 422 || info === "badRequest") return "request";
  if (
    transport ||
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)\b|\b(?:stream disconnected|socket hang up|fetch failed)\b/iu.test(
      text,
    )
  )
    return "network";
}

export const turnFailureHints: Record<TurnFailureKind, string> = {
  quota: "检查所选供应商的余额、用量或支出上限，也可以切换到有可用额度的供应商。",
  authorization: "确认供应商凭据有效，并检查账号是否有权访问所选模型。",
  rateLimit: "供应商限制了请求频率，请稍后再试。",
  context: "对话超过模型的上下文上限。可缩短输入、减少附件，或在新会话里继续。",
  model: "确认该模型仍可用，或在输入框中切换模型。",
  endpoint: "供应商接口未找到。请检查代理地址和 Responses 接口路径。",
  request: "供应商拒绝了请求格式。请检查模型、请求内容及附件大小。",
  provider: "供应商或代理暂时未能完成请求。请检查服务状态，或稍后再试。",
  network: "检查网络、代理或供应商连接；继续前先核对本轮已执行的操作。",
};
