import type { MobileTranscriptLine } from "./TranscriptRows";
import { useRef, useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type FlatList,
} from "react-native";
import { ControlPressable, usePalette } from "../../shared/ui/Controls";
import { transcriptMessages } from "../../shared/messages/transcript";

const visibleAnchor = { minIndexForVisible: 0 };

export function useTranscriptScroll({
  follow,
  ready,
  bottomPadding = 0,
}: {
  follow: boolean;
  ready: boolean;
  bottomPadding?: number;
}) {
  const scroll = useRef<FlatList<MobileTranscriptLine[]>>(null);
  const atEnd = useRef(true);
  const following = useRef(true);
  const positioned = useRef(false);
  const dragging = useRef(false);
  const jumpTarget = useRef<number | null>(null);
  const geometry = useRef({ content: 0, viewport: 0, offset: 0 });
  const [showReturnToLatest, setShowReturnToLatest] = useState(false);

  // The last line can be visible while there is still bottom padding to scroll.
  const endTolerance = bottomPadding + 2;

  function endOffset() {
    const { content, viewport } = geometry.current;
    return Math.max(0, content - viewport);
  }

  function updatePosition() {
    // Visible content controls history sync and the button, not the decision to follow.
    atEnd.current = endOffset() - geometry.current.offset <= endTolerance;
    setShowReturnToLatest(!atEnd.current);
  }

  function jumpToEnd() {
    if (!scroll.current) return;
    // A single immediate jump works with reduced motion and avoids racing streamed updates.
    const target = endOffset();
    if (Math.abs(target - geometry.current.offset) > 1) {
      jumpTarget.current = target;
      scroll.current.scrollToEnd({ animated: false });
    } else {
      jumpTarget.current = null;
      updatePosition();
    }
  }

  function reconcileLayout() {
    const { content, viewport } = geometry.current;
    if ((!ready && !positioned.current) || !content || !viewport) return;
    const shouldFollow = (follow || !positioned.current) && following.current;
    positioned.current = true;
    if (!dragging.current && shouldFollow) jumpToEnd();
    else if (jumpTarget.current === null) updatePosition();
  }

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { y } = nativeEvent.contentOffset;
    const { content, viewport, offset } = geometry.current;
    geometry.current.offset = y;
    if ((!ready && !positioned.current) || !content || !viewport) return;

    // Streaming and keyboard relayouts can deliver events for the previous geometry
    // before the native jump lands. An upward scroll always interrupts the jump.
    const target = jumpTarget.current;
    if (target !== null && y >= offset && y < Math.min(target, endOffset()) - 2) return;
    jumpTarget.current = null;
    const gap = endOffset() - y;
    if (gap > 2 && (y < offset || gap > endTolerance)) following.current = false;
    else if (gap <= 2 && y > offset) following.current = true;
    updatePosition();
  }

  function pauseFollowing() {
    jumpTarget.current = null;
    following.current = false;
    atEnd.current = false;
  }

  function resumeFollowing() {
    following.current = true;
    atEnd.current = true;
  }

  function returnToLatest() {
    dragging.current = false;
    resumeFollowing();
    jumpToEnd();
  }

  function beginUserScroll() {
    dragging.current = true;
    jumpTarget.current = null;
  }

  function endUserScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    dragging.current = false;
    onScroll(event);
  }

  return {
    atEnd,
    pauseFollowing,
    resumeFollowing,
    returnToLatest,
    showReturnToLatest,
    scrollProps: {
      ref: scroll,
      scrollEventThrottle: 16,
      maintainVisibleContentPosition: visibleAnchor,
      onScroll,
      onScrollBeginDrag: beginUserScroll,
      onScrollEndDrag: endUserScroll,
      onMomentumScrollBegin: beginUserScroll,
      onMomentumScrollEnd: endUserScroll,
      onContentSizeChange: (_width: number, height: number) => {
        geometry.current.content = height;
        reconcileLayout();
      },
      onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
        geometry.current.viewport = nativeEvent.layout.height;
        reconcileLayout();
      },
    },
  };
}

export function ReturnToLatest({ onPress }: { onPress: () => void }) {
  const c = usePalette();
  const [hovered, setHovered] = useState(false);
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <ControlPressable
        accessibilityRole="button"
        accessibilityLabel={transcriptMessages.backToLatest}
        onPress={onPress}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: pressed || hovered ? c.tint : c.page, borderColor: c.line },
        ]}
      >
        <Text style={{ color: c.blue, fontSize: 14, fontWeight: "600" }}>
          {transcriptMessages.backToLatestWithArrow}
        </Text>
      </ControlPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: "flex-end",
    alignItems: "flex-end",
    paddingHorizontal: 16,
    paddingBottom: 2,
    overflow: "hidden",
  },
  button: {
    maxWidth: "90%",
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 14,
    paddingVertical: 4,
    justifyContent: "center",
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
