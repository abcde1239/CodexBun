import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import { uiText } from "@renderer/features/composer/locale";
import { useComposerControlShortcuts } from "@renderer/features/settings/preferences/composerMarkdownPreference";
import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEventHandler,
  type Ref,
  type ReactNode,
} from "react";
import { useResourceNavigation } from "../resourceNavigation";
import { ComposerResourceText } from "./resources/ComposerResourceDraft";
import { themeMention, type ToolMention } from "../hooks/useComposerToolMention";
import { ToolIcon, fileIcon } from "@renderer/features/projectTools/components/ToolIcon";
import type { ProjectPathMarker } from "../hooks/useComposerProjectPathMarkers";
import { ThemeIcon } from "./controls/ThemeIcon";
import { ComputerIcon } from "./controls/ComputerIcon";
import { iconSpace, type projectDraft } from "./resources/inlineResourceDraft";
import type { ComposerSubmitMode } from "@renderer/features/settings/preferences/composerSubmitPreference";

type ComposerInputProps = {
  workspacePath?: string;
  editorRef?: Ref<HTMLTextAreaElement>;
  onEditorKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  onEditorSelection?: (field: HTMLTextAreaElement | null) => void;
  suggestionsEnabled?: boolean;
  suggestions?: { id?: string; activeId?: string; content: ReactNode };
  draft: string;
  onRemoveReference?: (handle: string) => void;
  inlineDraft?: ReturnType<typeof projectDraft>;
  toolMention?: ToolMention;
  projectPaths: readonly ProjectPathMarker[];
  onOpenProjectFile?: (path: string) => void;
  placeholder?: string;
  actionsBlocked: boolean;
  allowSubmitWhileBlocked?: boolean;
  hintId?: string;
  editorLabel?: string;
  readOnly?: boolean;
  disabled?: boolean;
  submitMode: ComposerSubmitMode;
  onEdit: (value: string, caret?: number, inputEvent?: Event) => void;
  attachments: ReactNode;
  leadingAction: ReactNode;
  children: ReactNode;
};

export function ComposerInput({
  workspacePath,
  editorRef,
  onEditorKeyDown,
  onEditorSelection,
  suggestionsEnabled,
  suggestions,
  draft,
  onRemoveReference,
  inlineDraft,
  toolMention,
  projectPaths,
  onOpenProjectFile,
  placeholder = uiText.placeholder,
  actionsBlocked,
  allowSubmitWhileBlocked = false,
  hintId,
  editorLabel,
  readOnly,
  disabled,
  submitMode,
  onEdit,
  attachments,
  leadingAction,
  children,
}: ComposerInputProps) {
  const navigate = useResourceNavigation();
  const controls = useComposerControlShortcuts();
  const id = useId();
  const composing = useRef(false);
  const mirror = useRef<HTMLDivElement>(null);
  const theme = toolMention === themeMention;
  const toolStart = toolMention ? draft.indexOf(toolMention) : -1;
  const hasInline = Boolean(inlineDraft || toolMention || projectPaths.length);
  function renderText(start: number, end: number) {
    let offset = start;
    const content = projectPaths.map((marker) => {
      if (!onOpenProjectFile || marker.start < start || marker.end > end) return null;
      const before = draft.slice(offset, marker.start);
      offset = marker.end;
      return (
        <Fragment key={marker.start}>
          <span aria-hidden="true">{before}</span>
          <span
            role="button"
            tabIndex={0}
            className="composer-inline-mention"
            data-kind="file"
            title={marker.path}
            aria-label={`打开项目文件 ${marker.path}`}
            onClick={() => onOpenProjectFile(marker.path)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              if (!event.repeat) onOpenProjectFile(marker.path);
            }}
          >
            <span className="composer-mention-icon" aria-hidden="true">
              <span className="composer-mention-marker">{draft[marker.start]}</span>
              <ToolIcon file name={fileIcon(marker.path)} />
            </span>
            {draft.slice(marker.start + 1, marker.end - 1)}
            <span className="composer-mention-marker" aria-hidden="true">
              {draft[marker.end - 1]}
            </span>
          </span>
        </Fragment>
      );
    });
    return (
      <>
        {content}
        <span aria-hidden="true">{draft.slice(offset, end)}</span>
      </>
    );
  }
  useLayoutEffect(() => {
    const display = mirror.current;
    const field = display?.nextElementSibling;
    if (!display || !(field instanceof HTMLTextAreaElement)) return;
    const sync = () => {
      display.style.width = `${field.clientWidth}px`;
      display.scrollTop = field.scrollTop;
    };
    sync();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(field);
    return () => observer?.disconnect();
  }, [hasInline]);
  function copySelection(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (!inlineDraft) return;
    const field = event.currentTarget;
    const start = field.selectionStart,
      end = field.selectionEnd;
    let selected = draft.slice(start, end);
    for (const mention of [...inlineDraft.mentions].reverse()) {
      const left = Math.max(mention.start, start) - start;
      const right = Math.min(mention.start + iconSpace.length, end) - start;
      if (left < right) selected = selected.slice(0, left) + selected.slice(right);
    }
    if (selected === draft.slice(start, end)) return;
    event.clipboardData.setData("text/plain", selected);
    event.preventDefault();
    if (event.type === "cut") {
      onEdit(draft.slice(0, start) + draft.slice(end), start);
      field.setSelectionRange(start, start);
    }
  }
  return (
    <div className="composer-input" data-control-shortcuts={controls.value}>
      {suggestions?.content}
      <div className="composer-input-area">
        {attachments}
        <div className="composer-input-row">
          <label className="chat-sr-only" htmlFor={id}>
            {editorLabel ?? uiText.message}
          </label>
          <div className="composer-text-field" data-inline={hasInline || undefined}>
            {hasInline && (
              <div ref={mirror} className="composer-text-mirror">
                {inlineDraft && (
                  <ComposerResourceText
                    workspacePath={workspacePath}
                    draft={inlineDraft}
                    onRemove={onRemoveReference}
                    renderText={renderText}
                  />
                )}
                {toolMention && (
                  <>
                    {renderText(0, toolStart)}
                    <ResourceButton
                      openLabel={resourceLabels.details}
                      copyText={toolMention}
                      removeItem={
                        actionsBlocked
                          ? undefined
                          : () => {
                              onEdit(
                                draft.slice(0, toolStart) +
                                  draft.slice(toolStart + toolMention.length),
                                toolStart,
                              );
                              mirror.current?.parentElement?.querySelector("textarea")?.focus();
                            }
                      }
                      type="button"
                      className="composer-inline-mention"
                      data-kind={theme ? "theme-create" : "computer"}
                      aria-label={theme ? uiText.theme : uiText.computer}
                      onClick={() => navigate(theme ? "theme" : "computer")}
                    >
                      <span className="composer-mention-icon">
                        <span className="composer-mention-marker">@</span>
                        {theme ? <ThemeIcon /> : <ComputerIcon />}
                      </span>
                      {toolMention.slice(1)}
                    </ResourceButton>
                    {renderText(toolStart + toolMention.length, draft.length)}
                  </>
                )}
                {!inlineDraft && !toolMention && renderText(0, draft.length)}
                <span aria-hidden="true">{"\u200b"}</span>
              </div>
            )}
            <textarea
              ref={editorRef}
              aria-label={editorLabel}
              readOnly={readOnly}
              disabled={disabled}
              id={id}
              aria-describedby={hintId}
              aria-autocomplete={suggestionsEnabled ? "list" : undefined}
              aria-controls={suggestions?.id}
              aria-activedescendant={suggestions?.activeId}
              placeholder={placeholder}
              rows={1}
              value={draft}
              onCopy={copySelection}
              onCut={copySelection}
              onScroll={(event) => {
                if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
              }}
              onChange={(event) => {
                onEdit(
                  event.currentTarget.value,
                  event.currentTarget.selectionEnd,
                  event.nativeEvent,
                );
                if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) {
                  onEditorSelection?.(event.currentTarget);
                }
              }}
              onFocus={(event) => onEditorSelection?.(event.currentTarget)}
              onSelect={(event) => {
                if (!composing.current) onEditorSelection?.(event.currentTarget);
              }}
              onCompositionStart={() => {
                composing.current = true;
                onEditorSelection?.(null);
              }}
              onCompositionEnd={(event) => {
                composing.current = false;
                onEditorSelection?.(event.currentTarget);
              }}
              onBlur={() => {
                composing.current = false;
                onEditorSelection?.(null);
              }}
              onKeyDown={(event) => {
                if (
                  (actionsBlocked && !allowSubmitWhileBlocked) ||
                  event.defaultPrevented ||
                  composing.current ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                )
                  return;
                if (!actionsBlocked) onEditorKeyDown?.(event);
                const field = event.currentTarget;
                if (
                  !actionsBlocked &&
                  controls.value === "on" &&
                  !event.defaultPrevented &&
                  !event.repeat &&
                  event.altKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.metaKey &&
                  !event.getModifierState("AltGraph") &&
                  event.location === 0 &&
                  field.ownerDocument.activeElement === field &&
                  !field.readOnly &&
                  !field.closest("[inert], [hidden]") &&
                  !field.ownerDocument.querySelector("dialog[open]")
                ) {
                  // Focus only the existing action in this form. Never invoke a choice, submit or stop.
                  const selector =
                    event.key === "1"
                      ? ".composer-model-trigger"
                      : event.key === "2"
                        ? ".composer-permission-trigger"
                        : event.key === "3"
                          ? ".composer-action.is-stop"
                          : null;
                  const target =
                    selector &&
                    field.form?.querySelector<HTMLButtonElement>(`button${selector}:enabled`);
                  if (target && !target.closest("[hidden], [inert]")) {
                    target.focus({ preventScroll: true });
                    if (field.ownerDocument.activeElement === target) event.preventDefault();
                  }
                }
                if (
                  event.defaultPrevented ||
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.ctrlKey !== (submitMode === "ctrl-enter")
                )
                  return;
                event.preventDefault();
                if (!event.repeat) event.currentTarget.form?.requestSubmit();
              }}
            />
          </div>
          <div className="composer-input-actions">
            {leadingAction}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
