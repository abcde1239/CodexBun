import type { ComposerResourceKind } from "@shared/composer/composerResources";
import { resourceKindNames } from "@shared/resources/resourceLabels";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";

export const MAX_RESOURCE_REFERENCES = 8;
export const NO_RESOURCE_REFERENCES: readonly ComposerResourceReference[] = [];

export function resourceKindLabel(kind: ComposerResourceKind) {
  return resourceKindNames[kind];
}
