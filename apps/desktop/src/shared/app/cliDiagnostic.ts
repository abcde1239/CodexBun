export type ChooseCliPath = { action: "choose" | "reset"; expected: string | null };
export type CliDiagnostic = {
  source: "PATH" | "CODEXBUN_CODEX_BINARY" | "CodexBun" | "CodexBun 托管";
  selection?: { path: string | null; locked: boolean };
  path?: string;
} & (
  | { status: "ready"; version: string }
  | { status: "unavailable"; detail: string; missingInstallation?: true }
);
