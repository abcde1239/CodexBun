import { accents, typeScale } from "../../shared/theme/cardStyles";
import type { ActivityLine, CommandCard, MobileFileLink } from "@codexbun/mobile-protocol/chats";
import { commandStatus, commandPreview, commandStatusLabels } from "@codexbun/presentation";
import { computerApprovalReceiptLabel } from "@codexbun/presentation/computerApproval";
import { useState } from "react";
import { LayoutAnimation, StyleSheet, Text, View } from "react-native";
import { threadControlsMessages } from "../../shared/messages/threadControls";
import { ControlPressable, Icon, usePalette } from "../../shared/ui/Controls";
import { useReducedMotion } from "../../shared/ui/MotionPreferences";

const labels = {
  inProgress: threadControlsMessages.inProgress,
  completed: threadControlsMessages.completed,
  failed: threadControlsMessages.failed,
  declined: threadControlsMessages.declined,
  unknown: threadControlsMessages.unknownResult,
  interrupted: threadControlsMessages.interrupted,
};
function useDisclosure() {
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();
  return {
    open,
    toggle: () => {
      if (!reduced)
        LayoutAnimation.configureNext(LayoutAnimation.create(150, "easeInEaseOut", "opacity"));
      setOpen((value) => !value);
    },
  };
}
function ToolDetail({ text, code = false }: { text: string; code?: boolean }) {
  const c = usePalette();
  const { open, toggle } = useDisclosure();
  const excerpt = text.slice(0, 1200).split("\n", 12).join("\n");
  const limit = excerpt.length;
  const more = text.length > limit;
  return (
    <View>
      <Text
        selectable
        style={{
          color: c.ink,
          fontSize: 13,
          lineHeight: 20,
          fontFamily: code ? "monospace" : undefined,
        }}
      >
        {more && !open ? text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + "…" : text}
      </Text>
      {more && (
        <ControlPressable
          focusIndicator="fill"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          style={({ pressed }) => ({
            minHeight: 44,
            justifyContent: "center",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ color: c.blue, fontSize: 13 }}>
            {open ? threadControlsMessages.collapseOutput : threadControlsMessages.expandOutput}
          </Text>
        </ControlPressable>
      )}
    </View>
  );
}

function ToolDisclosure({
  icon,
  title,
  status,
  running,
  open,
  toggle,
  children,
}: {
  icon: "terminal" | "shield" | "changes" | "team" | "image-outline" | "tools";
  title: string;
  status?: string;
  running?: boolean;
  open: boolean;
  toggle: () => void;
  children: React.ReactNode;
}) {
  const c = usePalette();
  const color = running ? c.blue : c.soft;
  const colors = accents(c.dark);
  const tone = {
    terminal: colors.blue,
    shield: colors.amber,
    changes: colors.green,
    team: colors.purple,
    "image-outline": colors.purple,
    tools: colors.blue,
  }[icon];
  return (
    <View>
      <ControlPressable
        focusIndicator="fill"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={({ pressed }) => ({
          minHeight: 48,
          paddingHorizontal: 5,
          paddingVertical: 6,
          borderRadius: 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          backgroundColor: pressed ? c.fill : "transparent",
        })}
      >
        <View
          style={{
            width: 28,
            height: 28,
            borderRadius: 9,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: tone.fill,
          }}
        >
          <Icon name={icon} size={17} color={tone.ink} />
        </View>
        <Text numberOfLines={1} style={{ color: c.ink, flex: 1, ...typeScale.body }}>
          {title}
        </Text>
        {!!status && (
          <Text numberOfLines={1} style={{ color, ...typeScale.caption, maxWidth: "38%" }}>
            {status}
          </Text>
        )}
        <Icon name={open ? "chevron-down" : "chevron-forward"} size={13} color={c.soft} />
      </ControlPressable>
      {open && (
        <View
          style={{
            marginLeft: 37,
            marginBottom: 6,
            padding: 12,
            gap: 8,
            backgroundColor: c.fill,
            borderRadius: 12,
          }}
        >
          {children}
        </View>
      )}
    </View>
  );
}
export function ActivityRow({
  item,
  onFile,
}: {
  item: ActivityLine;
  onFile?: (file: MobileFileLink) => void;
}) {
  const c = usePalette();
  const { open, toggle } = useDisclosure();
  const receipt = item.computerApprovalReceipt;
  const activityText = receipt ? computerApprovalReceiptLabel(receipt) : item.text;
  const title = receipt
    ? threadControlsMessages.computerApproval
    : item.toolType === "imageView"
      ? threadControlsMessages.viewImage
      : item.kind === "file"
        ? threadControlsMessages.fileChange
        : item.kind === "collab"
          ? threadControlsMessages.collaboration
          : threadControlsMessages.toolCall;
  const preview = item.imagePreview;
  const icon = receipt
    ? "shield"
    : item.toolType === "imageView"
      ? "image-outline"
      : item.kind === "file"
        ? "changes"
        : item.kind === "collab"
          ? "team"
          : "tools";
  const summary =
    !receipt &&
    item.kind !== "file" &&
    item.toolType !== "imageView" &&
    (item.status === "completed" || item.status === "inProgress")
      ? activityText.slice(0, 140).split("\n", 1)[0].trim()
      : "";
  const status = receipt
    ? receipt.decision === "approved"
      ? threadControlsMessages.approved
      : threadControlsMessages.declinedAndStopped
    : item.status === "completed" || item.status === "failed"
      ? undefined
      : labels[item.status];
  return (
    <ToolDisclosure
      icon={icon}
      title={summary && summary !== title ? `${title} · ${summary}` : title}
      status={status}
      running={item.status === "inProgress"}
      open={open}
      toggle={toggle}
    >
      {!receipt && (
        <Text style={{ color: c.soft, ...typeScale.caption }}>{labels[item.status]}</Text>
      )}
      {!!activityText && item.toolType !== "imageView" && <ToolDetail text={activityText} />}
      {preview && onFile && (
        <ControlPressable
          accessibilityRole="button"
          accessibilityLabel={threadControlsMessages.openImagePreview}
          onPress={() => onFile(preview)}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ color: c.blue }}>{threadControlsMessages.openImagePreview}</Text>
        </ControlPressable>
      )}
    </ToolDisclosure>
  );
}
export function CommandRow({
  card,
  pending,
  children,
}: {
  card: CommandCard;
  pending: boolean;
  children?: React.ReactNode;
}) {
  const { open, toggle } = useDisclosure();
  const state = commandStatus(card, pending);
  const c = usePalette();
  const statusText =
    state === "failed" ? threadControlsMessages.commandFailed : commandStatusLabels[state];
  return (
    <ToolDisclosure
      icon="terminal"
      title={commandPreview(card.command)}
      status={state === "running" || state === "unknown" ? statusText : undefined}
      running={state === "running"}
      open={open}
      toggle={toggle}
    >
      <Text style={{ color: c.soft, ...typeScale.caption }}>
        {card.exitCode === null
          ? statusText
          : threadControlsMessages.commandStatusWithExitCode(
              statusText,
              card.exitCode,
              state === "notStarted",
            )}
      </Text>
      <ToolDetail code text={card.command} />
      <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />
      <ToolDetail code text={card.output || threadControlsMessages.noOutput} />
      {children}
    </ToolDisclosure>
  );
}
