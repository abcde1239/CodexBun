import type { TurnOptions } from "@shared/composer/composerModel.ts";
import type {
  CancelQueuedMessage,
  EditQueuedMessage,
  QueueMessage,
} from "@shared/conversation/conversation.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import {
  validateFileAttachments,
  type ComposerFileAttachment,
} from "@shared/composer/attachmentInput.ts";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import { createQueueJournal } from "./queueJournal.ts";

const MAX_QUEUED_MESSAGES = 8;
// Windows in the Bun host share liveness, not just the files on disk. After a
// restart this map is empty, so every surviving row is paused, never runnable.
const liveDurableRows = new Map<DurableQueueRow, string>();

function matchesQueuePayload(
  row: DurableQueueRow,
  text: string,
  images: string[],
  options?: TurnOptions,
  attachments: ComposerFileAttachment[] = [],
) {
  const rowFiles = row.attachments ?? [];
  return (
    row.text === text &&
    row.images.length === images.length &&
    row.images.every((image, index) => image === images[index]) &&
    rowFiles.length === attachments.length &&
    rowFiles.every((file, index) => {
      const candidate = attachments[index];
      return (
        file.name === candidate.name &&
        file.mimeType === candidate.mimeType &&
        file.base64 === candidate.base64
      );
    }) &&
    row.options?.model === options?.model &&
    row.options?.effort === options?.effort
  );
}

function matchesQueueRow(row: DurableQueueRow | null | undefined, expected: DurableQueueRow) {
  return Boolean(
    row &&
    row.id === expected.id &&
    row.origin.workspacePath === expected.origin.workspacePath &&
    row.origin.threadId === expected.origin.threadId &&
    row.origin.requestId === expected.origin.requestId &&
    row.origin.turnId === expected.origin.turnId &&
    matchesQueuePayload(
      row,
      expected.text,
      expected.images,
      expected.options,
      expected.attachments,
    ),
  );
}

function requireQueueWrite(result: unknown) {
  if (result === false) throw new Error("未能保存排队消息，请重试。");
}

export function validQueueId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id === id.trim();
}

// The window owns the active turn and decides when dispatch may advance.
export function createMessageQueue(journalDir: string | undefined) {
  const queue: DurableQueueRow[] = [];
  // A recovered row requires a fresh choice. Only live rows retain their enqueue-time policy.
  const computerRows = new WeakSet<DurableQueueRow>();
  const liveModes = new WeakMap<DurableQueueRow, QueueMessage["permissionMode"]>();
  const volatilePaused = new Map<string, DurableQueueRow>();
  let journal: ReturnType<typeof createQueueJournal> | undefined;
  function journalFor(workspace: Workspace) {
    if (journalDir && workspace.kind !== "projectless")
      return (journal ??= createQueueJournal(journalDir));
  }
  function liveRows(workspacePath: string, threadId: string) {
    return [...liveDurableRows].flatMap(([row, dir]) =>
      dir === journalDir &&
      row.origin.workspacePath === workspacePath &&
      row.origin.threadId === threadId
        ? [row]
        : [],
    );
  }
  function findQueuedMessage(
    workspace: Workspace,
    threadId: string | null,
    target: CancelQueuedMessage,
  ) {
    const index = queue.findIndex(
      ({ id, origin }) =>
        id === target.queuedRequestId &&
        origin.workspacePath === workspace.path &&
        origin.threadId === threadId &&
        origin.threadId === target.threadId &&
        origin.turnId === target.turnId &&
        origin.requestId === target.requestId,
    );
    const entry = queue[index];
    if (!entry) throw new Error("这条消息已开始发送或不在当前队列中。");
    return { index, entry };
  }

  return {
    peek: () => queue[0],
    computerFor: (row: DurableQueueRow) => computerRows.has(row),
    permissionFor: (row: DurableQueueRow) => liveModes.get(row) ?? "read-only",
    shift: () => queue.shift(),
    clear(dispatching?: DurableQueueRow) {
      if (dispatching) liveDurableRows.delete(dispatching);
      for (const row of queue) liveDurableRows.delete(row);
      queue.length = 0;
      volatilePaused.clear();
    },
    abandon() {
      const abandoned = queue.splice(0);
      for (const row of abandoned) {
        if (!liveDurableRows.delete(row)) volatilePaused.set(row.id, row);
      }
      return abandoned;
    },
    enqueue(workspace: Workspace, input: QueueMessage) {
      const {
        queuedRequestId: id,
        workspacePath,
        requestId,
        threadId,
        turnId,
        text,
        options,
      } = input;
      if (queue.some((entry) => entry.id === id || entry.origin.requestId === id))
        throw new Error("排队消息标识无效。");
      if (queue.length >= MAX_QUEUED_MESSAGES) throw new Error("队列已满，请先取消一条消息。");
      const images = validateImageInputs(input.images);
      const attachments = validateFileAttachments(input.attachments);
      if (typeof text !== "string" || (!text.trim() && !images.length && !attachments.length))
        throw new Error("排队消息必须包含文字、图片或文件。");
      const row: DurableQueueRow = {
        id,
        origin: { workspacePath, requestId, threadId, turnId },
        text,
        images: [...images],
        ...(attachments.length && { attachments }),
        options: options && { model: options.model, effort: options.effort },
      };
      const storage = journalFor(workspace);
      if (storage && journalDir) {
        // A thread's live FIFO must stay contiguous in the journal so an atomic
        // adjacent move cannot reorder a different window's row or a paused row.
        if (liveRows(workspacePath, threadId).some((entry) => !queue.includes(entry)))
          throw new Error("另一个窗口正在处理此会话的队列。");
        if (storage.list(workspacePath, threadId).some((entry) => entry.id === id))
          throw new Error("排队消息标识已存在。");
        requireQueueWrite(storage.put(row));
        liveDurableRows.set(row, journalDir);
      }
      if (input.computerUse) computerRows.add(row);
      liveModes.set(row, input.permissionMode);
      queue.push(row);
    },
    cancel(workspace: Workspace, threadId: string | null, target: CancelQueuedMessage) {
      const { index, entry } = findQueuedMessage(workspace, threadId, target);
      const storage = journalFor(workspace);
      if (storage)
        requireQueueWrite(
          storage.remove(entry.origin.workspacePath, entry.origin.threadId, entry.id),
        );
      liveDurableRows.delete(entry);
      queue.splice(index, 1);
      return { cancelled: true } as const;
    },
    edit(workspace: Workspace, activeThreadId: string | null, target: EditQueuedMessage) {
      const { index, entry } = findQueuedMessage(workspace, activeThreadId, target);
      const { workspacePath, threadId } = entry.origin;
      const storage = journalFor(workspace);
      if (target.action === "edit") {
        const { text } = target;
        if (
          typeof text !== "string" ||
          (!text.trim() && !entry.images.length && !entry.attachments?.length)
        )
          throw new Error("排队消息必须包含文字、图片或文件。");
        if (text === entry.text) throw new Error("排队消息的文字未更改。");
        const change = { action: target.action, text };
        if (storage) requireQueueWrite(storage.update(workspacePath, threadId, entry.id, change));
        computerRows.delete(entry);
        entry.text = text;
      } else {
        if (target.action !== "up" && target.action !== "down")
          throw new Error("排队消息操作无效。");
        const nextIndex = index + (target.action === "up" ? -1 : 1);
        const neighbor = queue[nextIndex];
        if (!neighbor) throw new Error("这条消息无法再向该方向移动。");
        const change = { action: target.action, move: target.action };
        if (storage) requireQueueWrite(storage.update(workspacePath, threadId, entry.id, change));
        queue[index] = neighbor;
        queue[nextIndex] = entry;
      }
      return { updated: true } as const;
    },
    listRecovered(owner: Workspace, threadId: string): DurableQueueRow[] {
      const storage = journalFor(owner);
      const liveIds = new Set(liveRows(owner.path, threadId).map(({ id }) => id));
      return storage?.list(owner.path, threadId).filter(({ id }) => !liveIds.has(id)) ?? [];
    },
    removeRecovered(owner: Workspace, threadId: string, id: string) {
      if (!validQueueId(id) || liveRows(owner.path, threadId).some((row) => row.id === id))
        throw new Error("无法删除正在排队或发送的消息。");
      const storage = journalFor(owner);
      if (!storage?.list(owner.path, threadId).some((row) => row.id === id))
        throw new Error("暂停消息已不存在。");
      requireQueueWrite(storage.remove(owner.path, threadId, id));
      return { removed: true } as const;
    },
    reserveRecovered(
      workspace: Workspace,
      threadId: string,
      recoveredQueueId: string,
      text: string,
      images: string[],
      turnOptions?: TurnOptions,
      attachments?: ComposerFileAttachment[],
    ) {
      const storage = journalFor(workspace);
      const row = storage
        ? liveRows(workspace.path, threadId).some(({ id }) => id === recoveredQueueId)
          ? undefined
          : storage.list(workspace.path, threadId).find(({ id }) => id === recoveredQueueId)
        : volatilePaused.get(recoveredQueueId);
      if (
        !row ||
        row.origin.workspacePath !== workspace.path ||
        row.origin.threadId !== threadId ||
        !matchesQueuePayload(row, text, images, turnOptions, attachments)
      )
        throw new Error("暂停消息不存在、已开始发送或内容已更改。");
      if (storage && journalDir) liveDurableRows.set(row, journalDir);
      return row;
    },
    prepareDispatch(workspace: Workspace, row: DurableQueueRow) {
      let claimed: DurableQueueRow | undefined;
      let storage: ReturnType<typeof journalFor>;
      return {
        claim() {
          const { threadId } = row.origin;
          storage = journalFor(workspace);
          if (storage) {
            // Keep the durable row paused on failures before engine readiness. Once
            // turn/start might have been written, no retry or restoration is safe.
            const persisted = storage
              .list(workspace.path, threadId)
              .find(({ id }) => id === row.id);
            if (!matchesQueueRow(persisted, row)) throw new Error("暂停消息已失效，未发送消息。");
            claimed = storage.take(workspace.path, threadId, row.id) ?? undefined;
            if (!matchesQueueRow(claimed, row)) throw new Error("暂停消息已失效，未发送消息。");
          }
        },
        finishClaim(isFollowUp: boolean) {
          if (!isFollowUp && !storage) volatilePaused.delete(row.id);
          liveDurableRows.delete(row);
        },
        rollback(keepVolatile: boolean) {
          try {
            if (claimed && storage) requireQueueWrite(storage.put(claimed));
          } catch {
            return false;
          } finally {
            liveDurableRows.delete(row);
          }
          if (keepVolatile && (!journalDir || workspace.kind === "projectless"))
            volatilePaused.set(row.id, row);
          return true;
        },
      };
    },
  };
}
