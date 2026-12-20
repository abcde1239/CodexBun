import { transcriptMessages } from "./messages/transcript";
import { showActionFeedback } from "../platform/actionFeedback";
import { setStringAsync } from "expo-clipboard";

export async function copyMessage(text: string) {
  let copied = false;
  try {
    copied = await setStringAsync(text);
  } catch {
    // Native clipboard access can be unavailable even when the menu is visible.
  }
  const message = copied ? transcriptMessages.copied : transcriptMessages.copyFailed;
  showActionFeedback(message, { kind: copied ? "success" : "error", announce: true });
}
