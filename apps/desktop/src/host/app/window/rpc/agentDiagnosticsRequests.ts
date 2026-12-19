import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { diagnostics } from "@host/app/observability/diagnostics.ts";
import type { DesktopRequests } from "./types.ts";

export function agentDiagnosticsRequests({
  owner,
  available,
  pickDirectory,
}: {
  owner: object;
  available: () => boolean;
  pickDirectory: () => Promise<string[]>;
}): Pick<DesktopRequests, "agentDiagnostics"> {
  return {
    async agentDiagnostics(command) {
      if (!available()) throw new Error("Agent diagnostics are unavailable in this window.");
      switch (command?.action) {
        case "read":
          return { kind: "status", status: diagnostics.status() };
        case "enable":
        case "stop":
          return { kind: "status", status: diagnostics.setEnabled(command.action === "enable") };
        case "cancelExport":
          diagnostics.cancelExport(owner);
          return { kind: "status", status: diagnostics.status() };
        case "export": {
          const result = await diagnostics.export(
            owner,
            async () => {
              if (!available()) return;
              const paths = await pickDirectory();
              const [directory] = paths;
              if (!available() || paths.length !== 1 || !directory || !isAbsolute(directory))
                return;
              return join(directory, `codexbun-diagnostics-${randomUUID()}.zip`);
            },
            { includeDetails: command.includeDetails === true },
          );
          return { kind: "export", result };
        }
        default:
          throw new Error("Unknown Agent diagnostics action.");
      }
    },
  };
}
