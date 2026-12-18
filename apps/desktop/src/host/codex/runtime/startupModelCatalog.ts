import { homedir } from "node:os";
import { fetchComposerModels } from "./composerModels.ts";

export function createStartupModelCatalog(
  startupPath: string | undefined,
  binary: string | undefined,
  selectedBinary: () => string | null | undefined,
  signal: AbortSignal,
) {
  const startupBinary = selectedBinary();
  const readStartup = () => fetchComposerModels(startupPath ?? homedir(), binary, signal, true);
  const startup = readStartup();
  // The snapshot can fail before a consumer has attached. The first caller still gets the error.
  void startup.catch(() => {});
  let invalidated = false;
  let firstMobileRead = true;
  const current = () => !invalidated && startupBinary === selectedBinary();
  const fetchDefault = () => fetchComposerModels(homedir(), binary, signal);
  return {
    invalidate() {
      invalidated = true;
    },
    forDesktop(path: string | undefined, reuse: boolean) {
      if (!reuse || !current()) return;
      return startup.then(async (snapshot) => {
        // A provider or CLI change can land while the original read is pending.
        signal.throwIfAborted();
        const result = current() ? snapshot : await readStartup();
        return path === startupPath
          ? result
          : { models: result.models, startupIssue: result.startupIssue };
      });
    },
    fetchDefault,
    recover: (path: string | undefined) =>
      fetchComposerModels(path ?? homedir(), binary, signal, true),
    async forMobile(workspacePath: () => string | undefined) {
      if (firstMobileRead && current()) {
        firstMobileRead = false;
        try {
          const result = await startup;
          if (!signal.aborted && current() && !result.startupIssue) return result.models;
        } catch {
          // Retry a failed startup read with the current workspace.
        }
      }
      signal.throwIfAborted();
      return (await fetchComposerModels(workspacePath() ?? homedir(), binary, signal)).models;
    },
    drain: () => startup,
  };
}
