import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { permissionAvailable } from "../hooks/useApprovalAvailability";
import { computerMention, useComposerComputerMention } from "../hooks/useComposerComputerMention";
import { useComposerMarkdownKeys } from "../hooks/useComposerMarkdownKeys";
import { useComposerSuggestions, type ComposerSlashAction } from "../hooks/useComposerSuggestions";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ReviewLauncher } from "./controls/ReviewLauncher";
import type { ReviewTarget, TurnOptions } from "@shared/composer/composerModel";
import { MAX_IMAGES, MAX_IMAGE_BYTES } from "@shared/composer/imageInput.ts";
import { useDefaultComposerModelPreference } from "@renderer/features/settings/preferences/defaultComposerModelPreference";
import {
  useComposerRunningSubmitPreference,
  useComposerSubmitPreference,
} from "@renderer/features/settings/preferences/composerSubmitPreference";
import { useComposerAttachments } from "../hooks/useComposerAttachments";
import type { ComposerFileAttachment } from "@shared/composer/attachmentInput";
import {
  AttachmentFileInput,
  acceptFileDrop,
  transferredFiles,
} from "./attachments/AttachmentFileInput";
import { useComposerModels } from "../hooks/useComposerModels";
import { ComposerAddMenu } from "./controls/ComposerAddMenu";
import { ComposerAttachments } from "./attachments/ComposerAttachments";
import { ComposerInput } from "./ComposerInput";
import { ComposerContextDetails } from "./context/ComposerContextDetails";
import { useComposerContextDetails } from "../hooks/useComposerContextDetails";
import {
  ComposerModelControls,
  composerModelDisplay,
  type ComposerModelCommand,
} from "./controls/ComposerModelControls";
import { ComposerPermissions, type ComposerPermissionProps } from "./controls/ComposerPermissions";
import { ComposerResourcePicker } from "./resources/ComposerResourcePicker";
import { changedRange, projectDraft, replaceRange } from "./resources/inlineResourceDraft";
import { ReferenceRemoval } from "./resources/ComposerResourceDraft";
import { ComposerSuggestions } from "./controls/ComposerSuggestions";
import { MAX_RESOURCE_REFERENCES, NO_RESOURCE_REFERENCES } from "./resources/resourceDraftTypes";
import { ComposerSketch } from "./attachments/ComposerSketch";
import { ComposerSendIcon } from "./controls/ComposerSendIcon";

import { toggleDesktopPet } from "@renderer/services/platform/desktopPet";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";

export type ComposerAttachmentInput = { files: ComposerFileAttachment[]; imageNames: string[] };
type SubmitInput = (
  images: string[],
  options?: TurnOptions,
  attachmentInput?: ComposerAttachmentInput,
) => boolean | Promise<boolean>;

const modelCommands = [
  { command: "model", title: "模型", description: "选择模型" },
  { command: "reasoning", title: "推理强度", description: "调整推理强度" },
] as const;

type ComposerProps = {
  attachmentPicker?: RefObject<HTMLInputElement | null>;
  replacement?: ReactNode;
  catalogEnabled?: boolean;
  themeToolEnabled?: boolean;
  resourceReferences?: ComposerResourceReference[];
  onResourceReferencesChange?: (next: ComposerResourceReference[]) => void;
  workspacePath: string;
  newChat?: boolean | null;
  inheritedModel?: import("@shared/composer/composerModel").ModelDisplay;
  placeholder?: string;
  draft: string;
  pending: boolean;
  disabled: boolean;
  onStop?: () => void;
  stopping: boolean;
  interrupted?: boolean;
  onContinue?: (options?: TurnOptions) => void;
  onPeek?: () => void;
  onPrepareReview?: (target: ReviewTarget, text: string) => void;
  onStartDetachedReview?: (target: ReviewTarget) => void;
  reviewBlocked?: boolean;
  reviewScope?: string;
  onMcp?: () => void;
  mcpBlocked?: boolean;
  desktopPetEnabled?: boolean;
  onNewChat?: () => void;
  slashActions?: readonly ComposerSlashAction[];
  plan?: { selected: boolean; onToggle: () => void };
  moreTriggerRef?: RefObject<HTMLButtonElement | null>;
  permissions?: ComposerPermissionProps;
  onEdit: (text: string) => void;
  onAttachmentBusyChange?: (busy: boolean) => void;
  sendOptionsRef?: RefObject<TurnOptions | undefined>;
  onSend: SubmitInput;
  onSendComputer?: SubmitInput;
  onQueueComputer?: SubmitInput;
  onQueue?: SubmitInput;
  onSteer?: SubmitInput;
  submissionPending?: boolean;
  verifyingPluginReference?: boolean;
};

export function Composer({
  attachmentPicker,
  replacement,
  catalogEnabled = false,
  themeToolEnabled = false,
  resourceReferences,
  onResourceReferencesChange,
  workspacePath,
  newChat = false,
  inheritedModel,
  placeholder,
  draft,
  pending,
  disabled,
  onStop,
  stopping,
  interrupted,
  onContinue,
  onPeek,
  onPrepareReview,
  onStartDetachedReview,
  reviewBlocked,
  reviewScope = workspacePath,
  onMcp,
  mcpBlocked,
  desktopPetEnabled,
  onNewChat,
  slashActions = [],
  plan,
  moreTriggerRef,
  permissions,
  onEdit,
  onAttachmentBusyChange,
  sendOptionsRef,
  onSend,
  onSendComputer,
  onQueueComputer,
  onQueue,
  onSteer,
  submissionPending = false,
  verifyingPluginReference,
}: ComposerProps) {
  const { preference } = useDefaultComposerModelPreference();
  const defaults = !preference.model
    ? newChat === true
      ? {}
      : undefined
    : newChat === false
      ? undefined
      : newChat
        ? preference
        : null;
  const pickerModels = useComposerModels(workspacePath, "main", defaults);
  useLayoutEffect(() => {
    if (sendOptionsRef) sendOptionsRef.current = pickerModels.options;
    return () => {
      if (sendOptionsRef) sendOptionsRef.current = undefined;
    };
  }, [pickerModels.options, sendOptionsRef]);
  const hintId = useId();
  const { mode: submitMode } = useComposerSubmitPreference();
  const { intent: runningIntent } = useComposerRunningSubmitPreference();
  const attachments = useComposerAttachments();
  const context = useComposerContextDetails();
  // Publish only the navigation signal; files and data URLs stay with the draft.
  const [sketchOpen, setSketchOpen] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const openDirectory = useRef<(() => void) | null>(null);
  const attachmentBusy = sketchOpen || attachments.reading || attachments.items.length > 0;
  useLayoutEffect(() => {
    onAttachmentBusyChange?.(attachmentBusy);
  }, [attachmentBusy, onAttachmentBusyChange]);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [resourceScope, setResourceScope] = useState<string | null>(null);
  type ReferenceFlight = { path: string; references: readonly ComposerResourceReference[] };
  const referenceFlight = useRef<ReferenceFlight | null>(null);
  const [awaitingReferenceSend, setAwaitingReferenceSend] = useState<ReferenceFlight | null>(null);
  const frozenReferences =
    awaitingReferenceSend?.path === workspacePath ? awaitingReferenceSend.references : undefined;
  const references = frozenReferences ?? resourceReferences ?? NO_RESOURCE_REFERENCES;
  const hasReferences = references.length > 0;
  const referencesLocked = disabled || submissionPending || Boolean(frozenReferences);
  const resourceAvailable = catalogEnabled && !referencesLocked;
  const { hasComputerMention, editComputerMention, selectComputerMention, clearComputerMention } =
    useComposerComputerMention(editor, reviewScope, draft, replacement);

  const referenceSubmitAllowed =
    !hasComputerMention &&
    catalogEnabled &&
    Boolean(onResourceReferencesChange) &&
    newChat !== null &&
    !pending &&
    !onStop &&
    !stopping &&
    !referencesLocked &&
    !plan?.selected &&
    references.length <= MAX_RESOURCE_REFERENCES;
  const referenceLimitReached = references.length >= MAX_RESOURCE_REFERENCES;
  const resourceOpen = resourceAvailable && resourceScope === workspacePath;
  useLayoutEffect(() => {
    if (!resourceOpen && resourceScope !== null) setResourceScope(null);
  }, [resourceOpen, resourceScope]);
  const projection = projectDraft(draft, references);
  const caretAfterEdit = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caretAfterEdit.current === null) return;
    const caret = caretAfterEdit.current;
    caretAfterEdit.current = null;
    editor.current?.setSelectionRange(caret, caret);
  });
  function editDisplay(
    value: string,
    caret?: number,
    replacementRange?: ReturnType<typeof changedRange>,
  ) {
    if (!hasReferences) {
      editComputerMention(value, caret);
      onEdit(value);
      return;
    }
    const { start, end, inserted } =
      replacementRange ?? changedRange(projection.value, value, caret);
    const locked = referencesLocked || !onResourceReferencesChange;
    const next = replaceRange(projection, start, end, inserted, undefined, locked);
    if (
      !locked &&
      (next.references.length !== references.length ||
        next.references.some((r, i) => r !== projection.mentions[i]?.reference))
    )
      onResourceReferencesChange(next.references);
    const shown = projectDraft(next.text, locked ? references : next.references).value;
    if (shown !== value) caretAfterEdit.current = next.caret;
    onEdit(next.text);
  }
  const markdownKeys = useComposerMarkdownKeys(
    editor,
    projection.value,
    editDisplay,
    hasReferences && !referencesLocked && onResourceReferencesChange
      ? (start, end, marker) => {
          const suffix = replaceRange(projection, end, end, marker);
          const wrapped = replaceRange(
            projectDraft(suffix.text, suffix.references),
            start,
            start,
            marker,
          );
          onResourceReferencesChange(wrapped.references);
          onEdit(wrapped.text);
        }
      : undefined,
  );
  const suggestionsId = useId();
  function addResourceReference(
    reference: ComposerResourceReference,
    range?: { start: number; end: number },
  ) {
    if (
      !referenceSubmitAllowed ||
      referenceLimitReached ||
      !onResourceReferencesChange ||
      referenceFlight.current?.path === workspacePath ||
      references.some(({ handle }) => handle === reference.handle)
    )
      return false;
    const start = range?.start ?? editor.current?.selectionStart ?? projection.value.length;
    const end = range?.end ?? editor.current?.selectionEnd ?? start;
    const next = replaceRange(projection, start, end, "", reference);
    caretAfterEdit.current = next.caret;
    onResourceReferencesChange(next.references);
    if (next.text !== draft) onEdit(next.text);
    return true;
  }
  function focusEditor() {
    const field = editor.current;
    if (field?.isConnected && !field.disabled && !field.closest("[hidden], [inert]")) {
      field.focus({ preventScroll: true });
    }
  }
  const localPicker = useRef<HTMLInputElement>(null);
  const picker = attachmentPicker ?? localPicker;
  const cannotAdd = disabled || attachments.reading;
  const cannotSketch = cannotAdd || attachments.images.length >= MAX_IMAGES;
  const availablePlan = hasReferences && !plan?.selected ? undefined : plan;
  const commands = slashActions.filter(
    ({ id, command }) => id !== "new" && command.toLowerCase() !== "new",
  );
  if (onNewChat) commands.push({ id: "new", command: "new", title: "新聊天", onSelect: onNewChat });
  const localMcp = !!onMcp && draft.trim().toLowerCase() === "/mcp";
  const [openReviewScope, setOpenReviewScope] = useState<string>();
  const localReview = !!onPrepareReview && draft.trim().toLowerCase() === "/review";
  const canReview =
    !!onPrepareReview &&
    !reviewBlocked &&
    !referencesLocked &&
    !attachmentBusy &&
    !hasReferences &&
    !pending &&
    !stopping &&
    !plan?.selected;
  useLayoutEffect(() => {
    if (!canReview || openReviewScope !== reviewScope) setOpenReviewScope(undefined);
  }, [canReview, openReviewScope, reviewScope]);
  if (canReview && /^\s*\/[a-z]*\s*$/iu.test(draft))
    commands.push({
      id: "review",
      command: "review",
      title: "代码审查",
      description: "审查未提交的更改、对比分支或指定提交",
      onSelect: () => setOpenReviewScope(reviewScope),
    });
  const localPet = !!desktopPetEnabled && draft.trim().toLowerCase() === "/pet";
  const petFlight = useRef(false);
  const [petBusy, setPetBusy] = useState(false);
  const [petStatus, setPetStatus] = useState<{ message: string; error?: true }>();
  const canTogglePet = desktopPetEnabled && !attachmentBusy && !hasReferences && !petBusy;
  async function runPetCommand() {
    if (!canTogglePet || petFlight.current) return;
    petFlight.current = true;
    setPetBusy(true);
    setPetStatus(undefined);
    try {
      const result = await toggleDesktopPet();
      setPetStatus(
        result.pets.length > 0
          ? { message: result.enabled ? "已显示桌面宠物。" : "已隐藏桌面宠物。" }
          : { message: "未找到已安装宠物。请在设置中刷新宠物列表。", error: true },
      );
    } catch {
      setPetStatus({ message: "无法确认桌面宠物已切换，请在宠物设置中查看后重试。", error: true });
    } finally {
      petFlight.current = false;
      setPetBusy(false);
    }
  }
  if (canTogglePet && /^\s*\/[a-z]*\s*$/iu.test(draft))
    commands.push({
      id: "pet",
      command: "pet",
      title: "桌面宠物",
      description: "显示或隐藏桌面宠物",
      onSelect: () => void runPetCommand(),
    });
  const canQueryMcp =
    !!onMcp &&
    !mcpBlocked &&
    !pending &&
    !disabled &&
    !stopping &&
    !referencesLocked &&
    !attachmentBusy &&
    !hasReferences;
  if (canQueryMcp && /^\s*\/[a-z]*\s*$/iu.test(draft))
    commands.push({
      id: "mcp",
      command: "mcp",
      title: "MCP",
      description: "列出已配置的 MCP 工具",
      onSelect: onMcp,
    });
  const [modelCommandRequest, setModelCommandRequest] = useState<{
    scope: string;
    command: ComposerModelCommand;
  }>();
  // These options apply to the next request, including a queued message.
  const modelControlsDisabled = disabled || (pending && permissions?.disabled === true);
  const modelCommandsBlocked = modelControlsDisabled || referencesLocked;
  const modelDisplay = composerModelDisplay(pickerModels, inheritedModel);
  const modelActions = modelCommands
    .filter(
      ({ command }) =>
        !modelCommandsBlocked &&
        (command === "model"
          ? pickerModels.models.length
          : modelDisplay.effortModel?.efforts.length),
    )
    .map((item) => ({
      ...item,
      id: item.command,
      onSelect: () => setModelCommandRequest({ scope: reviewScope, command: item.command }),
    }));
  const exactCommand = draft.trim().toLowerCase();
  commands.push(...modelActions);
  const exactModelCommand = modelCommands.find(({ command }) => `/${command}` === exactCommand);
  const localAction = slashActions.find(
    ({ executeOnSubmit, command }) =>
      executeOnSubmit && `/${command.toLowerCase()}` === exactCommand,
  );
  const localCommand = exactModelCommand
    ? modelActions.find(({ command }) => `/${command}` === exactCommand)
    : localAction;
  const exactLocalCommand = Boolean(exactModelCommand || localAction);
  const canRunLocalCommand = Boolean(localCommand && !referencesLocked && !stopping);
  const suggestions = useComposerSuggestions({
    workspacePath,
    enabled: !referencesLocked && !resourceOpen && !sketchOpen,
    referencesEnabled: referenceSubmitAllowed && !referenceLimitReached,
    onComputerMention:
      onSendComputer && !hasReferences && !hasComputerMention
        ? (value) => {
            editDisplay(value);
            selectComputerMention(value);
          }
        : undefined,
    draft: projection.value,
    selected: references,
    files: catalogEnabled ? () => openDirectory.current?.() : undefined,
    plan: availablePlan,
    sketch: { disabled: cannotSketch, onOpen: () => setSketchOpen(true) },
    commands,
    themeToolEnabled: themeToolEnabled && !plan?.selected,
    allowNewChat: !attachmentBusy && !hasReferences,
    onAdd: addResourceReference,
    onEdit: editDisplay,
  });
  const localPlan = !!plan && draft.trim().toLowerCase() === "/plan";
  const canTogglePlan =
    !!availablePlan && (availablePlan.selected || suggestions.planAvailable === true);
  const hasDraft = Boolean(draft.trim() || attachments.items.length);
  const hasInput = hasDraft && !referencesLocked && !stopping && !attachments.reading;
  const bound = pending && Boolean(onStop);
  const waiting = pending && !bound;
  const pickerReady = !pickerModels.resolvingDefault;
  const steerPrimary =
    !hasComputerMention && bound && runningIntent === "steer" && Boolean(onSteer);
  const submit = hasReferences
    ? referenceSubmitAllowed
      ? onSend
      : undefined
    : bound
      ? steerPrimary
        ? onSteer
        : onQueue
      : pending || onStop
        ? undefined
        : onSend;
  const computerIssue = !hasComputerMention
    ? undefined
    : !onSendComputer || (bound && !onQueueComputer) || stopping || hasReferences
      ? "当前无法提交电脑任务。"
      : undefined;
  const canSend = exactLocalCommand
    ? canRunLocalCommand
    : localPlan
      ? canTogglePlan
      : localReview
        ? canReview
        : localPet
          ? canTogglePet
          : localMcp
            ? canQueryMcp
            : !computerIssue &&
              hasInput &&
              (steerPrimary || pickerReady) &&
              Boolean(submit) &&
              (submit !== onSend ||
                !permissions ||
                Boolean(
                  permissions.mode &&
                  permissionAvailable(permissions.availability, permissions.mode),
                ));
  const showContinue = interrupted && !hasDraft && !hasReferences;
  const canContinue =
    showContinue &&
    newChat !== null &&
    !pending &&
    !onStop &&
    !disabled &&
    !submissionPending &&
    !stopping &&
    !attachmentBusy &&
    pickerReady &&
    Boolean(onContinue);
  const submitLabel = hasReferences
    ? "发送"
    : steerPrimary
      ? "引导当前回复"
      : bound
        ? "排队发送"
        : "发送";
  const actionLabel = exactLocalCommand
    ? (exactModelCommand?.description ?? localAction?.description ?? localAction?.title)
    : localPlan
      ? "切换下条消息的计划模式"
      : localReview
        ? "选择代码审查范围"
        : localPet
          ? "切换桌面宠物"
          : localMcp
            ? "查询 MCP 工具目录"
            : waiting
              ? "等待回复开始"
              : showContinue
                ? onContinue
                  ? "继续回复"
                  : "请输入消息或添加附件后发送"
                : submitLabel;
  const hintAction =
    exactLocalCommand || localPet || localReview || localPlan ? actionLabel : submitLabel;
  const actionTitle =
    exactLocalCommand || localReview || localPlan
      ? actionLabel
      : localPet
        ? canTogglePet
          ? actionLabel
          : "请单独输入 /pet"
        : !localMcp && !bound && permissions && !permissions.mode
          ? "请先选择可用的主聊权限"
          : localMcp && !canQueryMcp
            ? "请在已登记项目的空闲主聊中单独输入 /mcp"
            : localMcp || hasReferences
              ? actionLabel
              : steerPrimary
                ? "补充消息给当前回合，沿用本回合权限"
                : bound
                  ? "排队发送（使用当前会话权限）"
                  : actionLabel;

  function submitInput(action: SubmitInput, options?: TurnOptions) {
    if (hasComputerMention) {
      const selected =
        action === onQueue ? onQueueComputer : action === onSend ? onSendComputer : undefined;
      if (computerIssue || !selected) return;
      action = selected;
    }
    if (localMcp) {
      if (canQueryMcp) {
        onEdit("");
        onMcp?.();
      }
      return;
    }
    if (
      referenceFlight.current?.path === workspacePath ||
      (hasReferences && (!referenceSubmitAllowed || action !== onSend))
    )
      return;
    const submitted = attachments.items;
    const flight = hasReferences ? { path: workspacePath, references: [...references] } : null;
    if (flight) referenceFlight.current = flight;
    function unlock() {
      if (flight && referenceFlight.current === flight) referenceFlight.current = null;
    }

    let result: ReturnType<SubmitInput>;
    try {
      // The parent owns draft snapshots and clears/restores references on host acceptance.
      const images = attachments.images.map(({ url }) => url);
      result = submitted.length
        ? action(images, options, {
            files: attachments.files.map(({ file }) => file),
            imageNames: attachments.images.map(({ name }) => name),
          })
        : action(images, options);
    } catch (error) {
      unlock();
      throw error;
    }
    if (typeof result === "object" && result) {
      if (flight) setAwaitingReferenceSend(flight);
      function settle(accepted: boolean) {
        if (accepted) {
          attachments.consume(submitted);
          clearComputerMention();
        }
        unlock();
        if (flight) setAwaitingReferenceSend((current) => (current === flight ? null : current));
      }
      void result.then(settle, () => settle(false));
    } else {
      unlock();
      if (result === true) {
        attachments.clear();
        clearComputerMention();
      }
    }
  }
  const replaced = Boolean(replacement);
  const wasReplaced = useRef(false);
  useLayoutEffect(() => {
    if (
      wasReplaced.current &&
      !replaced &&
      document.hasFocus() &&
      document.activeElement === document.body
    )
      editor.current?.focus({ preventScroll: true });
    wasReplaced.current = replaced;
  }, [replaced]);

  // Keep the draft owner (including pending image reads) mounted while replacing its controls.
  if (replaced) return <div className="chat-composer approval-dock">{replacement}</div>;
  return (
    <>
      {openReviewScope === reviewScope && canReview && onPrepareReview && (
        <ReviewLauncher
          detachedAvailable={Boolean(onStartDetachedReview)}
          onCancel={() => {
            setOpenReviewScope(undefined);
            focusEditor();
          }}
          select={(target, text, detached) => {
            if (detached) onStartDetachedReview?.(target);
            else onPrepareReview(target, text);
            setOpenReviewScope(undefined);
            focusEditor();
          }}
        />
      )}
      <form
        className="chat-composer composer"
        aria-label="消息输入区"
        onDragOver={(event) => acceptFileDrop(event, cannotAdd)}
        onDrop={(event) => {
          const files = transferredFiles(event.dataTransfer);
          if (!files.length) return;
          event.preventDefault();
          if (!cannotAdd) void attachments.add(files);
        }}
        onPaste={(event) => {
          const files = transferredFiles(event.clipboardData);
          const field = editor.current;
          if (
            hasReferences &&
            field &&
            event.target === field &&
            event.clipboardData.types.includes("text/plain") &&
            !files.length
          ) {
            const start = field.selectionStart,
              end = field.selectionEnd;
            if (projection.mentions.some((m) => start < m.end && end > m.start)) {
              const inserted = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
              event.preventDefault();
              caretAfterEdit.current = start + inserted.length;
              editDisplay(
                projection.value.slice(0, start) + inserted + projection.value.slice(end),
                start + inserted.length,
                { start, end, inserted },
              );
              return;
            }
          }
          if (!files.length || cannotAdd) return;
          event.preventDefault();
          void attachments.add(files);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (exactLocalCommand) {
            if (canRunLocalCommand && localCommand) {
              onEdit("");
              localCommand.onSelect();
            }
          } else if (localPlan) {
            if (canTogglePlan) {
              onEdit("");
              availablePlan.onToggle();
            }
          } else if (localReview) {
            if (canReview) {
              onEdit("");
              setOpenReviewScope(reviewScope);
            }
          } else if (localPet) {
            if (canTogglePet && !petFlight.current) {
              onEdit("");
              void runPetCommand();
            }
          } else if (canSend && submit) {
            submitInput(submit, steerPrimary ? undefined : pickerModels.options);
          }
        }}
      >
        <ComposerInput
          workspacePath={workspacePath}
          editorRef={editor}
          onEditorKeyDown={(event) => {
            suggestions.onKeyDown(event);
            if (!event.defaultPrevented) markdownKeys(event);
          }}
          onEditorSelection={suggestions.trackSelection}
          suggestionsEnabled={!referencesLocked}
          suggestions={
            suggestions.trigger
              ? {
                  id: suggestions.matches.length ? suggestionsId : undefined,
                  activeId:
                    suggestions.activeIndex >= 0
                      ? `${suggestionsId}-${suggestions.activeIndex}`
                      : undefined,
                  content: (
                    <ComposerSuggestions
                      id={suggestionsId}
                      trigger={suggestions.trigger}
                      items={suggestions.matches}
                      status={suggestions.status}
                      activeIndex={suggestions.activeIndex}
                      highlightAt={suggestions.highlightAt}
                      choose={(id) => suggestions.choose(id, editor.current)}
                    />
                  ),
                }
              : undefined
          }
          attachments={
            <>
              <ComposerAttachments
                items={attachments.items}
                onRemove={attachments.remove}
                disabled={disabled}
              />
              {context.visible && (
                <ComposerContextDetails items={attachments.items} references={references} />
              )}
              <ReferenceRemoval
                draft={projection}
                disabled={referencesLocked || !onResourceReferencesChange}
                remove={(handle) => {
                  if (referencesLocked || referenceFlight.current?.path === workspacePath) return;
                  onResourceReferencesChange?.(
                    references.filter((reference) => reference.handle !== handle),
                  );
                  focusEditor();
                }}
              />
            </>
          }
          leadingAction={
            <>
              <AttachmentFileInput inputRef={picker} disabled={cannotAdd} add={attachments.add} />
              <ComposerAddMenu
                key={workspacePath}
                workspacePath={workspacePath}
                disabled={disabled}
                triggerRef={addTrigger}
                moreTriggerRef={moreTriggerRef}
                openDirectoryRef={openDirectory}
                context={context}
                onResources={resourceAvailable ? () => setResourceScope(workspacePath) : undefined}
                pluginSelection={
                  resourceAvailable
                    ? {
                        selected: references,
                        canReference: referenceSubmitAllowed && !referenceLimitReached,
                        onSelect: (plugin) => {
                          if (!addResourceReference(plugin)) return false;
                          focusEditor();
                          return true;
                        },
                      }
                    : undefined
                }
                onSketch={() => setSketchOpen(true)}
                filePickerDisabled={cannotAdd}
                sketchDisabled={cannotSketch}
                filePickerHint={`图片支持 PNG 或 JPEG，最多 ${MAX_IMAGES} 张，每张不超过 ${MAX_IMAGE_BYTES / 1024} KiB`}
                onPickFiles={() => picker.current?.click()}
                onStop={bound && hasDraft && !stopping ? onStop : undefined}
                onQueue={
                  !hasComputerMention &&
                  !exactLocalCommand &&
                  !localPet &&
                  !localMcp &&
                  !localPlan &&
                  !localReview &&
                  !hasReferences &&
                  steerPrimary &&
                  hasInput &&
                  pickerReady &&
                  onQueue
                    ? () => submitInput(onQueue, pickerModels.options)
                    : undefined
                }
                onSteer={
                  !hasComputerMention &&
                  !exactLocalCommand &&
                  !localPet &&
                  !localMcp &&
                  !localPlan &&
                  !localReview &&
                  !hasReferences &&
                  bound &&
                  !steerPrimary &&
                  hasInput &&
                  onSteer
                    ? () => submitInput(onSteer)
                    : undefined
                }
                onPeek={onPeek}
                plan={availablePlan}
                onReference={(path) => {
                  const input = editor.current;
                  if (!input || disabled) return;
                  const start = input.selectionStart;
                  const end = input.selectionEnd;
                  const before = projection.value.slice(0, start);
                  const after = projection.value.slice(end);
                  const reference = `${before && !/\s$/u.test(before) ? " " : ""}${JSON.stringify(path)}${/^\s/u.test(after) ? "" : " "}`;
                  editDisplay(before + reference + after);
                  input.focus();
                  requestAnimationFrame(() => {
                    if (
                      document.activeElement === input &&
                      input.value === before + reference + after
                    )
                      input.setSelectionRange(start + reference.length, start + reference.length);
                  });
                }}
              >
                {permissions && <ComposerPermissions {...permissions} />}
              </ComposerAddMenu>
            </>
          }
          placeholder={placeholder}
          draft={projection.value}
          inlineDraft={hasReferences ? projection : undefined}
          computerMention={hasComputerMention ? computerMention : undefined}
          actionsBlocked={disabled}
          allowSubmitWhileBlocked={localPet && canTogglePet}
          hintId={hintId}
          submitMode={submitMode}
          onEdit={editDisplay}
        >
          {verifyingPluginReference && <LoadingIndicator label="正在验证插件引用" />}
          <ComposerModelControls
            inherited={inheritedModel}
            picker={pickerModels}
            disabled={modelControlsDisabled}
            commandRequest={
              modelCommandRequest?.scope === reviewScope ? modelCommandRequest : undefined
            }
            onCommandDismiss={focusEditor}
          />
          {bound && !hasDraft ? (
            <button
              type="button"
              className="composer-action is-stop"
              disabled={stopping}
              onClick={onStop}
              aria-label="停止回复"
              data-hover-tag="停止回复"
              data-hover-focus-key="Alt+3"
            >
              <span className="composer-action-stop-square" aria-hidden="true" />
              {stopping && <span className="composer-action-spinner" aria-hidden="true" />}
            </button>
          ) : (
            <button
              type={
                (waiting && !localPet && !exactLocalCommand) || showContinue ? "button" : "submit"
              }
              className={`composer-action ${waiting && !localPet && !exactLocalCommand ? "is-waiting" : "is-send"}`}
              disabled={showContinue ? !canContinue : !canSend}
              onClick={
                canContinue && onContinue ? () => onContinue(pickerModels.options) : undefined
              }
              aria-label={actionLabel}
              data-hover-tag={actionTitle}
              data-hover-key={
                !waiting && !showContinue
                  ? submitMode === "ctrl-enter"
                    ? "Ctrl+Enter"
                    : "Enter"
                  : undefined
              }
            >
              {waiting && !localPet && !exactLocalCommand ? (
                <span className="composer-action-spinner" aria-hidden="true" />
              ) : showContinue ? (
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              ) : (
                <ComposerSendIcon />
              )}
            </button>
          )}
        </ComposerInput>

        {context.saveError && (
          <p className="composer-feedback" role="status">
            无法保存上下文显示偏好，仅在此窗口生效。
          </p>
        )}
        {exactModelCommand && !canRunLocalCommand && (
          <p className="composer-feedback" role="status">
            {modelCommandsBlocked
              ? "当前无法调整模型设置。"
              : exactModelCommand.command === "model"
                ? "当前没有可选模型。"
                : "当前模型没有可调整的推理档位。"}
          </p>
        )}
        {petStatus && (
          <p className="composer-feedback" role={petStatus.error ? "alert" : "status"}>
            {petStatus.message}
          </p>
        )}
        {computerIssue && (
          <p className="composer-feedback" role="status">
            {computerIssue}
          </p>
        )}
        {hasReferences && !referenceSubmitAllowed && !referencesLocked && (
          <p className="composer-feedback" role="status">
            {references.length > MAX_RESOURCE_REFERENCES
              ? `每条消息最多引用 ${MAX_RESOURCE_REFERENCES} 项，请移除多余引用。`
              : "引用只能在已登记项目的主聊天空闲时随普通消息发送。请等待或移除引用。"}
          </p>
        )}
        {hasReferences && !hasDraft && referenceSubmitAllowed && (
          <p className="chat-sr-only" role="status">
            添加消息或图片后发送
          </p>
        )}
        {plan?.selected && (
          <p className="chat-sr-only" role="status">
            下条消息将请求计划模式。
          </p>
        )}
        {(attachments.error || attachments.reading) && (
          <p className="composer-feedback" role="status">
            {attachments.error || <LoadingSkeleton scene="control" label="正在读取附件" />}
          </p>
        )}
        {pickerModels.resolvingDefault && !disabled && (
          <p className="chat-sr-only" role="status">
            <LoadingSkeleton
              scene="control"
              label={newChat === null ? "正在确认当前聊天" : "正在读取新聊天的默认模型"}
            />
          </p>
        )}
        <span className="chat-sr-only" id={hintId}>
          {disabled && !localPet
            ? "可继续编辑草稿，暂不能发送。"
            : submitMode === "ctrl-enter"
              ? `Ctrl+Enter ${hintAction}，Enter 换行`
              : `Enter ${hintAction}，Shift+Enter 换行`}
        </span>
      </form>
      {resourceOpen && (
        <ComposerResourcePicker
          key={workspacePath}
          workspacePath={workspacePath}
          onAddReference={referenceSubmitAllowed ? addResourceReference : undefined}
          selectedReferences={references}
          referenceLimitReached={referenceSubmitAllowed && referenceLimitReached}
          onClose={() => {
            setResourceScope(null);
            if (resourceOpen) focusEditor();
          }}
          onInsertText={(name) => {
            const field = editor.current;
            if (
              !field ||
              !resourceAvailable ||
              field.value !== projection.value ||
              field.closest("[hidden], [inert]")
            )
              return;
            const before = projection.value.slice(0, field.selectionStart);
            const after = projection.value.slice(field.selectionEnd);
            const prefix = before && !/\s$/u.test(before) ? " " : "";
            const suffix = /^\s/u.test(after) ? "" : " ";
            const edited = before + prefix + name + suffix;
            const next = edited + after;
            editDisplay(next, edited.length);
            requestAnimationFrame(() => {
              if (field.isConnected && field.value === next && !field.closest("[hidden], [inert]"))
                field.setSelectionRange(edited.length, edited.length);
            });
          }}
        />
      )}
      {sketchOpen && (
        <ComposerSketch
          onAttach={(file) => {
            if (!cannotSketch) void attachments.add([file]);
          }}
          onClose={() => {
            setSketchOpen(false);
            requestAnimationFrame(() => addTrigger.current?.focus());
          }}
        />
      )}
    </>
  );
}
