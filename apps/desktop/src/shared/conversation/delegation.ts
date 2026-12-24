import type { ContextReference } from "../resources/contextReference.ts";

export type DelegationRequest = {
  text: string;
  previousId?: string;
  context?: ContextReference;
};
