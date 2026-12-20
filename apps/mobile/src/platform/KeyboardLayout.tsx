import type { ComponentProps, ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

type KeyboardSafeAreaProps = ComponentProps<typeof SafeAreaView> & { avoidKeyboard: boolean };

export function KeyboardSafeAreaView({ avoidKeyboard, children, ...props }: KeyboardSafeAreaProps) {
  return (
    <SafeAreaView {...props}>
      {Platform.OS === "ios" ? (
        <KeyboardAvoidingView style={styles.fill} behavior="padding" enabled={avoidKeyboard}>
          {children}
        </KeyboardAvoidingView>
      ) : (
        children
      )}
    </SafeAreaView>
  );
}

export function ModalComposerKeyboardLayout({ children }: { children: ReactNode }) {
  if (Platform.OS !== "ios") return <>{children}</>;
  // The modal is laid out separately from the conversation's keyboard avoider.
  return (
    <KeyboardAvoidingView style={styles.fill} behavior="padding">
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
