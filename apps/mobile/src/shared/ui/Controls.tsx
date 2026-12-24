import { typeScale } from "../theme/cardStyles";
import { StyleSheet, Text, View } from "react-native";
import { usePalette } from "../theme/usePalette";
import { IconButton } from "./ControlPrimitives";
import { navigationMessages } from "./navigation";

export { Action, ControlPressable, IconButton, ListRow, SettingSwitch } from "./ControlPrimitives";
export { Icon } from "./Icon";
export { usePalette } from "../theme/usePalette";

export function Header({
  title,
  subtitle,
  activity,
  directory,
  back,
  settings,
  refresh,
  refreshBusy,
}: {
  title: string;
  subtitle?: string;
  activity?: React.ReactNode;
  directory?: () => void;
  back?: () => void;
  settings?: () => void;
  refresh?: () => void;
  refreshBusy?: boolean;
}) {
  const c = usePalette();
  const sideWidth =
    48 *
    Math.max(
      Number(!!back) + Number(!!directory) + Number(!!activity),
      Number(!!settings) + Number(!!refresh),
    );
  return (
    <View style={[s.header, { borderColor: c.line }]}>
      <View style={{ width: sideWidth, flexDirection: "row" }}>
        {back && <IconButton name="chevron-back" onPress={back} label={navigationMessages.back} />}
        {activity}
        {directory && (
          <IconButton
            name="directory"
            label={navigationMessages.openThreadDirectory}
            onPress={directory}
          />
        )}
      </View>
      <View style={{ flex: 1, paddingHorizontal: 4, alignItems: "center" }}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{ fontSize: 17, fontWeight: "600", color: c.ink, textAlign: "center" }}
        >
          {title}
        </Text>
        {!!subtitle && (
          <Text numberOfLines={1} style={{ color: c.soft, ...typeScale.caption }}>
            {subtitle}
          </Text>
        )}
      </View>
      <View style={{ width: sideWidth, flexDirection: "row", justifyContent: "flex-end" }}>
        {refresh && (
          <IconButton
            name="refresh-outline"
            label={navigationMessages.refresh}
            onPress={refresh}
            disabled={refreshBusy}
            busy={refreshBusy}
          />
        )}
        {settings && (
          <IconButton
            name="settings-outline"
            label={navigationMessages.settings}
            onPress={settings}
          />
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
