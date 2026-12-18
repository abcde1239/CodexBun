import type { SideChatProgress } from "@shared/conversation/sidechat";
const listeners = new Set<(message: SideChatProgress) => void>();
export function subscribeSideChatProgress(listener: (message: SideChatProgress) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function publishSideChatProgress(message: SideChatProgress) {
  for (const listener of listeners) listener(message);
}
