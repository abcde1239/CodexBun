import { resourceDisplayName } from "@codexbun/presentation/resources";
import { useEffect, useState } from "react";
import {
  listComposerResources,
  type ComposerResourceList,
  type ComposerResourceReference,
} from "@renderer/services/composer/composerResources";
import { composerPluginCatalog } from "@renderer/services/composer/pluginCatalogCopy";
import { peekComposerResources } from "@renderer/services/composer/composerSnapshots";
import { useResourceRevision } from "../../hooks/useResourceRevision";
import { ResourceIcon } from "./ResourceMention";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";

export function ComposerPluginRows({
  workspacePath,
  selected,
  canReference,
  onSelect,
}: {
  workspacePath: string;
  selected: readonly ComposerResourceReference[];
  canReference: boolean;
  onSelect: (plugin: ComposerResourceReference) => void;
}) {
  const revision = useResourceRevision();
  const [result, setResult] = useState<{
    workspacePath: string;
    revision: number;
    list: ComposerResourceList | null;
  }>();
  useEffect(() => {
    let active = true;
    const finish = (list: ComposerResourceList | null) => {
      if (active) setResult({ workspacePath, revision, list });
    };
    void listComposerResources(workspacePath, "plugins").then(finish, () => finish(null));
    return () => {
      active = false;
    };
  }, [workspacePath, revision]);
  const list =
    result?.workspacePath === workspacePath && result.revision === revision
      ? result.list
      : peekComposerResources(workspacePath, "plugins");
  const plugins = list?.references?.filter((plugin) => plugin.kind === "plugins") ?? [];
  const status = list === null ? "无法读取插件目录。" : list?.partial ? "仅显示已确认的插件。" : "";
  if (!plugins.length && !status && list !== undefined) return null;
  return (
    <div role="group" aria-label="插件" className="composer-add-plugins">
      <p>插件</p>
      {list === undefined && (
        <div role="status" aria-label="正在读取插件">
          <LoadingSkeleton scene="resource-list" label="正在读取插件" />
        </div>
      )}
      {plugins.map((plugin) => {
        const added = selected.some(({ handle }) => handle === plugin.handle);
        const builtin = composerPluginCatalog.find(({ ids }) =>
          ids.some((id) => id === plugin.builtinPluginId),
        );
        const name = resourceDisplayName(plugin.name, plugin.presentation?.displayName);
        const detail = added ? "已引用" : plugin.presentation?.shortDescription || builtin?.detail;
        return (
          <button
            type="button"
            key={plugin.handle}
            disabled={!canReference || added}
            onClick={() => onSelect(plugin)}
          >
            <ResourceIcon {...plugin} />
            <bdi>{name}</bdi>
            {detail && <small title={detail}>{detail}</small>}
          </button>
        );
      })}
      {status && <p role="status">{status}</p>}
    </div>
  );
}
