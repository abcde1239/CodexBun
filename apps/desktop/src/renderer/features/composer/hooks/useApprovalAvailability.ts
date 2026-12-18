import { useEffect, useState } from "react";
import type { MainChatPermissionMode } from "@shared/settings/permissions";
import { getMainChatPermissionModes } from "@renderer/services/permissions/mainChatPermissions";
import { fullAccessChanged } from "@renderer/services/permissions/fullAccessAvailability";

export type ApprovalAvailability = {
  status: "loading" | "ready" | "error";
  modes: MainChatPermissionMode[];
  diagnosticWorkspacePath?: string;
  retry?: () => void;
};
export function permissionAvailable(
  availability: ApprovalAvailability,
  mode: MainChatPermissionMode,
) {
  return (
    mode === "read-only" || (availability.status === "ready" && availability.modes.includes(mode))
  );
}
export function useApprovalAvailability(
  workspacePath: string,
  active = true,
): ApprovalAvailability {
  const [result, setResult] = useState<ApprovalAvailability & { path: string }>();
  useEffect(() => {
    if (!active) {
      setResult(undefined);
      return;
    }
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function refresh(attempt = 0) {
      clearTimeout(timer);
      const id = ++sequence;
      function fail() {
        if (id !== sequence) return;
        setResult({ path: workspacePath, status: "error", modes: [], retry: manual });
        if (attempt < 2) timer = setTimeout(() => refresh(attempt + 1), attempt ? 1500 : 350);
      }
      void getMainChatPermissionModes(workspacePath).then((modes) => {
        if (id !== sequence) return;
        if (!Array.isArray(modes) || modes.length === 0) return fail();
        setResult({
          path: workspacePath,
          status: "ready",
          modes,
          diagnosticWorkspacePath: workspacePath.startsWith("local-chat:")
            ? undefined
            : workspacePath,
        });
      }, fail);
    }
    function manual() {
      setResult({ path: workspacePath, status: "loading", modes: [] });
      refresh();
    }
    const revalidate = () => refresh();
    refresh();
    window.addEventListener(fullAccessChanged, manual);
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    return () => {
      sequence++;
      clearTimeout(timer);
      window.removeEventListener(fullAccessChanged, manual);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
    };
  }, [workspacePath, active]);
  return result?.path === workspacePath ? result : { status: "loading", modes: [] };
}
