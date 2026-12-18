import type {
  ComposerResourceKind,
  ComposerResourceList,
} from "@shared/composer/composerResources";
import { displayReads } from "../displayReads";
import { observeResourceChanges } from "./resourceEvents";

// Each window holds only its own workspace-bound handles.
export const composerSnapshots = displayReads<ComposerResourceList>(
  120_000,
  (list) => !list.partial,
  0,
  2_000,
);
observeResourceChanges(composerSnapshots.clear);

export const composerSnapshotKey = (workspacePath: string, kind: ComposerResourceKind) =>
  JSON.stringify([workspacePath, kind]);

export function peekComposerResources(workspacePath: string, kind: ComposerResourceKind) {
  return composerSnapshots.peek(composerSnapshotKey(workspacePath, kind))?.value;
}
