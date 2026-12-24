import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useLayoutEffect,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { Animated, type ViewStyle, AccessibilityInfo, Modal, type ModalProps } from "react-native";

const ReducedMotion = createContext(true);

export function MotionPreferences({ children }: { children: ReactNode }) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let acceptInitial = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      acceptInitial = false;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (acceptInitial) setReduced(value);
      },
      () => {},
    );
    return () => {
      acceptInitial = false;
      subscription.remove();
    };
  }, []);
  return <ReducedMotion.Provider value={reduced}>{children}</ReducedMotion.Provider>;
}

export function useReducedMotion() {
  return useContext(ReducedMotion);
}

export function PageTransition({
  route,
  style,
  children,
}: {
  route: string;
  style: ViewStyle;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(1));
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const changed = previous.current !== route;
    previous.current = route;
    if (reduced || !changed) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [route, progress, reduced]);
  const motion = useMemo(
    () => ({
      opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.76, 1] }),
      transform: [
        { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) },
      ],
    }),
    [progress],
  );
  return <Animated.View style={[style, motion]}>{children}</Animated.View>;
}

export function MotionModal({ animationType, ...props }: ModalProps) {
  return <Modal {...props} animationType={useReducedMotion() ? "none" : animationType} />;
}
