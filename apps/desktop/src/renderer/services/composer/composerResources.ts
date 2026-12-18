import type {
  ComposerResourceKind,
  ComposerResourceList,
} from "@shared/composer/composerResources";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";
import { composerSnapshots as lists, composerSnapshotKey } from "./composerSnapshots";

export type { ComposerResourceList } from "@shared/composer/composerResources";
export type ComposerResourceReference =
  import("@shared/composer/composerResources").ComposerResourceReference & {
    // UTF-16 offset in the renderer-owned plain text, persisted with its chat draft.
    draftOffset?: number;
  };

function copyList({
  names,
  partial,
  references,
  builtinPlugins,
}: ComposerResourceList): ComposerResourceList {
  return {
    names: [...names],
    partial,
    ...(references && { references: references.map((reference) => ({ ...reference })) }),
    ...(builtinPlugins && { builtinPlugins: { ...builtinPlugins } }),
  };
}

export async function listComposerResources(
  workspacePath: string,
  kind: ComposerResourceKind,
  refresh = false,
): Promise<ComposerResourceList> {
  if (!isDesktop) throw new Error("仅桌面端支持资源目录。");
  const key = composerSnapshotKey(workspacePath, kind);
  return copyList(
    await lists.read(
      key,
      async () =>
        (await getDesktopRpc()).request.listComposerResources(
          { workspacePath, kind },
          { maxRequestTime: 16_000 },
        ),
      refresh,
    ),
  );
}

export async function verifyPluginReference(workspacePath: string, pluginId: string) {
  const { references } = await listComposerResources(workspacePath, "plugins");
  const rpc = await getDesktopRpc();
  const matches = await Promise.all(
    (references ?? [])
      .filter(({ kind }) => kind === "plugins")
      .map(async (reference) => {
        try {
          const target = await rpc.request.readComposerResourceTarget(
            { workspacePath, handle: reference.handle },
            { maxRequestTime: 16_000 },
          );
          return target.kind === "plugin" && target.pluginId === pluginId ? reference : undefined;
        } catch {
          return undefined;
        }
      }),
  );
  return matches.find((reference) => reference !== undefined);
}
