import { useSyncExternalStore } from "react";
import {
  observeResourceChanges,
  resourceRevision,
} from "@renderer/services/composer/resourceEvents";

export function useResourceRevision() {
  return useSyncExternalStore(observeResourceChanges, resourceRevision, resourceRevision);
}
