import {
  isMobileChatImageMimeType,
  type MobileChatAttachment,
  type MobileMessageAttachment,
  type Progress,
  type ResourceLabel,
  type TimelineLine,
  type TurnControl,
} from "@codexbun/mobile-protocol/chats";
import type { ComposerSelection } from "./composerEdit";
import type { DraftReference } from "../resources/ResourceMention";

type Draft = {
  text: string;
  references: DraftReference[];
  attachments: MobileChatAttachment[];
  selection: ComposerSelection;
  revision: number;
};

export type SubmittedPrompt = {
  op: string;
  text: string;
  resourceLabels?: ResourceLabel[];
  baseline: { id?: string; user: boolean; matches: boolean }[];
  attachments?: MobileMessageAttachment[];
  attachmentImages?: (string | undefined)[];
  followUp?: true;
};

type Send = {
  op: string;
  phase: "posting" | "dispatching" | "unknown" | "pending" | "final";
  unresolvedReceipt?: boolean;
  accepted?: boolean;
  started?: boolean;
  prompt?: SubmittedPrompt;
  draft?: Draft;
  clearedDraftRevision?: number;
  replacement?: { key: string; original: string; text: string; references?: DraftReference[] };
};

export type ThreadState = {
  queued?: Draft[];
  firstRevision?: number;
  draft: Draft;
  send?: Send;
  retryUnsent?: string;
  sendIssue?: string;
  receiptReleaseFailed?: boolean;
  restoreSelection?: ComposerSelection;
  terminalIssue?: string;
  failedReplacement?: string;
  prompts: SubmittedPrompt[];
  progress: Progress | null;
  syncRevision: number;
  control?: { op: string; command: TurnControl; busy: boolean };
};

function emptyDraft(revision = 0): Draft {
  return { text: "", references: [], attachments: [], selection: { start: 0, end: 0 }, revision };
}

export function clearDraft(draft: Draft, revision: number | undefined) {
  return draft.revision === revision ? emptyDraft(draft.revision + 1) : draft;
}

export function restoreDraft(draft: Draft, send: Send) {
  return send.draft && draft.revision === send.clearedDraftRevision
    ? { ...send.draft, revision: draft.revision + 1 }
    : draft;
}

function matchesPrompt(prompt: Pick<SubmittedPrompt, "text" | "attachments">, line: TimelineLine) {
  if (
    line.role !== "user" ||
    !(line.text === prompt.text || (line.truncated && prompt.text.startsWith(line.text)))
  )
    return false;
  const sent = prompt.attachments ?? [];
  const restored = line.attachments ?? [];
  if (sent.length !== restored.length) return false;
  const remaining = [...restored];
  // Restored inline images can have a generated name and the engine may group images together.
  return sent.every((item) => {
    const index = remaining.findIndex(
      (entry) =>
        (item.bytes === undefined || entry.bytes === undefined || item.bytes === entry.bytes) &&
        (isMobileChatImageMimeType(item.mimeType)
          ? entry.mimeType === item.mimeType
          : !isMobileChatImageMimeType(entry.mimeType) && entry.name === item.name),
    );
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

// Receipts can outlive the history cache. Never pin a page of tool results or attachments.
export function submittedPrompt(
  prompt: Omit<SubmittedPrompt, "baseline">,
  lines: TimelineLine[],
): SubmittedPrompt {
  return {
    ...prompt,
    baseline: lines.map((line) => ({
      id: line.id,
      user: line.role === "user",
      matches: matchesPrompt(prompt, line),
    })),
  };
}

export function outstandingPrompts(prompts: SubmittedPrompt[], lines: TimelineLine[]) {
  if (!prompts.length) return prompts;
  const ids = new Set(lines.flatMap((line) => (line.id ? [line.id] : [])));
  const matched = new Set<TimelineLine>();
  return prompts.filter((prompt) => {
    // Timeline user rows may be unkeyed. An earlier keyed row can survive pagination.
    const anchor = prompt.baseline.findLastIndex((line) => !!line.id && ids.has(line.id));
    const currentAnchor =
      anchor < 0 ? -1 : lines.findIndex((line) => line.id === prompt.baseline[anchor].id);
    if (prompt.followUp) {
      // Restored user messages can precede an assistant row that was already streaming at send time.
      const previousUsers = new Set(
        prompt.baseline.filter((line) => line.user).map((line) => line.id),
      );
      const ack = lines.find(
        (line) =>
          line.id &&
          !previousUsers.has(line.id) &&
          !matched.has(line) &&
          matchesPrompt(prompt, line),
      );
      if (ack) {
        matched.add(ack);
        return false;
      }
    }
    const oldMatches = prompt.baseline.slice(anchor + 1).filter((row) => row.matches).length;
    const row = lines
      .slice(currentAnchor + 1)
      .filter((line) => matchesPrompt(prompt, line))
      .find((line, index) => index >= oldMatches && !matched.has(line));
    if (row) matched.add(row);
    return !row;
  });
}

export function createThreadDrafts() {
  const threads = new Map<string, ReturnType<typeof createThreadState>>();

  function createThreadState() {
    const listeners = new Set<() => void>();
    let state: ThreadState = { draft: emptyDraft(), prompts: [], progress: null, syncRevision: 0 };
    let live = true;
    return {
      get: () => state,
      subscribe(this: void, listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      update(change: (current: ThreadState) => ThreadState) {
        if (!live) return;
        const next = change(state);
        if (state === next) return;
        state = next;
        listeners.forEach((listener) => listener());
      },
      reset() {
        live = false;
        listeners.clear();
        state = { draft: emptyDraft(), prompts: [], progress: null, syncRevision: 0 };
      },
    };
  }

  return {
    thread(project: string, id: string) {
      const key = JSON.stringify([project, id]);
      let state = threads.get(key);
      if (!state) {
        state = createThreadState();
        threads.set(key, state);
      }
      return state;
    },
    clear() {
      threads.forEach((state) => state.reset());
      threads.clear();
    },
  };
}

export type ThreadDrafts = ReturnType<typeof createThreadDrafts>;
