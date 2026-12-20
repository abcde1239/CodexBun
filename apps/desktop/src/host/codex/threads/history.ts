import { exposeHistoryBrowse } from "./historyBrowse.ts";
import type { ChildThreadsCreatedEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
import { resourceKindNames, type ResourceLabel } from "@shared/resources/resourceLabels.ts";
import { editableUserText } from "../turns/editResend.ts";
import { readChildCompletion, readChildThreadsCreated } from "../events/childThreadsCreated.ts";
import { readCollabActivityEvent } from "../events/collabActivity.ts";
import { readCommandEvent } from "../events/commandExecution.ts";
import { readFileChangeEvent } from "../events/fileChange.ts";
import { readMcpToolCallEvent } from "../events/mcpToolCall.ts";
import { readAgentMessagePhase } from "../events/agentMessage.ts";
import { readContextCompactionEvent } from "../events/contextCompaction.ts";
import { readToolDetail } from "../events/toolDetails.ts";
import { readPluginMentionId } from "../resources/pluginMention.ts";
import {
  artifactBudget,
  readGeneratedArtifact,
  type ArtifactReceipts,
} from "../turns/generatedArtifact.ts";
import { readTurnDurationMs } from "@shared/conversation/turnDuration.ts";
import { readTurnStartedAtMs } from "../turns/turnTiming.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import { isAttachmentName } from "@shared/composer/attachmentInput.ts";
import {
  composerAttachmentHistoryText,
  composerAttachmentHistoryPath,
  readComposerAttachmentAppendix,
} from "../turns/composerAttachments.ts";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function claimItemId(ids: Set<string>, id: unknown): asserts id is string {
  if (typeof id !== "string" || !id.trim() || ids.has(id))
    throw new Error("Invalid or duplicate item ID in thread/resume history");
  ids.add(id);
}

const MAX_RESOURCE_LABELS = 16;
const MAX_RESOURCE_NAME_LENGTH = 96;
const resourceName = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+()&-]*$/u;
const qualifiedSkillName = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*:[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;
// Match discovery's reserved schemes and Windows drive prefixes (including drive-relative paths).
const reservedSkillPrefix =
  /^(?:[a-z]|https?|file|data|blob|ftp|ssh|mailto|urn|javascript|app|plugin|mcp):/i;
const appReference = /^app:\/\/[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;

function validName(name: unknown, skill: boolean): name is string {
  return (
    typeof name === "string" &&
    name.length <= MAX_RESOURCE_NAME_LENGTH &&
    name.trim() === name &&
    !/\p{Default_Ignorable_Code_Point}/u.test(name) &&
    (resourceName.test(name) ||
      (skill && qualifiedSkillName.test(name) && !reservedSkillPrefix.test(name)))
  );
}

export const historyBrowseIdentity = new WeakMap<
  ResourceLabel,
  { kind: "skills" | "plugins"; name: string; path: string }
>();

function readResourceLabel(input: Record<string, unknown>): ResourceLabel | undefined {
  const { type, name, path } = input;
  if (!validName(name, type === "skill") || typeof path !== "string") return;
  if (type === "skill" && path.trim()) return { kind: "skills", name };
  if (type === "mention") {
    if (appReference.test(path)) return { kind: "apps", name };
    if (readPluginMentionId(path)) return { kind: "plugins", name };
  }
}

// Legacy Codex history can retain text_elements while eliding typed resource inputs.
// A display span must describe the exact bytes in the prompt. It never grants a handle.
function inlineResourceLabels(text: string, elements: unknown, base: number) {
  const labels: ResourceLabel[] = [];
  if (!Array.isArray(elements) || !elements.length) return labels;
  const bytes = Buffer.from(text);
  let byteCursor = 0;
  let cursor = base;
  for (const element of elements) {
    if (!record(element) || !record(element.byteRange) || typeof element.placeholder !== "string")
      continue;
    const { start, end } = element.byteRange;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < byteCursor ||
      end <= start ||
      end > bytes.length ||
      end - start > 1 + MAX_RESOURCE_NAME_LENGTH * 4
    )
      continue;
    const token = bytes.toString("utf8", start, end);
    if (!token.startsWith("@")) continue;
    const name = token.slice(1);
    const kind = (Object.keys(resourceKindNames) as ResourceLabel["kind"][]).find(
      (key) => element.placeholder === resourceKindNames[key] + "：" + token,
    );
    if (!kind || !validName(name, kind === "skills")) continue;
    cursor += bytes.toString("utf8", byteCursor, start).length;
    labels.push({ kind, name, start: cursor });
    cursor += token.length;
    byteCursor = end;
    if (labels.length === MAX_RESOURCE_LABELS) break;
  }
  return labels;
}

function bindHistoryBrowse(
  labels: ResourceLabel[],
  inputs: Array<{ label: ResourceLabel; path: string; item: object }>,
  groups: WeakMap<ResourceLabel, object>,
  workspace?: string,
) {
  const expanded: ResourceLabel[] = [];
  for (const label of labels) {
    expanded.push(label);
    if (label.kind === "apps") continue;
    const { kind, name } = label;
    const matching = labels.filter((entry) => entry.kind === kind && entry.name === name);
    if (matching[0] !== label) continue;
    const typed = inputs.filter(({ label }) => label.kind === kind && label.name === name);
    const paths = [...new Set(typed.map(({ path }) => path))];
    if (
      matching.length === 1 &&
      paths.length === 1 &&
      (label.start === undefined || typed.some(({ item }) => groups.get(label) === item))
    ) {
      const input = { kind, name, path: paths[0]! };
      historyBrowseIdentity.set(label, input);
      if (workspace) label.browseHandle = exposeHistoryBrowse(workspace, input);
    } else if (workspace && paths.length) {
      // A display span cannot identify one of several same-named inputs.
      if (label.start === undefined) expanded.pop();
      for (const path of paths.slice(0, MAX_RESOURCE_LABELS - expanded.length)) {
        const input = { kind, name, path };
        const bound = { kind, name, browseHandle: exposeHistoryBrowse(workspace, input) };
        historyBrowseIdentity.set(bound, input);
        expanded.push(bound);
      }
    }
  }
  return expanded.slice(0, MAX_RESOURCE_LABELS);
}

const historyChildCompletions = new WeakMap<
  ChildThreadsCreatedEvent,
  Readonly<NonNullable<ReturnType<typeof readChildCompletion>>>
>();

// Host-only evidence on the original spawn object, never an event in the
// serialized snapshot or live feed. No completion evidence means unknown.
export function readHistoryChildCompletion(spawn: ChildThreadsCreatedEvent) {
  return historyChildCompletions.get(spawn);
}

// Project durable item snapshots into display data only. Never route them through
// the live notification handler: it also owns approval keys and turn lifetimes.
export function readHistory(
  threadId: string,
  turns: unknown,
  context?: {
    workspace: string;
    artifactReceipts?: ArtifactReceipts;
    includeV2ChildSpawns?: false;
  },
): RestoredTurn[] {
  if (!Array.isArray(turns)) throw new Error("Missing thread/resume history");
  const turnIds = new Set<string>();
  const budget = artifactBudget();
  const restored = turns.map((turn: unknown): RestoredTurn => {
    if (!record(turn) || typeof turn.id !== "string" || !turn.id.trim() || turnIds.has(turn.id))
      throw new Error("Invalid or duplicate turn ID in thread/resume history");
    const { id: turnId, status, items } = turn;
    turnIds.add(turnId);
    // Legacy wire turns without itemsView default to full in the pinned protocol.
    if (!Array.isArray(items) || (turn.itemsView !== undefined && turn.itemsView !== "full"))
      throw new Error("Missing full turn items in thread/resume history");
    const prompts: string[] = [];
    let promptLength = 0;
    const promptBreaks: number[] = [];
    const promptEventOffsets: number[] = [];
    const resourceLabels: ResourceLabel[] = [];
    const browseIdentities: Array<{ label: ResourceLabel; path: string; item: object }> = [];
    const inlineGroups = new WeakMap<ResourceLabel, object>();
    let imageCount = 0;
    const imageAttachments: NonNullable<RestoredTurn["imageAttachments"]> = [];
    const fileAttachments: NonNullable<RestoredTurn["fileAttachments"]> = [];
    const events: RestoredTurn["events"] = [];
    const ids = new Set<string>();
    const artifactIds = new Set<string>();
    let v2Spawns: Map<string, ChildThreadsCreatedEvent> | undefined;
    let v2CompletionIds: Set<string> | undefined;
    for (const item of items as unknown[]) {
      if (!record(item)) throw new Error("Invalid item in thread/resume history");
      const { id, type } = item;
      const toolDetail = readToolDetail(
        item.status === "inProgress" ? "item/started" : "item/completed",
        { item },
        threadId,
        turnId,
        context?.workspace,
      );
      if (toolDetail) {
        claimItemId(ids, id);
        events.push(toolDetail);
        continue;
      }
      if (type === "imageGeneration") {
        // History only rebinds a prior live receipt. Never grant from savedPath or fileId.
        if (!context?.artifactReceipts || typeof id !== "string" || artifactIds.has(id)) continue;
        const artifact = readGeneratedArtifact(item, threadId, turnId, budget);
        if (artifact && context.artifactReceipts.matches(context.workspace, artifact)) {
          artifactIds.add(id);
          events.push(artifact.event);
        }
        continue;
      }
      if (type === "subAgentActivity") {
        if (context?.includeV2ChildSpawns === false) continue;
        const spawn = readChildThreadsCreated(item, threadId, turnId);
        if (spawn) {
          const child = spawn.childThreadIds[0];
          v2Spawns ??= new Map();
          if (!v2Spawns.has(child)) {
            v2Spawns.set(child, spawn);
            events.push(spawn);
          }
        } else {
          const completion = readChildCompletion(item, threadId, turnId);
          if (!completion || v2CompletionIds?.has(completion.itemId)) continue;
          (v2CompletionIds ??= new Set()).add(completion.itemId);
          const child = completion.childThreadId.toLowerCase();
          // The enclosing snapshot owns the parent and turn; only an already
          // observed V2 spawn in this turn can corroborate the completion.
          const prior = v2Spawns?.get(child);
          if (prior && !historyChildCompletions.has(prior))
            historyChildCompletions.set(prior, { ...completion, childThreadId: child });
        }
        continue;
      }
      const collab =
        type === "collabAgentToolCall"
          ? (readCollabActivityEvent(item, threadId, turnId) ??
            readChildThreadsCreated(item, threadId, turnId))
          : undefined;
      if (
        type !== "collabAgentToolCall" &&
        type !== "userMessage" &&
        type !== "agentMessage" &&
        type !== "plan" &&
        type !== "commandExecution" &&
        type !== "fileChange" &&
        type !== "mcpToolCall" &&
        type !== "contextCompaction"
      )
        continue;
      if (type === "collabAgentToolCall" && !collab) continue;
      claimItemId(ids, id);
      if (collab) events.push(collab);
      else if (type === "userMessage") {
        if (!Array.isArray(item.content))
          throw new Error("Missing user message content in thread/resume history");
        const messageIndex = prompts.length;
        const placement = messageIndex ? { messageIndex } : {};
        const fragments: string[] = [];
        const messageOffset = promptLength + (messageIndex ? 1 : 0);
        let fragmentOffset = messageOffset;
        const firstImage = imageCount;
        const firstFile = fileAttachments.length;
        for (const input of item.content as unknown[]) {
          if (!record(input)) continue;
          if (input.type === "image" || input.type === "localImage") {
            const index = imageCount++;
            let url: string | undefined;
            try {
              if (input.type === "image") url = validateImageInputs([input.url])[0];
            } catch {
              /* Remote or malformed images are loaded only by the host's explicit attachment action. */
            }
            imageAttachments.push({
              index,
              ...placement,
              name: historicalImageName(input, index),
              ...(url ? { url } : {}),
            });
          } else if (input.type === "text" && typeof input.text === "string") {
            const { text, files } = readComposerAttachmentAppendix(input.text, input.text_elements);
            for (const { name, preparation, preview, documentPath } of files) {
              const file = {
                name,
                index: fileAttachments.length,
                ...placement,
                ...(preparation && { preparation }),
              };
              if (preview !== undefined) composerAttachmentHistoryText.set(file, preview);
              if (documentPath) composerAttachmentHistoryPath.set(file, documentPath);
              fileAttachments.push(file);
            }
            if (fragments.length) fragmentOffset++;
            for (const label of inlineResourceLabels(text, input.text_elements, fragmentOffset)) {
              if (resourceLabels.length < MAX_RESOURCE_LABELS) {
                inlineGroups.set(label, item);
                resourceLabels.push(label);
              }
            }
            fragments.push(text);
            fragmentOffset += text.length;
          } else if (
            (input.type === "skill" || input.type === "mention") &&
            resourceLabels.length < MAX_RESOURCE_LABELS
          ) {
            const label = readResourceLabel(input);
            if (!label) continue;
            if (
              label.kind !== "apps" &&
              typeof input.path === "string" &&
              input.path.length <= 4096
            )
              browseIdentities.push({ label, path: input.path, item });
            if (
              !resourceLabels.some(({ kind, name }) => kind === label.kind && name === label.name)
            )
              resourceLabels.push(label);
          }
        }
        if (fragments.length || imageCount !== firstImage || fileAttachments.length !== firstFile) {
          if (messageIndex) {
            promptBreaks.push(messageOffset);
            promptEventOffsets.push(events.length);
          }
          prompts.push(fragments.join("\n"));
          promptLength = fragmentOffset;
        }
      } else if (type === "plan") {
        if (typeof item.text === "string")
          events.push({ type: "plan", threadId, turnId, itemId: id, text: item.text });
      } else if (type === "agentMessage") {
        if (typeof item.text !== "string")
          throw new Error("Missing agent message text in thread/resume history");
        if (
          record(item.moderation) &&
          (item.moderation.moderated === true ||
            (record(item.moderation.display) && item.moderation.display.mode !== "show"))
        )
          continue;
        events.push({
          type: "message",
          threadId,
          turnId,
          itemId: id,
          text: item.text,
          ...readAgentMessagePhase(item.phase),
        });
      } else if (type === "contextCompaction") {
        const event = readContextCompactionEvent(item, threadId, turnId);
        if (event) events.push(event);
      } else if (type === "mcpToolCall") {
        const event = readMcpToolCallEvent(item, threadId, turnId);
        if (event) events.push(event);
      } else {
        const method = item.status === "inProgress" ? "item/started" : "item/completed";
        const params = { item: { ...item, id, type } };
        const event =
          readCommandEvent(method, params, threadId, turnId, context?.workspace) ??
          readFileChangeEvent(method, params, threadId, turnId);
        if (!event) throw new Error("Invalid display item in thread/resume history");
        events.push(event);
      }
    }
    const terminalStatus =
      status === "completed" || status === "failed" || status === "interrupted"
        ? status
        : undefined;
    const durationMs =
      terminalStatus === undefined ? undefined : readTurnDurationMs(turn.durationMs);
    const startedAtMs = readTurnStartedAtMs(turn.startedAt);
    return {
      threadId,
      turnId,
      ...(terminalStatus && editableUserText(items)?.trim()
        ? { editablePrompt: true as const }
        : {}),
      prompt: prompts.join("\n"),
      ...(promptBreaks.length && { promptBreaks, promptEventOffsets }),
      ...(imageCount > 0 ? { imageCount } : {}),
      ...(imageAttachments.length ? { imageAttachments } : {}),
      ...(fileAttachments.length ? { fileAttachments } : {}),
      ...(resourceLabels.length > 0
        ? {
            resourceLabels: bindHistoryBrowse(
              resourceLabels,
              browseIdentities,
              inlineGroups,
              context?.workspace,
            ),
          }
        : {}),
      status: terminalStatus ?? "unknown",
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(startedAtMs === undefined ? {} : { startedAtMs }),
      events,
    };
  });
  if (context?.artifactReceipts?.answeredQuestions && restored.length) {
    try {
      const summaries = context.artifactReceipts.answeredQuestions.read(
        context.workspace,
        threadId,
        turnIds,
      );
      for (const turn of restored) {
        const questions = summaries.get(turn.turnId);
        if (questions?.length) turn.answeredQuestions = questions;
      }
    } catch {
      // Core history remains available if the optional receipt store is unavailable.
    }
  }
  if (context?.artifactReceipts?.computerApprovals && restored.length) {
    for (const event of context.artifactReceipts.computerApprovals.read(
      context.workspace,
      threadId,
      turnIds,
    )) {
      restored.find((turn) => turn.turnId === event.turnId)?.events.push(event);
    }
  }
  return restored;
}

function historicalImageName(input: Record<string, unknown>, index: number) {
  const name =
    input.type === "localImage" && typeof input.path === "string"
      ? input.path.split(/[\\/]/).at(-1)
      : undefined;
  return isAttachmentName(name) ? name : `附件 ${index + 1}`;
}
