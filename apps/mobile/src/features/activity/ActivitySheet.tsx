import { statusAccent, typeScale } from "../../shared/theme/cardStyles";
import { useRef, useState, useEffect } from "react";
import { Keyboard, View, Text, ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { selectMessages } from "@codexbun/presentation/locale";
import { ControlPressable, IconButton, usePalette } from "../../shared/ui/Controls";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { activityGroup, type ActivityRow } from "./activityRows";
const labels = selectMessages({
  "zh-CN": {
    title: "活动",
    close: "关闭",
    approval: "等待批准",
    question: "等待回答",
    running: "运行中",
    completed: "已完成",
    failed: "失败",
    unknown: "待核实",
    error: "无法打开会话，请刷新后重试",
  },
  "en-US": {
    title: "Activity",
    close: "Close",
    approval: "Approval needed",
    question: "Awaiting reply",
    running: "Running",
    completed: "Completed",
    failed: "Failed",
    unknown: "Unconfirmed",
    error: "Could not open this conversation. Refresh and try again.",
  },
  "ja-JP": {
    title: "アクティビティ",
    close: "閉じる",
    approval: "承認待ち",
    question: "回答待ち",
    running: "実行中",
    completed: "完了",
    failed: "失敗",
    unknown: "未確認",
    error: "会話を開けません。更新して再試行してください。",
  },
});
export function ActivitySheet({
  rows,
  resolve,
  visit,
  refresh,
}: {
  rows: ActivityRow[];
  resolve: (row: ActivityRow) => Promise<boolean>;
  visit: (row: ActivityRow) => void;
  refresh: () => void;
}) {
  const c = usePalette();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  function close() {
    generation.current++;
    setOpen(false);
    setBusy("");
    setFailed(false);
  }
  async function select(row: ActivityRow) {
    const attempt = ++generation.current;
    setBusy(row.id);
    setFailed(false);
    const available = await resolve(row).catch(() => false);
    if (attempt !== generation.current) return;
    if (!available) {
      setBusy("");
      setFailed(true);
      return;
    }
    close();
    visit(row);
  }
  const count = rows.filter((row) => activityGroup(row.status) === 0).length;
  return (
    <View>
      <IconButton
        name="bell-outline"
        label={count ? `${labels.title} (${count})` : labels.title}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
          refresh();
        }}
      />
      {!!count && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 7,
            right: 6,
            minWidth: 16,
            borderRadius: 10,
            backgroundColor: c.blue,
          }}
        >
          <Text style={{ textAlign: "center", color: c.page, fontSize: 11, fontWeight: "600" }}>
            {count}
          </Text>
        </View>
      )}
      {open && (
        <MotionModal visible transparent animationType="fade" onRequestClose={close}>
          <View style={{ flex: 1, justifyContent: "flex-end" }}>
            <ControlPressable
              accessibilityRole="button"
              accessibilityLabel={labels.close}
              onPress={close}
              style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.32)" }]}
            />
            <SafeAreaView
              accessibilityViewIsModal
              edges={["bottom", "left", "right"]}
              style={{
                width: "100%",
                maxWidth: 560,
                alignSelf: "center",
                maxHeight: "75%",
                backgroundColor: c.nav,
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                padding: 12,
              }}
            >
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: c.soft,
                  opacity: 0.45,
                  alignSelf: "center",
                }}
              />
              <Text
                accessibilityRole="header"
                style={{ ...typeScale.heading, color: c.ink, padding: 14 }}
              >
                {labels.title}
              </Text>
              <ScrollView style={{ flexGrow: 0 }}>
                {rows.map((row) => {
                  const tone = statusAccent(c.dark, row.status);
                  return (
                    <ControlPressable
                      key={row.project + row.id}
                      accessibilityRole="button"
                      accessibilityState={{ busy: busy === row.id, disabled: !!busy }}
                      disabled={!!busy}
                      focusIndicator="fill"
                      onPress={() => void select(row)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        gap: 12,
                        alignItems: "center",
                        paddingHorizontal: 12,
                        paddingVertical: 16,
                        borderRadius: 14,
                        backgroundColor: pressed || busy === row.id ? c.fill : "transparent",
                      })}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <Text numberOfLines={1} style={{ color: c.ink, ...typeScale.title }}>
                          {row.name}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={{ color: c.soft, fontSize: 14, lineHeight: 20 }}
                        >
                          {row.projectName}
                        </Text>
                      </View>
                      <Text
                        style={{
                          ...typeScale.caption,
                          backgroundColor: tone.fill,
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 12,
                          overflow: "hidden",
                          maxWidth: "42%",
                          textAlign: "center",
                          color: tone.ink,
                        }}
                      >
                        {labels[row.status]}
                      </Text>
                    </ControlPressable>
                  );
                })}
              </ScrollView>
              {failed && (
                <Text accessibilityLiveRegion="polite" style={{ color: c.soft, padding: 12 }}>
                  {labels.error}
                </Text>
              )}
            </SafeAreaView>
          </View>
        </MotionModal>
      )}
    </View>
  );
}
