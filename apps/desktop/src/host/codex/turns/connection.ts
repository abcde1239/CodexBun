import type { TurnConnection } from "@shared/conversation/conversation.ts";

// Provider errors can include URLs, credentials and arbitrary response bodies.
// Project only known categories and the engine's own bounded retry counter.
export function retryConnection(error?: {
  message?: unknown;
  additionalDetails?: unknown;
}): TurnConnection {
  const message = typeof error?.message === "string" ? error.message.slice(0, 1024) : "";
  const text =
    message +
    " " +
    (typeof error?.additionalDetails === "string" ? error.additionalDetails.slice(0, 4096) : "");
  const count = /^Reconnecting[. …]*(\d{1,3})\s*\/\s*(\d{1,3})\b/i.exec(message);
  const counter =
    count && +count[1]! > 0 && +count[1]! <= +count[2]! && +count[2]! <= 100
      ? ` ${count[1]}/${count[2]}`
      : "";
  const status = /\b(?:status|HTTP)(?: code)?[: ]+([45]\d\d)\b/i.exec(text)?.[1];
  const reason = connectionReason(text, status);
  return {
    label: `正在重新连接${counter}`,
    detail: `${status ? `HTTP ${status} · ` : ""}${reason}。`,
  };
}

function connectionReason(text: string, status?: string) {
  if (/handshake|握手/i.test(text) && /unexpected eof/i.test(text))
    return "上游连接握手失败，连接提前关闭（unexpected EOF）";
  if (/\bENOTFOUND\b/i.test(text)) return "无法解析服务地址（ENOTFOUND）";
  if (/\bEAI_AGAIN\b/i.test(text)) return "DNS 查询暂时失败（EAI_AGAIN）";
  if (/\bECONNREFUSED\b/i.test(text)) return "目标服务拒绝连接（ECONNREFUSED）";
  if (/\bECONNRESET\b/i.test(text)) return "连接被对端重置（ECONNRESET）";
  if (/\bETIMEDOUT\b/i.test(text)) return "网络连接超时（ETIMEDOUT）";
  if (/\binsufficient_quota\b/i.test(text)) return "供应商可用额度不足（insufficient_quota）";
  if (/\bcontext_length_exceeded\b/i.test(text))
    return "输入超出模型上下文长度限制（context_length_exceeded）";
  if (/\bmodel_not_found\b/i.test(text)) return "找不到模型或当前账号无权使用（model_not_found）";
  if (/handshake|握手/i.test(text)) return "上游连接握手失败";
  if (/timed? out|timeout|超时/i.test(text)) return "等待上游响应超时";
  if (/waiting for network|offline/i.test(text)) return "等待网络恢复";
  switch (status) {
    case "401":
    case "403":
      return "供应商拒绝授权";
    case "402":
      return "供应商额度不足";
    case "404":
      return "未找到请求的接口";
    case "429":
      return "请求频率受限";
    case "500":
      return "上游服务发生内部错误";
    case "503":
      return "上游服务暂时不可用";
    case "504":
      return "网关等待上游响应超时";
    case "502":
      return "网关无法连接上游服务";
  }
  return /disconnect|unexpected eof|reset by peer/i.test(text)
    ? "响应流意外断开"
    : "暂时无法获取模型响应";
}
