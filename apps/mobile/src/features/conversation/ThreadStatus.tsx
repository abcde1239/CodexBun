import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type {
  ChatCatalog,
  ChatOptions,
  PermissionMode,
  ThreadTimeline,
} from "@codexbun/mobile-protocol/chats";
import {
  effortLabel,
  permissionLabels,
  threadControlsMessages as messages,
} from "../../shared/messages/threadControls";
import { IconButton, usePalette } from "../../shared/ui/Controls";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import type { ComposerCommand } from "../composer/Composer";
import { modelSelection } from "../composer/modelSelection";
import type { ThreadDrafts } from "../composer/threadDrafts";

type Session = ReturnType<ThreadDrafts["thread"]>;

export function useThreadStatus(scope: Session | undefined) {
  const [owner, setOwner] = useState<Session>();
  const open = owner !== undefined && owner === scope;
  if (owner && !open) setOwner(undefined);

  const live = useRef<ComposerCommand | undefined>(undefined);
  const command = useMemo<ComposerCommand | undefined>(() => {
    if (!scope) return;
    const action: ComposerCommand = {
      name: "status",
      label: messages.threadStatus,
      icon: "info",
      standalone: true,
      run: () => {
        // A previously rendered suggestion must not open another thread's sheet.
        if (live.current !== action) return false;
        live.current = undefined;
        Keyboard.dismiss();
        setOwner(scope);
      },
    };
    return action;
  }, [scope]);
  useLayoutEffect(() => {
    live.current = open ? undefined : command;
    return () => {
      live.current = undefined;
    };
  }, [command, open]);

  return { open, command, close: () => setOwner(undefined) };
}

const historyLabels = {
  loading: messages.historyLoading,
  ready: messages.historyReady,
  error: messages.historyError,
};

export function ThreadStatusSheet({
  title,
  project,
  history,
  value,
  inherited,
  models,
  permission,
  close,
}: {
  title: string;
  project: string;
  history: keyof typeof historyLabels;
  value: Pick<ChatOptions, "model" | "effort">;
  inherited: ThreadTimeline["model"];
  models: ChatCatalog["models"] | undefined;
  permission?: PermissionMode;
  close: () => void;
}) {
  const c = usePalette();
  const { modelName, effort } = modelSelection(value, inherited, models);
  const hasModel = !!(value.model ?? inherited?.model);
  const settings = [
    hasModel && { label: messages.model, value: modelName },
    effort && { label: messages.reasoningEffort, value: effortLabel(effort) },
    permission && { label: messages.permission, value: permissionLabels[permission] },
  ];
  return (
    <MotionModal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.overlay}>
        <Pressable
          accessible={false}
          importantForAccessibility="no"
          onPress={close}
          style={[StyleSheet.absoluteFill, styles.scrim]}
        />
        <SafeAreaView
          accessibilityViewIsModal
          edges={["bottom", "left", "right"]}
          style={[styles.sheet, { backgroundColor: c.nav }]}
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.heading, { color: c.ink }]}>
              {messages.threadStatus}
            </Text>
            <IconButton name="close" label={messages.closeThreadStatus} onPress={close} />
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            <View style={styles.subject}>
              <Text style={[styles.title, { color: c.ink }]}>{title}</Text>
              <Text style={[styles.project, { color: c.soft }]}>{project}</Text>
            </View>
            <View style={[styles.group, { backgroundColor: c.page }]}>
              <StatusRow label={messages.conversationHistory} value={historyLabels[history]} />
            </View>
            {settings.some(Boolean) && (
              <View style={[styles.group, { backgroundColor: c.page }]}>
                <Text accessibilityRole="header" style={[styles.section, { color: c.soft }]}>
                  {messages.nextSendSettings}
                </Text>
                {settings.map((row) => row && <StatusRow key={row.label} {...row} />)}
              </View>
            )}
          </ScrollView>
        </SafeAreaView>
      </View>
    </MotionModal>
  );
}

function StatusRow({ label, value }: { label: string; value: string }) {
  const c = usePalette();
  return (
    <View style={styles.row}>
      <Text style={[styles.label, { color: c.soft }]}>{label}</Text>
      <Text style={[styles.value, { color: c.ink }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  scrim: { backgroundColor: "rgba(0,0,0,0.34)" },
  sheet: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "84%",
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingTop: 8,
  },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 8 },
  heading: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "600",
    paddingStart: 4,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 20, gap: 12 },
  subject: { paddingHorizontal: 4, paddingBottom: 4, gap: 3 },
  title: { fontSize: 16, lineHeight: 23, fontWeight: "500" },
  project: { fontSize: 13, lineHeight: 19 },
  group: { borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 },
  section: { fontSize: 13, lineHeight: 19, fontWeight: "500", paddingTop: 5, paddingBottom: 2 },
  row: { flexDirection: "row", alignItems: "baseline", gap: 16, paddingVertical: 8 },
  label: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20 },
  value: {
    flex: 1.5,
    minWidth: 0,
    fontSize: 14,
    lineHeight: 20,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
  },
});
