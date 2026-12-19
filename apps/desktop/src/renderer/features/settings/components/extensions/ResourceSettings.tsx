import { useId, useRef, useState } from "react";
import type {
  ManagedResource,
  ResourceAction,
  ResourceGroup,
} from "@shared/resources/resourceManagement";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { useManagedCatalog } from "../../hooks/usePluginRead";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { resourceListName } from "./resourcePresentation";
import "./resource-settings.css";

const toolGroups = [
  {
    value: "tools",
    label: "内置工具",
    scope: "本机 CodexBun",
    effect: "关闭后，已有聊天的后续调用也会被拒绝。开启不代表当前聊天已注册或获准调用。",
  },
  {
    value: "mcpServers",
    label: "MCP 服务",
    scope: "当前 Codex 用户配置",
    effect: "控制此服务提供的整组工具。配置已开启不代表服务已连接。",
  },
  {
    value: "mcpTools",
    label: "MCP 工具",
    scope: "当前 Codex 用户配置",
    effect: "控制发现的单项工具。目录可用状态不代表本回合获准调用。",
  },
] as const;
const fallbackGroups = [
  { value: "plugins", label: "我的插件", scope: "当前 Codex 用户配置" },
  { value: "market", label: "搜索插件市场", scope: "当前 Codex 用户配置" },
  { value: "skills", label: "技能", scope: "当前工作区目录" },
] as const;
const availabilityLabels = {
  available: "来源报告可用",
  unavailable: "来源报告不可用",
  unknown: "未确认",
  blocked: "受限制",
};
const sources = {
  configured: "配置目录",
  discovered: "发现目录",
  "host-registry": "CodexBun 内置目录",
  "local-marketplace": "本地市场",
  "remote-marketplace": "远端市场",
  "git-marketplace": "Git 市场",
};

type ResourceSettingsProps = { workspacePath?: string; toolsOnly?: boolean };
export function ResourceSettings({ workspacePath, toolsOnly }: ResourceSettingsProps) {
  const [panel, setPanel] = useState<"initial" | "open" | "closed">("initial");
  const open = panel === "open";
  const id = useId();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function write(group: ResourceGroup, key: string, action: ResourceAction) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeManagedResource({ group, key, action }, { maxRequestTime: 310_000 });
      return true;
    } finally {
      publishResourceChange();
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="settings-center-section resource-settings">
      <div className="resource-settings-header">
        <h3>{toolsOnly ? "内置工具与 MCP" : "插件、技能与工具"}</h3>
        <button
          type="button"
          className="settings-center-action"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setPanel(open ? "closed" : "open")}
        >
          {open ? "收起资源管理" : "管理资源"}
        </button>
      </div>
      {/* Keep selection and write feedback on collapse; stop reads while hidden. */}
      <div id={id} hidden={!open}>
        {panel !== "initial" && (
          <ResourceCatalog
            key={JSON.stringify([workspacePath, toolsOnly])}
            workspacePath={workspacePath}
            toolsOnly={toolsOnly}
            open={open}
            write={write}
            busy={busy}
          />
        )}
      </div>
    </section>
  );
}

type CatalogWrite = (group: ResourceGroup, key: string, action: ResourceAction) => Promise<boolean>;
function ResourceCatalog({
  workspacePath,
  toolsOnly,
  open,
  busy,
  write,
}: ResourceSettingsProps & {
  open: boolean;
  busy: boolean;
  write: CatalogWrite;
}) {
  const groups = toolsOnly ? toolGroups : [...fallbackGroups, ...toolGroups];
  const [selected, setSelected] = useState<ResourceGroup>(groups[0].value);
  const [queries, setQueries] = useState<Partial<Record<ResourceGroup, string>>>({});
  const name = useId();
  const group = groups.find(({ value }) => value === selected) ?? groups[0];

  return (
    <>
      <fieldset className="resource-segments">
        <legend className="chat-sr-only">资源类别</legend>
        {groups.map(({ value, label }) => (
          <label key={value}>
            <input
              className="chat-sr-only"
              type="radio"
              name={name}
              checked={value === group.value}
              onChange={() => setSelected(value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <ResourceRows
        key={group.value}
        group={group}
        workspacePath={workspacePath}
        query={queries[group.value] ?? ""}
        setQuery={(query) => setQueries((all) => ({ ...all, [group.value]: query }))}
        write={write}
        busy={busy}
        open={open}
      />
    </>
  );
}

function ResourceRows({
  group,
  workspacePath,
  query,
  setQuery,
  write,
  busy,
  open,
}: {
  group: (typeof toolGroups)[number] | (typeof fallbackGroups)[number];
  workspacePath?: string;
  query: string;
  setQuery: (query: string) => void;
  write: CatalogWrite;
  busy: boolean;
  open: boolean;
}) {
  const [refresh, reload] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: true }>();
  const [expanded, setExpanded] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const { catalog, loading, error } = useManagedCatalog(group.value, workspacePath, refresh, {
    retainDisplay: true,
    enabled: open,
  });
  const needle = query.trim().toLocaleLowerCase();
  const rows = catalog?.entries
    .map((row, index) => ({
      row,
      label: resourceListName(row.title, `${group.label} ${index + 1}`),
    }))
    .filter(({ row, label }) =>
      [label, row.title, row.description, row.source, row.provider]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
    );
  const unique = new Map<string, number>();
  for (const { key } of catalog?.entries ?? []) unique.set(key, (unique.get(key) ?? 0) + 1);
  const canWrite = open && !busy && !loading && !error;
  async function change(row: ManagedResource, action: ResourceAction) {
    if (!canWrite || unique.get(row.key) !== 1) return;
    setNotice({ text: action === "install" ? "正在安装…" : "正在保存…" });
    try {
      if (!(await write(group.value, row.key, action))) return;
      setNotice({ text: "已保存。" });
    } catch {
      setNotice({ text: "未能保存，请重试。", error: true });
    }
  }

  return (
    <div className="resource-panel">
      <div className="resource-controls">
        <search className="resource-search" aria-label={group.label}>
          <input
            ref={search}
            type="search"
            aria-label="搜索资源"
            placeholder="搜索资源"
            value={query}
            maxLength={256}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="清空资源搜索"
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </search>
        <SettingsIconButton
          disabled={busy || loading}
          onClick={() => {
            setNotice(undefined);
            reload((n) => n + 1);
          }}
          label="刷新目录"
          icon="refresh"
        />
      </div>
      {notice && (
        <p className="resource-feedback" role={notice.error ? "alert" : "status"}>
          {notice.text}
        </p>
      )}
      {loading && catalog && <LoadingIndicator label="正在刷新目录" />}
      {error && (
        <p className="resource-feedback" role="alert">
          {catalog ? "刷新失败，仍显示上次读取的目录。" : "无法读取此目录，请刷新重试。"}
        </p>
      )}
      {!catalog && !error && (
        <div role="status" aria-label="正在读取目录">
          <LoadingSkeleton scene="settings-list" label="正在读取目录" />
        </div>
      )}
      {catalog?.partial && !error && (
        <p className="resource-feedback" role="status">
          部分来源暂不可用。
        </p>
      )}
      {catalog && !rows?.length && (
        <p className="resource-feedback" role="status">
          {needle ? "没有匹配的资源。" : "此目录暂无资源。"}
        </p>
      )}
      {rows?.length ? (
        <ul className="resource-list" role="list">
          {rows.map(({ row, label }, index) => {
            const writable = unique.get(row.key) === 1;
            const id = writable ? row.key : JSON.stringify([row.key, index]);
            return (
              <ResourceRow
                key={id}
                row={row}
                label={label}
                group={group}
                expanded={expanded === id}
                toggle={() => setExpanded(expanded === id ? undefined : id)}
                writable={writable}
                disabled={!canWrite}
                change={(action) => void change(row, action)}
              />
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ResourceRow({
  row,
  label,
  group,
  expanded,
  toggle,
  writable,
  disabled,
  change,
}: {
  row: ManagedResource;
  label: string;
  group: (typeof toolGroups)[number] | (typeof fallbackGroups)[number];
  expanded: boolean;
  toggle: () => void;
  writable: boolean;
  disabled: boolean;
  change: (action: ResourceAction) => void;
}) {
  const id = useId();
  const blocked = row.state === "blocked" || row.availability === "blocked" || !writable;
  const toggleable = !blocked && (row.state === "enabled" || row.state === "disabled");
  const enabled = row.enabled ?? (toggleable ? row.state === "enabled" : undefined);
  const availability = row.availability ? availabilityLabels[row.availability] : "未确认";
  const technical = row.kind === "host-tool" && row.owner === "host" ? row.description : undefined;
  return (
    <li className="resource-entry" data-expanded={expanded}>
      <div className="resource-entry-head">
        <button
          type="button"
          className="resource-disclosure"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={toggle}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m6 4 4 4-4 4" />
          </svg>
          <strong>
            <bdi>{label}</bdi>
          </strong>
        </button>
        <div className="resource-entry-action">
          {toggleable ? (
            <>
              {row.availability === "unavailable" && <small>暂不可用</small>}
              <label className="settings-center-switch-row resource-switch">
                <span className="settings-center-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={label}
                    aria-description={`设置范围：${group.scope}。`}
                    checked={Boolean(enabled)}
                    disabled={disabled}
                    onChange={(event) => change(event.currentTarget.checked ? "enable" : "disable")}
                  />
                  <span className="settings-center-switch-track" aria-hidden="true" />
                </span>
              </label>
            </>
          ) : blocked ? (
            <small>不可更改</small>
          ) : (group.value === "market" || group.value === "plugins") &&
            row.state === "available" ? (
            <button
              type="button"
              className="settings-center-action"
              disabled={disabled}
              onClick={() => change("install")}
              aria-label={`安装并启用 ${label}`}
            >
              安装并启用
            </button>
          ) : row.availability === "unavailable" ? (
            <small>暂不可用</small>
          ) : null}
        </div>
      </div>
      <div className="resource-entry-detail" id={id} hidden={!expanded}>
        {expanded && (
          <dl>
            {label !== row.title && row.title && (
              <div>
                <dt>目录名称</dt>
                <dd>
                  <bdi>{row.title}</bdi>
                </dd>
              </div>
            )}
            {row.source && (
              <div>
                <dt>来源</dt>
                <dd>
                  {row.source}
                  {row.sourceType ? ` · ${sources[row.sourceType]}` : ""}
                </dd>
              </div>
            )}
            {row.provider && (
              <div>
                <dt>提供者</dt>
                <dd>{row.provider}</dd>
              </div>
            )}
            {technical && (
              <div>
                <dt>技术名称</dt>
                <dd>
                  <code>{technical}</code>
                </dd>
              </div>
            )}
            <div>
              <dt>设置范围</dt>
              <dd>{group.scope}</dd>
            </div>
            {!toggleable && enabled !== undefined && (
              <div>
                <dt>配置状态</dt>
                <dd>{enabled ? "已开启" : "已关闭"}</dd>
              </div>
            )}
            <div>
              <dt>可用状态</dt>
              <dd>{availability}</dd>
            </div>
            {row.description && row.description !== technical && (
              <div>
                <dt>说明</dt>
                <dd>{row.description}</dd>
              </div>
            )}
            {"effect" in group && (
              <div>
                <dt>生效说明</dt>
                <dd>{group.effect}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}
