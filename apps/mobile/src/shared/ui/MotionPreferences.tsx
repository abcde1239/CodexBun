import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AccessibilityInfo, Modal, type ModalProps } from "react-native";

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

export function MotionModal({ animationType, ...props }: ModalProps) {
  return <Modal {...props} animationType={useReducedMotion() ? "none" : animationType} />;
}
