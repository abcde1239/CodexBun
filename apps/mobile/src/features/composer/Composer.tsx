import { accents, typeScale } from "../../shared/theme/cardStyles";
import { compareComposerCommands } from "@codexbun/presentation/composer";
import { FileBadge } from "../resources/FileBadge";
import { LinkPopover } from "../resources/LinkPopover";
import { resourceDisplayName } from "@codexbun/presentation/resources";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  mobileChatPromptLimit,
  isMobileChatImageMimeType,
  mobileChatAttachmentMaxCount,
  mobileChatAttachmentMaxImages,
  type MobileChatAttachment,
  type ResourceReference,
} from "@codexbun/mobile-protocol/chats";
import {
  attachmentByteLength,
  attachmentDataUrl,
  attachmentSizeLabel,
  attachmentTextPreview,
} from "../../shared/attachments/attachmentData";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { ModalComposerKeyboardLayout } from "../../platform/KeyboardLayout";
import type { ChatCache } from "../../infrastructure/storage/chatCache";
import { ResourcePicker } from "../resources/ResourcePicker";
import { ResourceMention, type DraftReference } from "../resources/ResourceMention";
import { ControlPressable, Header, Icon, usePalette } from "../../shared/ui/Controls";
import { ComposerInput } from "./ComposerInput";
import { selectedBrowseHandle, type ResourceSymbol } from "../resources/resourceCatalog";
import {
  computerPrompt,
  composerTrigger,
  computerReference,
  nativeReplacement,
  plainComposerOffset,
  presentComposer,
  replaceComposer,
  type ComposerSelection,
} from "./composerEdit";
import { composerMessages } from "./composer.messages";
import type { IconName } from "../../shared/ui/Icon";
import { useComposerFiles, type SearchComposerFiles } from "./useComposerFiles";
import { useComposerPathMarkers } from "./useComposerPathMarkers";

export type ComposerAttachmentAccess =
  | "available"
  | "checking"
  | "unsupported"
  | "denied"
  | "unreachable"
  | "waiting";

const attachmentReasons = {
  unsupported: composerMessages.attachmentsUnsupported,
  denied: composerMessages.attachmentsDenied,
  unreachable: composerMessages.attachmentsUnreachable,
  waiting: composerMessages.attachmentsWaiting,
};
const noAttachments: MobileChatAttachment[] = [];

export type ComposerCommand = {
  name: string;
  label: string;
  icon: IconName;
  standalone?: boolean;
  /** A standalone handler may return false to leave the draft and menu intact. */
  run: () => boolean | void;
};

const reservedLocalCommands = new Set(["status", "pin", "archive", "rename"]);
function isStandaloneCommand(command: ComposerCommand) {
  return command.standalone === true || reservedLocalCommands.has(command.name.toLowerCase());
}

export type RenderComposer = (
  controls: ReactNode,
  commands: readonly ComposerCommand[],
) => ReactNode;

type ComposerProps = {
  editLabels?: { input: string; send: string };
  computerAllowed?: boolean;
  thread: string;
  cache: ChatCache;
  references: DraftReference[];
  openResource?: (handle: string) => void;
  changeReferences: (items: DraftReference[]) => void;
  controls: ReactNode;
  commands?: readonly ComposerCommand[];
  searchFiles?: SearchComposerFiles;
  draft: string;
  onChange: (text: string) => void;
  onFocusChange?: (focused: boolean) => void;
  initialSelection?: ComposerSelection;
  restoreSelection?: ComposerSelection;
  onSelectionChange?: (selection: ComposerSelection) => void;
  onSend: () => void;
  running?: boolean;
  onStop?: () => void;
  disabled: boolean;
  editable?: boolean;
  attachments?: MobileChatAttachment[];
  attachmentAccess?: ComposerAttachmentAccess;
  attachmentPickerPaused?: boolean;
  retryAttachmentAccess?: () => void;
  changeAttachments?: (items: MobileChatAttachment[]) => void;
};

export function Composer(props: ComposerProps) {
  return <ThreadComposer key={props.thread} {...props} />;
}

function ThreadComposer({
  editLabels,
  computerAllowed,
  controls,
  commands,
  searchFiles,
  draft,
  onChange,
  onFocusChange,
  onSend,
  running,
  onStop,
  disabled,
  editable = true,
  thread,
  cache,
  references,
  changeReferences,
  openResource,
  initialSelection,
  restoreSelection,
  onSelectionChange,
  attachments = noAttachments,
  attachmentAccess = "checking",
  attachmentPickerPaused,
  retryAttachmentAccess,
  changeAttachments,
}: ComposerProps) {
  const c = usePalette();
  const [focused, setFocused] = useState(false);
  const [resourceMenu, setResourceMenu] = useState<"categories" | ResourceSymbol | null>(null);
  const [attachmentIssue, setAttachmentIssue] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [preview, setPreview] = useState<MobileChatAttachment>();
  const pickLock = useRef(false);
  const pickOwner = useRef<object | undefined>(undefined);
  const invalidatePick =
    !editable ||
    attachmentAccess === "denied" ||
    attachmentAccess === "unsupported" ||
    attachmentAccess === "waiting";
  // The system picker can briefly background Android. Draft lifetime is separate
  // from foreground presence.
  useLayoutEffect(() => {
    pickOwner.current = {};
    return () => {
      pickOwner.current = undefined;
    };
  }, [attachments, invalidatePick]);
  const pickerEnabled =
    attachmentAccess === "available" &&
    !attachmentPickerPaused &&
    !!changeAttachments &&
    editable &&
    !running &&
    !picking;
  const attachmentLimit = attachments.length >= mobileChatAttachmentMaxCount;
  const imageLimit =
    attachments.filter((item) => isMobileChatImageMimeType(item.mimeType)).length >=
    mobileChatAttachmentMaxImages;
  const checkingAttachments = attachmentAccess === "checking";
  const attachmentReason =
    attachmentAccess === "available" || checkingAttachments
      ? undefined
      : attachmentReasons[attachmentAccess];
  const [selection, setSelection] = useState(initialSelection ?? { start: 0, end: 0 });
  const [selectionRequest, requestSelection] = useState(initialSelection);
  const nativeSelection = useRef(selection);
  useEffect(() => {
    if (!restoreSelection) return;
    nativeSelection.current = restoreSelection;
    setSelection(restoreSelection);
    requestSelection(restoreSelection);
  }, [restoreSelection]);
  function trackSelection(next: ComposerSelection) {
    nativeSelection.current = next;
    setSelection(next);
    onSelectionChange?.(next);
  }
  const editor = presentComposer(draft, references);
  const { markers: projectPaths, editPaths } = useComposerPathMarkers(searchFiles, draft);
  const [pathHint, setPathHint] = useState<{ id: number; y: number }>();
  const hintedPath = projectPaths.find((marker) => marker.id === pathHint?.id)?.path;
  const unplaced = references.filter((item) => item.draftOffset === undefined);
  const start = Math.min(selection.start, editor.text.length);
  const end = Math.min(selection.end, editor.text.length);
  const trigger = composerTrigger(editor, { start, end }, !!editLabels);
  const pickerSymbol =
    resourceMenu === "categories" ? null : (resourceMenu ?? (focused && trigger?.trigger));
  function updateDraft(
    next: ReturnType<typeof replaceComposer>,
    nativeText?: string,
    addedPath?: { path: string; start: number; end: number },
  ) {
    editPaths(next.draft, next.draftEdit, addedPath);
    const caret = { start: next.caret, end: next.caret };
    trackSelection(caret);
    if (nativeText !== next.rendered.text) requestSelection(caret);
    if (references.length || next.references.length) changeReferences(next.references);
    onChange(next.draft);
  }
  const computerMatch =
    trigger?.trigger === "@" &&
    composerMessages.computerLabel.toLowerCase().includes(trigger.query.toLowerCase());
  function choose(item: ResourceReference, inline: boolean) {
    const duplicate = references.some((ref) => ref.handle === item.handle);
    if (
      duplicate ||
      references.length >= 8 ||
      references.some((x) => x.handle === computerReference.handle)
    )
      return;
    const replaceTrigger =
      trigger &&
      trigger.trigger !== "/" &&
      (!resourceMenu || (item === computerReference && computerMatch));
    const from = replaceTrigger ? trigger.start : inline ? start : end;
    const inside = editor.spans.find((span) => span.start < from && from < span.end);
    const replaceStart = from === end && inside ? inside.end : from;
    const replaceEnd = from === end ? replaceStart : end;
    updateDraft(
      replaceComposer(editor, references, replaceStart, replaceEnd, "", {
        ...item,
        ...(inline && { draftOffset: 0 }),
      }),
    );
    setResourceMenu(null);
  }
  async function pickAttachments(fromClipboard = false) {
    if (
      !pickerEnabled ||
      attachmentLimit ||
      (fromClipboard && imageLimit) ||
      !changeAttachments ||
      pickLock.current
    )
      return;
    const owner = pickOwner.current;
    pickLock.current = true;
    setPicking(true);
    setResourceMenu(null);
    setAttachmentIssue(undefined);
    try {
      const { pickComposerAttachments, pasteComposerImage } = await import("./composerAttachments");
      const { items, warning } = await (
        fromClipboard ? pasteComposerImage : pickComposerAttachments
      )(attachments);
      if (pickOwner.current !== owner) return;
      if (items.length !== attachments.length) changeAttachments(items);
      setAttachmentIssue(warning);
    } catch {
      if (pickOwner.current === owner)
        setAttachmentIssue(
          fromClipboard ? composerMessages.clipboardReadFailed : composerMessages.filePickerFailed,
        );
    } finally {
      pickLock.current = false;
      if (pickOwner.current) setPicking(false);
    }
  }
  const addDisabled = !editable || (!changeAttachments && (running || references.length >= 8));
  const selectedComputer = references.some((item) => item.handle === computerReference.handle);
  const query = resourceMenu ? "" : (trigger?.query ?? "");
  const computerChoice = !editLabels && !running && !references.length && (
    <ControlPressable
      accessibilityRole="button"
      accessibilityLabel={composerMessages.chooseComputer}
      focusIndicator="fill"
      disabled={!editable || picking}
      onPress={() => choose(computerReference, true)}
      style={({ pressed }) => [styles.category, pressed && { backgroundColor: c.tint }]}
    >
      <Icon name="display-outline" size={21} color={accents(c.dark).purple.ink} />
      <Text style={{ color: c.ink, ...typeScale.title }}>{composerMessages.computerLabel}</Text>
    </ControlPressable>
  );
  const commandToken = editable && !picking && pickerSymbol === "/" ? trigger : null;
  const canRunStandalone =
    editable &&
    !running &&
    !picking &&
    !attachments.length &&
    !references.length &&
    !projectPaths.length;
  const standaloneToken =
    commandToken &&
    canRunStandalone &&
    !editor.text.slice(0, commandToken.start).trim() &&
    !editor.text.slice(commandToken.end).trim();
  const slashCommands =
    commandToken && commands
      ? commands
          .filter(
            (command) =>
              (!isStandaloneCommand(command) || standaloneToken) &&
              (command.name.startsWith(query.toLowerCase()) || command.label.includes(query)),
          )
          .sort((a, b) => compareComposerCommands(a.name, b.name, query))
      : [];
  const fileToken =
    editable &&
    !running &&
    !picking &&
    !selectedComputer &&
    references.length < 8 &&
    !resourceMenu &&
    pickerSymbol === "@" &&
    trigger?.query
      ? trigger
      : null;
  const filePaths = useComposerFiles(searchFiles, fileToken?.query);
  const fileChoices = fileToken
    ? filePaths.map((path) => {
        const before = editor.text.slice(0, fileToken.start);
        const after = editor.text.slice(fileToken.end);
        const leading = before && !/\s$/u.test(before) ? " " : "";
        const quoted = JSON.stringify(path);
        const text = `${leading}${quoted}${/^\s/u.test(after) ? "" : " "}`;
        return {
          path,
          text,
          quoteOffset: leading.length,
          quoteLength: quoted.length,
          disabled:
            draft.length - (fileToken.end - fileToken.start) + text.length > mobileChatPromptLimit,
        };
      })
    : [];
  function chooseFile({
    path,
    text,
    quoteOffset,
    quoteLength,
    disabled,
  }: (typeof fileChoices)[number]) {
    if (!fileToken || disabled) return;
    const next = replaceComposer(editor, references, fileToken.start, fileToken.end, text);
    const start = next.draftEdit.start + quoteOffset;
    updateDraft(next, undefined, { path, start, end: start + quoteLength });
  }
  const showComputer = pickerSymbol === "@" && (resourceMenu || computerMatch) && computerChoice;
  const resourceChoices =
    showComputer || fileChoices.length ? (
      <View>
        {showComputer && (
          <>
            <Text accessibilityRole="header" style={[styles.choiceHeading, { color: c.soft }]}>
              {composerMessages.addGroup}
            </Text>
            {showComputer}
          </>
        )}
        {!!fileChoices.length && (
          <Text accessibilityRole="header" style={[styles.choiceHeading, { color: c.soft }]}>
            {composerMessages.projectFiles}
          </Text>
        )}
        {fileChoices.map((choice) => (
          <ControlPressable
            key={choice.path}
            accessibilityRole="button"
            accessibilityLabel={composerMessages.insertProjectFile(choice.path)}
            focusIndicator="fill"
            accessibilityState={{ disabled: choice.disabled }}
            disabled={choice.disabled}
            onPress={() => chooseFile(choice)}
            style={({ pressed }) => [
              styles.category,
              { opacity: choice.disabled ? 0.5 : 1 },
              pressed && { backgroundColor: c.tint },
            ]}
          >
            <FileBadge name={choice.path} size={18} />
            <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, color: c.ink }}>
              {choice.path}
            </Text>
          </ControlPressable>
        ))}
      </View>
    ) : null;
  const exactText = editor.text.trim().toLowerCase();
  const exactDraft = draft.trim().toLowerCase();
  const exactCommand = commands?.find(
    (command) =>
      (isStandaloneCommand(command) ? exactDraft : exactText) === `/${command.name.toLowerCase()}`,
  );
  const reservedName =
    exactDraft.startsWith("/") && reservedLocalCommands.has(exactDraft.slice(1))
      ? exactDraft.slice(1)
      : undefined;
  const localCommandName = exactCommand?.name ?? reservedName;
  const length = computerPrompt(draft, references).length;
  const tooLong = length > mobileChatPromptLimit;
  const sendDisabled = localCommandName
    ? !exactCommand ||
      !editable ||
      picking ||
      (isStandaloneCommand(exactCommand) && !canRunStandalone)
    : tooLong || disabled || picking || (selectedComputer && (!computerAllowed || running));
  function runCommand(command: ComposerCommand, start: number, end: number) {
    const standalone = isStandaloneCommand(command);
    if (standalone && (!canRunStandalone || command.run() === false)) return;
    setResourceMenu(null);
    updateDraft(replaceComposer(editor, references, start, end, ""));
    if (!standalone) command.run();
  }
  function submit() {
    if (sendDisabled) return;
    if (exactCommand) runCommand(exactCommand, 0, editor.text.length);
    else if (!localCommandName) onSend();
  }
  const dock = (
    <View style={styles.dock}>
      {!!unplaced.length && (
        <ScrollView
          style={{ maxHeight: 100 }}
          contentContainerStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}
          keyboardShouldPersistTaps="handled"
        >
          {unplaced.map((item) => (
            <View
              key={item.handle}
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderRadius: 12,
                backgroundColor: c.fill,
              }}
            >
              {openResource && item.kind !== "apps" ? (
                <ControlPressable
                  focusIndicator="fill"
                  accessibilityRole="button"
                  accessibilityLabel={composerMessages.openResource(
                    resourceDisplayName(item.name, item.presentation?.displayName),
                  )}
                  onPress={() => openResource(selectedBrowseHandle(item)!)}
                  style={{ minHeight: 48, justifyContent: "center", paddingLeft: 10 }}
                >
                  <ResourceMention item={item} />
                </ControlPressable>
              ) : (
                <View style={{ paddingLeft: 10 }}>
                  <ResourceMention item={item} />
                </View>
              )}
              <ControlPressable
                focusIndicator="fill"
                accessibilityRole="button"
                accessibilityLabel={composerMessages.removeResource(
                  resourceDisplayName(item.name, item.presentation?.displayName),
                )}
                onPress={() =>
                  changeReferences(references.filter((ref) => ref.handle !== item.handle))
                }
                style={{
                  minHeight: 48,
                  maxWidth: "100%",
                  paddingHorizontal: 10,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  borderRadius: 12,
                  backgroundColor: c.fill,
                }}
              >
                <Icon name="close" size={14} color={c.soft} />
              </ControlPressable>
            </View>
          ))}
        </ScrollView>
      )}
      {resourceMenu === "categories" && (
        <ScrollView
          style={[styles.categoryPanel, { backgroundColor: c.composer, borderColor: c.line }]}
          contentContainerStyle={styles.categories}
          keyboardShouldPersistTaps="handled"
        >
          {computerChoice}
          {changeAttachments && (
            <>
              <View style={styles.attachmentActions}>
                {[composerMessages.addPhotosAndFiles, composerMessages.pasteImage].map(
                  (label, index) => {
                    const fromClipboard = index === 1;
                    const unavailable =
                      !pickerEnabled || attachmentLimit || (fromClipboard && imageLimit);
                    return (
                      <ControlPressable
                        key={label}
                        focusIndicator="fill"
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        accessibilityState={{ disabled: unavailable, busy: checkingAttachments }}
                        disabled={unavailable}
                        onPress={() => void pickAttachments(fromClipboard)}
                        style={({ pressed }) => [
                          styles.category,
                          pressed && { backgroundColor: c.tint },
                        ]}
                      >
                        <Icon
                          name={fromClipboard ? "clipboard" : "clip"}
                          size={16}
                          color={unavailable ? c.soft : c.ink}
                        />
                        <Text style={{ color: unavailable ? c.soft : c.ink }}>{label}</Text>
                        {checkingAttachments && !fromClipboard && (
                          <ActivityIndicator
                            size="small"
                            color={c.soft}
                            accessibilityLabel={composerMessages.checkingAttachmentCapability}
                          />
                        )}
                      </ControlPressable>
                    );
                  },
                )}
              </View>
              {!checkingAttachments && (attachmentReason || attachmentLimit || imageLimit) && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.attachmentReason, { color: c.soft }]}
                >
                  {attachmentReason ??
                    (attachmentLimit
                      ? composerMessages.attachmentLimit
                      : composerMessages.imageLimit)}
                </Text>
              )}
              {retryAttachmentAccess &&
                (attachmentAccess === "unsupported" ||
                  attachmentAccess === "denied" ||
                  attachmentAccess === "unreachable") && (
                  <ControlPressable
                    accessibilityRole="button"
                    onPress={retryAttachmentAccess}
                    style={({ pressed }) => [
                      styles.category,
                      pressed && { backgroundColor: c.tint },
                    ]}
                  >
                    <Text style={{ color: c.blue }}>
                      {composerMessages.recheckAttachmentCapability}
                    </Text>
                  </ControlPressable>
                )}
            </>
          )}
          {(["@", "$"] as const).map((symbol) => (
            <ControlPressable
              focusIndicator="fill"
              key={symbol}
              accessibilityRole="button"
              disabled={running || references.length >= 8}
              onPress={() => setResourceMenu(symbol)}
              style={({ pressed }) => [styles.category, pressed && { backgroundColor: c.tint }]}
            >
              <Icon
                name={symbol === "@" ? "plugins" : "skills"}
                size={17}
                color={running || references.length >= 8 ? c.soft : c.ink}
              />
              <Text style={{ color: running || references.length >= 8 ? c.soft : c.ink }}>
                {symbol === "@" ? composerMessages.appsAndPlugins : composerMessages.skillsAndApps}
              </Text>
            </ControlPressable>
          ))}
        </ScrollView>
      )}
      {selectedComputer && !computerAllowed && (
        <Text style={{ color: c.soft }}>{composerMessages.computerRequiresPermission}</Text>
      )}
      {!running &&
        !selectedComputer &&
        !!pickerSymbol &&
        (pickerSymbol === "/" ? (
          commandToken &&
          slashCommands.length > 0 && (
            <ScrollView
              keyboardShouldPersistTaps="always"
              style={{
                maxHeight: 268,
                flexShrink: 1,
                flexGrow: 0,
                backgroundColor: c.fill,
                borderRadius: 18,
              }}
              contentContainerStyle={{ padding: 8 }}
            >
              <Text accessibilityRole="header" style={[styles.choiceHeading, { color: c.soft }]}>
                {composerMessages.commands}
              </Text>
              {slashCommands.map((command) => (
                <ControlPressable
                  key={command.name}
                  accessibilityRole="button"
                  accessibilityLabel={`/${command.name}`}
                  accessibilityHint={command.label}
                  focusIndicator="fill"
                  onPress={() => {
                    if (isStandaloneCommand(command)) {
                      if (standaloneToken) runCommand(command, 0, editor.text.length);
                    } else runCommand(command, commandToken.start, commandToken.end);
                  }}
                  style={({ pressed }) => [styles.category, pressed && { backgroundColor: c.tint }]}
                >
                  <Icon name={command.icon} size={21} color={c.blue} />
                  <Text style={{ color: c.ink, ...typeScale.title, flexShrink: 1 }}>
                    {command.label}
                  </Text>
                  <Text style={{ color: c.soft, ...typeScale.caption }}>/{command.name}</Text>
                </ControlPressable>
              ))}
            </ScrollView>
          )
        ) : references.length < 8 ? (
          <ResourcePicker
            key={pickerSymbol}
            symbol={pickerSymbol}
            query={query}
            localChoice={resourceChoices}
            selected={references}
            cache={cache}
            thread={thread}
            choose={choose}
          />
        ) : (
          <Text style={{ color: c.soft }}>{composerMessages.resourceLimit}</Text>
        ))}
      {tooLong && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.danger, paddingHorizontal: 8 }}>
          {length} / {mobileChatPromptLimit}
        </Text>
      )}
      {attachmentIssue && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.danger, paddingHorizontal: 8 }}>
          {attachmentIssue}
        </Text>
      )}
      {!!attachments.length && attachmentReason && resourceMenu !== "categories" && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.soft, paddingHorizontal: 8 }}>
          {attachmentReason}
        </Text>
      )}
      {preview && attachments.includes(preview) && (
        <DraftAttachmentPreview item={preview} close={() => setPreview(undefined)} />
      )}
      <View
        style={[
          styles.card,
          { backgroundColor: focused ? c.page : c.composer, borderColor: c.line },
        ]}
      >
        {(picking || attachments.length > 0) && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.attachments}
          >
            {attachments.map((item, index) => {
              const uri = attachmentDataUrl(item);
              const removeDisabled = picking || !editable || !changeAttachments;
              return (
                <View
                  key={index}
                  style={[styles.attachment, { backgroundColor: c.page, borderColor: c.line }]}
                >
                  <View
                    pointerEvents="none"
                    importantForAccessibility="no-hide-descendants"
                    style={styles.attachmentArt}
                  >
                    {uri ? (
                      <Image
                        accessible={false}
                        source={{ uri }}
                        resizeMode="cover"
                        style={StyleSheet.absoluteFill}
                      />
                    ) : (
                      <>
                        <View style={styles.fileArt}>
                          <FileBadge name={item.name} size={30} />
                        </View>
                        <View style={[styles.fileLabel, { backgroundColor: c.fill }]}>
                          <Text
                            ellipsizeMode="middle"
                            numberOfLines={1}
                            style={[styles.attachmentName, { color: c.ink }]}
                          >
                            {item.name}
                          </Text>
                        </View>
                      </>
                    )}
                  </View>
                  <ControlPressable
                    accessibilityRole="button"
                    accessibilityLabel={composerMessages.previewAttachment(item.name)}
                    onPress={() => setPreview(item)}
                    style={({ pressed }) => [
                      styles.attachmentDetails,
                      pressed && { backgroundColor: c.tint, opacity: 0.4 },
                    ]}
                  />
                  <ControlPressable
                    accessibilityRole="button"
                    accessibilityLabel={composerMessages.removeResource(item.name)}
                    accessibilityState={{ disabled: removeDisabled }}
                    disabled={removeDisabled}
                    onPress={() => {
                      setAttachmentIssue(undefined);
                      changeAttachments?.(attachments.filter((_, position) => position !== index));
                    }}
                    style={[
                      styles.target,
                      styles.attachmentRemove,
                      removeDisabled && { opacity: 0.45 },
                    ]}
                  >
                    {({ pressed }) => (
                      <View
                        style={[styles.removeBadge, { backgroundColor: pressed ? c.tint : c.fill }]}
                      >
                        <Icon name="close" size={18} color={c.ink} />
                      </View>
                    )}
                  </ControlPressable>
                </View>
              );
            })}
            {picking && (
              <ActivityIndicator
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={composerMessages.readingAttachment}
                accessibilityLiveRegion="polite"
                size="small"
                color={c.soft}
                style={styles.attachmentReading}
              />
            )}
          </ScrollView>
        )}
        {!!projectPaths.length && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.references}
          >
            {projectPaths.map((marker) => (
              <ControlPressable
                key={marker.id}
                accessibilityRole="button"
                accessibilityLabel={composerMessages.showProjectFilePath(marker.path)}
                accessibilityState={{ expanded: pathHint?.id === marker.id }}
                onPress={(event) => setPathHint({ id: marker.id, y: event.nativeEvent.pageY })}
                style={styles.referenceTarget}
              >
                {({ pressed }) => (
                  <View
                    style={[
                      styles.referenceChip,
                      {
                        backgroundColor:
                          pressed || pathHint?.id === marker.id ? c.tint : c.composer,
                        borderColor: c.line,
                      },
                    ]}
                  >
                    <FileBadge name={marker.path} size={16} />
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="middle"
                      style={[styles.referenceLabel, { color: c.ink }]}
                    >
                      {marker.path}
                    </Text>
                  </View>
                )}
              </ControlPressable>
            ))}
          </ScrollView>
        )}
        {hintedPath && pathHint && (
          <LinkPopover path={hintedPath} y={pathHint.y} close={() => setPathHint(undefined)} />
        )}
        <ComposerInput
          editLabel={editLabels?.input}
          editor={editor}
          editable={editable}
          selectionRequest={selectionRequest}
          onSelection={trackSelection}
          onOpen={openResource}
          onRemove={(span) =>
            updateDraft(replaceComposer(editor, references, span.start, span.end, ""))
          }
          onFocus={() => {
            setFocused(true);
            onFocusChange?.(true);
            for (const kind of ["apps", "plugins"] as const)
              void cache.resources(thread, kind).catch(() => {});
          }}
          onBlur={() => {
            setFocused(false);
            onFocusChange?.(false);
          }}
          onEdit={(text) => {
            setResourceMenu(null);
            const edit = nativeReplacement(editor.text, text, nativeSelection.current);
            if (text === editor.text) {
              if (edit.start < edit.end) {
                const start = plainComposerOffset(editor, edit.start);
                const end = plainComposerOffset(editor, edit.end);
                editPaths(draft, { start, end, length: end - start });
              }
              return;
            }
            const next = replaceComposer(editor, references, edit.start, edit.end, edit.insert);
            updateDraft(next, text);
          }}
        />
        <View style={styles.toolbar}>
          <ControlPressable
            focusIndicator="fill"
            accessibilityRole="button"
            accessibilityLabel={
              changeAttachments
                ? composerMessages.addAttachmentOrResource
                : composerMessages.addResource
            }
            accessibilityState={{
              expanded: !!resourceMenu,
              disabled: addDisabled,
            }}
            disabled={addDisabled}
            onPress={() => setResourceMenu(resourceMenu ? null : "categories")}
            style={({ pressed }) => [
              styles.target,
              pressed && { backgroundColor: c.tint },
              addDisabled && { opacity: 0.4 },
            ]}
          >
            <Icon name={resourceMenu ? "close" : "add"} size={20} color={c.ink} />
          </ControlPressable>
          <View style={styles.space}>{controls}</View>
          {running && (
            <ControlPressable
              focusIndicator="fill"
              accessibilityRole="button"
              accessibilityLabel={composerMessages.stopTurn}
              accessibilityState={{ disabled: !onStop }}
              disabled={!onStop}
              onPress={onStop}
              style={({ pressed }) => [styles.target, pressed && { backgroundColor: c.tint }]}
            >
              <View
                style={{
                  width: 13,
                  height: 13,
                  borderRadius: 2,
                  backgroundColor: onStop ? c.ink : c.soft,
                }}
              />
            </ControlPressable>
          )}
          <ControlPressable
            focusIndicator="fill"
            accessibilityRole="button"
            accessibilityLabel={
              editLabels?.send ??
              (localCommandName
                ? composerMessages.runCommand(localCommandName)
                : running
                  ? composerMessages.appendToTurn
                  : attachments.length
                    ? composerMessages.sendWithAttachments
                    : composerMessages.sendText)
            }
            accessibilityState={{ disabled: sendDisabled }}
            disabled={sendDisabled}
            onPress={submit}
            style={styles.target}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.send,
                  {
                    backgroundColor: sendDisabled
                      ? c.fill
                      : pressed
                        ? c.composerSendPressed
                        : c.composerSend,
                  },
                ]}
              >
                <View accessible={false} style={styles.arrow}>
                  <View
                    style={[
                      styles.shaft,
                      { backgroundColor: sendDisabled ? c.soft : c.composerSendInk },
                    ]}
                  />
                  <View
                    style={[
                      styles.head,
                      { borderColor: sendDisabled ? c.soft : c.composerSendInk },
                    ]}
                  />
                </View>
              </View>
            )}
          </ControlPressable>
        </View>
      </View>
    </View>
  );
  return editLabels ? <ModalComposerKeyboardLayout>{dock}</ModalComposerKeyboardLayout> : dock;
}

function DraftAttachmentPreview({
  item,
  close,
}: {
  item: MobileChatAttachment;
  close: () => void;
}) {
  const c = usePalette();
  const uri = attachmentDataUrl(item);
  const preview = uri ? undefined : attachmentTextPreview(item);
  return (
    <MotionModal
      visible
      transparent={!!uri}
      animationType={uri ? "fade" : "slide"}
      onRequestClose={close}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: uri ? c.viewer : c.page }}>
        <Header title={item.name} back={close} />
        <Text style={{ color: c.soft, ...typeScale.caption, padding: 16 }}>
          {item.mimeType} · {attachmentSizeLabel(attachmentByteLength(item.base64))}
        </Text>
        {uri ? (
          <Image
            source={{ uri }}
            accessibilityLabel={item.name}
            resizeMode="contain"
            style={{ flex: 1 }}
          />
        ) : preview ? (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}>
            <Text selectable style={{ color: c.ink, ...typeScale.code }}>
              {item.base64.length ? preview.text : composerMessages.emptyTextFile}
            </Text>
            {preview.truncated && (
              <Text style={{ color: c.soft }}>{composerMessages.truncatedFile}</Text>
            )}
          </ScrollView>
        ) : null}
      </SafeAreaView>
    </MotionModal>
  );
}

const styles = StyleSheet.create({
  dock: { flexShrink: 1, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6, gap: 4 },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 3,
  },
  toolbar: { flexDirection: "row", alignItems: "center" },
  space: { flex: 1, minWidth: 0 },
  categoryPanel: { flexGrow: 0, maxHeight: 150, borderRadius: 16, borderWidth: 1 },
  categories: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 8 },
  choiceHeading: { paddingHorizontal: 10, paddingVertical: 6, ...typeScale.caption },
  category: {
    minHeight: 48,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 18,
  },
  attachmentActions: { flexDirection: "row", flexWrap: "wrap", width: "100%" },
  attachmentReason: { width: "100%", paddingHorizontal: 12, paddingVertical: 4 },
  attachments: {
    paddingHorizontal: 8,
    paddingTop: 6,
    flexDirection: "row",
    gap: 8,
  },
  attachment: {
    width: 100,
    minHeight: 100,
    aspectRatio: 1,
    borderWidth: 1,
    borderRadius: 14,
  },
  attachmentArt: { ...StyleSheet.absoluteFill, borderRadius: 13, overflow: "hidden" },
  attachmentReading: { width: 48, height: 48, alignSelf: "center" },
  attachmentDetails: {
    position: "absolute",
    top: 50,
    bottom: 0,
    left: 0,
    right: 0,
    borderBottomLeftRadius: 13,
    borderBottomRightRadius: 13,
  },
  attachmentRemove: { position: "absolute", top: 0, right: 0 },
  removeBadge: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 13,
  },
  fileArt: { flex: 1, justifyContent: "center", alignItems: "center" },
  fileLabel: {
    minHeight: 32,
    paddingHorizontal: 8,
    flexDirection: "row",
    gap: 5,
    alignItems: "center",
  },
  attachmentName: { flexShrink: 1, ...typeScale.caption },
  references: { paddingHorizontal: 8, gap: 6 },
  referenceTarget: { minHeight: 48, maxWidth: 236, justifyContent: "center", borderRadius: 14 },
  referenceChip: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 6,
  },
  referenceLabel: { flexShrink: 1, ...typeScale.caption },
  target: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  arrow: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  shaft: { width: 1.8, height: 15, borderRadius: 1 },
  head: {
    position: "absolute",
    top: 3,
    width: 9,
    height: 9,
    borderLeftWidth: 1.8,
    borderTopWidth: 1.8,
    transform: [{ rotate: "45deg" }],
  },
});
