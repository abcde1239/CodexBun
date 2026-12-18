import { resourceDisplayName } from "@codexbun/presentation/resources";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ComposerResourceKind } from "@shared/composer/composerResources";
import type { BuiltinPluginState } from "@shared/resources/builtinPlugins";
import { composerPluginCatalog } from "@renderer/services/composer/pluginCatalogCopy";
import {
  listComposerResources,
  type ComposerResourceList,
  type ComposerResourceReference,
} from "@renderer/services/composer/composerResources";
import { peekComposerResources } from "@renderer/services/composer/composerSnapshots";
import { resourceKindLabel } from "./resourceDraftTypes";
import { useResourceRevision } from "../../hooks/useResourceRevision";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import "./composer-resource-picker.css";

type Props = {
  workspacePath: string;
  onInsertText: (text: string) => void;
  onAddReference?: (reference: ComposerResourceReference) => boolean;
  selectedReferences?: readonly ComposerResourceReference[];
  referenceLimitReached?: boolean;
  onClose: () => void;
};
const builtinStatus: Record<BuiltinPluginState, string> = {
  blocked: "管理员已停用",
  disabled: "已停用",
  "not-installed": "待安装",
  installed: "已安装，引用不可用",
};
export function ComposerResourcePicker({
  workspacePath,
  onInsertText,
  onAddReference,
  selectedReferences,
  referenceLimitReached,
  onClose,
}: Props) {
  const [category, setCategory] = useState<ComposerResourceKind | "builtin">("builtin");
  const kind = category === "builtin" ? "plugins" : category;
  const [query, setQuery] = useState("");
  const [attempt, retry] = useState(0);
  const requestedRefresh = useRef<{ workspacePath: string; kind: ComposerResourceKind } | null>(
    null,
  );
  function refreshCurrent() {
    requestedRefresh.current = { workspacePath, kind };
    retry((n) => n + 1);
  }
  const revision = useResourceRevision();
  const [state, setState] = useState<{
    path: string;
    kind: ComposerResourceKind;
    attempt: number;
    revision: number;
    list: ComposerResourceList | null;
  }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);
  useEffect(() => {
    let current = true;
    const finish = (list: ComposerResourceList | null) => {
      if (current) setState({ path: workspacePath, kind, attempt, revision, list });
    };
    const refresh = requestedRefresh.current;
    requestedRefresh.current = null;
    const request =
      refresh?.workspacePath === workspacePath && refresh.kind === kind
        ? listComposerResources(workspacePath, kind, true)
        : listComposerResources(workspacePath, kind);
    void request.then(finish, () => finish(null));
    return () => {
      current = false;
    };
  }, [workspacePath, kind, attempt, revision]);
  const current = state?.path === workspacePath && state.kind === kind ? state : undefined;
  const list =
    current?.revision === revision
      ? current.attempt === attempt
        ? current.list
        : undefined
      : peekComposerResources(workspacePath, kind);
  const filter = query.trim().toLocaleLowerCase();
  const matchingBuiltins = composerPluginCatalog.filter(({ ids, title, detail }) =>
    `${ids.join(" ")} ${title} ${detail}`.toLocaleLowerCase().includes(filter),
  );
  const visible = list?.names.filter((name) => name.toLocaleLowerCase().includes(filter));
  const references = onAddReference
    ? list?.references?.filter(
        (reference) =>
          reference.kind === kind &&
          (reference.name.toLocaleLowerCase().includes(filter) ||
            reference.presentation?.displayName?.toLocaleLowerCase().includes(filter)),
      )
    : undefined;
  return (
    <dialog
      className="composer-resource-picker"
      ref={dialog}
      aria-labelledby={heading}
      onClose={onClose}
    >
      <header>
        <h2 id={heading}>资源目录</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          关闭
        </button>
      </header>
      {category !== "builtin" && (
        <p>
          {onAddReference
            ? "引用随消息发送；仅插入名称只会编辑文字。添加引用不会安装、连接或运行资源。"
            : "选择后只将名称插入草稿，不会安装、连接或运行。"}
        </p>
      )}
      {referenceLimitReached && <p role="status">已达引用上限，仍可插入名称。</p>}
      <div role="group" aria-label="资源类别">
        {(["builtin", "skills", "apps", "plugins"] as const).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={category === key}
            onClick={() => {
              if (key !== category) {
                setCategory(key);
                setQuery("");
              }
            }}
          >
            {key === "builtin" ? "内置" : resourceKindLabel(key)}
          </button>
        ))}
      </div>
      <p>
        {category === "builtin"
          ? "常用工作插件。引用随下一条消息发送，运行时使用当前宿主提供的工具和连接。"
          : kind === "skills"
            ? "当前项目可用的已启用技能。"
            : kind === "plugins"
              ? "当前引擎可见的已安装且启用的本地插件。"
              : "引擎可见且已启用的应用；不是项目专属安装清单。"}
      </p>
      <label>
        筛选名称
        <input
          type="search"
          maxLength={96}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {category === "builtin" ? (
        <>
          <ul aria-label="内置工作插件">
            {matchingBuiltins.map(({ ids, title, detail }) => {
              const reference = list?.references?.find((entry) =>
                ids.some((id) => entry.builtinPluginId === id),
              );
              const id =
                reference?.builtinPluginId ??
                ids.find((id) => list?.builtinPlugins?.[id] === "installed") ??
                ids.find((id) => list?.builtinPlugins?.[id] !== undefined) ??
                ids[0];
              const state = list?.builtinPlugins?.[id];
              const selected =
                !!reference &&
                selectedReferences?.some(({ handle }) => handle === reference.handle);
              const fallback = !list || list.partial ? "待确认" : "当前引擎未提供";
              const status = reference ? "已启用" : state ? builtinStatus[state] : fallback;
              return (
                <li key={ids[0]} className="builtin-plugin-row">
                  <div>
                    <strong>{title}</strong> <small>{status}</small>
                  </div>
                  <p>{detail}</p>
                  {reference && (
                    <button
                      type="button"
                      disabled={!!onAddReference && (selected || referenceLimitReached)}
                      aria-label={`${onAddReference ? "引用" : "插入名称"} ${title}`}
                      onClick={() => {
                        if (onAddReference) {
                          if (!onAddReference(reference)) return;
                        } else onInsertText(reference.name);
                        dialog.current?.close();
                      }}
                    >
                      {selected ? "已引用" : onAddReference ? "引用" : "插入名称"}
                    </button>
                  )}
                  {state === "not-installed" && (
                    <details>
                      <summary>安装方法</summary>
                      <code>codex plugin add {id}</code>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          {!matchingBuiltins.length && <p role="status">没有匹配的插件。</p>}
          <p role="status">
            {list === null ? "无法读取插件状态。" : list?.partial ? "仅确认了部分插件状态。" : ""}
          </p>
          <button
            type="button"
            disabled={list === undefined}
            aria-busy={list === undefined}
            onClick={refreshCurrent}
          >
            刷新插件状态
            {list === undefined && <LoadingIndicator />}
          </button>
        </>
      ) : list === undefined ? (
        <div role="status" aria-label="正在读取资源">
          <LoadingSkeleton scene="resource-list" label="正在读取资源" />
        </div>
      ) : list === null ? (
        <>
          <p role="status">无法读取此目录。</p>
          <button type="button" onClick={refreshCurrent}>
            重试
          </button>
        </>
      ) : (
        <>
          {!!references?.length && (
            <ul aria-label="添加引用">
              {references.map((reference) => {
                const selected = selectedReferences?.some(
                  ({ handle }) => handle === reference.handle,
                );
                return (
                  <li key={reference.handle}>
                    <button
                      type="button"
                      disabled={selected || referenceLimitReached}
                      onClick={() => {
                        if (onAddReference?.(reference)) dialog.current?.close();
                      }}
                    >
                      {selected ? "已引用" : "引用"}
                      {resourceKindLabel(reference.kind)}{" "}
                      <bdi>
                        {resourceDisplayName(reference.name, reference.presentation?.displayName)}
                      </bdi>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <ul aria-label="仅插入名称">
            {onAddReference && !!visible?.length && (
              <li className="composer-resource-picker-list-label" aria-hidden="true">
                仅插入名称
              </li>
            )}
            {visible?.map((n) => (
              <li key={n}>
                <button
                  type="button"
                  onClick={() => {
                    onInsertText(n);
                    dialog.current?.close();
                  }}
                >
                  <bdi>{resourceDisplayName(n)}</bdi>
                </button>
              </li>
            ))}
          </ul>
          {!visible?.length && !references?.length && (
            <p role="status">{query ? "没有匹配的名称。" : "没有可插入的名称。"}</p>
          )}
          {list.partial && <p role="status">仅显示部分条目。</p>}
        </>
      )}
    </dialog>
  );
}
