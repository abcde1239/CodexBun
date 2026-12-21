import {
  mobileMessageAttachmentMaxCount,
  mobileChatPromptLimit,
  type Line,
  type MobileAttachmentPreparation,
  type MobileMessageAttachment,
  type TimelineLine,
} from "@codexbun/mobile-protocol/chats";
import type { RestoredTurn } from "@shared/conversation/conversation.ts";
import type { AttachmentPreparation } from "@shared/composer/attachmentInput.ts";
import {
  readExecutionDisplayDuration,
  type ReadLoadedExecution,
} from "../../orchestration/execution/executionRecord.ts";
import {
  composerAttachmentHistoryPath,
  composerAttachmentHistoryText,
} from "../../codex/turns/composerAttachments.ts";
import type { ComposerResourceInput } from "../../codex/resources/composerResources.ts";
import { historyBrowseIdentity } from "../../codex/threads/history.ts";
import { fingerprint } from "./operationReceipts.ts";
import { MobileTranscript } from "./transcript.ts";
import { mobileAnsweredQuestion } from "./answeredQuestions.ts";
import {
  attachmentMetadata,
  type AttachmentContent,
  type AttachmentPreviewSource,
  type TimelineAttachment,
} from "./attachmentPreviews.ts";

function mobilePreparation(
  preparation: AttachmentPreparation | undefined,
): MobileAttachmentPreparation | undefined {
  if (!preparation) return;
  if (preparation.kind !== "excerpt") return { kind: preparation.kind };
  const range = preparation.range;
  return {
    kind: "excerpt",
    range:
      range.kind === "xlsx"
        ? { kind: range.kind, sheet: range.sheet }
        : { kind: range.kind, page: range.page },
  };
}

type ReadCompletedDuration = (turn: RestoredTurn) => number | undefined;

export function loadedTimelineDuration(
  workspacePath: string,
  read: ReadLoadedExecution,
): ReadCompletedDuration {
  return (turn) => {
    if (turn.liveReviewRequestId || !turn.turnId) return;
    const target = { workspacePath, threadId: turn.threadId, turnId: turn.turnId };
    return readExecutionDisplayDuration(read(target), target, "completed");
  };
}

function turnLines(
  turn: RestoredTurn,
  editKey: ((turn: RestoredTurn) => string | undefined) | undefined,
  browse: ((input: ComposerResourceInput) => string) | undefined,
  attachment: TimelineAttachment,
  readDuration?: ReadCompletedDuration,
) {
  const transcript = new MobileTranscript(turn.threadId, turn.turnId, attachment);
  for (const event of turn.events) transcript.observe(event);
  const lines = transcript.lines(
    "history",
    false,
    turn.status === "completed" ? (turn.durationMs ?? readDuration?.(turn)) : undefined,
    turn.status === "interrupted",
  );
  if (turn.answeredQuestions?.length) {
    const ids = new Set(lines.map(({ id }) => id));
    const missing = turn.answeredQuestions.slice(-24).flatMap((answer) => {
      const row = mobileAnsweredQuestion(turn.threadId, turn.turnId, answer);
      if (!row || ids.has(row.id)) return [];
      ids.add(row.id);
      return [row];
    });
    // A restored turn may only carry the answer metadata, not the original close event.
    const finalReply = lines.findLastIndex((line) => line.role === "assistant" && !!line.text);
    lines.splice(finalReply < 0 ? lines.length : finalReply, 0, ...missing);
  }
  const offsets = [0, ...(turn.promptBreaks ?? [])];
  for (let i = offsets.length - 1; i >= 0; i--) {
    const start = offsets[i];
    const end = offsets[i + 1] === undefined ? turn.prompt.length : offsets[i + 1] - 1;
    const prompt = turn.prompt.slice(start, end);
    // Longer desktop-only prompts are previews, never replacement drafts.
    const cut =
      prompt.length > mobileChatPromptLimit &&
      (prompt.codePointAt(mobileChatPromptLimit - 1) ?? 0) > 0xffff
        ? mobileChatPromptLimit - 1
        : mobileChatPromptLimit;
    const attachments = [
      ...(turn.imageAttachments ?? [])
        .filter((entry) => (entry.messageIndex ?? 0) === i)
        .map(({ name, url }) => ({
          name,
          content: url ? { imageUrl: url } : undefined,
          preparation: undefined,
        })),
      ...(turn.fileAttachments ?? [])
        .filter((entry) => (entry.messageIndex ?? 0) === i)
        .map((entry) => {
          const text = composerAttachmentHistoryText.get(entry);
          const documentPath = composerAttachmentHistoryPath.get(entry);
          return {
            name: entry.name,
            preparation: mobilePreparation(entry.preparation),
            content: text !== undefined ? { text } : documentPath ? { documentPath } : undefined,
          };
        }),
    ]
      .slice(0, mobileMessageAttachmentMaxCount)
      .map(({ name, content, preparation }) => {
        const entry = attachment(name, content);
        // Preserve object identity for the page's preview lookup.
        if (preparation) entry.preparation = preparation;
        return entry;
      });
    if (!prompt && !attachments.length) continue;
    const labels = turn.resourceLabels?.filter((label) =>
      label.start === undefined
        ? i === 0
        : label.start >= start && label.start + 1 + label.name.length <= Math.min(end, start + cut),
    );
    lines.unshift({
      role: "user",
      id: fingerprint([turn.threadId, turn.turnId, "user", i]).slice(0, 24),
      text: prompt.slice(0, cut),
      ...(attachments.length && { attachments }),
      ...(labels?.length && {
        resourceLabels: labels.map((label) => {
          const { kind, name, start } = label;
          const identity = historyBrowseIdentity.get(label);
          return {
            kind,
            name,
            ...(start !== undefined && { start: start - offsets[i] }),
            ...(browse && identity && { browseHandle: browse(identity) }),
          };
        }),
      }),
      ...(prompt.length <= cut && editKey && offsets.length === 1 && { editKey: editKey(turn) }),
      ...(prompt.length > cut && { truncated: true as const }),
    });
  }
  return lines;
}

// Tickets can have been issued by any history page or by the live transcript.
// Let the same projection enumerate candidates without filling the preview cache.
export function findTimelineAttachment(
  turns: RestoredTurn[],
  thread: string,
  deadline: number,
  match: (
    attachment: MobileMessageAttachment,
    content: AttachmentContent,
  ) => AttachmentPreviewSource | undefined,
) {
  let remainingWork = 50_000;
  let remainingContent = 64 * 1024 * 1024;
  let result: AttachmentPreviewSource | undefined;
  function checkBudget() {
    if (performance.now() >= deadline || remainingWork < 0 || remainingContent < 0)
      throw new Error("rejected");
  }
  const describe: TimelineAttachment = (name, content) => {
    const attachment = attachmentMetadata(name, content);
    if (content && !result) {
      remainingContent -=
        "text" in content
          ? Buffer.byteLength(content.text)
          : "imageUrl" in content
            ? content.imageUrl.length
            : content.documentPath.length;
      checkBudget();
      result = match(attachment, content);
    }
    return attachment;
  };
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    const attachmentCount =
      (turn.imageAttachments?.length ?? 0) + (turn.fileAttachments?.length ?? 0);
    const messages = 1 + (turn.promptBreaks?.length ?? 0);
    remainingWork -=
      turn.events.length + messages * (1 + attachmentCount + (turn.resourceLabels?.length ?? 0));
    checkBudget();
    if (turn.threadId !== thread) continue;
    if (!attachmentCount && !turn.events.some((event) => event.type === "generatedArtifact"))
      continue;
    turnLines(turn, undefined, undefined, describe);
    if (result) return result;
  }
}

export function timelinePage(
  turns: RestoredTurn[],
  editKey?: (turn: RestoredTurn) => string | undefined,
  before?: unknown,
  sign?: (turn: RestoredTurn, offset: number) => string,
  browse?: (input: ComposerResourceInput) => string,
  attachment = attachmentMetadata,
  readDuration?: ReadCompletedDuration,
) {
  let index = turns.length - 1;
  let end: number | undefined;
  if (before !== undefined) {
    if (typeof before !== "string" || !/^\d{1,10}\.\d{1,10}\.[a-f0-9-]{36}$/.test(before))
      throw Error("无效的历史分页。");
    const [position, offset, receipt] = before.split(".");
    index = Number(position);
    end = Number(offset);
    if (!turns[index] || sign?.(turns[index], end) !== receipt) throw Error("历史已变化，请刷新。");
  }
  const lines: TimelineLine[] = [];
  let remainingText = 24 * 4000;
  const previews = new WeakMap<MobileMessageAttachment, AttachmentContent>();
  const describe: TimelineAttachment = (name, content) => {
    const entry = attachmentMetadata(name, content);
    if (content) previews.set(entry, content);
    return entry;
  };
  for (; index >= 0; index--) {
    const turn = turns[index];
    const items = turnLines(turn, editKey, browse, describe, readDuration);
    const limit = end ?? items.length;
    if (limit > items.length) throw Error("历史已变化，请刷新。");
    let start = Math.max(0, limit - (24 - lines.length));
    // Preserve the previous page text budget. Only split if the caller can resume.
    if (sign) {
      for (let i = limit - 1; i >= start; i--) {
        if (items[i].text.length > remainingText) {
          start = i + 1;
          break;
        }
        remainingText -= items[i].text.length;
      }
    }
    lines.unshift(
      ...items.slice(start, limit).map((row) => {
        if ((row.role !== "user" && row.role !== "assistant") || !row.attachments?.length)
          return row;
        return {
          ...row,
          attachments: row.attachments.map((entry) => {
            const content = previews.get(entry);
            if (!content) return entry;
            const described = attachment(entry.name, content);
            return entry.preparation ? { ...described, preparation: entry.preparation } : described;
          }),
        };
      }),
    );
    if (start > 0 && sign) return { lines, before: [index, start, sign(turn, start)].join(".") };
    if (lines.length === 24 && (!sign || !index)) break;
    end = undefined;
  }
  return { lines };
}

export function recentText(turns: RestoredTurn[]): Line[] {
  const lines: Line[] = [];
  for (const t of turns.slice(-12)) {
    // Legacy history still returns a plain text window. Only add prepared file
    // metadata, without issuing tickets or inspecting content on this path.
    const attachments = t.fileAttachments
      ?.slice(0, mobileMessageAttachmentMaxCount)
      .flatMap(({ name, preparation }) => {
        const evidence = mobilePreparation(preparation);
        return evidence ? [{ ...attachmentMetadata(name), preparation: evidence }] : [];
      });
    if (t.prompt || attachments?.length)
      lines.push({
        role: "user",
        text: t.prompt.slice(0, 4000),
        ...(attachments?.length && { attachments }),
      });
    for (const e of t.events)
      if (e.type === "message" && e.text && e.threadId === t.threadId && e.turnId === t.turnId)
        lines.push({ role: "assistant", text: e.text.slice(0, 4000) });
  }
  return lines.slice(-24);
}
