import { createHash } from "node:crypto";
import { win32 } from "node:path";

const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const array = (value: unknown) => (Array.isArray(value) ? value.map(record) : []);
const name = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 256) : "");
const positiveId = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
const fold = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const shellApp = /^shell:appsfolder\\([a-z0-9.-]+_[a-z0-9]{13}![a-z0-9_.-]+)$/i;
type LaunchRoute = { aumid: string } | { path: string } | { launch_path: string };

type Candidate = {
  app_id: string;
  name: string;
  kind: "desktop" | "uwp";
  identity: string;
  aliases: string[];
  pid?: number;
  running: boolean;
  route: LaunchRoute;
};

export function isNativeAppName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    !!fold(value) &&
    !/[\\/:*?"<>|\p{C}]/u.test(value)
  );
}

function candidateFromRow(row: Record<string, unknown>): Candidate | undefined {
  const label = name(row.name ?? row.app_name);
  const launcher =
    typeof row.launch_path === "string" && row.launch_path.length < 4096 ? row.launch_path : "";
  const installedId = typeof row.bundle_id === "string" ? row.bundle_id : "";
  if (!label || !launcher || !installedId || /[\p{C}]/u.test(launcher)) return;
  let identity: string, route: LaunchRoute, aliases: string[];
  if (row.kind === "uwp") {
    const aumid = shellApp.exec(launcher)?.[1];
    if (!aumid || !aumid.toLowerCase().startsWith(`${installedId.toLowerCase()}!`)) return;
    identity = aumid;
    route = { aumid };
    aliases = [
      installedId
        .replace(/_[a-z0-9]{13}$/i, "")
        .split(".")
        .at(-1) ?? "",
    ];
  } else if (row.kind === "desktop") {
    // cua-driver supplies both the trusted Start Menu target and its registered invocation.
    // Accept local executable targets only. The model cannot provide either the path or arguments.
    const executable = win32.normalize(installedId);
    if (!/^[a-z]:\\[^"<>|*?%]+\.exe$/i.test(executable) || executable.indexOf(":", 2) !== -1)
      return;
    const quoted = /^"([^"]+)"(?:\s+(.+))?$/.exec(launcher);
    const direct = launcher.toLowerCase() === executable.toLowerCase();
    const unquoted = /^([^\s"]+\.exe)(?:\s+(.+))?$/i.exec(launcher);
    const registered = direct ? executable : (quoted?.[1] ?? unquoted?.[1]);
    if (!registered || win32.normalize(registered).toLowerCase() !== executable.toLowerCase())
      return;
    const args = direct ? undefined : (quoted?.[2] ?? unquoted?.[2]);
    if (args && /[\r\n]/.test(args)) return;
    identity = executable;
    route = args ? { launch_path: launcher } : { path: executable };
    aliases = [win32.basename(executable, ".exe"), win32.basename(executable)];
  } else return;
  return {
    app_id: createHash("sha256")
      .update(JSON.stringify([row.kind, label.toLowerCase(), identity.toLowerCase(), route]))
      .digest("hex")
      .slice(0, 32),
    name: label,
    kind: row.kind,
    identity,
    aliases,
    route,
    pid: positiveId(row.pid),
    running: row.running === true,
  };
}

export function nativeAppCatalog(value: unknown) {
  const entries = new Map<string, Candidate>();
  for (const row of array(value)) {
    const candidate = candidateFromRow(row);
    if (!candidate) continue;
    const previous = entries.get(candidate.app_id);
    if (!previous || (candidate.running && !previous.running))
      entries.set(candidate.app_id, candidate);
  }
  return [...entries.values()];
}

function score(candidate: Candidate, query: string) {
  if (!query) return 1;
  const label = fold(candidate.name);
  const aliases = candidate.aliases.map(fold).filter(Boolean);
  if (label === query) return 3;
  if (aliases.includes(query)) return 2;
  return label.includes(query) || aliases.some((alias) => alias.includes(query)) ? 1 : 0;
}

export function exactNativeApps(catalog: Candidate[], app: string) {
  const query = fold(app);
  return query ? catalog.filter((candidate) => score(candidate, query) >= 2) : [];
}

export function matchNativeApp(catalog: Candidate[], app: string, selection?: string) {
  const query = fold(app);
  const exact = exactNativeApps(catalog, app);
  const matches = exact.length ? exact : catalog.filter((candidate) => score(candidate, query) > 0);
  return selection ? matches.filter((candidate) => candidate.app_id === selection) : matches;
}

export function nativeLaunchWindowAliases(candidate: Candidate, requestedName: string) {
  return [requestedName, candidate.name, ...candidate.aliases];
}

export function describeNativeApp(candidate: Candidate) {
  return {
    app_id: candidate.app_id,
    name: candidate.name,
    kind: candidate.kind,
    pid: candidate.pid,
    running: candidate.running,
    // Show the executable or package name so the model can describe otherwise identical labels.
    publisher_identity:
      candidate.kind === "uwp"
        ? candidate.identity.split("!")[0]
        : win32.basename(candidate.identity),
  };
}
