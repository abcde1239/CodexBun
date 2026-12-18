// Previously installed GUI plugins can still appear in the shared engine catalog.
export function unsupportedGuiResource(id: unknown) {
  return (
    typeof id === "string" &&
    /^(?:windows-desktop|windows-mcp|cua_repl|(?:unified[-_])?computer[-_]use)(?:@|$)/iu.test(id)
  );
}
export const desktopPluginId = "windows-desktop@codexbun-local";

export type ComputerTaskGrantKey = { id: string };
export type ComputerTaskGrant = ComputerTaskGrantKey &
  (
    | {
        kind: "session";
        label: string;
        workspacePath: string;
        threadId: string;
        needsReauthorization?: true;
      }
    | {
        kind: "app";
        label: string;
        workspacePath?: never;
        threadId?: never;
        needsReauthorization?: true;
      }
    | {
        kind: "review-delegation";
        scope: "session";
        label: string;
        recipientLabel: string;
        workspacePath: string;
        threadId: string;
      }
    | {
        kind: "capability";
        capability: "read" | "navigate" | "page";
        scope: "chat" | "persistent";
        label: string;
        recipientLabel?: string;
        workspacePath?: string;
        threadId?: string;
      }
    | {
        kind: "capability";
        capability: "discover-apps" | "discover-titles" | "read" | "screenshot";
        scope: "session";
        label: string;
        recipientLabel?: string;
        workspacePath: string;
        threadId: string;
      }
  );
export type ComputerTaskGrants = { rows: ComputerTaskGrant[] };
