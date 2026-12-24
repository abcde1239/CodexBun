import { typeScale } from "../../shared/theme/cardStyles";
import { ControlPressable, usePalette } from "../../shared/ui/Controls";
import { StyleSheet, Text, View } from "react-native";
import { projectsMessages } from "../../shared/messages/projects";

export function ReceiptStatusRow({
  label,
  detail,
  onCheck,
  onFinish,
  busy,
}: {
  label: string;
  detail?: string;
  onCheck: () => void;
  onFinish?: () => void;
  busy?: boolean;
}) {
  const c = usePalette();
  return (
    <View testID="receipt-status" style={[s.receiptStatus, { backgroundColor: c.fill }]}>
      <View style={s.receiptStatusCopy}>
        <Text accessibilityLiveRegion="polite" style={{ color: c.ink, ...typeScale.detail }}>
          {label}
        </Text>
        {!!detail && (
          <Text accessibilityLiveRegion="polite" style={{ color: c.soft, ...typeScale.caption }}>
            {detail}
          </Text>
        )}
      </View>
      <ControlPressable
        accessibilityRole="button"
        accessibilityLabel={projectsMessages.verifyStatus}
        disabled={busy}
        onPress={onCheck}
        style={({ pressed }) => [s.receiptStatusAction, pressed && { backgroundColor: c.tint }]}
      >
        <Text style={{ color: c.blue, ...typeScale.caption }}>{projectsMessages.verifyStatus}</Text>
      </ControlPressable>
      {onFinish && (
        <ControlPressable
          accessibilityRole="button"
          disabled={busy}
          focusIndicator="fill"
          onPress={onFinish}
          style={({ pressed }) => [s.receiptStatusAction, pressed && { backgroundColor: c.tint }]}
        >
          <Text style={{ color: c.ink, ...typeScale.caption }}>
            {busy ? projectsMessages.verifying : projectsMessages.stopTracking}
          </Text>
        </ControlPressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  receiptStatus: {
    marginHorizontal: 12,
    marginBottom: 4,
    borderRadius: 16,
    paddingHorizontal: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 8,
  },
  receiptStatusCopy: { flexBasis: 144, flexGrow: 1, maxWidth: "100%", padding: 8, gap: 2 },
  receiptStatusAction: {
    minHeight: 48,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: "center",
    borderRadius: 12,
  },
});
