import { createContext, useContext, useState } from "react";
import { useStore } from "zustand";
import type { TurnOptions } from "@shared/composer/composerModel";
import { createComposerModelCatalog } from "../state/composerModelCatalog";
import {
  resolveDefaultComposerOptions,
  resolveRecentComposerOptions,
  saveRecentComposerModel,
  useRecentComposerModelPreference,
} from "@renderer/features/settings/preferences/defaultComposerModelPreference";

type Channel = "main" | "side";

export const ComposerModelCatalogContext = createContext(
  createComposerModelCatalog({ status: "empty", models: [] }),
);

export function useComposerModelCatalog(path?: string) {
  const catalog = useContext(ComposerModelCatalogContext);
  const state = useStore(catalog);
  return {
    ...state,
    ccsMarker: path === state.workspacePath && !state.refreshFailed ? state.ccsMarker : undefined,
    configured: path === state.workspacePath ? state.configured : undefined,
    recover: () => catalog.recover(path),
    refresh: () => catalog.refresh(path),
    changeProvider: () => catalog.changeProvider(path),
  };
}

export function useComposerModels(path: string, channel: Channel, defaults?: TurnOptions | null) {
  const catalog = useComposerModelCatalog(path);
  const { models, status } = catalog;
  const { sideOptions } = useContext(ComposerModelCatalogContext);
  const { preference: recent } = useRecentComposerModelPreference();
  // Main Composer is mounted within the selected chat. Null means the user
  // explicitly chose to inherit, and must not reapply the app-wide preference.
  const [selection, setSelection] = useState<
    { path: string; options: TurnOptions | null } | undefined
  >(() => {
    const initialSideOptions = channel === "side" ? sideOptions.get(path) : undefined;
    return initialSideOptions ? { path, options: initialSideOptions } : undefined;
  });
  const manual = selection?.path === path ? selection.options : undefined;
  const hasNewChatDefaults =
    !catalog.privateProfile && channel === "main" && manual === undefined && defaults !== undefined;
  const useDefault = hasNewChatDefaults && Boolean(defaults?.model);
  const useRecent = hasNewChatDefaults && defaults !== null && !defaults?.model;
  const resolvingDefault =
    hasNewChatDefaults &&
    (defaults === null ||
      ((useDefault || useRecent) && (status === "idle" || status === "loading")));
  const preferred = useDefault
    ? resolveDefaultComposerOptions(defaults ?? undefined, models)
    : useRecent
      ? resolveRecentComposerOptions(recent, models)
      : resolveDefaultComposerOptions(manual ?? undefined, models);
  // Only a fresh main chat may turn catalog order into a first-turn override.
  // Restored conversations retain their own engine state even without a receipt.
  const fallback =
    useRecent && !recent.model && !catalog.configured && !models.some((entry) => entry.isDefault)
      ? models[0]
      : undefined;
  const options = preferred ?? (fallback ? { model: fallback.id } : undefined);
  const model = models.find((item) => item.id === options?.model);
  function setOptions(options?: TurnOptions) {
    setSelection({ path, options: options ?? null });
    if (channel === "side") {
      if (options) sideOptions.set(path, options);
      else sideOptions.delete(path);
    }
    if (channel === "main" && !catalog.privateProfile && options?.model)
      saveRecentComposerModel(options);
  }
  return {
    ...catalog,
    model,
    options,
    resolvingDefault,
    selectModel(id: string) {
      const selected = models.find((item) => item.id === id);
      const effort = selected?.defaultEffort;
      setOptions(
        selected
          ? {
              model: selected.id,
              ...(effort && selected.efforts.includes(effort) ? { effort } : {}),
            }
          : undefined,
      );
    },
    selectEffort(effort: string, displayedId?: string) {
      const selected = model ?? models.find((item) => item.id === displayedId);
      if (selected)
        setOptions(
          selected.efforts.includes(effort)
            ? { model: selected.id, effort }
            : model
              ? { model: model.id }
              : undefined,
        );
    },
  };
}
