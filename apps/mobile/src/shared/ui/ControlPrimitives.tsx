import { accents, typeScale } from "../theme/cardStyles";
import { useEffect, useRef, useState, type ComponentProps, type ComponentRef } from "react";
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  Switch,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { usePalette } from "../theme/usePalette";
import { Icon, type IconName } from "./Icon";
import { useReducedMotion } from "./MotionPreferences";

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
      focusIndicator="fill"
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
    ...typeScale.title,
    color: selected ? c.blue : c.ink,
    fontWeight: selected || project ? ("500" as const) : ("400" as const),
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
      focusIndicator="fill"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        s.row,
        { backgroundColor: pressed || selected ? c.tint : hovered ? c.fill : "transparent" },
      ]}
    >
      <Icon
        name={project ? "folder-open-outline" : "chatbubble-outline"}
        size={20}
        color={project ? accents(c.dark).purple.ink : selected ? c.blue : c.soft}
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
