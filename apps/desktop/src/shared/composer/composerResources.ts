import type { BuiltinPluginCatalog, BuiltinPluginId } from "../resources/builtinPlugins";

export type ComposerResourceKind = "skills" | "apps" | "plugins";
export type ComposerResourceRequest = { workspacePath: string; kind: ComposerResourceKind };
export type ComposerResourceTargetRequest = { workspacePath: string; handle: string };
export type ComposerResourceTarget =
  | { kind: "plugin"; pluginId: string }
  | { kind: "skill"; name: string; markdown: string };
export type ComposerResourceReference = {
  kind: ComposerResourceKind;
  name: string;
  handle: string;
  presentation?: import("../resources/resourceLabels").ResourcePresentation;
  builtinPluginId?: BuiltinPluginId;
};
// Names are text suggestions. References are optional window-scoped handles, not engine identities.
export type ComposerResourceList = {
  names: string[];
  partial: boolean;
  references?: ComposerResourceReference[];
  builtinPlugins?: BuiltinPluginCatalog;
};
