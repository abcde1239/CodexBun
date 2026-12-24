import { typeScale } from "../../shared/theme/cardStyles";
import { useState } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { showActionFeedback } from "../../platform/actionFeedback";
import { ControlPressable, IconButton, usePalette } from "../../shared/ui/Controls";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { copyMessage } from "../../shared/clipboard";
import { transcriptMessages } from "../../shared/messages/transcript";

export function webTarget(href?: string) {
  if (!href || !/^https?:\/\/[^/\\]/i.test(href) || /[\p{Cc}\p{Cf}\\]/u.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.hostname || url.username || url.password) return;
    return { host: url.host, href: url.href };
  } catch {
    return;
  }
}

export function LinkPopover({
  web = false,
  path,
  y,
  close,
}: {
  web?: boolean;
  path: string;
  y: number;
  close: () => void;
}) {
  const c = usePalette();
  const [height, setHeight] = useState(0);
  const anchor = Number.isFinite(y) ? Math.min(height, Math.max(0, y)) : height / 2;
  const above = anchor > height / 2;
  const offset = above ? { bottom: height - anchor + 32 } : { top: anchor + 32 };
  return (
    <MotionModal transparent visible animationType="fade" onRequestClose={close}>
      <View
        style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      >
        <ControlPressable
          accessibilityRole="button"
          accessibilityLabel={web ? transcriptMessages.hideUrl : transcriptMessages.hidePath}
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[
            {
              opacity: height ? 1 : 0,
              width: "92%",
              maxWidth: 440,
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: c.nav,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.line,
              borderRadius: 14,
              elevation: 8,
              paddingLeft: 14,
              paddingRight: 4,
            },
            height > 0 && { position: "absolute", ...offset },
          ]}
        >
          <ScrollView
            style={{ flex: 1, maxHeight: height ? Math.max(48, height / 2 - 56) : 160 }}
            contentContainerStyle={{ paddingVertical: 12 }}
          >
            <Text selectable style={{ color: c.ink, ...typeScale.detail }}>
              {path}
            </Text>
          </ScrollView>
          <IconButton
            name="copy"
            label={web ? transcriptMessages.copyUrl : transcriptMessages.copyPath}
            onPress={() => {
              void copyMessage(path);
              close();
            }}
          />
          {web && (
            <IconButton
              name="external"
              label={transcriptMessages.openUrl}
              onPress={() => {
                void Linking.openURL(path).then(close, () =>
                  showActionFeedback(transcriptMessages.openUrlFailed, { kind: "error" }),
                );
              }}
            />
          )}
        </View>
      </View>
    </MotionModal>
  );
}
