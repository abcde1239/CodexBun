import { accents, typeScale } from "../../shared/theme/cardStyles";
import { useState } from "react";
import { Keyboard, StyleSheet, Text, TextInput, View } from "react-native";
import type {
  MobileQuestion,
  QuestionAnswer,
  QuestionAnswers,
} from "@codexbun/mobile-protocol/chats";
import { ControlPressable, Icon, usePalette } from "../../shared/ui/Controls";
import { questionsMessages } from "./questions";

type Choice = { kind: "option"; label: string } | { kind: "other" };
const other: Choice = { kind: "other" };
type Draft = { choice?: Choice; selected?: string[]; custom?: string; skipped?: boolean };

function answerFor(
  field: MobileQuestion["questions"][number],
  draft?: Draft,
): QuestionAnswer | undefined {
  if (draft?.skipped) return null;
  if (field.multiSelect) {
    const selected = field.options.flatMap(({ label }) =>
      draft?.selected?.includes(label) ? [label] : [],
    );
    const custom = draft?.custom?.trim();
    if (custom && !selected.includes(custom)) selected.push(custom);
    return selected.length ? selected : undefined;
  }
  const choice = field.options.length ? draft?.choice : other;
  if (choice?.kind === "other" && field.allowOther) return draft?.custom?.trim() || undefined;
  if (choice?.kind === "option")
    return field.options.find(({ label }) => choice.label === label)?.label;
}

function QuestionOption({
  number,
  label,
  description,
  compact,
  selected,
  multiSelect,
  disabled,
  onPress,
}: {
  number: number;
  label: string;
  description?: string;
  compact: boolean;
  selected: boolean;
  multiSelect?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const c = usePalette();
  const blue = accents(c.dark).blue;
  return (
    <ControlPressable
      focusIndicator="fill"
      accessibilityRole={multiSelect ? "checkbox" : "radio"}
      accessibilityLabel={label}
      accessibilityHint={description || undefined}
      aria-checked={selected}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        selected && { backgroundColor: blue.fill },
        pressed && { backgroundColor: c.tint },
        disabled && { opacity: 0.65 },
      ]}
    >
      {!compact && (
        <Text importantForAccessibility="no" style={[styles.optionNumber, { color: c.soft }]}>
          {number}.
        </Text>
      )}
      <View style={styles.optionCopy}>
        <Text style={[styles.optionLabel, { color: selected ? blue.ink : c.ink }]}>{label}</Text>
        {!compact && !!description && (
          <Text style={{ color: c.soft, ...typeScale.detail }}>{description}</Text>
        )}
      </View>
      <View importantForAccessibility="no" style={styles.checkSlot}>
        <View style={multiSelect && [styles.checkbox, { borderColor: selected ? c.blue : c.soft }]}>
          {selected && <View style={[styles.check, { borderColor: c.blue }]} />}
        </View>
      </View>
    </ControlPressable>
  );
}

function CustomAnswer({
  label,
  placeholder,
  value,
  disabled,
  onChange,
}: {
  label: string;
  placeholder?: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const c = usePalette();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityLabel={questionsMessages.customAnswer(label)}
      accessibilityState={{ disabled }}
      placeholder={placeholder ?? questionsMessages.answerPlaceholder}
      placeholderTextColor={c.soft}
      underlineColorAndroid="transparent"
      cursorColor={c.ink}
      editable={!disabled}
      autoComplete="off"
      multiline
      submitBehavior="newline"
      maxLength={4096}
      value={value}
      onChangeText={onChange}
      style={[styles.input, { color: c.ink, backgroundColor: focused ? c.tint : c.fill }]}
    />
  );
}

function QuestionArrow({
  direction,
  disabled,
  move,
}: {
  direction: "back" | "forward";
  disabled: boolean;
  move: () => void;
}) {
  const c = usePalette();
  return (
    <ControlPressable
      accessibilityRole="button"
      accessibilityLabel={
        direction === "back"
          ? questionsMessages.previousQuestion
          : questionsMessages.viewNextQuestion
      }
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={move}
      style={({ pressed }) => [
        styles.arrow,
        disabled && styles.inactiveArrow,
        pressed && { backgroundColor: c.tint },
      ]}
    >
      <Icon
        name={direction === "back" ? "chevron-back" : "chevron-forward"}
        size={14}
        color={c.soft}
      />
    </ControlPressable>
  );
}

export function PendingQuestion({
  row,
  remaining,
  disabled,
  submitting,
  submit,
}: {
  row: MobileQuestion;
  remaining: number;
  disabled: boolean;
  submitting: boolean;
  submit: (answers: QuestionAnswers) => void;
}) {
  const c = usePalette();
  const [page, setPage] = useState(0);
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const total = row.questions.length;
  const index = Math.min(page, total - 1);
  const field = row.questions[index];
  if (!field) return null;
  const { id, header, question, options, allowOther, placeholder, multiSelect, allowSkip } = field;
  const draft = drafts.get(id);
  const chosen = draft?.choice;
  const showCustom = allowOther;
  const isClarify = allowSkip === true;
  const locked = disabled || submitting;
  const isLast = index === total - 1;
  const answers: QuestionAnswers = Object.create(null);
  for (const field of row.questions) {
    const answer = answerFor(field, drafts.get(field.id));
    if (answer !== undefined) answers[field.id] = answer;
  }
  const canAdvance = !locked && !isLast && Object.hasOwn(answers, id);
  const actionDisabled = isLast ? locked || Object.keys(answers).length !== total : !canAdvance;
  const actionLabel = submitting
    ? questionsMessages.submitting
    : isLast
      ? questionsMessages.submit
      : questionsMessages.nextQuestion;
  const fieldsDisabled = locked || Boolean(draft?.skipped);
  function update(updater: (draft: Draft) => Draft) {
    if (locked) return;
    setDrafts((previous) => new Map(previous).set(id, updater(previous.get(id) ?? {})));
  }
  function move(next: number) {
    if (locked || next < 0 || next >= total || (next > index && !canAdvance)) return;
    if (showCustom) Keyboard.dismiss();
    setPage(next);
  }

  const remainingLabel = remaining > 0 && (
    <Text style={{ color: c.soft, ...typeScale.caption }}>
      {questionsMessages.remainingGroups(remaining)}
    </Text>
  );
  const heading = (
    <Text
      accessibilityRole="header"
      accessibilityLabel={
        total > 1 ? questionsMessages.questionProgress(index + 1, total, question) : undefined
      }
      accessibilityLiveRegion="polite"
      selectable
      style={[styles.title, isClarify && styles.clarifyTitle, { color: c.ink }]}
    >
      {question}
    </Text>
  );
  const pagination = total > 1 && (
    <View style={styles.pagination}>
      <QuestionArrow
        direction="back"
        disabled={locked || index === 0}
        move={() => move(index - 1)}
      />
      <QuestionArrow direction="forward" disabled={!canAdvance} move={() => move(index + 1)} />
    </View>
  );
  return (
    <View
      style={[styles.card, { backgroundColor: c.nav, borderColor: c.line }]}
      testID="pending-question"
    >
      {isClarify && remainingLabel}
      <View style={styles.top}>
        {isClarify ? (
          heading
        ) : (
          <View style={styles.topCopy}>
            <Text style={{ color: accents(c.dark).purple.ink, ...typeScale.caption }}>
              {row.mode === "plan" ? questionsMessages.planHeader(header) : header}
            </Text>
            {remainingLabel}
          </View>
        )}
        {pagination}
      </View>
      {!isClarify && heading}
      <View key={id} style={styles.field}>
        {options.length > 0 && (
          <View accessibilityRole={multiSelect ? undefined : "radiogroup"} style={styles.options}>
            {options.map(({ label, description }, optionIndex) => (
              <QuestionOption
                key={label}
                number={optionIndex + 1}
                label={label}
                description={description}
                compact={isClarify}
                selected={
                  multiSelect
                    ? !!draft?.selected?.includes(label)
                    : chosen?.kind === "option" && chosen.label === label
                }
                multiSelect={multiSelect}
                disabled={fieldsDisabled}
                onPress={() =>
                  update((previous) => {
                    if (!multiSelect) return { ...previous, choice: { kind: "option", label } };
                    const selected = previous.selected ?? [];
                    return {
                      ...previous,
                      selected: selected.includes(label)
                        ? selected.filter((value) => value !== label)
                        : [...selected, label],
                    };
                  })
                }
              />
            ))}
          </View>
        )}
        {showCustom && (
          <>
            {!isClarify && options.length > 0 && (
              <Text style={{ color: c.soft, ...typeScale.caption }}>{questionsMessages.other}</Text>
            )}
            <CustomAnswer
              placeholder={
                placeholder ?? (multiSelect ? questionsMessages.addCustomOption : undefined)
              }
              label={header}
              value={draft?.custom ?? ""}
              disabled={fieldsDisabled}
              onChange={(value) =>
                update((previous) => ({ ...previous, choice: other, custom: value }))
              }
            />
          </>
        )}
      </View>
      <View style={styles.actions}>
        {allowSkip && (
          <>
            {draft?.skipped && (
              <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
                {questionsMessages.skipped}
              </Text>
            )}
            <ControlPressable
              accessibilityRole="button"
              accessibilityState={{ disabled: locked }}
              disabled={locked}
              onPress={() => {
                update((previous) => ({ ...previous, skipped: !previous.skipped }));
                if (!draft?.skipped && !isLast) {
                  if (showCustom) Keyboard.dismiss();
                  setPage(index + 1);
                }
              }}
              style={({ pressed }) => [
                styles.action,
                styles.skip,
                pressed && { backgroundColor: c.tint },
              ]}
            >
              <Text style={{ color: locked ? c.soft : c.ink }}>
                {draft?.skipped ? questionsMessages.undoSkip : questionsMessages.skipQuestion}
              </Text>
            </ControlPressable>
          </>
        )}
        <ControlPressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          accessibilityState={{ disabled: actionDisabled, busy: submitting }}
          disabled={actionDisabled}
          onPress={() => {
            if (actionDisabled) return;
            if (isLast) {
              if (showCustom) Keyboard.dismiss();
              submit(answers);
            } else move(index + 1);
          }}
          style={({ pressed }) => [styles.action, pressed && { opacity: 0.78 }]}
        >
          <View
            style={[styles.pill, { backgroundColor: actionDisabled ? c.fill : c.composerSend }]}
          >
            <Text
              style={{
                color: actionDisabled ? c.soft : c.composerSendInk,
                fontSize: 14,
                fontWeight: "600",
                textAlign: "center",
              }}
            >
              {actionLabel}
            </Text>
          </View>
        </ControlPressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 12, gap: 8 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 },
  topCopy: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typeScale.title, fontWeight: "600" },
  clarifyTitle: { flex: 1, minWidth: 0, ...typeScale.heading },
  optionLabel: { ...typeScale.body, fontWeight: "500" },
  pagination: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  arrow: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  inactiveArrow: { opacity: 0.48 },
  field: { gap: 6 },
  options: { gap: 2 },
  option: {
    minHeight: 48,
    paddingVertical: 8,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
  },
  optionNumber: { minWidth: 20, textAlign: "right", fontSize: 13, fontVariant: ["tabular-nums"] },
  optionCopy: { flex: 1, minWidth: 0, gap: 2 },
  checkSlot: {
    width: 16,
    flexShrink: 0,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  checkbox: {
    width: 16,
    height: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  check: {
    width: 6,
    height: 10,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    // Center the painted strokes, not the unrotated rectangle.
    transform: [{ translateY: -1.5 }, { rotate: "45deg" }],
  },
  input: {
    ...typeScale.body,
    minHeight: 64,
    maxHeight: 144,
    borderWidth: 0,
    outlineWidth: 0,
    outlineStyle: "solid",
    borderRadius: 12,
    padding: 10,
    textAlignVertical: "top",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: 6,
  },
  skip: { paddingHorizontal: 10 },
  action: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: "center",
    alignSelf: "flex-end",
    borderRadius: 24,
  },
  pill: {
    minHeight: 32,
    paddingHorizontal: 14,
    paddingVertical: 5,
    justifyContent: "center",
    borderRadius: 24,
  },
});
