import { commandEnvironment } from "../../platform/process/commandEnvironment.ts";

const engineKeys = new Set([
  "CODEX_HOME",
  "CODEX_SQLITE_HOME",
  "CODEX_THREAD_ID",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "XDG_DATA_HOME",
  "LANG",
  "LC_ALL",
]);

export function engineEnvironment(credentials = true): NodeJS.ProcessEnv {
  const env = commandEnvironment();
  const extra = new Set(
    (process.env.CODEXBUN_ENGINE_ENV_ALLOWLIST ?? "")
      .split(/[,\s]+/)
      .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^CODEXBUN_/i.test(name))
      .map((name) => name.toUpperCase()),
  );
  for (const [key, value] of Object.entries(process.env)) {
    const name = key.toUpperCase();
    if (
      (engineKeys.has(name) && (credentials || name !== "OPENAI_API_KEY")) ||
      (credentials && extra.has(name))
    )
      env[key] = value;
  }
  return env;
}
