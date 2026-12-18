import type { SubmitMessage } from "@shared/conversation/conversation.ts";
import type { openAppServer } from "../client/appServer.ts";
import { asRecord } from "./planMode.ts";
import { matchesWorkspace } from "../threads/projectThreads/discovery.ts";
import { requestReceipt } from "../client/requestReceipt.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];
type Edit = NonNullable<SubmitMessage["editFrom"]>;
type FullTurn = { id: string; items: unknown[] };

export class UnconfirmedEditRevert extends Error {
  constructor() {
    super("无法确认历史回退结果。请重新加载会话核对历史，替换消息未发送。");
  }
}

async function fullHistory(request: Request, threadId: string) {
  const turns: FullTurn[] = [];
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const receipt = await requestReceipt(
      request,
      "thread/turns/list",
      {
        threadId,
        ...(cursor === undefined ? {} : { cursor }),
        limit: 50,
        sortDirection: "asc",
        itemsView: "full",
      },
      10_000,
      { failure: () => new Error("读取完整会话历史超时。") },
    );
    if (!Array.isArray(receipt?.data)) throw new Error("引擎未提供完整会话历史。");
    for (const entry of receipt.data) {
      const turn = asRecord(entry);
      if (
        !turn ||
        typeof turn.id !== "string" ||
        !turn.id.trim() ||
        seen.has(turn.id) ||
        !Array.isArray(turn.items) ||
        turn.itemsView !== "full" ||
        !["completed", "failed", "interrupted"].includes(String(turn.status))
      )
        throw new Error("会话仍在运行或历史不完整，无法编辑重发。");
      seen.add(turn.id);
      turns.push({ id: turn.id, items: turn.items });
    }
    const next = receipt.nextCursor;
    if (next === null) return turns;
    if (typeof next !== "string" || !next || cursors.has(next) || !receipt.data.length)
      throw new Error("引擎返回了无效的会话历史分页。");
    cursors.add(next);
    cursor = next;
  }
  throw new Error("会话历史超出编辑重发的安全读取范围。");
}

async function sameThread(value: unknown, cwd: string, threadId: string) {
  const thread = asRecord(value);
  return (
    thread?.id === threadId &&
    thread.ephemeral === false &&
    (await matchesWorkspace(thread.cwd, cwd))
  );
}

export function editableUserText(items: unknown[]) {
  const messages = items.map(asRecord).filter((item) => item?.type === "userMessage");
  const content = messages[0]?.content;
  const text = Array.isArray(content) && content.length === 1 ? asRecord(content[0]) : undefined;
  if (
    messages.length !== 1 ||
    text?.type !== "text" ||
    typeof text.text !== "string" ||
    (text.text_elements !== undefined &&
      (!Array.isArray(text.text_elements) || text.text_elements.length !== 0))
  )
    return undefined;
  return text.text;
}

export async function revertForEdit(
  request: Request,
  cwd: string,
  threadId: string,
  edit: Edit,
  assertCurrent: () => void,
  commit?: () => Promise<void>,
) {
  const history = await fullHistory(request, threadId);
  if (history.at(-1)?.id !== edit.expectedLastTurnId)
    throw new Error("会话历史已更新，请重新加载后再编辑。");
  const index = history.findIndex((turn) => turn.id === edit.turnId);
  if (index < 0) throw new Error("找不到要编辑的回合，请重新加载会话。");
  const original = editableUserText(history[index].items);
  if (original === undefined)
    throw new Error("此回合包含图片、结构化输入或多条用户消息，无法安全替换。");
  if (original !== edit.originalText) throw new Error("原消息已变化，请重新加载后再编辑。");

  const loaded = await requestReceipt(
    request,
    "thread/read",
    { threadId, includeTurns: false },
    10_000,
    { failure: () => new Error("核对会话状态超时。") },
  );
  if (
    !(await sameThread(loaded?.thread, cwd, threadId)) ||
    asRecord(asRecord(loaded?.thread)?.status)?.type !== "idle"
  )
    throw new Error("无法确认当前会话空闲，可能仍有运行中回合或审批。");
  if (commit) await commit();
  assertCurrent();

  try {
    const receipt = await requestReceipt(
      request,
      "thread/revert",
      { threadId, beforeTurnId: edit.turnId },
      25_000,
      { failure: () => new UnconfirmedEditRevert() },
    );
    if (!(await sameThread(receipt?.thread, cwd, threadId))) throw new UnconfirmedEditRevert();
    const retained = await fullHistory(request, threadId);
    if (
      retained.length !== index ||
      retained.some((turn, position) => turn.id !== history[position].id)
    )
      throw new UnconfirmedEditRevert();
  } catch {
    // Errors can arrive after the durable mutation and before the replacement runtime reloads.
    throw new UnconfirmedEditRevert();
  }
}
