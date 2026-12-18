import { createStore } from "zustand/vanilla";
import { listComposerModels } from "@renderer/services/composer/composerModels";
import type {
  ComposerCatalog,
  ComposerModel,
  ModelDisplay,
  TurnOptions,
} from "@shared/composer/composerModel";

type ModelCatalogSnapshot = {
  privateProfile?: true;
  ccsMarker?: true;
  configured?: ModelDisplay;
  workspacePath?: string;
  models: ComposerModel[];
  status: "idle" | "loading" | "ready" | "empty" | "error";
  refreshing?: boolean;
  refreshFailed?: boolean;
  startupIssue?: ComposerCatalog["startupIssue"];
};

type CatalogRead = "startup" | "refresh" | "recover";

const initial: ModelCatalogSnapshot = { models: [], status: "idle" };

// The window owns the catalog. Configuration belongs to the workspace that supplied it.
export function createComposerModelCatalog(snapshot = initial) {
  let revision = 0;
  let pending: { workspacePath?: string; kind: CatalogRead; completion: Promise<void> } | undefined;
  const sideOptions = new Map<string, TurnOptions>();
  const store = createStore(() => snapshot);

  function load(workspacePath: string | undefined, kind: CatalogRead) {
    if (pending?.kind === kind && pending.workspacePath === workspacePath)
      return pending.completion;
    // A different scope or read intent cannot satisfy the latest explicit request.
    const version = ++revision;
    const retain = store.getState().status === "ready";
    const completion = (
      kind === "recover"
        ? listComposerModels(workspacePath, false, true)
        : listComposerModels(workspacePath, kind === "startup")
    )
      .then((response) => {
        if (version !== revision) return;
        const { models, configured, ccsMarker, privateProfile, startupIssue } = Array.isArray(
          response,
        )
          ? { models: response }
          : response;
        store.setState({
          models,
          configured,
          ccsMarker,
          privateProfile,
          workspacePath,
          startupIssue,
          status: startupIssue ? "error" : models.length ? "ready" : "empty",
        });
      })
      .catch(() => {
        if (version === revision)
          store.setState(
            retain ? { refreshFailed: true } : { status: "error", startupIssue: undefined },
          );
      })
      .finally(() => {
        if (version !== revision) return;
        pending = undefined;
        store.setState({ refreshing: false });
      });
    pending = { workspacePath, kind, completion };
    store.setState({
      status: retain ? "ready" : "loading",
      refreshing: retain,
      refreshFailed: false,
    });
    return completion;
  }

  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    preload: (workspacePath?: string) =>
      store.getState().status === "idle" ? load(workspacePath, "startup") : pending?.completion,
    refresh: (workspacePath?: string) => load(workspacePath, "refresh"),
    recover: (workspacePath?: string) => load(workspacePath, "recover"),
    changeProvider: (workspacePath?: string) => {
      revision++;
      pending = undefined;
      sideOptions.clear();
      store.setState(initial, true);
      return load(workspacePath, "recover");
    },
    sideOptions,
  };
}
