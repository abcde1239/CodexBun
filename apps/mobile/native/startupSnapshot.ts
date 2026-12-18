import * as Store from "expo-secure-store";
import { readBinding, type Binding } from "@codexbun/mobile-protocol/pairing";
import {
  isPermissionMode,
  type PermissionMode,
  type ChatCatalog,
} from "@codexbun/mobile-protocol/chats";
import type { ChatEntry, MobileModel } from "@codexbun/mobile-protocol/chats";

export type StartupSnapshot = {
  project?: string;
  thread?: string;
  threads?: ChatEntry[];
  models?: MobileModel[];
};
export type PermissionPreference = PermissionMode | "follow";
const permissionSlot = "codexbun.permission.v1";
export function effectivePermission(
  preference: PermissionPreference,
  inherited: PermissionMode | undefined,
  grants?: Pick<ChatCatalog, "otherModes" | "allowFull">,
): PermissionMode {
  const mode = preference === "follow" ? (inherited ?? "read-only") : preference;
  if (
    mode === "full-access"
      ? grants?.allowFull !== true
      : mode !== "read-only" && grants?.otherModes !== true
  )
    return "read-only";
  return mode;
}

const slot = "codexbun.startup.v1";
const owns = (a: Binding | null | undefined, b: Binding) =>
  a?.origin === b.origin && a.token === b.token;
type Stored = { owner: Binding; at: number; data: StartupSnapshot };
async function stored(): Promise<Stored | null> {
  const raw = await Store.getItemAsync(slot);
  if (!raw || raw.length > 2000) return null;
  try {
    return JSON.parse(raw) as Stored;
  } catch {
    return null;
  }
}
const uuid = (s: unknown) => typeof s === "string" && /^[a-f0-9-]{36}$/i.test(s);
let writes = Promise.resolve();
function serialize(action: () => Promise<void>) {
  writes = writes.then(action).catch(() => {});
  return writes;
}
export async function loadPermission(b: Binding): Promise<PermissionPreference> {
  await writes;
  const raw = await Store.getItemAsync(permissionSlot);
  if (!raw) return "follow";
  const record = JSON.parse(raw);
  if (!owns(record?.owner, b)) return "follow";
  return record.mode === "follow" || isPermissionMode(record.mode) ? record.mode : "read-only";
}
export function savePermission(b: Binding, mode: PermissionPreference) {
  const write = writes.then(async () => {
    if (!owns(readBinding(await Store.getItemAsync("codexbun.binding.v1")), b))
      throw Error("Binding changed");
    await Store.setItemAsync(permissionSlot, JSON.stringify({ owner: b, mode }));
  });
  writes = write.catch(() => {});
  return write;
}
export function forgetPermission(b: Binding) {
  return serialize(async () => {
    const raw = await Store.getItemAsync(permissionSlot);
    if (raw && owns(JSON.parse(raw)?.owner, b)) await Store.deleteItemAsync(permissionSlot);
  });
}
export function forgetSnapshot(b: Binding) {
  return serialize(async () => {
    if (owns((await stored())?.owner, b)) await Store.deleteItemAsync(slot);
  });
}
export async function loadSnapshot(b: Binding): Promise<StartupSnapshot> {
  try {
    await writes;
    const saved = await stored();
    if (
      !saved ||
      !owns(saved.owner, b) ||
      !Number.isFinite(saved.at) ||
      Date.now() - saved.at > 86400000
    )
      return {};
    const s = saved.data;
    if (
      !s ||
      typeof s !== "object" ||
      Array.isArray(s) ||
      (s.project !== undefined && !uuid(s.project)) ||
      (s.thread !== undefined && !uuid(s.thread))
    )
      return {};
    if (
      s.threads &&
      (!Array.isArray(s.threads) ||
        !s.threads.every((t) => t && uuid(t.id) && typeof t.name === "string"))
    )
      return {};
    if (
      s.models &&
      (!Array.isArray(s.models) ||
        !s.models.every(
          (m) =>
            m &&
            typeof m.id === "string" &&
            typeof m.label === "string" &&
            (m.defaultEffort == null || typeof m.defaultEffort === "string") &&
            Array.isArray(m.efforts) &&
            m.efforts.every((e) => typeof e === "string"),
        ))
    )
      return {};
    return s;
  } catch {
    return {};
  }
}
export function saveSnapshot(b: Binding, s: StartupSnapshot) {
  const value = {
    project: s.project,
    thread: s.thread,
    threads: s.threads?.slice(0, 6) ?? [],
    models: s.models?.slice(0, 8) ?? [],
  };
  const record = { owner: b, at: Date.now(), data: value };
  let raw = JSON.stringify(record);
  while (
    new TextEncoder().encode(raw).length > 1900 &&
    (value.threads.length || value.models.length)
  ) {
    (value.models.length >= value.threads.length ? value.models : value.threads).pop();
    raw = JSON.stringify(record);
  }
  return serialize(async () => {
    if (owns(readBinding(await Store.getItemAsync("codexbun.binding.v1")), b))
      await Store.setItemAsync(slot, raw);
  });
}
