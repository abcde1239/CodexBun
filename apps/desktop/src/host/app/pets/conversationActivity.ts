import type { DesktopConversationEvent } from "../../../shared/conversation/conversation.ts";
import type { PetActivity } from "../../../shared/app/pets.ts";

export function createPetActivity(update: (state: PetActivity) => void) {
  const active = new Map<string, Set<string>>();
  let failed: ReturnType<typeof setTimeout> | undefined;
  function publish() {
    const reviewing = Array.from(active.values()).some((pending) => pending.size > 0);
    update(reviewing ? "review" : active.size ? "working" : failed ? "failed" : "idle");
  }
  return {
    observe(this: void, { requestId, event }: DesktopConversationEvent) {
      switch (event.type) {
        case "turn":
          if (!active.has(requestId)) active.set(requestId, new Set());
          break;
        case "commandApprovalRequested":
        case "commandApprovalClosed":
        case "fileApprovalRequested":
        case "fileApprovalClosed":
        case "planQuestionRequested":
        case "planQuestionClosed": {
          const pending = active.get(requestId);
          if (!pending) return;
          const key =
            "approvalKey" in event
              ? "approval:" + event.approvalKey
              : "question:" + event.questionKey;
          if (
            event.type === "commandApprovalRequested" ||
            event.type === "fileApprovalRequested" ||
            event.type === "planQuestionRequested"
          )
            pending.add(key);
          else pending.delete(key);
          break;
        }
        case "completed":
        case "interrupted":
          active.delete(requestId);
          break;
        case "error":
          active.delete(requestId);
          clearTimeout(failed);
          failed = setTimeout(() => {
            failed = undefined;
            publish();
          }, 2500);
          break;
        default:
          return;
      }
      publish();
    },
    close() {
      clearTimeout(failed);
      active.clear();
    },
  };
}
