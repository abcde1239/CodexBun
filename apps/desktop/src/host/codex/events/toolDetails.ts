import {
  isComputerToolName,
  readComputerStepOutcome,
  isComputerReadback,
} from "@shared/computer/computerStepOutcome.ts";
import { viewedImageReceipt } from "../turns/viewedImage.ts";
import type { ToolDetailEvent } from "@shared/conversation/conversation.ts";
const bounded = (value: unknown, limit = 32768) =>
  typeof value === "string" ? value.slice(0, limit) : "";
export function displayJson(value: unknown) {
  try {
    return JSON.stringify(
      value,
      (key, data) =>
        /password|secret|api.?key|authorization|credential|token/i.test(key) ? "[已隐藏]" : data,
      2,
    )?.slice(0, 32768);
  } catch {
    return "无法展示";
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function displayComputerArguments(value: unknown) {
  if (!record(value)) return displayJson(value);
  const shown = { ...value };
  function redact(action: unknown) {
    if (!record(action)) return action;
    const result = { ...action };
    for (const key of ["code", "expression", "text", "value"]) {
      if (Object.hasOwn(result, key)) result[key] = "[已隐藏]";
    }
    return result;
  }
  if (Array.isArray(shown.actions)) shown.actions = shown.actions.map(redact);
  return displayJson(shown.action || shown.code ? redact(shown) : shown);
}

function computerDisplayContentItems(value: unknown) {
  // Keep image metadata, never inline screenshots as large text in the activity card.
  return Array.isArray(value)
    ? value.map((part: unknown) =>
        record(part) && part.type === "inputImage" ? { ...part, imageUrl: "[截图]" } : part,
      )
    : value;
}

function webSearchText(item: Record<string, unknown>) {
  const action = item.action as Record<string, unknown> | null;
  const query = bounded(item.query).trim();
  if (!action) return query;
  const url = bounded(action.url);
  switch (action.type) {
    case "search": {
      const queries = Array.isArray(action.queries)
        ? action.queries.slice(0, 100).map((q) => bounded(q).trim())
        : [];
      return [...new Set([query, bounded(action.query).trim(), ...queries].filter(Boolean))].join(
        "\n",
      );
    }
    case "openPage":
    case "open_page":
      return url ? `打开网页：${url}` : query;
    case "findInPage":
    case "find_in_page":
      return [`页内查找：${bounded(action.pattern) || query}`, url].filter(Boolean).join("\n");
    default:
      return query || displayJson(action) || "";
  }
}

function utilityReceipt(parts: unknown) {
  // Desktop utilities return a single bounded JSON inputText item. A missing or
  // invalid receipt is not evidence that the operation found nothing.
  if (!Array.isArray(parts) || parts.length !== 1) return;
  const part: unknown = parts[0];
  if (
    !record(part) ||
    part.type !== "inputText" ||
    typeof part.text !== "string" ||
    Buffer.byteLength(part.text) > 16_384
  )
    return;
  try {
    const payload: unknown = JSON.parse(part.text);
    if (record(payload)) return payload;
  } catch {
    return;
  }
}

function websiteDomain(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.hostname;
  } catch {
    return;
  }
}

function utilityText(tool: "web_extract" | "session_search", parts: unknown) {
  const result = utilityReceipt(parts);
  if (!result) return;
  if (tool === "web_extract") {
    const domain = websiteDomain(result.url);
    if (
      !domain ||
      typeof result.title !== "string" ||
      typeof result.truncated !== "boolean" ||
      (result.nextCursor !== null && (typeof result.nextCursor !== "string" || !result.nextCursor))
    )
      return;
    const title = result.title
      .replace(/https?:\/\/[^\s<>"'“”]+/giu, (url) => websiteDomain(url) ?? "[网址]")
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim();
    return [
      "来源：" + domain,
      "标题：" + (bounded(title, 160).replace(/[\uD800-\uDBFF]$/u, "") || "无标题"),
      ...(result.truncated ? ["正文已截断"] : []),
      ...(result.nextCursor !== null ? ["还有下一页"] : []),
    ].join("\n");
  }
  const cursor = result.nextCursor;
  if (
    !Array.isArray(result.matches) ||
    !result.matches.every(record) ||
    typeof result.partial !== "boolean" ||
    (cursor !== null &&
      (!record(cursor) ||
        typeof cursor.threadId !== "string" ||
        !cursor.threadId ||
        typeof cursor.updatedAt !== "number" ||
        !Number.isSafeInteger(cursor.updatedAt) ||
        cursor.updatedAt < 0))
  )
    return;
  return [
    "本页匹配：" + result.matches.length + " 条",
    ...(result.partial ? ["结果不完整"] : []),
    ...(cursor !== null ? ["还有下一页"] : []),
  ].join("\n");
}

export function readToolDetail(
  method: string,
  params: Record<string, unknown>,
  threadId: string,
  turnId: string,
  workspace?: string,
): ToolDetailEvent | undefined {
  if (method === "turn/plan/updated") {
    if (!Array.isArray(params.plan) || params.plan.length > 100) return;
    const steps: NonNullable<ToolDetailEvent["steps"]> = [];
    for (const raw of params.plan) {
      if (!raw || typeof raw !== "object") return;
      const step = raw as Record<string, unknown>;
      if (
        typeof step.step !== "string" ||
        (step.status !== "pending" && step.status !== "inProgress" && step.status !== "completed")
      )
        return;
      steps.push({
        step: bounded(step.step, 1000),
        status: step.status,
      });
    }
    return {
      type: "toolDetail",
      toolType: "planProgress",
      itemId: `plan-progress:${turnId}`,
      threadId,
      turnId,
      title: "计划进度",
      text: bounded(params.explanation),
      steps,
      status:
        steps.length && steps.every((s) => s.status === "completed") ? "completed" : "inProgress",
    };
  }
  const item = params.item as Record<string, unknown> | undefined;
  if (!item || typeof item.id !== "string" || !item.id) return;
  // The owning question card and answered-question history already display this exchange.
  if (
    item.type === "dynamicToolCall" &&
    item.tool === "clarify" &&
    (item.namespace === null || item.namespace === undefined)
  )
    return;
  const isComputerTool =
    item.type === "dynamicToolCall" &&
    isComputerToolName(item.tool) &&
    (item.namespace === null || item.namespace === undefined);
  const failed = item.status === "failed" || item.success === false || item.status === "declined";
  let status: ToolDetailEvent["status"] = failed
    ? "failed"
    : method === "item/completed"
      ? "completed"
      : "inProgress";
  let toolType: ToolDetailEvent["toolType"], title: string, text: string;
  switch (item.type) {
    case "webSearch":
      toolType = "webSearch";
      title = "网页搜索";
      text = webSearchText(item);
      break;
    case "imageView":
      toolType = "imageView";
      title = "查看图片";
      text = bounded(item.path);
      break;
    case "dynamicToolCall":
      toolType = "dynamicToolCall";
      if (
        (item.namespace === null || item.namespace === undefined) &&
        (item.tool === "web_extract" || item.tool === "session_search")
      ) {
        title = item.tool === "web_extract" ? "网页提取" : "会话检索";
        if (failed) text = `${title}失败，未获得可用结果。`;
        else if (method !== "item/completed") text = `正在${title}。`;
        else {
          const summary = utilityText(item.tool, item.contentItems);
          if (summary === undefined) status = "unknown";
          text = summary ?? "无法确认结果：没有可用回执。";
        }
        break;
      }
      title = bounded(item.tool, 128) || "工具调用";
      text = [
        isComputerTool ? displayComputerArguments(item.arguments) : displayJson(item.arguments),
        displayJson(
          isComputerTool && !failed
            ? computerDisplayContentItems(item.contentItems)
            : item.contentItems,
        ),
      ]
        .filter(Boolean)
        .join("\n");
      break;
    case "hookPrompt":
      toolType = "hook";
      title = "钩子";
      text = Array.isArray(item.fragments)
        ? item.fragments
            .flatMap((fragment) =>
              fragment && typeof fragment === "object" && typeof fragment.text === "string"
                ? [bounded(fragment.text)]
                : [],
            )
            .join("\n")
        : "";
      break;
    case "enteredReviewMode":
    case "exitedReviewMode":
      toolType = "review";
      title = item.type === "enteredReviewMode" ? "开始代码审查" : "代码审查结果";
      text = bounded(item.review);
      break;
    default:
      return;
  }
  const detail: ToolDetailEvent = {
    type: "toolDetail",
    threadId,
    turnId,
    itemId: item.id,
    toolType,
    title,
    text: text.slice(0, 32768),
    status,
    ...(isComputerTool && {
      computerTool: true as const,
      ...(isComputerReadback(item.tool, item.arguments) && { computerReadback: true as const }),
    }),
  };
  if (method === "item/completed" && isComputerTool) {
    const outcome = readComputerStepOutcome(
      item.contentItems,
      item.tool,
      detail.status === "failed",
    );
    if (outcome) detail.computerOutcome = outcome;
  }
  if (
    workspace &&
    toolType === "imageView" &&
    detail.status === "completed" &&
    (item.status === undefined || item.status === "completed") &&
    text &&
    text === item.path
  )
    detail.imageReceipt = viewedImageReceipt(workspace, detail, text);
  return detail;
}
