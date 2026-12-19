import type { ChatOptions, MobileModel, ThreadTimeline } from "@codexbun/mobile-protocol/chats";
import { threadControlsMessages } from "../../shared/messages/threadControls";

export function modelSelection(
  value: ChatOptions,
  inherited: ThreadTimeline["model"],
  models: MobileModel[] | undefined,
) {
  const id = value.model ?? inherited?.model;
  const model = models?.find((entry) => entry.id === id);
  const defaultEffort = model?.defaultEffort;
  const automaticEffort =
    (id === inherited?.model ? inherited?.effort : undefined) ??
    (defaultEffort && model?.efforts.includes(defaultEffort) ? defaultEffort : undefined);
  return {
    model,
    modelName: model?.label ?? id ?? threadControlsMessages.model,
    automaticEffort,
    effort: value.effort ?? automaticEffort,
  };
}
