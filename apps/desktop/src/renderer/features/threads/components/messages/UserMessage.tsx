import { Notification } from "@renderer/features/app/components/Notification";
import { ThemeIcon } from "@renderer/features/composer/components/controls/ThemeIcon";
import { themeMention } from "@renderer/features/composer/hooks/useComposerToolMention";
import { replaceWithProjectPath } from "@renderer/features/composer/projectPathReference";
import { useResourceNavigation } from "@renderer/features/composer/resourceNavigation";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { useCallback, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { ResourceLabel } from "@shared/resources/resourceLabels";
import { resourceRuns } from "@codexbun/presentation/resources";
import { ComputerIcon } from "@renderer/features/composer/components/controls/ComputerIcon";
import { ResourceMention } from "@renderer/features/composer/components/resources/ResourceMention";
import { CopyAction } from "@renderer/features/projectTools/components/CopyAction";
import { ComposerSuggestions } from "@renderer/features/composer/components/controls/ComposerSuggestions";
import { useComposerSuggestions } from "@renderer/features/composer/hooks/useComposerSuggestions";
import { changedRange } from "@renderer/features/composer/components/resources/inlineResourceDraft";
import type { RefObject } from "react";
import "./user-message.css";

type Draft = {
  references?: ComposerResourceReference[];
  original: string;
  text: string;
  pending: boolean;
  failed: boolean;
};
const drafts = new Map<string, Draft>();
const listeners = new Map<string, Set<() => void>>();
const maxDrafts = 24;
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

function subscribe(key: string, listener: () => void) {
  const group = listeners.get(key) ?? new Set<() => void>();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(key);
  };
}

function save(key: string, draft?: Draft) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  for (const listener of listeners.get(key) ?? []) listener();
}

type Props = {
  messageKey: string;
  text: string;
  computerTask?: boolean;
  themeTask?: boolean;
  resourceLabels?: ResourceLabel[];
  workspacePath?: string;
  projectFilesEnabled?: boolean;
  startedAtMs?: number;
  edit?: (text: string, references?: ComposerResourceReference[]) => Promise<boolean>;
  children?: ReactNode;
};

function promptContent(text: string, labels: ResourceLabel[] = [], workspacePath?: string) {
  if (!labels.length) return { content: text, copyText: text };
  const runs = resourceRuns(text, labels);
  return {
    content: runs.map((run, i) =>
      typeof run === "string" ? (
        run
      ) : (
        <ResourceMention key={i} {...run} workspacePath={workspacePath} />
      ),
    ),
    copyText: runs.map((run) => (typeof run === "string" ? run : "@" + run.name)).join(""),
  };
}

export function SupplementMessage({
  text,
  imageCount,
  resourceLabels,
  workspacePath,
  children,
}: Pick<Props, "text" | "resourceLabels" | "workspacePath" | "children"> & { imageCount: number }) {
  const { content, copyText } = promptContent(text, resourceLabels, workspacePath);
  return (
    <>
      <div className="chat-user-message">
        {children}
        <p className="chat-prompt chat-user-prompt" dir="auto">
          <span>本回合补充：</span>
          {content}
          {imageCount > 0 && <span className="chat-image-count">已附 {imageCount} 张图片</span>}
        </p>
      </div>
      {!!copyText && (
        <div className="chat-prompt-actions">
          <CopyAction text={copyText} label="复制补充消息" />
        </div>
      )}
    </>
  );
}

export function UserMessage({
  messageKey,
  text,
  computerTask,
  themeTask,
  resourceLabels,
  workspacePath,
  projectFilesEnabled = false,
  startedAtMs,
  edit,
  children,
}: Props) {
  const navigate = useResourceNavigation();
  const listen = useCallback(
    (listener: () => void) => subscribe(messageKey, listener),
    [messageKey],
  );
  const snapshot = useSyncExternalStore(listen, () => drafts.get(messageKey));
  const draft = snapshot?.original === text ? snapshot : undefined;
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const nextFocus = useRef<"input" | "pencil" | undefined>(undefined);
  const editing = draft !== undefined;

  useLayoutEffect(() => {
    if (editing && nextFocus.current === "input") {
      const field = input.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    } else if (!editing && nextFocus.current === "pencil") {
      pencil.current?.focus({ preventScroll: true });
    }
    nextFocus.current = undefined;
  }, [editing]);

  function open() {
    if (!edit || draft || snapshot?.pending) return;
    if (!snapshot && drafts.size >= maxDrafts) {
      const free = [...drafts].find(([, entry]) => !entry.pending);
      if (!free) return;
      save(free[0]);
    }
    nextFocus.current = "input";
    save(messageKey, { original: text, text, pending: false, failed: false });
  }

  function cancel() {
    if (draft?.pending) return;
    composing.current = false;
    nextFocus.current = "pencil";
    save(messageKey);
  }

  async function send() {
    const current = drafts.get(messageKey);
    if (
      !edit ||
      !draft ||
      current !== draft ||
      draft.pending ||
      composing.current ||
      !draft.text.trim() ||
      (draft.text === text && !draft.references?.length)
    )
      return;
    const pending = { ...draft, pending: true, failed: false };
    save(messageKey, pending);
    let accepted = false;
    try {
      accepted =
        (await (draft.references?.length
          ? edit(draft.text, draft.references)
          : edit(draft.text))) === true;
    } catch {
      // The same draft stays available when the owner rejects or throws.
    }
    if (drafts.get(messageKey) !== pending) return;
    if (accepted) {
      if (input.current?.form?.contains(document.activeElement)) nextFocus.current = "pencil";
      save(messageKey);
    } else save(messageKey, { ...pending, pending: false, failed: true });
  }

  if (draft) {
    const blocked =
      draft.pending ||
      !edit ||
      !draft.text.trim() ||
      (draft.text === text && !draft.references?.length);
    return (
      <form
        className="chat-user-editor"
        aria-label="编辑用户消息"
        aria-busy={draft.pending}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
        onKeyDown={(event) => {
          if (
            composing.current ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          if (event.key === "Escape" && !draft.pending) {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          } else if (
            event.target === input.current &&
            event.key === "Enter" &&
            event.ctrlKey !== event.metaKey &&
            !event.altKey &&
            !event.shiftKey
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) void send();
          }
        }}
      >
        <label className="chat-sr-only" htmlFor={inputId}>
          消息文本
        </label>
        <EditField
          inputId={inputId}
          input={input}
          draft={draft}
          messageKey={messageKey}
          workspacePath={workspacePath ?? ""}
          projectFilesEnabled={projectFilesEnabled}
          composing={composing}
        />
        {draft.failed && <Notification type="error">未能发送修改，草稿已保留。</Notification>}
        <div className="chat-user-editor-actions">
          <button type="button" aria-disabled={draft.pending} onClick={cancel}>
            取消
          </button>
          <button
            type="submit"
            aria-disabled={blocked}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            {draft.pending ? "发送中…" : "发送"}
          </button>
        </div>
      </form>
    );
  }

  const timestamp = startedAtMs === undefined ? undefined : new Date(startedAtMs);
  const time = timestamp && Number.isFinite(timestamp.getTime()) ? timestamp : undefined;
  const { content, copyText } = promptContent(text, resourceLabels, workspacePath);
  const themeIndex = themeTask ? text.indexOf(themeMention) : -1;
  const marker = computerTask ? text.search(/@computer\b/iu) : -1;
  const bubble = copyText && (
    <p className="chat-prompt chat-user-prompt" dir="auto">
      {themeIndex >= 0 ? (
        <>
          {text.slice(0, themeIndex)}
          <button
            type="button"
            className="resource-mention"
            data-kind="theme-create"
            title="查看主题与壁纸"
            onClick={() => navigate("theme")}
          >
            <ThemeIcon />
            {themeMention.slice(1)}
          </button>
          {text.slice(themeIndex + themeMention.length)}
        </>
      ) : marker >= 0 ? (
        <>
          {text.slice(0, marker)}
          <bdi className="resource-mention" data-kind="computer" title="电脑操控">
            <ComputerIcon />
            Computer
          </bdi>
          {text.slice(marker + "@Computer".length)}
        </>
      ) : (
        content
      )}
    </p>
  );
  return (
    <>
      {children ? (
        <div className="chat-user-message">
          {children}
          {bubble}
        </div>
      ) : (
        bubble
      )}
      {(copyText || time) && (
        <div className="chat-prompt-actions" role="group" aria-label="用户消息操作">
          {time && <time dateTime={time.toISOString()}>{clock.format(time)}</time>}
          {copyText && <CopyAction text={copyText} label="复制消息" />}
          {edit && (
            <button
              ref={pencil}
              type="button"
              aria-label="编辑消息"
              data-hover-tag="编辑消息"
              onClick={open}
            >
              <svg aria-hidden="true" viewBox="0 0 20 20">
                <path d="m12.7 4.2 3.1 3.1M4 16l.7-3.6 8.7-8.7a2.2 2.2 0 0 1 3.1 3.1l-8.7 8.7L4 16Z" />
              </svg>
            </button>
          )}
        </div>
      )}
    </>
  );
}

function EditField({
  inputId,
  input,
  draft,
  messageKey,
  workspacePath,
  projectFilesEnabled,
  composing,
}: {
  inputId: string;
  input: RefObject<HTMLTextAreaElement | null>;
  draft: Draft;
  messageKey: string;
  workspacePath: string;
  projectFilesEnabled: boolean;
  composing: RefObject<boolean>;
}) {
  const selected = draft.references ?? [];
  function update(text: string, caret?: number, add?: ComposerResourceReference) {
    if (draft.pending) return;
    const { start, end, inserted } = changedRange(draft.text, text, caret);
    const references = selected.map((ref) => {
      const offset = ref.draftOffset ?? 0;
      return {
        ...ref,
        draftOffset:
          offset <= start ? offset : Math.max(start, offset - (end - start)) + inserted.length,
      };
    });
    if (add) references.push({ ...add, draftOffset: caret ?? start });
    save(messageKey, { ...draft, text, references, failed: false });
  }
  const menu = useComposerSuggestions({
    workspacePath,
    enabled: !draft.pending,
    editing: true,
    referencesEnabled: selected.length < 8,
    draft: draft.text,
    selected,
    files:
      projectFilesEnabled && workspacePath
        ? {
            onReference: (path, selection) => {
              const { text, caret } = replaceWithProjectPath(draft.text, path, selection);
              update(text, caret);
              const field = input.current;
              requestAnimationFrame(() => {
                if (field && field === document.activeElement && field.value === text)
                  field.setSelectionRange(caret, caret);
              });
            },
          }
        : undefined,
    allowNewChat: false,
    commands:
      selected.length >= 8
        ? []
        : [
            {
              id: "plugins",
              command: "plugins",
              title: "选择插件或应用",
              insert: "@",
              onSelect: () => input.current?.focus(),
            },
            {
              id: "skills",
              command: "skills",
              title: "选择技能",
              insert: "$",
              onSelect: () => input.current?.focus(),
            },
          ],
    onEdit: (text) => update(text),
    onAdd: (ref, { start, end }) => {
      update(draft.text.slice(0, start) + draft.text.slice(end), start, ref);
      const field = input.current;
      requestAnimationFrame(() => {
        if (
          field &&
          field === input.current &&
          document.activeElement === field &&
          field.value === draft.text.slice(0, start) + draft.text.slice(end)
        )
          field.setSelectionRange(start, start);
      });
      return true;
    },
  });
  const list = inputId + "-suggestions";
  return (
    <div className="chat-edit-field">
      {menu.trigger && (
        <ComposerSuggestions
          id={list}
          trigger={menu.trigger}
          items={menu.matches}
          status={menu.status}
          quietStatus={menu.quietStatus}
          activeIndex={menu.activeIndex}
          highlightAt={menu.highlightAt}
          choose={(id) => menu.choose(id, input.current)}
        />
      )}
      {selected.map((ref) => (
        <button
          type="button"
          disabled={draft.pending}
          key={ref.handle}
          aria-label={`移除 ${ref.name}`}
          onClick={() =>
            save(messageKey, {
              ...draft,
              references: selected.filter((item) => item.handle !== ref.handle),
            })
          }
        >
          <ResourceMention {...ref} /> ×
        </button>
      ))}
      <textarea
        id={inputId}
        ref={input}
        dir="auto"
        rows={2}
        value={draft.text}
        readOnly={draft.pending}
        aria-controls={menu.matches.length ? list : undefined}
        aria-activedescendant={menu.activeIndex >= 0 ? `${list}-${menu.activeIndex}` : undefined}
        aria-autocomplete="list"
        onCompositionStart={() => {
          composing.current = true;
          menu.trackSelection(null);
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          menu.trackSelection(event.currentTarget);
        }}
        onFocus={(event) => menu.trackSelection(event.currentTarget)}
        onBlur={() => menu.trackSelection(null)}
        onSelect={(event) => {
          if (!composing.current) menu.trackSelection(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (!composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229)
            menu.onKeyDown(event);
        }}
        onChange={(event) => {
          update(event.currentTarget.value, event.currentTarget.selectionStart);
          if (!composing.current) menu.trackSelection(event.currentTarget);
        }}
      />
    </div>
  );
}
