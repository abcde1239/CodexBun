import { typeScale } from "../../shared/theme/cardStyles";
import { Keyboard, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ControlPressable, Icon, usePalette } from "../../shared/ui/Controls";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { transcriptMessages as labels } from "../../shared/messages/transcript";

export function MessageActionSheet({
  copyLabel,
  copy,
  select,
  edit,
  close,
}: {
  copyLabel: string;
  copy: () => void;
  select: () => void;
  edit?: () => void;
  close: () => void;
}) {
  const c = usePalette();
  function action(icon: "copy" | "selectText" | "pencil", label: string, run: () => void) {
    return (
      <ControlPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        focusIndicator="fill"
        onPress={() => {
          close();
          run();
        }}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 16,
          minHeight: 54,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderRadius: 14,
          backgroundColor: pressed ? c.fill : "transparent",
        })}
      >
        <Icon name={icon} size={21} color={c.ink} />
        <Text style={{ color: c.ink, ...typeScale.title, flexShrink: 1 }}>{label}</Text>
      </ControlPressable>
    );
  }
  return (
    <MotionModal
      visible
      transparent
      animationType="fade"
      onRequestClose={close}
      onShow={() => Keyboard.dismiss()}
    >
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <ControlPressable
          accessibilityLabel={labels.cancel}
          accessibilityRole="button"
          onPress={close}
          style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.32)" }]}
        />
        <SafeAreaView
          accessibilityViewIsModal
          edges={["bottom", "left", "right"]}
          style={{
            alignSelf: "center",
            width: "100%",
            maxWidth: 560,
            maxHeight: "80%",
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            paddingHorizontal: 12,
            paddingBottom: 12,
            backgroundColor: c.nav,
          }}
        >
          <View
            style={{
              alignSelf: "center",
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: c.soft,
              opacity: 0.45,
              marginVertical: 12,
            }}
          />
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
            {action("copy", copyLabel, copy)}
            {action("selectText", labels.selectText, select)}
            {edit && action("pencil", labels.editMessage, edit)}
          </ScrollView>
        </SafeAreaView>
      </View>
    </MotionModal>
  );
}
