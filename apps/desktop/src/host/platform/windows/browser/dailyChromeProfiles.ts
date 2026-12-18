import { spawn } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { commandEnvironment } from "../../process/commandEnvironment.ts";
import { findSystemChrome } from "./cuaChromeInstall.ts";

type DailyChromeProfile = { id: string; name: string; recent: boolean };
export type DailyChromeProfileSelection = { mode: "recent" } | { mode: "fixed"; profileId: string };

const maxStateSize = 8 * 1024 * 1024;
const maxProfiles = 128;
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function isDailyChromeProfileId(value: unknown): value is string {
  return typeof value === "string" && /^(?:Default|Profile [1-9][0-9]{0,8})$/u.test(value);
}

function systemProfileRoot() {
  const base = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !base || !/^[a-z]:[\\/]/iu.test(base)) return;
  return join(base, "Google", "Chrome", "User Data");
}

async function atPath(path: string) {
  const resolved = await realpath(path);
  return process.platform === "win32"
    ? resolved.toLowerCase() === path.toLowerCase()
    : resolved === path;
}

/** Project only identifiers and display names from Chrome's profile index. */
export async function listDailyChromeProfiles(
  root = systemProfileRoot(),
): Promise<DailyChromeProfile[]> {
  if (!root) return [];
  const state = join(root, "Local State");
  try {
    if (!(await atPath(root)) || !(await atPath(state))) return [];
    const info = await stat(state);
    if (!info.isFile() || info.size > maxStateSize) return [];
    const file = await open(state, "r");
    let parsed: unknown;
    try {
      const size = (await file.stat()).size;
      if (!size || size > maxStateSize) return [];
      const bytes = Buffer.alloc(size + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== size) return [];
      parsed = JSON.parse(bytes.toString("utf8", 0, size));
    } finally {
      await file.close();
    }
    const profile = record(record(parsed).profile);
    const entries = Object.entries(record(profile.info_cache));
    if (entries.length > maxProfiles) return [];
    const names: DailyChromeProfile[] = [];
    for (const [id, metadata] of entries) {
      if (!isDailyChromeProfileId(id)) continue;
      const { name, is_omitted: omitted, is_ephemeral: ephemeral } = record(metadata);
      if (omitted === true || ephemeral === true) continue;
      // Some installations derive the displayed name from an address. Do not expose that value.
      const display = typeof name === "string" ? name.trim() : "";
      const safeName =
        display && display.length <= 80 && !/[@\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(display)
          ? display
          : id;
      const directory = join(root, id);
      if (!(await atPath(directory).catch(() => false))) continue;
      if (
        !(await stat(directory).then(
          (value) => value.isDirectory(),
          () => false,
        ))
      )
        continue;
      names.push({ id, name: safeName, recent: id === profile.last_used });
    }
    return names.sort((a, b) => Number(b.recent) - Number(a.recent) || a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

export async function resolveDailyChromeProfile(selection: DailyChromeProfileSelection) {
  const profiles = await listDailyChromeProfiles();
  return profiles.find(({ id, recent }) =>
    selection.mode === "fixed" ? id === selection.profileId : recent,
  );
}

export function dailyChromeLaunchTitle(token: string) {
  return `CodexBun profile check ${token}`;
}

export async function openDailyChromeProfileWindow(
  id: string,
  marker: string,
  signal: AbortSignal,
  guard: () => void,
  onDispatch: () => void,
  revalidate?: () => Promise<void>,
) {
  if (!isDailyChromeProfileId(id) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(marker))
    throw new Error("Invalid daily Chrome launch target.");
  const chrome = await findSystemChrome(signal);
  // Verify again after the installation probe; Chrome must not create a missing profile.
  if (!(await resolveDailyChromeProfile({ mode: "fixed", profileId: id }))) return false;
  // The approval may refer to a mutable setting or Chrome’s last-used profile.
  if (revalidate) await revalidate();
  signal.throwIfAborted();
  guard();
  // Untitled about:blank does not expose its fragment in the native tree. The unique local page
  // title correlates the new window without enabling debugging or sending a network request.
  const page = `data:text/html,${encodeURIComponent(`<title>${dailyChromeLaunchTitle(marker)}</title>`)}`;
  const child = spawn(chrome, [`--profile-directory=${id}`, "--new-window", page], {
    cwd: dirname(chrome),
    env: commandEnvironment(),
    detached: true,
    stdio: "ignore",
  });
  // A child may be handing the request to an existing Chrome process, so its PID is not a window identity.
  onDispatch();
  return await new Promise<boolean>((done) => {
    child.once("error", () => done(false));
    child.once("spawn", () => {
      child.unref();
      done(true);
    });
  });
}
