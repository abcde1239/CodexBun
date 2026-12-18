import { useEffect, useRef, useState } from "react";
import { getDesktopRpc } from "../../../services/platform/electrobun";

export function useGitUnstage(workspacePath: string, onSuccess: () => void) {
  const mounted = useRef(false);
  const pending = useRef(false);
  const [phase, setPhase] = useState<"idle" | "working" | "done" | "failed">("idle");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(path: string, ticket: string) {
    if (pending.current || phase === "failed") return;
    pending.current = true;
    setPhase("working");
    try {
      const rpc = await getDesktopRpc();
      if (!mounted.current) return;
      const result = await rpc.request.unstageGitFile(
        { workspacePath, path, ticket, confirmed: true },
        { maxRequestTime: 45_000 },
      );
      if (result?.unstaged !== true) throw new Error("Unconfirmed index write");
    } catch {
      if (mounted.current) setPhase("failed");
      return;
    } finally {
      pending.current = false;
    }
    if (mounted.current) {
      setPhase("done");
      onSuccess();
    }
  }
  return {
    phase,
    busy: phase === "working",
    isPending: () => pending.current,
    clear: () => {
      if (!pending.current) setPhase("idle");
    },
    run,
  };
}
