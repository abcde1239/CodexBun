import type { ResourceKind, ResourceReference } from "@codexbun/mobile-protocol/chats";
import type { BuiltinPluginCatalog, BuiltinPluginId } from "../resources/builtinPlugins";

export type ComposerResourceKind = ResourceKind;
export type ComposerResourceRequest = { workspacePath: string; kind: ComposerResourceKind };
export type ComposerResourceTargetRequest = { workspacePath: string; handle: string };
export type ComposerResourceTarget =
  | { kind: "plugin"; pluginId: string }
  | { kind: "skill"; name: string; markdown: string };
export type ComposerResourceReference = Omit<ResourceReference, "browseHandle"> & {
  builtinPluginId?: BuiltinPluginId;
};
// Names are text suggestions. References are optional window-scoped handles, not engine identities.
export type ComposerResourceList = {
  names: string[];
  partial: boolean;
  references?: ComposerResourceReference[];
  builtinPlugins?: BuiltinPluginCatalog;
};
