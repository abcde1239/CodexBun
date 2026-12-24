import type { ContextReference } from "../resources/contextReference.ts";

export const maxDelegationReferences = 8;

export type DelegationRequest = {
  text: string;
  previousId?: string;
  context?: ContextReference;
  references?: ContextReference[];
};
