import { isComputerApprovalReceipt } from "@codexbun/mobile-protocol/computerApproval";
import { computerApprovalReceiptLabel } from "@codexbun/presentation/computerApproval";
import { createHash } from "node:crypto";
import { projectCheckEvidence, sameCheckRef } from "@codexbun/presentation/checks";
import { mobileCheckChangeLimit, type MobileProjectCheck } from "@codexbun/mobile-protocol/checks";
import { collabLabels } from "@codexbun/presentation";
import type { MobileMessageAttachment, TimelineLine } from "@codexbun/mobile-protocol/chats";
import type { ConversationEvent } from "../../../shared/conversation/conversation.ts";
import {
  checkedFilesChanged,
  isItemEvent,
  reconcileItem,
  type ChatItem,
} from "../../../shared/conversation/timelineItems.ts";
import { attachmentMetadata, type TimelineAttachment } from "./attachmentPreviews.ts";
import { mobileAnsweredQuestion } from "./answeredQuestions.ts";

// The original tool path stays in the host and is never serialized with a timeline row.
export const imageViewTargets = new WeakMap<TimelineLine, string>();

function timelineId(
  thread: string,
  turn: string,
  kind: string,
  subKind: string,
  item: string | undefined,
) {
  return createHash("sha256")
    .update(JSON.stringify([thread, turn, kind, subKind, item]))
    .digest("hex")
    .slice(0, 24);
}

// Keep the desktop reducer's item ordering and terminal-event semantics. Only the
// bounded, displayable fields below cross the device boundary.
export class MobileTranscript {
  private items: ChatItem[] = [];
  private readonly itemOrder = new WeakMap<ChatItem, number>();
  private readonly answers = new Map<string, { order: number; row: TimelineLine }>();
  private nextOrder = 0;
  private fileCounts = new WeakMap<ChatItem, number>();
  private artifacts = new WeakMap<ChatItem, MobileMessageAttachment>();
  private readonly thread: string;
  private readonly turn: string;
  private readonly attachment: TimelineAttachment;
  constructor(thread: string, turn: string, attachment: TimelineAttachment = attachmentMetadata) {
    this.thread = thread;
    this.turn = turn;
    this.attachment = attachment;
  }

  observe(event: ConversationEvent) {
    if (
      event.type === "commandApprovalClosed" &&
      event.threadId === this.thread &&
      event.turnId === this.turn &&
      isComputerApprovalReceipt(event.computerApprovalReceipt)
    ) {
      const receipt = event.computerApprovalReceipt;
      const id = createHash("sha256")
        .update(JSON.stringify([this.thread, this.turn, "computerApproval", event.itemId]))
        .digest("hex")
        .slice(0, 24);
      if (this.answers.has(id)) return false;
      this.answers.set(id, {
        order: this.nextOrder++,
        row: {
          id,
          role: "activity",
          kind: "tool",
          status: receipt.decision === "approved" ? "completed" : "declined",
          computerApprovalReceipt: receipt,
          text: computerApprovalReceiptLabel(receipt).slice(0, 200),
        },
      });
      if (this.answers.size > 24) this.answers.delete(this.answers.keys().next().value!);
      return true;
    }
    if (event.type === "planQuestionClosed") {
      if (
        event.threadId !== this.thread ||
        event.turnId !== this.turn ||
        !event.answered ||
        event.answered.itemId !== event.itemId
      )
        return false;
      const row = mobileAnsweredQuestion(this.thread, this.turn, event.answered);
      if (!row || this.answers.has(row.id)) return false;
      this.answers.set(row.id, { order: this.nextOrder++, row });
      if (this.answers.size > 24) this.answers.delete(this.answers.keys().next().value!);
      return true;
    }
    if (
      !isItemEvent(event) ||
      event.threadId !== this.thread ||
      event.turnId !== this.turn ||
      event.type === "contextCompaction" ||
      (event.type === "toolDetail" && event.toolType !== "imageView") ||
      (event.type === "delta" && event.text === "" && event.phase !== undefined)
    )
      return false;
    // Materialize matching refs before stripping file paths and diffs for transport.
    const checksChanged =
      event.type === "fileChange" ? checkedFilesChanged(this.items, event) : undefined;
    // The preview cache owns the bytes. Operation snapshots retain only the link.
    const safe =
      event.type === "generatedArtifact"
        ? { ...event, base64: "" }
        : event.type === "fileChange"
          ? { ...event, changes: [], ...(checksChanged?.length ? { checksChanged } : {}) }
          : event;
    const updated = reconcileItem(this.items, safe);
    if (updated === this.items) return false;
    const changed = updated.findIndex((row, i) => row !== this.items[i]);
    const item = updated[changed];
    if (item) {
      const previous = this.items[changed];
      this.itemOrder.set(item, (previous && this.itemOrder.get(previous)) ?? this.nextOrder++);
      if (event.type === "generatedArtifact" && item.kind === "generatedArtifact") {
        this.artifacts.set(
          item,
          this.attachment(event.filename, { imageUrl: `data:image/png;base64,${event.base64}` }),
        );
      } else if (item.kind === "command") {
        item.output = item.output.slice(-1500);
        item.command = item.command.slice(0, 500);
        item.cwd = "";
        delete item.fileSourceLabels;
      } else if (item.kind === "reply") item.text = item.text.slice(0, 8001);
      else if (
        item.kind === "fileChange" &&
        event.type === "fileChange" &&
        item.itemId === event.itemId
      )
        this.fileCounts.set(item, event.changes.length);
    }
    this.items = updated.slice(-24);
    return true;
  }

  lines(
    source: "history" | "stream",
    pending = false,
    durationMs?: number,
    interrupted = false,
  ): TimelineLine[] {
    const textLimit = source === "stream" ? 8000 : 4000;
    const rows: TimelineLine[] = [];
    const commentary = new Set<TimelineLine>();
    let final: TimelineLine | undefined;
    let lastReply: TimelineLine | undefined;
    // Budget from the newest reply so early commentary cannot crowd out the answer.
    // The plain reply joins these same rows with a newline between nonempty texts.
    const limits = new Map<ChatItem, number>();
    if (source === "stream") {
      let remaining = textLimit;
      for (let i = this.items.length - 1; i >= 0 && remaining > 0; i--) {
        const item = this.items[i];
        if (item.kind !== "reply" || !item.text) continue;
        limits.set(item, remaining);
        remaining -= item.text.length + 1;
      }
    }
    const changed = this.items.flatMap((item) =>
      item.kind === "fileChange" ? (item.checksChanged ?? []) : [],
    );
    const commands = this.items.filter((i) => i.kind === "command");
    const visibleCommands = source === "stream" ? commands.slice(-6) : commands;
    const answers = [...this.answers.values()];
    let answer = 0;
    for (const item of this.items) {
      while (answer < answers.length && answers[answer].order < (this.itemOrder.get(item) ?? 0))
        rows.push(answers[answer++].row);
      const id = timelineId(
        this.thread,
        this.turn,
        item.kind,
        item.kind === "reply" && item.plan ? "plan" : "",
        item.itemId,
      );
      switch (item.kind) {
        case "generatedArtifact": {
          const attachment = this.artifacts.get(item);
          if (attachment) rows.push({ role: "assistant", id, text: "", attachments: [attachment] });
          break;
        }
        case "reply": {
          const text = item.text.slice(
            0,
            source === "stream" ? (limits.get(item) ?? 0) : textLimit,
          );
          if (text) {
            const reply: TimelineLine = {
              role: "assistant",
              id,
              text,
              ...(item.plan ? { plan: true } : {}),
              ...(text.length < item.text.length ? { truncated: true } : {}),
            };
            rows.push(reply);
            if (!item.plan) {
              if (item.phase === "final_answer") final ??= reply;
              else if (item.phase === "commentary") commentary.add(reply);
              else lastReply = reply;
            }
          }
          break;
        }
        case "command": {
          if (!visibleCommands.includes(item)) break;
          const ref = { threadId: this.thread, turnId: this.turn, itemId: item.itemId };
          const check =
            item.check && sameCheckRef(item.check, ref)
              ? projectCheckEvidence(item.check, {
                  interrupted: interrupted && !item.final,
                  changedAfter: changed.some((ref) => sameCheckRef(ref, item.check!)),
                })
              : undefined;
          const evidence: MobileProjectCheck | undefined = check
            ? {
                id: check.id,
                rowId: id,
                label: check.label,
                outcome: check.outcome,
                freshness: check.freshness,
                ...(check.scope ? { scope: check.scope } : {}),
                ...(check.counts ? { counts: check.counts } : {}),
              }
            : undefined;
          rows.push({
            role: "command",
            id,
            command: item.command,
            text: item.command,
            output: item.output,
            exitCode: item.exitCode,
            status: item.status,
            final: item.final,
            ...(evidence ? { check: evidence } : {}),
          });
          break;
        }
        case "fileChange":
        case "mcpToolCall":
        case "collabActivity": {
          const checkChanges =
            item.kind === "fileChange" && item.status === "completed" && item.final
              ? item.checksChanged
                  ?.filter((ref) => ref.threadId === this.thread && ref.turnId !== this.turn)
                  .slice(0, mobileCheckChangeLimit)
                  .map((ref) => timelineId(ref.threadId, ref.turnId, "command", "", ref.itemId))
              : undefined;
          rows.push({
            ...(checkChanges?.length && { checkChanges }),
            role: "activity",
            id,
            kind:
              item.kind === "fileChange" ? "file" : item.kind === "mcpToolCall" ? "tool" : "collab",
            text:
              item.kind === "fileChange"
                ? "变更 " + (this.fileCounts.get(item) ?? 0) + " 个文件"
                : item.kind === "collabActivity"
                  ? collabLabels[item.tool]
                  : (item.server + " / " + item.tool).slice(0, 200),
            status:
              item.status === "inProgress" && (!pending || item.final) ? "unknown" : item.status,
          });
          break;
        }
        case "toolDetail":
          if (item.toolType === "imageView") {
            const status = item.status;
            const row: TimelineLine = {
              role: "activity",
              id,
              kind: "tool",
              toolType: "imageView",
              text: "查看图片",
              status: status === "inProgress" && !pending ? "unknown" : status,
            };
            imageViewTargets.set(row, item.text);
            rows.push(row);
          }
      }
    }
    while (answer < answers.length) rows.push(answers[answer++].row);
    const visible = source === "stream" ? rows.slice(-24) : rows;
    const answerRow = final ?? lastReply;
    if (
      !pending &&
      durationMs !== undefined &&
      Number.isSafeInteger(durationMs) &&
      durationMs >= 0 &&
      answerRow?.id &&
      visible.includes(answerRow)
    ) {
      const work = { answer: answerRow.id, durationMs };
      answerRow.work = work;
      for (const row of visible) {
        if (row === answerRow) break;
        if (
          (row.role === "command" &&
            row.status === "completed" &&
            (row.exitCode === null || row.exitCode === 0)) ||
          (row.role === "activity" &&
            row.status === "completed" &&
            !row.toolType &&
            !row.answeredQuestion &&
            !row.computerApprovalReceipt &&
            row.kind !== "collab") ||
          (final && commentary.has(row))
        )
          row.work = { ...work, fold: true };
      }
    }
    return visible;
  }
}
