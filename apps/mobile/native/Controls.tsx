import { useEffect, useRef, useState, type ComponentProps, type ComponentRef } from "react";
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  Switch,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { DetailIcon, isDetailIcon, type DetailIconName } from "./DetailIcon";
import { useReducedMotion } from "./MotionPreferences";
import { navigationMessages } from "./messages/navigation";

export function usePalette() {
  return useColorScheme() === "dark"
    ? {
        dark: true,
        page: "#151517",
        nav: "#1c1c20",
        blue: "#95b4ff",
        composer: "#222225",
        composerSend: "#a8c7fa",
        composerSendPressed: "#86a9df",
        composerSendInk: "#062e6f",
        send: "#dfdfdf",
        sendInk: "#2d2d2d",
        tint: "#272f45",
        bubble: "#28282b",
        ink: "#f5f5f3",
        soft: "#aaa9a5",
        fill: "#2c2c30",
        line: "#41413f",
        danger: "#ffa599",
      }
    : {
        dark: false,
        page: "#ffffff",
        nav: "#f7f8fb",
        blue: "#304fae",
        composer: "#f5f5f6",
        composerSend: "#0b57d0",
        composerSendPressed: "#0842a0",
        composerSendInk: "#ffffff",
        send: "#242424",
        sendInk: "#ffffff",
        tint: "#e8eeff",
        bubble: "#f2f2f3",
        ink: "#20201f",
        soft: "#626675",
        fill: "#f2f3f6",
        line: "#dededb",
        danger: "#a43b32",
      };
}
export function ControlPressable({
  style,
  focusIndicator = "outline",
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof Pressable> & { focusIndicator?: "outline" | "fill" }) {
  const [focus, setFocus] = useState(false);
  const c = usePalette();
  return (
    <Pressable
      {...props}
      onFocus={(event) => {
        setFocus(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocus(false);
        onBlur?.(event);
      }}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        focus &&
          (focusIndicator === "fill"
            ? { backgroundColor: c.tint }
            : { outlineStyle: "solid", outlineWidth: 2, outlineColor: c.soft }),
      ]}
    />
  );
}
const glyphs = {
  directory: "☰",
  close: "×",
};
const chevronAngles = {
  "chevron-back": "225deg",
  "chevron-forward": "45deg",
  "chevron-down": "135deg",
} as const;

type IconName =
  | DetailIconName
  | keyof typeof chevronAngles
  | keyof typeof glyphs
  | "refresh-outline"
  | "add"
  | "copy"
  | "image-outline"
  | "file-outline"
  | "pencil"
  | "settings-outline"
  | "folder-open-outline"
  | "chatbubble-outline"
  | "display-outline"
  | "bell-outline"
  | "half-circle-outline";
export function Icon({ name, size, color }: { name: IconName; size: number; color: string }) {
  if (isDetailIcon(name)) return <DetailIcon name={name} size={size} color={color} />;
  if (name === "display-outline" || name === "bell-outline" || name === "half-circle-outline") {
    const stroke = Math.max(1, size * 0.075);
    if (name === "display-outline") {
      return (
        <View
          accessible={false}
          style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
        >
          <View
            style={{
              width: size,
              height: size * 0.67,
              borderWidth: stroke,
              borderColor: color,
              borderRadius: size * 0.14,
            }}
          />
          <View style={{ width: stroke, height: size * 0.12, backgroundColor: color }} />
          <View
            style={{
              width: size * 0.5,
              height: stroke,
              backgroundColor: color,
              borderRadius: stroke,
            }}
          />
        </View>
      );
    }
    if (name === "bell-outline") {
      return (
        <View
          accessible={false}
          style={{
            width: size,
            height: size,
            alignItems: "center",
            justifyContent: "center",
            gap: stroke,
          }}
        >
          <View
            style={{
              width: size * 0.73,
              height: size * 0.68,
              borderWidth: stroke,
              borderColor: color,
              borderTopLeftRadius: size * 0.38,
              borderTopRightRadius: size * 0.38,
              borderBottomLeftRadius: size * 0.12,
              borderBottomRightRadius: size * 0.12,
            }}
          />
          <View
            style={{
              width: stroke * 2,
              height: stroke * 2,
              borderRadius: stroke,
              backgroundColor: color,
            }}
          />
        </View>
      );
    }
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: stroke,
          borderColor: color,
          overflow: "hidden",
        }}
      >
        <View style={{ width: "50%", height: "100%", backgroundColor: color }} />
      </View>
    );
  }
  if (name === "file-outline") {
    const stroke = Math.max(1, size * 0.08);
    return (
      <View
        accessible={false}
        style={{
          width: size * 0.76,
          height: size,
          borderWidth: stroke,
          borderColor: color,
          borderRadius: size * 0.13,
          alignItems: "center",
          justifyContent: "center",
          gap: stroke * 2,
        }}
      >
        <View style={{ width: size * 0.4, height: stroke, backgroundColor: color }} />
        <View style={{ width: size * 0.4, height: stroke, backgroundColor: color }} />
      </View>
    );
  }
  if (name === "image-outline") {
    const stroke = Math.max(1, size * 0.075);
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size * 0.82,
          borderRadius: size * 0.15,
          borderColor: color,
          borderWidth: stroke,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            position: "absolute",
            top: size * 0.13,
            right: size * 0.13,
            width: size * 0.16,
            height: size * 0.16,
            borderRadius: size * 0.08,
            backgroundColor: color,
          }}
        />
        <View
          style={{
            position: "absolute",
            top: size * 0.43,
            left: size * 0.15,
            width: size * 0.53,
            height: size * 0.53,
            borderLeftWidth: stroke,
            borderTopWidth: stroke,
            borderColor: color,
            transform: [{ rotate: "45deg" }],
          }}
        />
      </View>
    );
  }
  if (name === "refresh-outline") {
    const stroke = size * 0.08;
    const arc = size * 0.72;
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{
            width: arc,
            height: arc,
            borderRadius: arc / 2,
            borderWidth: stroke,
            borderColor: color,
            borderRightColor: "transparent",
            transform: [{ rotate: "-25deg" }],
          }}
        />
        <View
          style={{
            position: "absolute",
            top: size * 0.17,
            right: size * 0.12,
            width: size * 0.3,
            height: size * 0.3,
            borderRightWidth: stroke,
            borderBottomWidth: stroke,
            borderColor: color,
          }}
        />
      </View>
    );
  }
  if (name === "chevron-back" || name === "chevron-forward" || name === "chevron-down") {
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{
            width: size * 0.45,
            height: size * 0.45,
            borderTopWidth: 1.6,
            borderRightWidth: 1.6,
            borderColor: color,
            transform: [{ rotate: chevronAngles[name] }],
          }}
        />
      </View>
    );
  }
  if (name === "add" || name === "close") {
    return (
      <View
        accessible={false}
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          transform: [{ rotate: name === "close" ? "45deg" : "0deg" }],
        }}
      >
        <View style={{ width: size * 0.85, height: 1.7, backgroundColor: color }} />
        <View
          style={{ position: "absolute", height: size * 0.85, width: 1.7, backgroundColor: color }}
        />
      </View>
    );
  }
  if (name === "pencil") {
    const stroke = size * 0.08;
    return (
      <View
        accessible={false}
        pointerEvents="none"
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          transform: [{ rotate: "45deg" }],
        }}
      >
        <View
          style={{
            width: size * 0.34,
            height: size * 0.72,
            borderWidth: stroke,
            borderColor: color,
            borderTopLeftRadius: 2,
            borderTopRightRadius: 2,
          }}
        />
        <View
          style={{
            width: 0,
            height: 0,
            borderLeftWidth: size * 0.17,
            borderRightWidth: size * 0.17,
            borderTopWidth: size * 0.25,
            borderLeftColor: "transparent",
            borderRightColor: "transparent",
            borderTopColor: color,
          }}
        />
      </View>
    );
  }
  if (name === "copy") {
    return (
      <View accessible={false} style={{ width: size, height: size }}>
        <View
          style={{
            position: "absolute",
            left: 2,
            top: 2,
            width: size - 7,
            height: size - 7,
            borderColor: color,
            borderWidth: 1.4,
            borderRadius: 3,
          }}
        />
        <View
          style={{
            position: "absolute",
            right: 1,
            bottom: 1,
            width: size - 7,
            height: size - 7,
            borderColor: color,
            borderWidth: 1.4,
            borderRadius: 3,
            backgroundColor: "transparent",
          }}
        />
      </View>
    );
  }
  if (name === "settings-outline") {
    return (
      <View
        accessible={false}
        style={{ width: size, height: size, justifyContent: "space-evenly" }}
      >
        {[4, 13].map((left) => (
          <View key={left} style={{ height: 6, justifyContent: "center" }}>
            <View style={{ height: 2, borderRadius: 1, backgroundColor: color }} />
            <View
              style={{
                position: "absolute",
                left,
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: color,
              }}
            />
          </View>
        ))}
      </View>
    );
  }
  if (name === "directory") {
    return (
      <View accessible={false} style={{ width: 20, gap: 5 }}>
        <View style={{ width: 19, height: 2, borderRadius: 1, backgroundColor: color }} />
        <View style={{ width: 11, height: 2, borderRadius: 1, backgroundColor: color }} />
      </View>
    );
  }
  if (name === "folder-open-outline" || name === "chatbubble-outline") {
    const folder = name === "folder-open-outline";
    return (
      <View accessible={false} style={{ width: size, height: size, justifyContent: "center" }}>
        <View
          style={{
            width: size,
            height: folder ? 14 : 15,
            borderWidth: 1.5,
            borderColor: color,
            borderRadius: folder ? 3 : 6,
          }}
        />
        <View
          style={{
            position: "absolute",
            left: 3,
            top: folder ? 1 : 16,
            width: folder ? 7 : 4,
            height: 3,
            borderColor: color,
            borderLeftWidth: 1.5,
            borderTopWidth: folder ? 1.5 : 0,
            transform: [{ skewX: folder ? "20deg" : "-24deg" }],
          }}
        />
      </View>
    );
  }
  return (
    <Text
      accessible={false}
      allowFontScaling={false}
      style={{ color, fontSize: size * 1.3, includeFontPadding: false, textAlign: "center" }}
    >
      {glyphs[name]}
    </Text>
  );
}

function RefreshGlyph({ busy }: { busy: boolean }) {
  const c = usePalette();
  const reduced = useReducedMotion();
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!busy || reduced) {
      turn.setValue(0);
      return;
    }
    const spin = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: 900,
        easing: (t) => Easing.linear(t),
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    spin.start();
    return () => spin.stop();
  }, [busy, reduced, turn]);
  return (
    <Animated.View
      style={{
        transform: [
          { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) },
        ],
      }}
    >
      <Icon name="refresh-outline" color={busy ? c.blue : c.ink} size={22} />
    </Animated.View>
  );
}

export function IconButton({
  name,
  label,
  onPress,
  disabled,
  busy,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const c = usePalette();
  const refreshing = name === "refresh-outline";
  const [feedback, setFeedback] = useState(false);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(false), 450);
    return () => clearTimeout(timer);
  }, [feedback]);
  const spinning = refreshing && (!!busy || feedback);
  return (
    <ControlPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy }}
      disabled={disabled}
      onPress={() => {
        if (refreshing) setFeedback(true);
        onPress();
      }}
      style={({ pressed }) => [
        s.icon,
        {
          backgroundColor: spinning ? c.tint : pressed ? c.fill : "transparent",
          opacity: spinning ? 1 : disabled ? 0.32 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {refreshing ? <RefreshGlyph busy={spinning} /> : <Icon name={name} color={c.ink} size={22} />}
    </ControlPressable>
  );
}

export function Header({
  title,
  subtitle,
  directory,
  back,
  settings,
  refresh,
  refreshBusy,
}: {
  title: string;
  subtitle?: string;
  directory?: () => void;
  back?: () => void;
  settings?: () => void;
  refresh?: () => void;
  refreshBusy?: boolean;
}) {
  const c = usePalette();
  const sideWidth =
    48 * Math.max(Number(!!back) + Number(!!directory), Number(!!settings) + Number(!!refresh));
  return (
    <View style={[s.header, { borderColor: c.line }]}>
      <View style={{ width: sideWidth, flexDirection: "row" }}>
        {back && <IconButton name="chevron-back" onPress={back} label={navigationMessages.back} />}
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
          <Text numberOfLines={1} style={{ color: c.soft, fontSize: 12 }}>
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

export function Action({
  label,
  onPress,
  disabled,
  busy,
  danger,
  primary,
  icon,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  danger?: boolean;
  primary?: boolean;
  icon?: IconName;
}) {
  const c = usePalette();
  const [hovered, setHovered] = useState(false);
  return (
    <ControlPressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy }}
      accessibilityLabel={label}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      disabled={disabled}
      style={({ pressed }) => [
        s.action,
        {
          backgroundColor: primary ? c.send : hovered && !disabled ? c.tint : c.fill,
          opacity: disabled || pressed ? 0.65 : hovered && primary ? 0.87 : 1,
        },
        primary && { alignSelf: "stretch", borderRadius: 24 },
      ]}
    >
      {icon && <Icon name={icon} size={17} color={primary ? c.sendInk : c.ink} />}
      <Text
        style={{
          flexShrink: 1,
          textAlign: "center",
          fontSize: 16,
          fontWeight: "600",
          color: danger ? c.danger : primary ? c.sendInk : c.ink,
        }}
      >
        {label}
      </Text>
    </ControlPressable>
  );
}

export function SettingSwitch({
  title,
  description,
  value,
  disabled,
  onValueChange,
}: {
  title: string;
  description: string;
  value: boolean;
  disabled: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const c = usePalette();
  return (
    <ControlPressable
      accessible
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => ({ backgroundColor: pressed ? c.fill : "transparent" })}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={{
          minHeight: 64,
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          paddingHorizontal: 16,
          paddingVertical: 12,
        }}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: c.ink, fontSize: 16, fontWeight: "500" }}>{title}</Text>
          <Text style={{ color: c.soft, fontSize: 13, lineHeight: 20 }}>{description}</Text>
        </View>
        <Switch accessible={false} focusable={false} value={value} disabled={disabled} />
      </View>
    </ControlPressable>
  );
}

export function ListRow({
  label,
  project,
  selected = false,
  onPress,
}: {
  label: string;
  project: boolean;
  selected?: boolean;
  onPress: () => void;
}) {
  const c = usePalette();
  const [hovered, setHovered] = useState(false);
  const reducedMotion = useReducedMotion();
  const reveal = !project && hovered && !reducedMotion;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewport = useRef(0);
  const content = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function revealOverflow() {
    clearTimeout(timer.current);
    if (viewport.current > 0 && content.current > viewport.current + 1) {
      timer.current = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 350);
    }
  }
  const titleStyle = {
    color: c.ink,
    fontWeight: selected ? ("600" as const) : ("400" as const),
    fontSize: 16,
  };
  return (
    <ControlPressable
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => {
        clearTimeout(timer.current);
        viewport.current = 0;
        content.current = 0;
        setHovered(false);
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        s.row,
        { backgroundColor: pressed || selected ? c.tint : hovered ? c.fill : "transparent" },
      ]}
    >
      <Icon
        name={project ? "folder-open-outline" : "chatbubble-outline"}
        size={20}
        color={selected ? c.blue : c.soft}
      />
      {reveal ? (
        <ScrollView
          ref={scroll}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          horizontal
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          style={{ flex: 1 }}
          onLayout={({ nativeEvent }) => {
            viewport.current = nativeEvent.layout.width;
            revealOverflow();
          }}
          onContentSizeChange={(width) => {
            content.current = width;
            revealOverflow();
          }}
        >
          <Text numberOfLines={1} style={titleStyle}>
            {label}
          </Text>
        </ScrollView>
      ) : (
        <Text numberOfLines={2} style={[{ flex: 1 }, titleStyle]}>
          {label}
        </Text>
      )}
      {!selected && <Icon name="chevron-forward" size={16} color={c.soft} />}
    </ControlPressable>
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
  icon: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  action: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 14,
    alignSelf: "flex-start",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 14,
    borderRadius: 14,
  },
});
