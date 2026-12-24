import { accents, typeScale } from "../../shared/theme/cardStyles";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Keyboard,
  ScrollView,
  Text,
  View,
} from "react-native";
import type { MobileApproval, MobileApprovalDecision } from "@codexbun/mobile-protocol/chats";
import type { ComputerApprovalAnswer } from "@codexbun/mobile-protocol/computerApproval";
import { ComputerApprovalCard } from "./ComputerApprovalCard";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { ControlPressable, usePalette } from "../../shared/ui/Controls";
import { useReducedMotion } from "../../shared/ui/MotionPreferences";
import { watchApprovals, type ApprovalView } from "./approvalPolling";
import { approvalsMessages } from "./approvals";

type Props = { binding: Binding; thread: string; tracking: boolean };
const initialView: ApprovalView = { disabled: true, notice: "" };

export function PendingApprovals(props: Props) {
  const { origin, token } = props.binding;
  return <ApprovalScope key={JSON.stringify([origin, token, props.thread])} {...props} />;
}

function ApprovalScope({ binding, thread, tracking }: Props) {
  const c = usePalette();
  const [owner] = useState(() => binding);
  const [view, setView] = useState(initialView);
  const watcher = useRef<ReturnType<typeof watchApprovals>>(null);
  useLayoutEffect(() => {
    const current = watchApprovals(owner, thread, setView);
    watcher.current = current;
    return () => current.stop();
  }, [owner, thread]);
  useLayoutEffect(() => watcher.current?.setTracking(tracking), [tracking]);
  if (!view.row && !view.notice) return null;
  return (
    <View
      style={{
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        flexShrink: 1,
        maxHeight: view.row?.similarCommandPrefix?.length ? "54%" : "45%",
        backgroundColor: c.nav,
        paddingHorizontal: 16,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={view.notice ? { color: c.soft } : { height: 0, position: "absolute" }}
      >
        {view.notice}
      </Text>
      {view.row?.computerApproval ? (
        <ScrollView
          style={{ flexShrink: 1, flexGrow: 0 }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          <ComputerApprovalCard
            key={view.row.id}
            request={view.row.computerApproval}
            details={view.row.details}
            disabled={view.disabled}
            onAnswer={(answer?: ComputerApprovalAnswer) => {
              const row = view.row;
              if (row)
                void watcher.current?.decide(
                  row,
                  answer ? "accept" : "decline",
                  () =>
                    AccessibilityInfo.announceForAccessibility(
                      answer
                        ? approvalsMessages.submittingApproval
                        : approvalsMessages.submittingDecline,
                    ),
                  answer,
                );
            }}
          />
        </ScrollView>
      ) : (
        view.row && (
          <ApprovalCard
            key={view.row.id}
            row={view.row}
            disabled={view.disabled}
            submitting={view.submitting}
            onDecision={(row, decision, announcement) =>
              void watcher.current?.decide(row, decision, () =>
                AccessibilityInfo.announceForAccessibility(announcement),
              )
            }
          />
        )
      )}
    </View>
  );
}

const keyboardPreviewHeight = 96;

function summarizeFiles(row: MobileApproval, dark: boolean) {
  const counts = row.fileOperations;
  if (row.kind !== "file" || !counts || row.desktopOnly) return;
  const keys = ["add", "update", "move", "delete"] as const;
  if (!keys.every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) return;
  const colors = accents(dark);
  const operations = keys.filter((key) => counts[key] > 0);
  if (!operations.length) return;
  const tones = { add: colors.green, update: colors.blue, move: colors.purple, delete: colors.red };
  return operations.map((key, index) => (
    <Text key={key} style={{ color: tones[key].ink, fontWeight: "500" }}>
      {index ? " · " : ""}
      {approvalsMessages.operations[key]} {counts[key]}
    </Text>
  ));
}

function ApprovalCard({
  row,
  disabled,
  submitting,
  onDecision,
}: {
  row: MobileApproval;
  disabled: boolean;
  submitting?: MobileApprovalDecision;
  onDecision: (row: MobileApproval, decision: MobileApprovalDecision, announcement: string) => void;
}) {
  const c = usePalette();
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  const [detailsHeight, setDetailsHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false));
    setKeyboardVisible(Keyboard.isVisible());
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const choices: { decision: MobileApprovalDecision; label: string }[] = [
    {
      decision: "accept",
      label: row.kind === "plugin" ? approvalsMessages.allowThisTime : approvalsMessages.allowOnce,
    },
  ];
  if (row.kind === "plugin" && row.allowSession)
    choices.push({ decision: "acceptForSession", label: approvalsMessages.allowThisThread });
  if (row.kind === "command" && row.similarCommandPrefix?.length)
    choices.push({ decision: "allowSimilar", label: approvalsMessages.allowSimilar });
  choices.push({ decision: "decline", label: approvalsMessages.decline });
  const command = row.commandReview;
  const commandStyle = {
    color: c.ink,
    backgroundColor: c.fill,
    padding: 8,
    borderRadius: 8,
    fontFamily: "monospace",
  };
  const files = summarizeFiles(row, c.dark);
  const canExpand =
    !!files || !!command || (!row.desktopOnly && detailsHeight > keyboardPreviewHeight);
  const actionChoices = row.desktopOnly
    ? choices.filter(({ decision }) => decision === "decline")
    : choices;

  return (
    <>
      <ScrollView
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={{ gap: 6 }}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            accessibilityRole="header"
            style={{
              flex: 1,
              color: accents(c.dark).amber.ink,
              ...typeScale.title,
              fontWeight: "600",
            }}
          >
            {approvalsMessages.pendingTitle(
              command && !expanded ? approvalsMessages.commandPreview : row.title,
            )}
          </Text>
          {canExpand && (
            <ControlPressable
              focusIndicator="fill"
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityHint={
                !expanded && keyboardVisible
                  ? approvalsMessages.closeKeyboardAndShowDetails
                  : undefined
              }
              onPress={() => {
                if (!expanded && keyboardVisible) Keyboard.dismiss();
                setExpanded(!expanded);
              }}
              style={({ pressed }) => ({
                minHeight: 48,
                flexShrink: 1,
                paddingHorizontal: 8,
                justifyContent: "center",
                borderRadius: 8,
                backgroundColor: pressed ? c.fill : undefined,
              })}
            >
              <Text style={{ color: c.blue, fontSize: 14, lineHeight: 20, fontWeight: "500" }}>
                {expanded
                  ? approvalsMessages.collapseReview
                  : command
                    ? approvalsMessages.showFullCommand
                    : approvalsMessages.expandReview}
              </Text>
            </ControlPressable>
          )}
        </View>
        {row.desktopOnly ? (
          <Text style={{ color: c.ink }}>{row.details}</Text>
        ) : files && !expanded ? (
          <Text style={{ color: c.ink, fontSize: 15, lineHeight: 23 }}>{files}</Text>
        ) : command && !expanded ? (
          <Text
            accessibilityLabel={command.command}
            numberOfLines={2}
            textBreakStrategy="simple"
            style={commandStyle}
          >
            {command.command}
          </Text>
        ) : (
          <ScrollView
            style={{ maxHeight: expanded && !keyboardVisible ? 180 : keyboardPreviewHeight }}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            onContentSizeChange={
              command || files ? undefined : (_, height) => setDetailsHeight(height)
            }
          >
            {command ? (
              <View style={{ gap: 8 }}>
                <Text selectable textBreakStrategy="simple" style={commandStyle}>
                  {command.command}
                </Text>
                <Text selectable style={{ color: c.ink }}>
                  {approvalsMessages.workingDirectory(command.cwd)}
                </Text>
                {!!command.reason && (
                  <Text selectable style={{ color: c.ink }}>
                    {command.reason}
                  </Text>
                )}
              </View>
            ) : (
              <Text selectable style={{ color: c.ink, fontSize: 14, lineHeight: 22 }}>
                {row.details}
              </Text>
            )}
          </ScrollView>
        )}
        {!row.desktopOnly && !!row.similarCommandPrefix?.length && (
          <ScrollView
            style={{ maxHeight: 72 }}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            <Text selectable style={{ color: c.soft }}>
              {approvalsMessages.similarCommandPrefix}
              <Text style={{ fontFamily: "monospace" }}>
                {JSON.stringify(row.similarCommandPrefix)}
              </Text>
            </Text>
          </ScrollView>
        )}
      </ScrollView>
      <ScrollView
        style={{ flexGrow: 0, flexShrink: 0, maxHeight: "50%" }}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        contentContainerStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
      >
        {actionChoices.map(({ decision, label }) => (
          <ApprovalAction
            key={decision}
            label={label}
            primary={decision === "accept" || decision === "allowSimilar"}
            disabled={disabled}
            busy={submitting === decision}
            onPress={(announcement) => onDecision(row, decision, announcement)}
          />
        ))}
      </ScrollView>
    </>
  );
}

function ApprovalAction({
  label,
  primary,
  disabled,
  busy,
  onPress,
}: {
  label: string;
  primary: boolean;
  disabled: boolean;
  busy: boolean;
  onPress: (announcement: string) => void;
}) {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  const announcement = approvalsMessages.submittingDecision(label);
  const tone = accents(c.dark);
  return (
    <ControlPressable
      focusIndicator="fill"
      accessibilityRole="button"
      accessibilityLabel={busy ? announcement : label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={() => onPress(announcement)}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        flexGrow: 1,
        backgroundColor: primary ? tone.blue.fill : tone.gray.fill,
        borderRadius: 14,
        justifyContent: "center",
        maxWidth: "100%",
        minHeight: 48,
        opacity: (disabled && !busy) || pressed ? 0.65 : 1,
        paddingHorizontal: 12,
        paddingVertical: 12,
      })}
    >
      <Text
        style={{
          color: primary ? tone.blue.ink : c.ink,
          fontSize: 15,
          lineHeight: 21,
          fontWeight: "500",
          textAlign: "center",
        }}
      >
        {label}
      </Text>
      {busy && (
        // Keep the indicator in the existing padding so both text and button bounds stay stable.
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={{
            alignItems: "center",
            bottom: 0,
            end: 2,
            justifyContent: "center",
            position: "absolute",
            top: 0,
            width: 14,
          }}
        >
          {reducedMotion ? (
            <Text allowFontScaling={false} style={{ color: c.ink, fontSize: 13 }}>
              …
            </Text>
          ) : (
            <ActivityIndicator color={c.ink} size={12} />
          )}
        </View>
      )}
    </ControlPressable>
  );
}
