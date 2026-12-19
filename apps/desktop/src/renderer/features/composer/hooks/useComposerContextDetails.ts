import { useState } from "react";
import { createLocalPreference } from "@renderer/features/settings/preferences/localPreference";

const usePinnedPreference = createLocalPreference(
  "codexBun.composer.contextVisibility",
  ["hidden", "pinned"],
  "hidden",
);

export function useComposerContextDetails() {
  const { value, choose, saveError } = usePinnedPreference();
  const [temporary, setTemporary] = useState(false);
  const pinned = value === "pinned";
  const visible = pinned || temporary;
  return {
    pinned,
    visible,
    saveError,
    toggle: () => setTemporary(!temporary),
    togglePinned: () => {
      setTemporary(false);
      choose(pinned ? "hidden" : "pinned");
    },
  };
}
