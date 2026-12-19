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
    <ScrollView
      style={{ flexGrow: 0, flexShrink: 1, maxHeight: "45%", backgroundColor: c.nav }}
      contentContainerStyle={{ padding: 12, gap: 8 }}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <Text
        accessibilityLiveRegion="polite"
        style={view.notice ? { color: c.soft } : { height: 0, position: "absolute" }}
      >
        {view.notice}
      </Text>
      {view.row?.computerApproval ? (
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
    </ScrollView>
  );
}

const keyboardPreviewHeight = 96;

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
  const canExpand = !!command || (!row.desktopOnly && detailsHeight > keyboardPreviewHeight);
  const actionChoices = row.desktopOnly
    ? choices.filter(({ decision }) => decision === "decline")
    : choices;

  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ flex: 1, color: c.ink, fontWeight: "600" }}>
          {approvalsMessages.pendingTitle(
            command && !expanded ? approvalsMessages.commandPreview : row.title,
          )}
        </Text>
        {canExpand && (
          <ControlPressable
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
            <Text style={{ color: c.blue, fontWeight: "600" }}>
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
          onContentSizeChange={command ? undefined : (_, height) => setDetailsHeight(height)}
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
            <Text selectable style={{ color: c.ink }}>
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
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {actionChoices.map(({ decision, label }) => (
          <ApprovalAction
            key={decision}
            label={label}
            disabled={disabled}
            busy={submitting === decision}
            onPress={(announcement) => onDecision(row, decision, announcement)}
          />
        ))}
      </View>
    </>
  );
}

function ApprovalAction({
  label,
  disabled,
  busy,
  onPress,
}: {
  label: string;
  disabled: boolean;
  busy: boolean;
  onPress: (announcement: string) => void;
}) {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  const announcement = approvalsMessages.submittingDecision(label);
  return (
    <ControlPressable
      accessibilityRole="button"
      accessibilityLabel={busy ? announcement : label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={() => onPress(announcement)}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        backgroundColor: c.fill,
        borderRadius: 16,
        justifyContent: "center",
        maxWidth: "100%",
        minHeight: 48,
        opacity: (disabled && !busy) || pressed ? 0.65 : 1,
        paddingHorizontal: 18,
        paddingVertical: 12,
      })}
    >
      <Text style={{ color: c.ink, fontSize: 16, fontWeight: "600", textAlign: "center" }}>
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
