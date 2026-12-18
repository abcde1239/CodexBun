import { useSyncExternalStore } from "react";
import { organizationStore } from "../state/projectOrganization";
export function useProjectOrganization() {
  const {
    subscribe,
    read,
    initial,
    saveGroup,
    removeGroup,
    moveGroup,
    assignProject,
    moveProject,
  } = organizationStore;
  const snapshot = useSyncExternalStore(subscribe, read, () => initial);
  return { ...snapshot, saveGroup, removeGroup, moveGroup, assignProject, moveProject };
}
