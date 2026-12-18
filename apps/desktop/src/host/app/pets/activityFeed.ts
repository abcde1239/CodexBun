import { stripVTControlCharacters } from "node:util";
import { randomUUID } from "node:crypto";
import type { DesktopConversationEvent } from "../../../shared/conversation/conversation.ts";

type DetailKind = "status" | "reply" | "command";
export type PetCard = {
  kind?: DetailKind;
  key: string;
  title: string;
  detail: string;
  status: "working" | "review" | "completed" | "failed" | "interrupted";
};
export type PetRoute = { workspacePath: string; threadId: string };
export type PetOwner = { title(route: PetRoute): string; open(route: PetRoute): void };

function routeKey({ workspacePath, threadId }: PetRoute) {
  return JSON.stringify([
    workspacePath.startsWith("local-chat:") ? "local-chat:" : workspacePath,
    threadId,
  ]);
}

type Item = {
  owner: PetOwner;
  route: PetRoute;
  requestId: string;
  card: PetCard;
  pending: Set<string>;
  detail: string;
  streams: Map<string, string>;
  kind: DetailKind;
  preview?: string;
  expiry?: ReturnType<typeof setTimeout>;
};

function retainStream(item: Item, key: string, raw: string) {
  item.streams.delete(key);
  item.streams.set(key, raw);
  const oldest = item.streams.keys().next();
  if (item.streams.size > 12 && !oldest.done) item.streams.delete(oldest.value);
}
function previewLine(text: string) {
  return (
    stripVTControlCharacters(text)
      .trim()
      .split(/[\r\n]+/)
      .at(-1)
      ?.replace(/\s+/g, " ")
      .trim()
      .slice(-96) || ""
  );
}

export function createPetFeed(publish: (cards: PetCard[]) => void) {
  let visible = false;
  const items = new Map<string, Item>();
  const muted = new Set<string>();
  let paint: ReturnType<typeof setTimeout> | undefined;
  function refresh() {
    clearTimeout(paint);
    paint = undefined;
    if (!visible) return;
    const cards = Array.from(items.values())
      .filter((item) => !muted.has(routeKey(item.route)))
      .map((item) => {
        if (!item.card.title)
          item.card.title =
            item.owner.title(item.route).slice(0, 200).replace(/\s+/g, " ").trim().slice(0, 100) ||
            "会话";
        return item.card;
      });
    publish(cards.reverse());
  }
  function remove(item: Item) {
    clearTimeout(item.expiry);
    items.delete(item.card.key);
  }
  function setMuted(route: PetRoute, value?: boolean) {
    const key = routeKey(route);
    if (value === true && !muted.has(key)) {
      if (muted.size >= 500) muted.delete(muted.values().next().value!);
      muted.add(key);
      refresh();
    } else if (value === false && muted.delete(key)) refresh();
    return muted.has(key);
  }
  return {
    activeRoutes(this: void) {
      return Array.from(items.values())
        .filter((item) => !item.expiry)
        .map((item) => item.route);
    },
    setMuted,
    muteCard(this: void, key: string) {
      const item = items.get(key);
      if (item) setMuted(item.route, true);
    },
    observe(owner: PetOwner, { workspacePath, requestId, event }: DesktopConversationEvent) {
      const streaming = event.type === "delta" || event.type === "commandOutputDelta";
      if (streaming && !visible) return;
      let item = Array.from(items.values()).find(
        (row) => row.owner === owner && row.requestId === requestId,
      );
      if (event.type === "turn") {
        if (item) return;
        const route = { workspacePath, threadId: event.threadId };
        for (const old of items.values()) {
          if (
            old.owner === owner &&
            old.expiry &&
            old.route.threadId === route.threadId &&
            old.route.workspacePath === workspacePath
          )
            remove(old);
        }
        const card: PetCard = {
          key: randomUUID(),
          title: "",
          detail: "正在思考",
          status: "working",
        };
        item = {
          owner,
          route,
          requestId,
          card,
          pending: new Set(),
          detail: card.detail,
          kind: "status",
          streams: new Map(),
        };
        items.set(card.key, item);
        refresh();
        return;
      }
      if (!item || item.expiry) return;
      const previous = item.card;
      let status: PetCard["status"] = "working";
      switch (event.type) {
        case "delta":
        case "commandOutputDelta":
        case "message": {
          if (!visible) return;
          const command = event.type === "commandOutputDelta";
          const chunk = command ? event.delta : event.text;
          if (!chunk) return;
          const kind = command ? "command" : "reply";
          const key = kind + ":" + (event.itemId ?? event.turnId);
          const prior = event.type === "message" ? "" : (item.streams.get(key) ?? "");
          const raw = (prior + chunk.slice(-512)).slice(-512);
          if (event.type === "message") item.streams.delete(key);
          else retainStream(item, key, raw);
          const line = previewLine(raw);
          if (!line) return;
          item.kind = kind;
          item.detail = line;
          if (event.type === "message" && event.phase !== "commentary")
            item.preview = event.text.slice(0, 300).replace(/\s+/g, " ").trim().slice(0, 96);
          break;
        }
        case "commandStarted":
        case "commandCompleted": {
          const key = "command:" + event.itemId;
          const raw = visible
            ? (event.aggregatedOutput?.slice(-512) ?? item.streams.get(key) ?? "")
            : "";
          if (visible && event.type === "commandStarted") retainStream(item, key, raw);
          else item.streams.delete(key);
          const output = previewLine(raw);
          item.kind = "command";
          if (event.type === "commandStarted")
            item.detail =
              output || (visible && previewLine(event.command.slice(0, 96))) || "正在运行命令";
          else {
            const label =
              event.status === "completed"
                ? "已运行命令"
                : event.status === "failed"
                  ? "命令失败"
                  : "命令已结束";
            item.detail = output ? label + " · " + output : label;
          }
          break;
        }
        case "fileChange":
          item.kind = "status";
          item.detail = event.stage === "completed" ? "文件操作已结束" : "正在编辑文件";
          break;
        case "mcpToolCall":
          item.kind = "status";
          item.detail = event.stage === "completed" ? "工具调用已结束" : "正在调用工具";
          break;
        case "commandApprovalRequested":
        case "fileApprovalRequested":
          item.pending.add("a:" + event.approvalKey);
          break;
        case "commandApprovalClosed":
        case "fileApprovalClosed":
          item.pending.delete("a:" + event.approvalKey);
          break;
        case "planQuestionRequested":
          item.pending.add("q:" + event.questionKey);
          break;
        case "planQuestionClosed":
          item.pending.delete("q:" + event.questionKey);
          break;
        case "completed":
        case "interrupted":
        case "error": {
          if (!visible) {
            remove(item);
            return;
          }
          status = event.type === "error" ? "failed" : event.type;
          item.detail =
            status === "completed"
              ? item.preview || "已完成回复"
              : status === "interrupted"
                ? "已停止"
                : "回复失败";
          item.kind = "status";
          item.streams.clear();
          item.pending.clear();
          const ended = item;
          item.expiry = setTimeout(() => {
            remove(ended);
            refresh();
          }, 15000);
          break;
        }
        default:
          return;
      }
      if (item.pending.size) status = "review";
      const detail = status === "review" ? "等待你的确认" : item.detail;
      const kind = status === "review" ? "status" : item.kind;
      if (previous.status === status && previous.detail === detail && previous.kind === kind)
        return;
      item.card = { ...previous, status, detail, kind };
      if (streaming) paint ??= setTimeout(refresh, 80);
      else refresh();
    },
    setVisible(show: boolean) {
      visible = show;
      if (!show) {
        for (const item of items.values()) {
          if (item.expiry) remove(item);
          else {
            item.preview = undefined;
            item.streams.clear();
            if (item.kind !== "status") {
              item.kind = "status";
              item.detail = "正在思考";
              if (!item.pending.size)
                item.card = { ...item.card, kind: "status", detail: item.detail };
            }
            item.card.title = "";
          }
        }
      }
      refresh();
    },
    open(this: void, key: string) {
      const item = items.get(key);
      if (item) item.owner.open(item.route);
    },
    clear(owner?: PetOwner) {
      for (const item of items.values()) if (!owner || item.owner === owner) remove(item);
      refresh();
    },
  };
}
