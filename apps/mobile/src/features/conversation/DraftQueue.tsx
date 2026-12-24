import { typeScale } from "../../shared/theme/cardStyles";
import { View, Text } from "react-native";
import { Action, IconButton, usePalette } from "../../shared/ui/Controls";
import type { ThreadDrafts, ThreadState } from "../composer/threadDrafts";
import { projectsMessages as labels } from "../../shared/messages/projects";
import { enqueueDraft, hasDraft, takeDraft } from "./draftQueueState";

export function DraftQueue({
  session,
  state,
  running,
  busy,
}: {
  session: ReturnType<ThreadDrafts["thread"]>;
  state: ThreadState;
  running: boolean;
  busy: boolean;
}) {
  const c = usePalette();
  const queued = state.queued ?? [];
  const first = queued[0];
  const occupied = hasDraft(state);
  const offer = running && occupied && queued.length < 3;
  if (!first && !offer) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 6 }}>
      {first && (
        <Text numberOfLines={1} style={{ flex: 1, color: c.ink, ...typeScale.detail }}>
          <Text style={{ color: c.blue, ...typeScale.caption }}>
            {labels.pendingDrafts(queued.length)}
          </Text>{" "}
          · {first.text || first.attachments[0]?.name || first.references[0]?.name}
        </Text>
      )}
      {offer && (
        <Action
          label={labels.queueDraft}
          disabled={busy}
          onPress={() => session.update(enqueueDraft)}
        />
      )}
      {first && !occupied && (
        <Action
          label={labels.recoverDraft}
          disabled={busy}
          onPress={() => session.update((state) => takeDraft(state))}
        />
      )}
      {first && !busy && (
        <IconButton
          name="close"
          label={labels.removeDraft}
          onPress={() => session.update((state) => takeDraft(state, true))}
        />
      )}
    </View>
  );
}
