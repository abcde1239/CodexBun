import { transcriptMessages } from "./messages/transcript";
import { AccessibilityInfo, ToastAndroid } from "react-native";
import { setStringAsync } from "expo-clipboard";

export async function copyMessage(text: string) {
  let copied = false;
  try {
    copied = await setStringAsync(text);
  } catch {
    // Native clipboard access can be unavailable even when the menu is visible.
  }
  const message = copied ? transcriptMessages.copied : transcriptMessages.copyFailed;
  ToastAndroid.show(message, ToastAndroid.SHORT);
  AccessibilityInfo.announceForAccessibility(message);
}
