import { Notification } from "@renderer/features/app/components/Notification";
import { useIsThreadRunning } from "@renderer/features/threads/hooks/useThreadRunning";
import { threadActions as messages } from "../../locale";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { isCodexThreadId } from "@shared/conversation/codexThreadId";
import {
  createContext,
  use,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { ThreadAction, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { editWorkspaceThread } from "@renderer/services/workspaces/workspace";
import { SidebarPinButton } from "../sidebar/SidebarPinButton";
import {
  ThreadActionsLocked,
  SidebarThreadMenu,
  threadPinMenuItem,
  type ThreadMenuItem,
} from "./SidebarThreadMenu";
import { ThreadRunningIndicator } from "../ThreadRunningIndicator";
import type { SidebarPin, SidebarPins } from "../../hooks/useSidebarPins";

export const ThreadRemovalContext = createContext<{
  path: string | undefined;
  selected: string | null | undefined;
  deselect: () => Promise<boolean>;
  reportError: (message: string) => void;
} | null>(null);

export type ThreadMenuCommand = "rename" | "pin" | "archive";
export type ThreadMenuCommandScope = { path: string; threadId: string };
export type ThreadMenuCommandHandle = {
  run: (
    scope: ThreadMenuCommandScope,
    command: ThreadMenuCommand,
    restoreFocus: () => void,
  ) => boolean;
};

type ChangeHandler = (result: WorkspaceThreads, moved: boolean) => void;

type Props = {
  header?: boolean;
  onBeforeUnpin?: () => void;
  workspacePath: string;
  threadId: string;
  title: string;
  updatedAt?: number;
  locked: boolean;
  archiveBlocked?: string;
  commandBridge?: {
    scope: ThreadMenuCommandScope;
    handle: Ref<ThreadMenuCommandHandle>;
    blocked: boolean;
  };
  onChanged: ChangeHandler | { capture: () => ChangeHandler };
} & (
  | { archived: true }
  | { archived?: false; canEdit: boolean; pin: SidebarPin; pins: SidebarPins; children: ReactNode }
);
type Mode = "rename" | "archive" | "restore" | "delete";

// Until the RPC supplies typed errors, keep existing localized details and delete errors.
function threadActionErrorMessage(cause: unknown, kind: Mode): string {
  if (cause instanceof Error && (kind === "delete" || /\p{Script=Han}/u.test(cause.message)))
    return cause.message;
  return messages.updateFailed;
}

export function SidebarThreadActions(props: Props) {
  const { workspacePath, threadId, title, updatedAt, commandBridge } = props;
  function captureChange() {
    return typeof props.onChanged === "function" ? props.onChanged : props.onChanged.capture();
  }
  const running = useIsThreadRunning(workspacePath, threadId);
  const archiveBlocked = running ? "请等待回合结束。" : props.archiveBlocked;
  const label = useId();
  const help = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<(() => void) | null>(null);
  const submitting = useRef(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState("");
  // Idle rows only need the lock on their quick archive button.
  const [menuOpen, setMenuOpen] = useState(false);
  const locked =
    props.locked || ((menuOpen || mode !== null || !!commandBridge) && use(ThreadActionsLocked));
  const lockedReason = locked || pending ? messages.locked : undefined;
  // Only command targets and destructive confirmations need live route changes.
  const route =
    commandBridge || mode === "archive" || mode === "delete" ? use(ThreadRemovalContext) : null;
  const commandUnavailable =
    running ||
    commandBridge?.blocked ||
    (route !== null && (route.path !== workspacePath || route.selected !== threadId));
  const [openedFromCommand, setOpenedFromCommand] = useState(false);
  const commandDialogBlocked = openedFromCommand && commandUnavailable;
  const pin = !props.archived
    ? threadPinMenuItem(props.pin, props.pins, {
        beforeToggle: props.onBeforeUnpin,
        header: props.header,
      })
    : undefined;

  useImperativeHandle(commandBridge?.handle, () => ({
    run(scope, command, restoreFocus) {
      if (
        commandBridge?.scope !== scope ||
        !pin ||
        props.archived ||
        !props.canEdit ||
        lockedReason ||
        commandUnavailable ||
        submitting.current ||
        mode ||
        returnFocus.current
      )
        return false;
      if (command === "pin") {
        pin.run(restoreFocus);
        return true;
      }
      return open(command, restoreFocus, true);
    },
  }));

  useLayoutEffect(() => {
    if (!mode) {
      returnFocus.current?.();
      returnFocus.current = null;
      return;
    }
    if (!dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    if (mode === "rename") {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
      return;
    }
    cancel.current?.focus({ preventScroll: true });
  }, [mode]);

  function open(next: Mode, restoreFocus: () => void, fromCommand = false) {
    if (
      lockedReason ||
      submitting.current ||
      ((next === "archive" || next === "delete") && archiveBlocked)
    )
      return false;
    returnFocus.current = restoreFocus;
    setDraft(title);
    setError("");
    setOpenedFromCommand(fromCommand);
    setMode(next);
    return true;
  }

  function close(restore = true) {
    setOpenedFromCommand(false);
    dialog.current?.close();
    setMode(null);
    if (!restore) returnFocus.current = null;
    setError("");
  }

  async function apply(action: ThreadAction | { kind: "delete" }) {
    if (
      locked ||
      submitting.current ||
      mode !== action.kind ||
      commandDialogBlocked ||
      ((action.kind === "archive" || action.kind === "delete") && archiveBlocked) ||
      (action.kind === "rename" && (!draft.trim() || draft.trim() === title))
    )
      return;
    submitting.current = true;
    setPending(true);
    setError("");
    const onChanged = captureChange();
    let result: WorkspaceThreads;
    const leaving =
      (action.kind === "archive" || action.kind === "delete") &&
      route?.path === workspacePath &&
      route.selected === threadId;
    try {
      // Only the confirmed, idle foreground route may be replaced. Reuse normal
      // navigation so drafts, history, permissions and the composer change together.
      if (leaving && !(await route.deselect())) throw new Error("无法退出当前会话，请稍后重试。");
      result =
        action.kind === "delete"
          ? await (
              await getDesktopRpc()
            ).request.runThreadCommand(
              { workspacePath, threadId, kind: "delete" },
              { maxRequestTime: 65000 },
            )
          : await editWorkspaceThread({ workspacePath, threadId, action });
    } catch (cause) {
      const message = threadActionErrorMessage(cause, action.kind);
      if (leaving && !dialog.current) route.reportError(message);
      else setError(message);
      return;
    } finally {
      submitting.current = false;
      setPending(false);
    }
    // The header is removed when the blank route takes over. Its completed
    // mutation still needs to refresh the originating project's catalog.
    if (!dialog.current?.open) {
      if (leaving) onChanged(result, true);
      return;
    }
    close(action.kind === "rename");
    onChanged(result, action.kind !== "rename");
  }

  const confirmation = mode && mode !== "rename" && (
    <dialog
      ref={dialog}
      className="sidebar-thread-dialog"
      aria-busy={pending}
      aria-labelledby={label}
      aria-describedby={help}
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting.current) close();
      }}
    >
      <h3 id={label}>{messages.headings[mode]}</h3>
      <p id={help}>{messages.confirmation[mode](<bdi>{title}</bdi>)}</p>
      {archiveBlocked && mode !== "restore" && <p role="status">{archiveBlocked}</p>}
      {error && <Notification type="error">{error}</Notification>}
      <footer>
        <button ref={cancel} type="button" disabled={pending} onClick={() => close()}>
          {messages.cancel}
        </button>
        <button
          type="button"
          className={mode === "delete" ? "confirm-danger" : "confirm-primary"}
          disabled={
            locked ||
            pending ||
            commandDialogBlocked ||
            (mode !== "restore" && Boolean(archiveBlocked))
          }
          onClick={() => void apply({ kind: mode })}
        >
          {messages.confirm[mode]}
        </button>
      </footer>
    </dialog>
  );

  if (props.archived) {
    return (
      <>
        <button
          ref={trigger}
          type="button"
          className="sidebar-action"
          aria-haspopup="dialog"
          aria-label={messages.restoreThread(title)}
          disabled={locked || pending}
          onClick={() => open("restore", () => trigger.current?.focus({ preventScroll: true }))}
        >
          {messages.restore}
        </button>
        {confirmation}
      </>
    );
  }

  if (!pin) return null;
  const items: ThreadMenuItem[] = props.canEdit
    ? [
        {
          action: "rename",
          label: props.header ? messages.rename : messages.headings.rename,
          caption: messages.rename,
          shortcut: "R",
          blocked: lockedReason,
          run: (focus) => open("rename", focus),
        },
        pin,
        {
          action: "archive",
          label: messages.headings.archive,
          caption: messages.archive,
          shortcut: "A",
          blocked: lockedReason ?? archiveBlocked,
          run: (focus) => open("archive", focus),
        },
      ]
    : [pin];
  if (props.canEdit && isCodexThreadId(threadId)) {
    items.push(
      {
        action: "fork",
        label: messages.branchHere,
        blocked: lockedReason,
        async run(focus) {
          focus();
          if (submitting.current) return;
          const onChanged = captureChange();
          submitting.current = true;
          setPending(true);
          setError("");
          try {
            const rpc = await getDesktopRpc();
            const result = await rpc.request.runThreadCommand(
              { workspacePath, threadId, kind: "fork" },
              { maxRequestTime: 65000 },
            );
            onChanged(result, false);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : messages.branchFailed);
          } finally {
            submitting.current = false;
            setPending(false);
          }
        },
      },
      {
        action: "delete",
        label: messages.headings.delete,
        danger: true,
        blocked: lockedReason ?? archiveBlocked,
        run: (focus) => open("delete", focus),
      },
    );
  }
  return (
    <SidebarThreadMenu
      title={title}
      {...(updatedAt === undefined ? {} : { updatedAt })}
      header={props.header}
      actionMode={mode}
      onOpenChange={setMenuOpen}
      items={items}
      handoff={{ path: workspacePath, threadId, blocked: lockedReason }}
    >
      {mode === "rename" && (
        <dialog
          ref={dialog}
          className="sidebar-thread-dialog thread-title-editor"
          aria-busy={pending}
          aria-labelledby={label}
          onCancel={(event) => {
            event.preventDefault();
            if (!submitting.current) close();
          }}
        >
          <h3 id={label}>{messages.headings.rename}</h3>
          <input
            ref={input}
            aria-label={messages.chatTitle}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? help : undefined}
            dir="auto"
            autoComplete="off"
            value={draft}
            readOnly={pending || locked || commandDialogBlocked}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key !== "Escape" && event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              if (submitting.current) return;
              if (event.key === "Escape" || draft.trim() === title) close();
              else if (!draft.trim()) setError(messages.enterTitle);
              else void apply({ kind: "rename", title: draft.trim() });
            }}
          />
          {error && (
            <span id={help} role="alert">
              {error}
            </span>
          )}
          <footer>
            <button type="button" disabled={pending} onClick={() => close()}>
              {messages.cancel}
            </button>
            <button
              type="button"
              className="confirm-primary"
              disabled={
                pending || locked || commandDialogBlocked || !draft.trim() || draft.trim() === title
              }
              onClick={() => void apply({ kind: "rename", title: draft.trim() })}
            >
              保存
            </button>
          </footer>
        </dialog>
      )}
      {props.children}
      {!props.header && (
        <>
          <SidebarPinButton
            pin={props.pin}
            pins={props.pins}
            onBeforeToggle={props.onBeforeUnpin}
          />
          {running && <ThreadRunningIndicator />}
        </>
      )}
      {confirmation}
      {!mode && error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
    </SidebarThreadMenu>
  );
}
