import { scheduleExpiry } from "../../platform/expiry.ts";
import type {
  ComposerResourceKind,
  ComposerResourceList,
} from "@shared/composer/composerResources.ts";
import { randomBytes } from "node:crypto";
import { basename, isAbsolute, parse } from "node:path";
import { openAppServer, type Packet } from "../client/appServer.ts";
import { pluginMentionPath } from "./pluginMention.ts";
import { readResourcePresentation } from "./composerResourceIcon.ts";
import type { ResourcePresentation } from "@codexbun/mobile-protocol/chats";
import { serializableResourcePresentation } from "@codexbun/presentation/resources";
import { unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";
import { builtinPluginIds, type BuiltinPluginCatalog } from "@shared/resources/builtinPlugins.ts";
import { homedir } from "node:os";
import { resolveCodexCommand } from "../runtime/launchCommand.ts";

type ReadPage = (
  method: "skills/list" | "app/list" | "plugin/list",
  params: object,
) => Promise<Packet["result"]>;
export type ComposerResourceInput = { kind: ComposerResourceKind; name: string; path: string };
// Engine metadata stays host-only, and a recovered plugin URI may have no recorded source.
const pluginSources = new WeakMap<ComposerResourceInput, string>();
export const composerPluginSource = (input: ComposerResourceInput) => pluginSources.get(input);
type Catalog = {
  list: ComposerResourceList;
  inputs: ComposerResourceInput[];
  browseInputs?: ComposerResourceInput[];
  presentations?: Map<string, ResourcePresentation>;
};
const bad = () => new Error("无法读取当前项目的资源目录。");
export const invalidComposerResources = () =>
  new Error("资源引用已失效或无法验证，未发送消息。请重新选择资源。");
export const unsupportedComposerResources = () =>
  new Error("资源引用仅支持普通主聊天发送或排队，不支持引导、继续或恢复发送。");
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const MAX_NAMES = 80;
const MAX_PLUGIN_MARKETPLACES = 64;
const MAX_PLUGIN_ROWS = 256;
const MAX_HANDLES = 320;
const HANDLE_TTL = 15 * 60_000;
const MAX_ATTACHMENTS = 8;

function displayName(value: unknown, qualifiedSkill: boolean) {
  if (
    typeof value !== "string" ||
    value.length > 96 ||
    /\p{Default_Ignorable_Code_Point}/u.test(value)
  )
    return;
  if (/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+()&-]*$/u.test(value)) return value.trim();
  if (
    qualifiedSkill &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*:[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u.test(value) &&
    !/^(?:[a-z]|https?|file|data|blob|ftp|ssh|mailto|urn|javascript|app|plugin|mcp):/i.test(value)
  )
    return value;
}

function resourcePath(
  kind: ComposerResourceKind,
  item: Record<string, unknown>,
  marketplace?: string,
) {
  if (kind === "plugins")
    return typeof item.name === "string" && item.id === `${item.name}@${marketplace}`
      ? pluginMentionPath(item.id)
      : undefined;
  if (kind === "apps")
    return typeof item.id === "string" && /^[a-z0-9][a-z0-9._-]{0,255}$/i.test(item.id)
      ? `app://${item.id}`
      : undefined;
  const { path } = item;
  return typeof path === "string" &&
    path.length <= 4096 &&
    !/\p{Cc}/u.test(path) &&
    isAbsolute(path) &&
    (process.platform !== "win32" || parse(path).root.length > 1) &&
    basename(path).toLowerCase() === "skill.md"
    ? path
    : undefined;
}

export async function readComposerResources(
  kind: ComposerResourceKind,
  cwd: string,
  request: ReadPage,
  refresh?: { threadId?: string },
): Promise<Catalog> {
  const names = new Set<string>();
  const candidates: ComposerResourceInput[] = [];
  const browseCandidates: ComposerResourceInput[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const labelCounts = new Map<string, number>();
  const identityCounts = new Map<string, number>();
  const pluginIdentityCounts = new Map<string, number>();
  const labelKey = (label: string) => label.normalize("NFC").toLowerCase();
  const identityKey = (path: string) =>
    kind === "skills" && process.platform === "win32" ? path.toLowerCase() : path;
  let partial = false;
  let incomplete = false;
  const builtinStates: BuiltinPluginCatalog = {};
  function add(item: unknown, marketplace?: string, marketplacePath?: string) {
    if (!record(item)) {
      incomplete = true;
      return;
    }
    if (
      kind !== "apps" &&
      (unsupportedGuiResource(item.id) ||
        unsupportedGuiResource(item.pluginId) ||
        unsupportedGuiResource(item.name))
    )
      return;
    if (kind === "plugins") {
      if (typeof item.installed !== "boolean" || typeof item.enabled !== "boolean") {
        incomplete = true;
        return;
      }
      const pluginPath = resourcePath(kind, item, marketplace);
      const sightings = pluginPath ? (pluginIdentityCounts.get(pluginPath) ?? 0) + 1 : 0;
      if (pluginPath) pluginIdentityCounts.set(pluginPath, sightings);
      const builtin = builtinPluginIds.find((id) => pluginPath === pluginMentionPath(id));
      if (builtin && sightings > 1) {
        // Even an uninstalled duplicate can describe another source for the same ID.
        delete builtinStates[builtin];
        partial = true;
      } else if (
        builtin &&
        (item.availability === "AVAILABLE" || item.availability === "DISABLED_BY_ADMIN")
      ) {
        builtinStates[builtin] =
          item.availability === "DISABLED_BY_ADMIN"
            ? "blocked"
            : !item.installed
              ? "not-installed"
              : !item.enabled
                ? "disabled"
                : "installed";
      }
      if (!item.installed || !item.enabled || item.availability === "DISABLED_BY_ADMIN") return;
      if (item.availability !== "AVAILABLE") {
        incomplete = true;
        return;
      }
    } else if (
      kind === "skills"
        ? item.enabled !== true
        : item.isAccessible !== true || item.isEnabled !== true
    )
      return;
    const path = resourcePath(kind, item, marketplace);
    if (kind === "plugins" && !path) {
      incomplete = true;
      return;
    }
    if (path) {
      const key = identityKey(path);
      identityCounts.set(key, (identityCounts.get(key) ?? 0) + 1);
    }
    const label = displayName(item.name, kind === "skills" && !!path);
    if (!label) {
      partial = true;
      return;
    }
    const key = labelKey(label);
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
    const input = path && label === item.name ? { kind, name: label, path } : undefined;
    if (input && kind === "skills" && refresh) browseCandidates.push(input);
    if (names.size === MAX_NAMES && !names.has(label)) {
      partial = true;
      return;
    }
    names.add(label);
    if (input) {
      if (kind === "plugins" && marketplacePath) pluginSources.set(input, marketplacePath);
      candidates.push(input);
      if (!refresh) rows.set(input.path, item);
    }
  }
  if (kind === "skills") {
    const data = (await request("skills/list", { cwds: [cwd], forceReload: !!refresh }))?.data;
    if (
      !Array.isArray(data) ||
      data.length !== 1 ||
      !record(data[0]) ||
      data[0].cwd !== cwd ||
      !Array.isArray(data[0].skills) ||
      !Array.isArray(data[0].errors)
    )
      throw bad();
    incomplete = data[0].errors.length > 0 || data[0].skills.length > 256;
    for (const item of data[0].skills.slice(0, 256)) add(item);
  } else if (kind === "apps") {
    let cursor: string | undefined;
    const seen = new Set<string>();
    // Refresh in one bounded response: the fixed engine's cursor is an offset, not a
    // snapshot commitment. Don't combine multiple changing responses for authorization.
    const limit = refresh ? 160 : 40;
    for (let i = 0; i < 4; i++) {
      const page = await request("app/list", {
        limit,
        forceRefetch: !!refresh,
        ...(refresh?.threadId ? { threadId: refresh.threadId } : {}),
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!Array.isArray(page?.data) || page.data.length > limit) throw bad();
      for (const item of page.data) add(item);
      const next = page.nextCursor;
      if (next === null) break;
      if (typeof next !== "string" || !next.trim() || next.length > 1024 || seen.has(next))
        throw bad();
      // The display cap must not stop duplicate checks on the remaining bounded pages.
      if (refresh || i === 3) {
        incomplete = true;
        break;
      }
      seen.add(next);
      cursor = next;
    }
  } else if (kind === "plugins") {
    // 0.172.0 reloads cwd-scoped config on every list, with no threadId parameter.
    // Explicit local marketplaces exclude remote catalogs from the result. Do not request
    // forceRefetch: it can synchronously refresh non-curated caches. The engine still owns
    // any background refresh work performed by an ordinary list.
    const page = await request("plugin/list", { cwds: [cwd], marketplaceKinds: ["local"] });
    if (!Array.isArray(page?.marketplaces) || !Array.isArray(page.marketplaceLoadErrors))
      throw bad();
    incomplete =
      page.marketplaceLoadErrors.length > 0 || page.marketplaces.length > MAX_PLUGIN_MARKETPLACES;
    let remaining = MAX_PLUGIN_ROWS;
    for (const marketplace of page.marketplaces.slice(0, MAX_PLUGIN_MARKETPLACES)) {
      if (
        !record(marketplace) ||
        typeof marketplace.name !== "string" ||
        // In the pinned protocol only file-backed marketplaces have a local path.
        typeof marketplace.path !== "string" ||
        !isAbsolute(marketplace.path) ||
        !Array.isArray(marketplace.plugins)
      ) {
        incomplete = true;
        continue;
      }
      if (marketplace.plugins.length > remaining) incomplete = true;
      for (const item of marketplace.plugins.slice(0, remaining))
        add(item, marketplace.name, marketplace.path);
      remaining = Math.max(0, remaining - marketplace.plugins.length);
    }
  } else throw bad();
  // An unread page/error can hide another candidate with the same name or identity.
  const inputs = incomplete
    ? []
    : candidates.filter(
        ({ name, path }) =>
          labelCounts.get(labelKey(name)) === 1 &&
          identityCounts.get(identityKey(path)) === 1 &&
          (kind !== "plugins" || pluginIdentityCounts.get(path) === 1),
      );
  const presentations = new Map<string, ResourcePresentation>();
  if (!refresh) {
    for (const input of inputs) {
      const presentation = serializableResourcePresentation(
        await readResourcePresentation(input, rows.get(input.path)!),
        // A file-backed marketplace may be a remote checkout; discovery does not prove origin.
        "discovered",
      );
      if (presentation) presentations.set(input.path, presentation);
    }
  }
  return {
    list: {
      names: [...names],
      partial: partial || incomplete,
      ...(!incomplete &&
        Object.keys(builtinStates).length > 0 && { builtinPlugins: builtinStates }),
    },
    inputs,
    ...(kind === "skills" &&
      refresh &&
      !incomplete && {
        browseInputs: browseCandidates.filter(
          ({ path }) => identityCounts.get(identityKey(path)) === 1,
        ),
      }),
    ...(presentations.size && { presentations }),
  };
}

export function createComposerResourceHandles(now = () => performance.now()) {
  const entries = new Map<
    string,
    { cwd: string | null; input: ComposerResourceInput; expires: number }
  >();
  function prune(time: number) {
    for (const [handle, entry] of entries) if (entry.expires <= time) entries.delete(handle);
  }
  return {
    // null is reserved for resources discovered in the user-level mobile catalog.
    expose(cwd: string | null, { list, inputs, presentations }: Catalog): ComposerResourceList {
      if (!inputs.length) return list;
      const time = now();
      prune(time);
      const references = inputs.map((input) => {
        // Repeated reads need not replace attachments already in a draft or extend the TTL.
        const previous = [...entries].find(
          ([, entry]) => entry.cwd === cwd && sameComposerResource(entry.input, input),
        );
        const handle = previous?.[0] ?? randomBytes(24).toString("hex");
        if (previous) entries.delete(handle);
        const expires = previous?.[1].expires ?? time + HANDLE_TTL;
        entries.set(handle, { cwd, input, expires });
        const builtin =
          input.kind === "plugins" &&
          builtinPluginIds.find((id) => input.path === pluginMentionPath(id));
        const presentation = presentations?.get(input.path);
        return {
          kind: input.kind,
          name: input.name,
          handle,
          ...(presentation && { presentation }),
          ...(builtin && { builtinPluginId: builtin }),
        };
      });
      while (entries.size > MAX_HANDLES) entries.delete(entries.keys().next().value!);
      return { ...list, references };
    },
    resolve(cwd: string, handles: readonly string[]) {
      prune(now());
      return handles.map((handle) => {
        const entry = entries.get(handle);
        if (!entry || (entry.cwd !== null && entry.cwd !== cwd)) throw invalidComposerResources();
        return entry.input;
      });
    },
    resolveTarget(cwd: string, handle: string) {
      if (typeof handle !== "string" || handle.length !== 48) throw invalidComposerResources();
      prune(now());
      const entry = entries.get(handle);
      if (!entry || entry.cwd !== cwd || entry.input.kind === "apps")
        throw invalidComposerResources();
      return entry.input;
    },
    clear() {
      entries.clear();
    },
  };
}

export function sameComposerResource(a: ComposerResourceInput, b: ComposerResourceInput) {
  const source = composerPluginSource(a);
  const otherSource = composerPluginSource(b);
  return (
    a.kind === b.kind &&
    a.name === b.name &&
    a.path === b.path &&
    (!source || !otherSource || source === otherSource)
  );
}

export function parseComposerResourceHandles(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) throw invalidComposerResources();
  const handles: string[] = [];
  for (const handle of value) {
    if (typeof handle !== "string" || !/^[0-9a-f]{48}$/.test(handle) || handles.includes(handle))
      throw invalidComposerResources();
    handles.push(handle);
  }
  return handles;
}

export function rejectComposerResourceHandles(value: unknown) {
  if (record(value) && "resourceHandles" in value) throw unsupportedComposerResources();
}

export async function fetchComposerResources(
  kind: ComposerResourceKind,
  cwd: string,
  binary: string | undefined,
  owner: AbortSignal,
  trackClose?: (closing: Promise<void>) => void,
  refresh?: { threadId?: string },
) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(12_000)]);
  const server = await openAppServer({
    purpose: "resource-discovery",
    workspace: cwd,
    binary,
    signal,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return await readComposerResources(
      kind,
      cwd,
      (method, params) => {
        signal.throwIfAborted();
        return server.request(method, params);
      },
      refresh,
    );
  } finally {
    if (trackClose) trackClose(server.close());
    else await server.close();
  }
}

type InventoryTask = { controller: AbortController; result: Promise<Catalog>; readers: number };
const inventory = new Map<string, { value: Catalog; expires: number }>();
const inventoryPending = new Map<string, InventoryTask>();

// User configuration changes can also affect project skill inventories.
export function invalidateUserComposerInventory() {
  inventory.clear();
  scheduleExpiry(inventory);
  for (const task of inventoryPending.values()) task.controller.abort();
  inventoryPending.clear();
}

// Suggestion reads only. Open and send must use fresh engine validation.
export async function fetchComposerSuggestions(
  kind: ComposerResourceKind,
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  trackClose: (closing: Promise<void>) => void,
) {
  owner.throwIfAborted();
  const home = homedir();
  const cwd = kind === "skills" ? workspace : home;
  const command = resolveCodexCommand(binary);
  const key = JSON.stringify([
    home,
    cwd,
    process.env.CODEX_HOME,
    command.file,
    command.prefix,
    kind,
  ]);
  const saved = inventory.get(key);
  if (saved && saved.expires > performance.now()) return saved.value;
  inventory.delete(key);
  let task = inventoryPending.get(key);
  if (!task) {
    const controller = new AbortController();
    const result = fetchComposerResources(kind, cwd, binary, controller.signal, trackClose)
      .then((value) => {
        controller.signal.throwIfAborted();
        if (!value.list.partial && inventoryPending.get(key)?.controller === controller) {
          inventory.set(key, { value, expires: performance.now() + 15_000 });
          if (inventory.size > 12) inventory.delete(inventory.keys().next().value!);
          scheduleExpiry(inventory);
        }
        return value;
      })
      .finally(() => {
        if (inventoryPending.get(key)?.controller === controller) inventoryPending.delete(key);
      });
    task = { controller, result, readers: 0 };
    inventoryPending.set(key, task);
  }
  task.readers++;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      task.result,
      new Promise<never>((_, reject) => {
        abort = () => reject(owner.reason);
        owner.addEventListener("abort", abort, { once: true });
        if (owner.aborted) abort();
      }),
    ]);
  } finally {
    if (abort) owner.removeEventListener("abort", abort);
    if (--task.readers === 0 && inventoryPending.get(key) === task) {
      inventoryPending.delete(key);
      task.controller.abort();
      // Let the fetch register process cleanup before the last reader releases its owner.
      await task.result.catch(() => {});
    }
  }
}
