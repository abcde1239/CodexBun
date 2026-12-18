import { useEffect, useState } from "react";
import { getPlanModeAvailability } from "@renderer/services/conversations/planMode";
import { useResourceRevision } from "./useResourceRevision";

export function useComposerPlanAvailability(workspacePath: string, enabled: boolean) {
  const [result, setResult] = useState<{ path: string; available: boolean }>();
  const revision = useResourceRevision();
  useEffect(() => {
    if (!enabled) {
      setResult(undefined);
      return;
    }
    let live = true;
    const finish = (available: boolean) => {
      if (live) setResult({ path: workspacePath, available });
    };
    void getPlanModeAvailability(workspacePath).then(finish, () => finish(false));
    return () => {
      live = false;
    };
  }, [enabled, workspacePath, revision]);
  return enabled && result?.path === workspacePath ? result.available : undefined;
}
