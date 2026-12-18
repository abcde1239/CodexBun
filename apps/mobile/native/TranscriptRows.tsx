import type { useTranscriptScroll } from "./TranscriptScroll";
import { Component, memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import type {
  MobileFileLink,
  MobileFilePreview,
  MobileQuestionAnswerSummary,
  Progress,
  TimelineLine,
} from "@codexbun/mobile-protocol/chats";
import { commandStatus, groupAdjacent } from "@codexbun/presentation";
import { MessageAttachments } from "./MessageAttachments";
import { ChatMessage } from "./ChatMessage";
import { ControlPressable, Icon, usePalette } from "./Controls";
import { ActivityRow, CommandRow } from "./ThreadControls";
import { userBubbleStyles } from "./userBubbleStyles";
import { transcriptMessages } from "./messages/transcript";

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
      left.final === right.final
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
        entry.preview?.ticket === other.preview?.ticket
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
        <Text style={{ color: c.soft, fontSize: 13, flexShrink: 1 }}>{title}</Text>
        <Icon name={open ? "chevron-down" : "chevron-forward"} size={14} color={c.soft} />
      </ControlPressable>
      {open && (
        <View style={answerStyles.details}>
          {questions.map(({ question, answer }, index) => (
            <View key={index} style={answerStyles.entry}>
              <Text selectable style={{ color: c.soft, fontSize: 14 }}>
                {question}
              </Text>
              <Text selectable style={{ color: c.ink, fontSize: 14 }}>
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
        if (row.role === "command")
          return <CommandRow key={key} card={row} pending={live.has(row.id)} />;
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
              <Text style={{ color: c.soft, fontSize: 14 }}>
                {transcriptMessages.duration(work.durationMs)}
              </Text>
              <Icon name={workOpen ? "chevron-down" : "chevron-forward"} size={13} color={c.soft} />
            </ControlPressable>
          ) : (
            <Text style={{ color: c.soft, fontSize: 13 }}>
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
            <Text style={{ color: open ? c.ink : c.soft, flexShrink: 1, fontSize: 14 }}>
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
      replaced.set(existing, row);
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
  const { groups, live, headers } = useMemo(() => {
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
    const headers = new Set<MobileTranscriptLine>();
    const seen = new Set<string>();
    const visible = merged.filter((row) => {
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
    return { groups, live, headers };
  }, [history, index, progress, expandedWork]);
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
