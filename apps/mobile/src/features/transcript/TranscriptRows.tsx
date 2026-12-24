import { typeScale } from "../../shared/theme/cardStyles";
import type { useTranscriptScroll } from "./TranscriptScroll";
import { Component, memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import type {
  MobileAttachmentPreparation,
  MobileFileLink,
  MobileFilePreview,
  MobileQuestionAnswerSummary,
  Progress,
  TimelineLine,
} from "@codexbun/mobile-protocol/chats";
import { mobileCheckForDisplay, type MobileProjectCheck } from "@codexbun/mobile-protocol/checks";
import { commandStatus, groupAdjacent } from "@codexbun/presentation";
import { MessageAttachments } from "./MessageAttachments";
import { ChatMessage } from "./ChatMessage";
import { ControlPressable, Icon, usePalette } from "../../shared/ui/Controls";
import { ActivityRow, CommandRow } from "./ToolRows";
import { userBubbleStyles } from "./userBubbleStyles";
import { transcriptMessages } from "../../shared/messages/transcript";

export type MobileTranscriptLine = TimelineLine & { attachmentImages?: (string | undefined)[] };

// A rich message may fail to render on a particular native runtime. Keep the
// original text and the surrounding conversation (including its receipt) mounted.
class MessageBoundary extends Component<
  { children: ReactNode; text: string; color: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Text selectable style={{ color: this.props.color }}>
        {this.props.text}
      </Text>
    ) : (
      this.props.children
    );
  }
}

type RowGroupProps = {
  rows: MobileTranscriptLine[];
  showWork: boolean;
  workOpen: boolean;
  toggleWork: (id: string) => void;
  live: ReadonlySet<string | undefined>;
  rowKey: (row: TimelineLine) => string;
  open: boolean;
  toggle: (rows: TimelineLine[], open: boolean) => void;
  onEdit?: (key: string, text: string) => void;
  onFile?: (link: MobileFileLink) => void;
  loadFile?: (link: MobileFileLink) => Promise<MobileFilePreview>;
};

function samePreparation(left?: MobileAttachmentPreparation, right?: MobileAttachmentPreparation) {
  if (left === right) return true;
  if (left?.kind !== right?.kind) return false;
  if (left?.kind !== "excerpt" || right?.kind !== "excerpt") return true;
  const a = left.range;
  const b = right.range;
  return (
    a.kind === b.kind &&
    (a.kind === "xlsx"
      ? b.kind === "xlsx" && a.sheet === b.sheet
      : b.kind !== "xlsx" && a.page === b.page)
  );
}

function sameRow(left: MobileTranscriptLine, right: MobileTranscriptLine) {
  if (left === right) return true;
  if (
    left.work?.answer !== right.work?.answer ||
    left.work?.durationMs !== right.work?.durationMs ||
    left.work?.fold !== right.work?.fold
  )
    return false;
  if (!left.id || left.id !== right.id || left.text !== right.text) return false;
  if (left.role === "command" && right.role === "command")
    return (
      left.command === right.command &&
      left.output === right.output &&
      left.status === right.status &&
      left.exitCode === right.exitCode &&
      left.final === right.final &&
      (left.check === right.check || JSON.stringify(left.check) === JSON.stringify(right.check))
    );
  if (left.role === "activity" && right.role === "activity")
    return (
      (left.answeredQuestion === right.answeredQuestion ||
        (left.answeredQuestion?.length === right.answeredQuestion?.length &&
          left.answeredQuestion?.every(
            (entry, i) =>
              entry.question === right.answeredQuestion?.[i].question &&
              entry.answer === right.answeredQuestion[i].answer,
          ))) &&
      JSON.stringify(left.computerApprovalReceipt) ===
        JSON.stringify(right.computerApprovalReceipt) &&
      left.kind === right.kind &&
      left.status === right.status &&
      left.toolType === right.toolType &&
      left.imagePreview?.href === right.imagePreview?.href &&
      left.imagePreview?.ticket === right.imagePreview?.ticket
    );
  if (left.role !== "assistant" || right.role !== "assistant") return false;
  const a = left.fileLinks;
  const b = right.fileLinks;
  const leftAttachments = left.attachments ?? [];
  const rightAttachments = right.attachments ?? [];
  return (
    left.plan === right.plan &&
    left.truncated === right.truncated &&
    left.resourceLabels === right.resourceLabels &&
    leftAttachments.length === rightAttachments.length &&
    leftAttachments.every((entry, index) => {
      const other = rightAttachments[index];
      return (
        entry.name === other.name &&
        entry.mimeType === other.mimeType &&
        entry.bytes === other.bytes &&
        entry.preview?.href === other.preview?.href &&
        entry.preview?.ticket === other.preview?.ticket &&
        entry.preview?.image === other.preview?.image &&
        samePreparation(entry.preparation, other.preparation)
      );
    }) &&
    (a === b ||
      (!!a &&
        !!b &&
        a.length === b.length &&
        a.every(
          (link, i) =>
            link.href === b[i].href && link.ticket === b[i].ticket && link.image === b[i].image,
        )))
  );
}

function imageName(href: string) {
  const name = href.split("/").pop() || transcriptMessages.image;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function opensByDefault(row: TimelineLine) {
  return row.role === "activity" && !!row.answeredQuestion;
}

function AnsweredQuestionRow({
  questions,
  open,
  onToggle,
}: {
  questions: MobileQuestionAnswerSummary[];
  open: boolean;
  onToggle: () => void;
}) {
  const c = usePalette();
  const [hovered, setHovered] = useState(false);
  const title = transcriptMessages.answeredQuestions(questions.length);
  return (
    <View style={[userBubbleStyles.frame, { backgroundColor: c.bubble }]}>
      <ControlPressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => [
          userBubbleStyles.insets,
          answerStyles.summary,
          (pressed || hovered) && { backgroundColor: c.fill },
          pressed && { opacity: 0.7 },
        ]}
      >
        <Text importantForAccessibility="no" style={{ color: c.soft }}>
          ✓
        </Text>
        <Text style={{ color: c.soft, ...typeScale.caption, flexShrink: 1 }}>{title}</Text>
        <Icon name={open ? "chevron-down" : "chevron-forward"} size={14} color={c.soft} />
      </ControlPressable>
      {open && (
        <View style={answerStyles.details}>
          {questions.map(({ question, answer }, index) => (
            <View key={index} style={answerStyles.entry}>
              <Text selectable style={{ color: c.soft, ...typeScale.detail }}>
                {question}
              </Text>
              <Text selectable style={{ color: c.ink, ...typeScale.detail }}>
                {answer}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const answerStyles = StyleSheet.create({
  summary: {
    minHeight: 48,
    borderRadius: userBubbleStyles.frame.borderRadius,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  details: {
    gap: 10,
    paddingHorizontal: userBubbleStyles.insets.paddingHorizontal,
    paddingBottom: userBubbleStyles.insets.paddingVertical,
  },
  entry: { gap: 3 },
});

function attachedCheck(row: MobileTranscriptLine) {
  return row.role === "command" ? mobileCheckForDisplay(row) : undefined;
}

type TranscriptCommand = Extract<MobileTranscriptLine, { role: "command" }>;
type ObservedCheck = { row: TranscriptCommand; check: MobileProjectCheck };
const observedCheckLimit = 256;

function sameCommandSnapshot(left: TranscriptCommand, right: TranscriptCommand) {
  return (
    left.id === right.id &&
    left.command === right.command &&
    left.status === right.status &&
    left.exitCode === right.exitCode &&
    left.final === right.final &&
    left.output === right.output
  );
}

// A replay of the same command can omit the optional check or predate a known change.
function mergeCommandCheck(
  restored: MobileTranscriptLine,
  incoming: MobileTranscriptLine,
): MobileTranscriptLine {
  if (
    incoming.role !== "command" ||
    restored.role !== "command" ||
    !sameCommandSnapshot(incoming, restored)
  )
    return incoming;
  const known = attachedCheck(restored);
  if (!known || known.rowId !== incoming.id) return incoming;
  const check = attachedCheck(incoming);
  if (!check) return { ...incoming, check: known };
  if (check.id === known.id && check.freshness === "unknown" && known.freshness === "changedAfter")
    return { ...incoming, check: { ...check, freshness: "changedAfter" } };
  return incoming;
}

function CheckDetails({ check }: { check: MobileProjectCheck }) {
  const c = usePalette();
  const style = { color: c.soft, ...typeScale.caption };
  return (
    <View style={{ gap: 4 }}>
      <Text style={style}>{transcriptMessages.checkTitle(check.label, check.outcome)}</Text>
      <Text style={style}>{transcriptMessages.checkFreshness(check.freshness)}</Text>
      {check.counts && <Text style={style}>{transcriptMessages.checkCounts(check.counts)}</Text>}
      {check.scope && <Text style={style}>{transcriptMessages.checkScope(check.scope)}</Text>}
    </View>
  );
}

const RowGroup = memo(
  function RowGroup({
    rows,
    showWork,
    workOpen,
    toggleWork,
    live,
    rowKey,
    open,
    toggle,
    onEdit,
    onFile,
    loadFile,
  }: RowGroupProps) {
    const c = usePalette();
    const work = rows[0].work;
    const grouped = rows.length > 1;
    const commandsOnly = grouped && rows.every((row) => row.role === "command");
    const count = grouped
      ? commandsOnly
        ? transcriptMessages.commandCount(rows.length)
        : transcriptMessages.toolActivityCount(rows.length)
      : undefined;
    const contents =
      (!work?.fold || workOpen) &&
      (!grouped || open) &&
      rows.map((row) => {
        const key = rowKey(row);
        if (row.role === "command") {
          const check = attachedCheck(row);
          return (
            <CommandRow key={key} card={row} pending={live.has(row.id)}>
              {check && <CheckDetails check={check} />}
            </CommandRow>
          );
        }
        if (row.role === "activity")
          return row.answeredQuestion ? (
            <AnsweredQuestionRow
              key={key}
              questions={row.answeredQuestion}
              open={open}
              onToggle={() => toggle(rows, !open)}
            />
          ) : row.toolType === "imageView" &&
            row.status === "completed" &&
            row.imagePreview &&
            loadFile ? (
            <MessageAttachments
              key={key}
              items={[
                {
                  name: imageName(row.imagePreview.href),
                  mimeType: "application/octet-stream",
                  preview: { ...row.imagePreview, image: true },
                },
              ]}
              load={loadFile}
              openFile={onFile}
            />
          ) : (
            <ActivityRow key={key} item={row} onFile={onFile} />
          );
        return (
          <MessageBoundary key={key} text={row.text} color={c.ink}>
            <ChatMessage
              text={row.text}
              plan={row.plan}
              fileLinks={row.fileLinks}
              onFile={onFile}
              loadFile={loadFile}
              attachments={row.attachments}
              attachmentImages={row.attachmentImages}
              truncated={row.truncated}
              user={row.role === "user"}
              resourceLabels={row.resourceLabels}
              onEdit={
                row.role === "user" && !row.attachments?.length && row.editKey && onEdit
                  ? () => onEdit(row.editKey!, row.text)
                  : undefined
              }
              streaming={!!row.id && live.has(row.id)}
            />
          </MessageBoundary>
        );
      });
    return (
      <View style={{ gap: 6 }}>
        {showWork &&
          work &&
          (work.fold ? (
            <ControlPressable
              accessibilityLabel={transcriptMessages.duration(work.durationMs)}
              accessibilityState={{ expanded: workOpen }}
              focusIndicator="fill"
              accessibilityRole="button"
              onPress={() => toggleWork(work.answer)}
              style={({ pressed }) => ({
                minHeight: 44,
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                borderRadius: 10,
                paddingHorizontal: 5,
                backgroundColor: pressed ? c.fill : "transparent",
              })}
            >
              <Icon name="timer" size={16} color={c.soft} />
              <Text style={{ color: c.soft, ...typeScale.detail }}>
                {transcriptMessages.duration(work.durationMs)}
              </Text>
              <Icon name={workOpen ? "chevron-down" : "chevron-forward"} size={13} color={c.soft} />
            </ControlPressable>
          ) : (
            <Text style={{ color: c.soft, ...typeScale.caption }}>
              {transcriptMessages.duration(work.durationMs)}
            </Text>
          ))}
        {grouped && (
          <ControlPressable
            focusIndicator="fill"
            accessibilityLabel={count}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => toggle(rows, !open)}
            style={({ pressed }) => ({
              minHeight: 44,
              paddingHorizontal: 5,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              gap: 9,
              backgroundColor: pressed ? c.fill : "transparent",
            })}
          >
            <Icon name={commandsOnly ? "terminal" : "layers"} size={17} color={c.soft} />
            <Text style={{ color: open ? c.ink : c.soft, flexShrink: 1, ...typeScale.detail }}>
              {count}
            </Text>
            <Icon name={open ? "chevron-down" : "chevron-forward"} size={13} color={c.soft} />
          </ControlPressable>
        )}
        {grouped && open ? (
          <View
            style={{ marginLeft: 12, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: c.line }}
          >
            {contents}
          </View>
        ) : (
          contents
        )}
      </View>
    );
  },
  (previous, next) =>
    previous.showWork === next.showWork &&
    previous.workOpen === next.workOpen &&
    previous.toggleWork === next.toggleWork &&
    previous.open === next.open &&
    previous.toggle === next.toggle &&
    previous.onEdit === next.onEdit &&
    previous.onFile === next.onFile &&
    previous.loadFile === next.loadFile &&
    previous.rowKey === next.rowKey &&
    previous.rows.length === next.rows.length &&
    previous.rows.every(
      (row, i) => sameRow(row, next.rows[i]) && previous.live.has(row.id) === next.live.has(row.id),
    ),
);

function mergeTimeline(
  history: MobileTranscriptLine[],
  index: ReadonlyMap<string | undefined, number>,
  incoming: MobileTranscriptLine[],
) {
  if (!incoming.length) return history;
  let slot = history.length;
  for (const row of incoming) if (row.id) slot = Math.min(slot, index.get(row.id) ?? slot);

  // Insertions belong to gaps between history rows. An ID match moves the cursor
  // so a replay can update a row in place without moving a newer desktop turn.
  const gaps = new Map<number, MobileTranscriptLine[]>();
  const replaced = new Map<number, MobileTranscriptLine>();
  const inserted = new Map<string | undefined, number>();
  let offset = 0;
  for (const row of incoming) {
    const existing = index.get(row.id);
    if (existing !== undefined) {
      replaced.set(existing, mergeCommandCheck(replaced.get(existing) ?? history[existing], row));
      slot = existing + 1;
      offset = 0;
      continue;
    }
    const gap = inserted.get(row.id);
    if (gap !== undefined) {
      slot = gap;
      const entries = gaps.get(gap)!;
      const at = entries.findIndex((entry) => entry.id === row.id);
      entries[at] = row;
      offset = at + 1;
      continue;
    }
    let entries = gaps.get(slot);
    if (!entries) gaps.set(slot, (entries = []));
    entries.splice(offset++, 0, row);
    inserted.set(row.id, slot);
  }

  const tail = gaps.get(history.length) ?? [];
  if (!replaced.size && gaps.size === 1 && tail.length) return [...history, ...tail];
  const rows: MobileTranscriptLine[] = [];
  history.forEach((row, i) => {
    const entries = gaps.get(i);
    if (entries) rows.push(...entries);
    rows.push(replaced.get(i) ?? row);
  });
  return rows.concat(tail);
}

export const TranscriptRows = memo(function TranscriptRows({
  header,
  footer,
  scrollProps,
  history,
  progress,
  onEdit,
  onFile,
  loadFile,
}: {
  header: React.ReactElement;
  footer: React.ReactElement;
  scrollProps: ReturnType<typeof useTranscriptScroll>["scrollProps"];
  history: MobileTranscriptLine[];
  onEdit?: (key: string, text: string) => void;
  onFile?: (link: MobileFileLink) => void;
  loadFile?: (link: MobileFileLink) => Promise<MobileFilePreview>;
  progress: Progress | null;
}) {
  const rowKey = useMemo(() => {
    const keys = new WeakMap<TimelineLine, number>();
    let next = 0;
    return (row: TimelineLine) => {
      if (row.id) return `id:${row.id}`;
      let key = keys.get(row);
      if (key === undefined) keys.set(row, (key = next++));
      return `row:${key}`;
    };
  }, []);
  // Store only deviations from each row's default, keyed across live and restored data.
  const [disclosureOverrides, setDisclosureOverrides] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggle = useCallback(
    (rows: TimelineLine[], open: boolean) => {
      setDisclosureOverrides((previous) => {
        const next = new Set(previous);
        for (const row of rows) {
          const key = rowKey(row);
          if (open === opensByDefault(row)) next.delete(key);
          else next.add(key);
        }
        return next;
      });
    },
    [rowKey],
  );
  const index = useMemo(() => {
    const indices = new Map<string | undefined, number>();
    history.forEach((row, i) => {
      if (!indices.has(row.id)) indices.set(row.id, i);
    });
    return indices;
  }, [history]);
  const [expandedWork, setExpandedWork] = useState<ReadonlySet<string>>(() => new Set());
  const toggleWork = useCallback(
    (id: string) =>
      setExpandedWork((previous) => {
        const next = new Set(previous);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );
  const [observed, setObserved] = useState<ReadonlyMap<string, ObservedCheck>>(() => new Map());
  const { rows, live, nextObserved } = useMemo(() => {
    // Older hosts send a single reply and a separate command list.
    const incoming: TimelineLine[] = progress?.timeline ?? [
      ...(progress?.commands ?? []).map((card) => ({
        ...card,
        role: "command" as const,
        text: card.command,
      })),
      ...(progress?.reply
        ? [{ role: "assistant" as const, id: "current-reply", text: progress.reply }]
        : []),
    ];
    const live = new Set(progress?.status === "pending" ? incoming.map((row) => row.id) : []);
    const merged = mergeTimeline(history, index, incoming);
    // Only a later confirmed file row can stale a settled, scoped check. The
    // host sends opaque row anchors, not engine IDs, paths or patch text.
    let changed: Map<string, boolean> | undefined;
    let projected: MobileTranscriptLine[] | undefined;
    const next = new Map<string, ObservedCheck>();
    let added = false;
    for (let index = merged.length - 1; index >= 0; index--) {
      const row = merged[index];
      if (
        row.role === "activity" &&
        row.kind === "file" &&
        row.status === "completed" &&
        row.checkChanges
      ) {
        changed ??= new Map();
        const streamed = incoming.includes(row);
        for (const id of row.checkChanges)
          if (streamed || !changed.has(id)) changed.set(id, streamed);
      }
      if (row.role !== "command") continue;
      const patch = changed?.get(row.id);
      const prior = observed.get(row.id);
      if (patch === undefined && !prior) continue;
      const check = attachedCheck(row);
      if (!check?.scope || (check.outcome !== "failed" && check.outcome !== "passed")) continue;
      const retained =
        prior &&
        sameCommandSnapshot(prior.row, row) &&
        prior.check.id === check.id &&
        prior.check.outcome === check.outcome &&
        check.scope.length === prior.check.scope?.length &&
        check.scope.every((path, i) => path === prior.check.scope?.[i])
          ? prior
          : undefined;
      if (patch === undefined && !retained) continue;
      // Only retain evidence already applied from the stream, never an unresolved
      // patch anchor. Drop absent/conflicting rows and favor the newest at the cap.
      if ((patch || retained) && next.size < observedCheckLimit) {
        next.set(row.id, retained ?? { row, check });
        added ||= !retained;
      }
      if (check.freshness !== "changedAfter")
        (projected ??= merged.slice())[index] = {
          ...row,
          check: { ...check, freshness: "changedAfter" },
        };
    }
    return {
      rows: projected ?? merged,
      live,
      nextObserved: added || next.size !== observed.size ? next : observed,
    };
  }, [history, index, progress, observed]);
  useEffect(() => {
    if (nextObserved !== observed) setObserved(nextObserved);
  }, [nextObserved, observed]);
  const { groups, headers } = useMemo(() => {
    const headers = new Set<MobileTranscriptLine>();
    const seen = new Set<string>();
    const visible = rows.filter((row) => {
      const work = row.work;
      if (!work) return true;
      if (!seen.has(work.answer)) {
        headers.add(row);
        seen.add(work.answer);
        return true;
      }
      return !work.fold || expandedWork.has(work.answer);
    });
    const groups = groupAdjacent(visible, (row) =>
      row.work
        ? false
        : row.role === "command"
          ? !["running", "unknown"].includes(commandStatus(row, live.has(row.id)))
          : row.role === "activity" &&
            row.kind !== "collab" &&
            !row.answeredQuestion &&
            !row.computerApprovalReceipt &&
            row.toolType !== "imageView" &&
            (row.status === "completed" || row.status === "failed"),
    );
    return { groups, headers };
  }, [rows, live, expandedWork]);
  return (
    <FlatList<MobileTranscriptLine[]>
      {...scrollProps}
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 18, gap: 12 }}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={12}
      maxToRenderPerBatch={8}
      windowSize={7}
      data={groups}
      keyExtractor={(group) => rowKey(group[0])}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      renderItem={({ item: group }) => (
        <RowGroup
          key={rowKey(group[0])}
          rows={group}
          showWork={headers.has(group[0])}
          workOpen={!!group[0].work && expandedWork.has(group[0].work.answer)}
          toggleWork={toggleWork}
          live={live}
          rowKey={rowKey}
          open={
            opensByDefault(group[0])
              ? !disclosureOverrides.has(rowKey(group[0]))
              : group.length > 1 && group.some((row) => disclosureOverrides.has(rowKey(row)))
          }
          toggle={toggle}
          onEdit={group[0].role === "user" && group[0].editKey ? onEdit : undefined}
          onFile={onFile}
          loadFile={loadFile}
        />
      )}
    />
  );
});
