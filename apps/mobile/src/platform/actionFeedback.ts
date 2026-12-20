import { AccessibilityInfo, Alert, Platform, ToastAndroid } from "react-native";

export function showActionFeedback(
  message: string,
  { kind, announce }: { kind: "success" | "error"; announce?: boolean },
) {
  if (Platform.OS === "android") {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else if (kind === "error") {
    Alert.alert(message);
    return;
  }
  if (announce) AccessibilityInfo.announceForAccessibility(message);
}
