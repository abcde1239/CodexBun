import { createHmac, randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute } from "node:path";
import type { ResourceBrowseResult } from "@codexbun/mobile-protocol/chats";
import { readProjectFile } from "../../platform/files/projectFiles.ts";
import { openAppServer } from "../client/appServer.ts";
import {
  fetchComposerResources,
  composerPluginSource,
  sameComposerResource,
  type ComposerResourceInput,
} from "./composerResources.ts";
import { asRecord } from "../turns/planMode.ts";
import { unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";
import { readPluginMentionId } from "./pluginMention.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];
const skillSelectorKey = randomBytes(32);
const invalid = () => new Error("无法打开所选资源，请重新选择。");
const text = (value: unknown, max = 512) => (typeof value === "string" ? value.slice(0, max) : "");

export function readPluginExamplePrompts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const prompts = value
    .slice(0, 3)
    .map((prompt: unknown) => text(prompt).trim())
    .filter(Boolean);
  return [...new Set(prompts)];
}

export async function readSkillDocument(path: string) {
  path = process.platform === "win32" ? path.replace(/^\\\\\?\\(?=[a-z]:\\)/i, "") : path;
  if (
    !isAbsolute(path) ||
    basename(path).toLowerCase() !== "skill.md" ||
    /\p{Cc}/u.test(path) ||
    /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(path) ||
    (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(path) || path.slice(2).includes(":")))
  )
    throw invalid();
  return (await readProjectFile(dirname(path), basename(path))).text;
}

export async function readPluginBrowse(
  request: Request,
  source: { id: string; name: string; market: string; path: string | null; remoteId?: string },
  skill?: string,
  requireEnabled = false,
): Promise<ResourceBrowseResult> {
  const params = source.path
    ? { marketplacePath: source.path, pluginName: source.name }
    : { remoteMarketplaceName: source.market, pluginName: source.remoteId };
  if (!params.pluginName) throw invalid();
  const plugin = asRecord((await request("plugin/read", params))?.plugin);
  const summary = asRecord(plugin?.summary);
  if (
    summary?.id !== source.id ||
    !plugin ||
    plugin.marketplaceName !== source.market ||
    plugin.marketplacePath !== source.path ||
    (requireEnabled && (summary.installed !== true || summary.enabled !== true)) ||
    (!source.path && summary.remotePluginId !== source.remoteId) ||
    !Array.isArray(plugin.skills) ||
    plugin.skills.length > 256
  )
    throw invalid();
  const entries = plugin.skills.flatMap((value: unknown) => {
    const row = asRecord(value);
    if (
      typeof row?.name !== "string" ||
      !row.name ||
      row.name.length > 256 ||
      /\p{Cc}/u.test(row.name) ||
      row.enabled !== true
    )
      return [];
    const path = typeof row.path === "string" ? row.path : undefined;
    if (source.path && (!path || !isAbsolute(path))) return [];
    const id = createHmac("sha256", skillSelectorKey)
      .update(
        JSON.stringify([
          [source.id, source.name, source.market, source.path, source.remoteId],
          summary.localVersion,
          summary.version,
          row.name,
          source.path ? path : undefined,
        ]),
      )
      .digest("hex");
    return [{ id, name: row.name, description: text(row.description), path }];
  });
  if (skill !== undefined) {
    const matches = entries.filter((entry: { id: string }) => entry.id === skill);
    if (matches.length !== 1) throw invalid();
    const entry = matches[0];
    const markdown = source.path
      ? await readSkillDocument(entry.path!)
      : (
          await request("plugin/skill/read", {
            remoteMarketplaceName: source.market,
            remotePluginId: source.remoteId,
            skillName: entry.name,
          })
        )?.contents;
    if (typeof markdown !== "string" || Buffer.byteLength(markdown) > 128 * 1024) throw invalid();
    return { kind: "skill", name: entry.name, markdown };
  }
  const presentation = asRecord(summary.interface);
  const longDescription = text(presentation?.longDescription, 4096).trim();
  const examplePrompts = readPluginExamplePrompts(presentation?.defaultPrompt);
  return {
    kind: "plugin",
    name: text(presentation?.displayName) || source.name,
    description: text(plugin.description, 4096),
    ...(longDescription && { longDescription }),
    ...(examplePrompts.length > 0 && { examplePrompts }),
    skills: entries
      .filter(
        (entry: { id: string }) =>
          entries.filter((other: { id: string }) => other.id === entry.id).length === 1,
      )
      .map(({ id, name, description }: { id: string; name: string; description: string }) => ({
        id,
        name,
        description,
      })),
  };
}

export async function browseComposerResource(
  input: ComposerResourceInput,
  cwd: string,
  binary: string | undefined,
  owner: AbortSignal,
  skill?: string,
): Promise<ResourceBrowseResult> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(14_000)]);
  if (input.kind === "skills" && skill === undefined) {
    const catalog = await fetchComposerResources("skills", cwd, binary, signal, undefined, {});
    if (!catalog.browseInputs?.some((entry) => sameComposerResource(input, entry))) throw invalid();
    const markdown = await readSkillDocument(input.path);
    signal.throwIfAborted();
    return { kind: "skill", name: input.name, markdown };
  }
  const id = input.kind === "plugins" && readPluginMentionId(input.path);
  if (!id || unsupportedGuiResource(id)) throw invalid();
  const server = await openAppServer({
    purpose: "plugin-browse",
    workspace: cwd,
    binary,
    signal,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const catalog = await server.request("plugin/list", {
      cwds: [cwd],
      marketplaceKinds: ["local"],
    });
    if (
      !Array.isArray(catalog?.marketplaces) ||
      !Array.isArray(catalog.marketplaceLoadErrors) ||
      catalog.marketplaceLoadErrors.length > 0
    )
      throw invalid();
    const entries = [];
    for (const market of catalog.marketplaces) {
      if (
        typeof market?.path !== "string" ||
        !isAbsolute(market.path) ||
        typeof market.name !== "string" ||
        !Array.isArray(market.plugins)
      )
        throw invalid();
      for (const row of market.plugins) {
        if (row?.id === id && id === row.name + "@" + market.name && row.name === input.name)
          entries.push({
            id,
            name: row.name,
            market: market.name,
            path: market.path,
            allowed:
              row.installed === true && row.enabled === true && row.availability === "AVAILABLE",
          });
      }
    }
    const source = composerPluginSource(input);
    const entry = entries[0];
    if (entries.length !== 1 || !entry?.allowed || (source && source !== entry.path))
      throw invalid();
    const result = await readPluginBrowse(server.request, entry, skill, true);
    signal.throwIfAborted();
    return result;
  } finally {
    await server.close();
  }
}
