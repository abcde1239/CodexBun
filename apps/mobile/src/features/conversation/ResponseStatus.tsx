import { accents, typeScale } from "../../shared/theme/cardStyles";
import { useReducedMotion } from "../../shared/ui/MotionPreferences";
import { useEffect, useRef } from "react";
import { Animated, Text, View } from "react-native";
import type { Progress } from "@codexbun/mobile-protocol/chats";
import { usePalette } from "../../shared/ui/Controls";
import { replyMessages } from "../../shared/messages/reply";

type Status = Progress["status"];

const labels: Record<Status, string> = {
  pending: replyMessages.pending,
  completed: replyMessages.completed,
  interrupted: replyMessages.interrupted,
  failed: replyMessages.failed,
  unknown: replyMessages.unknown,
};

export function ResponseStatus({ status, label }: { status: Status; label?: string }) {
  const c = usePalette();
  const pulse = useRef(new Animated.Value(0.35)).current;
  const reduced = useReducedMotion();
  const active = status === "pending";
  useEffect(() => {
    if (!active || reduced) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.35, duration: 700, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [active, pulse, reduced]);
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 }}
    >
      {active && (
        <View style={{ flexDirection: "row", gap: 3 }} accessibilityElementsHidden>
          {[0, 1, 2].map((dot) => (
            <Animated.View
              key={dot}
              style={{
                width: 5,
                height: 5,
                borderRadius: 3,
                backgroundColor: c.blue,
                opacity: pulse,
              }}
            />
          ))}
        </View>
      )}
      <Text
        style={{
          color: status === "completed" ? accents(c.dark).green.ink : c.soft,
          flexShrink: 1,
          ...typeScale.detail,
        }}
      >
        {label ?? labels[status]}
      </Text>
    </View>
  );
}
