import { ResourceMention } from "@renderer/features/composer/components/resources/ResourceMention";
import { queuedMessages as messages } from "../../locale";
import { useCallback, useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import type { MenuAction } from "../../../app/components/menus/ActionMenuItems";
import {
  ContextActionMenu,
  type ContextActionMenuAnchor,
} from "../../../app/components/menus/ContextActionMenu";
import { queuedDraftNeighbor, type QueueEdit, type QueuedDraft } from "../../state/chatState";
import "./queued-messages.css";

type QueueProps = {
  entries: readonly QueuedDraft[];
  disabled: boolean;
  updatingId: string | null;
  sendingId?: string;
  canSend: (entry: QueuedDraft) => boolean;
  onSend: (entry: QueuedDraft) => void;
  onCancel: (entry: QueuedDraft) => void;
  onUpdate: (entry: QueuedDraft, change: QueueEdit) => Promise<boolean>;
};

const actionPaths = {
  edit: "m12.7 4.2 3.1 3.1M4 16l.7-3.6 8.7-8.7a2.2 2.2 0 0 1 3.1 3.1l-8.7 8.7L4 16Z",
  save: "m3.5 10 4.5 4.5 8.5-9",
  discard: "m7.5 3.5-4 4 4 4M4 7.5h7.5a5 5 0 0 1 0 10",
  send: "m3 3 14 7-14 7 2.5-7L3 3Zm2.5 7H17",
  more: "M4 10h.01m5.99 0h.01m5.99 0h.01",
};

function QueueAction({
  action,
  ...props
}: ComponentProps<"button"> & { action: keyof typeof actionPaths }) {
  const label = messages.actions[action];
  return (
    <button {...props} type="button" aria-label={label} data-hover-tag={label}>
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={action === "more" ? 2.4 : 1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={actionPaths[action]} />
      </svg>
    </button>
  );
}

function QueuePrompt({ prompt, visible }: { prompt: string; visible: boolean }) {
  const preview = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const canExpand = /[\r\n]/.test(prompt) || overflow;
  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || !visible || expanded) return;
    const measure = () => {
      const text = node.firstElementChild!;
      if (text.clientWidth) setOverflow(text.scrollWidth > text.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, prompt, visible]);

  if (!prompt) return null;
  return (
    <div ref={preview} className="queue-preview">
      {canExpand || expanded ? (
        <button
          type="button"
          className="queue-prompt"
          dir="auto"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {prompt}
        </button>
      ) : (
        <span className="queue-prompt" dir="auto">
          {prompt}
        </span>
      )}
    </div>
  );
}

function QueueRow({
  entry,
  visible,
  ...queue
}: QueueProps & { entry: QueuedDraft; visible: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [menu, setMenu] = useState<ContextActionMenuAnchor | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const triggerPress = useRef<Event | null>(null);
  const suppressTriggerClick = useRef(false);
  const row = useRef<HTMLLIElement>(null);
  const editRevision = useRef(0);
  const composing = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const editOrigin = useRef<"shortcut" | "menu">("shortcut");
  const restoreFocus = useRef(false);
  const live = !entry.abandoned;
  const editing = live && text !== null;
  const references = live && !editing ? entry.references : undefined;
  const sending = queue.sendingId === entry.id;
  const updating = queue.updatingId === entry.id;
  const disabled = queue.disabled || !entry.acknowledged;
  const canSave =
    !disabled &&
    !updating &&
    text !== null &&
    text !== entry.prompt &&
    Boolean(text.trim() || entry.imageCount || entry.fileAttachments?.length);

  useLayoutEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      if (visible) {
        const shortcut = editButton.current;
        (editOrigin.current === "shortcut" && shortcut && !shortcut.disabled
          ? shortcut
          : moreButton.current
        )?.focus({ preventScroll: true });
      }
    }
  }, [editing, visible]);

  // The shared menu dismisses on document capture before the trigger receives click.
  useLayoutEffect(() => {
    if (!visible || !menu) return;
    const button = menu.button;
    function trackTriggerPress(event: PointerEvent) {
      if (event.target instanceof Node && button.contains(event.target))
        triggerPress.current = event;
    }
    const initial = button.getBoundingClientRect();
    function dismissMovedMenu(event: Event) {
      const scroller = event.target;
      if (!(scroller instanceof HTMLElement) || !scroller.contains(button)) return;
      const bounds = button.getBoundingClientRect();
      if (Math.abs(initial.top - bounds.top) < 1 && Math.abs(initial.left - bounds.left) < 1)
        return;
      const view = scroller.getBoundingClientRect();
      const inView = bounds.top >= view.top && bounds.bottom <= view.bottom;
      const target = inView
        ? button
        : button.closest(".queued-messages")?.querySelector<HTMLButtonElement>(".queue-toggle");
      setMenu(null);
      target?.focus({ preventScroll: true });
    }
    window.addEventListener("pointerdown", trackTriggerPress, true);
    document.addEventListener("scroll", dismissMovedMenu, true);
    return () => {
      window.removeEventListener("pointerdown", trackTriggerPress, true);
      document.removeEventListener("scroll", dismissMovedMenu, true);
    };
  }, [menu, visible]);

  function startEditor(origin: "shortcut" | "menu") {
    editOrigin.current = origin;
    editRevision.current++;
    setText(entry.prompt);
  }

  function closeEditor() {
    restoreFocus.current = Boolean(row.current?.contains(document.activeElement));
    editRevision.current++;
    composing.current = false;
    setText(null);
  }

  async function saveEditor() {
    if (!canSave || composing.current) return;
    const revision = editRevision.current;
    if (
      (await queue.onUpdate(entry, { action: "edit", text })) &&
      editRevision.current === revision
    ) {
      closeEditor();
    }
  }

  const status = sending
    ? messages.sending
    : updating
      ? messages.updating
      : !live
        ? entry.persistenceUnconfirmed
          ? messages.unsentUnconfirmed
          : messages.unsent
        : !entry.acknowledged
          ? messages.queueing
          : null;
  const actions: MenuAction[] = [];
  if (live && !editing) {
    actions.push({
      action: "rename",
      label: messages.actions.edit,
      blocked: disabled ? messages.unavailable : undefined,
      run: () => startEditor("menu"),
    });
    for (const [action, label] of [
      ["up", messages.moveUp],
      ["down", messages.moveDown],
    ] as const) {
      actions.push({
        action,
        label,
        blocked: disabled
          ? messages.unavailable
          : queuedDraftNeighbor(queue.entries, entry, action)
            ? undefined
            : action === "up"
              ? messages.alreadyFirst
              : messages.alreadyLast,
        run: () => void queue.onUpdate(entry, { action }),
      });
    }
  }
  actions.push({
    action: live ? "remove" : "delete",
    label: live ? messages.cancel : messages.remove,
    blocked:
      queue.disabled || sending || (live && !entry.acknowledged) ? messages.unavailable : undefined,
    run: () => queue.onCancel(entry),
  });

  return (
    <li ref={row} aria-busy={sending || updating || undefined}>
      <div className="queue-content">
        {editing ? (
          <div className="queue-editor" data-value={text}>
            <textarea
              ref={editor}
              aria-label={messages.content}
              dir="auto"
              rows={1}
              value={text}
              onChange={(event) => {
                editRevision.current++;
                setText(event.currentTarget.value);
              }}
              onCompositionStart={() => (composing.current = true)}
              onCompositionEnd={() => (composing.current = false)}
              onBlur={() => (composing.current = false)}
              onKeyDown={(event) => {
                if (
                  composing.current ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                )
                  return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  closeEditor();
                } else if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!event.repeat) void saveEditor();
                }
              }}
            />
          </div>
        ) : (
          <QueuePrompt prompt={entry.prompt} visible={visible} />
        )}
        {(Boolean(references?.length) ||
          Boolean(entry.imageCount) ||
          Boolean(entry.fileAttachments?.length)) && (
          <div className="queue-attachments">
            {references?.map(({ handle, kind, name, presentation }) => (
              <ResourceMention key={handle} kind={kind} name={name} presentation={presentation} />
            ))}
            {Boolean(entry.imageCount) && (
              <span className="chat-image-count">{messages.imageCount(entry.imageCount ?? 0)}</span>
            )}
            {entry.fileAttachments?.map(({ name, index }) => (
              <bdi className="user-file-attachment" key={index}>
                {name}
              </bdi>
            ))}
          </div>
        )}
      </div>
      {status && <span className="queue-status">{status}</span>}
      <div className="queue-actions">
        {editing ? (
          <>
            <QueueAction action="save" disabled={!canSave} onClick={() => void saveEditor()} />
            <QueueAction action="discard" onClick={closeEditor} />
          </>
        ) : live ? (
          !disabled && (
            <QueueAction
              action="edit"
              className="queue-quick-edit"
              ref={editButton}
              onClick={() => startEditor("shortcut")}
            />
          )
        ) : (
          <QueueAction
            action="send"
            disabled={queue.disabled || !queue.canSend(entry)}
            onClick={() => queue.onSend(entry)}
          />
        )}
        <QueueAction
          action="more"
          ref={moreButton}
          aria-haspopup="menu"
          aria-expanded={visible && menu !== null}
          onPointerDown={(event) => {
            suppressTriggerClick.current = triggerPress.current === event.nativeEvent;
            triggerPress.current = null;
          }}
          onClick={(event) => {
            const dismissedByPress = event.detail > 0 && suppressTriggerClick.current;
            suppressTriggerClick.current = false;
            const button = event.currentTarget;
            setMenu((open) => (open || dismissedByPress ? null : { button }));
          }}
        />
        {visible && menu && (
          <ContextActionMenu
            anchor={menu}
            label={messages.menu}
            items={actions}
            onDismiss={closeMenu}
          />
        )}
      </div>
    </li>
  );
}

export function QueuedMessages(props: QueueProps) {
  const listId = useId();
  const [expanded, setExpanded] = useState(true);
  const count = props.entries.length;
  if (!count) return null;
  const paused = props.entries.filter((entry) => entry.abandoned).length;
  return (
    <section className="queued-messages" aria-label={messages.region}>
      <button
        type="button"
        className="queue-toggle"
        aria-label={messages.totalLabel(count)}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setExpanded((open) => !open);
        }}
      >
        <span>{messages.total(count)}</span>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path
            d="m3 4.5 3 3 3-3"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {paused > 0 && (
        <p className="queue-pause" role="status">
          {paused === count ? messages.allPaused : messages.partlyPaused(paused)}
        </p>
      )}
      <ol id={listId} hidden={!expanded}>
        {props.entries.map((entry) => (
          <QueueRow key={entry.id} entry={entry} visible={expanded} {...props} />
        ))}
      </ol>
    </section>
  );
}
