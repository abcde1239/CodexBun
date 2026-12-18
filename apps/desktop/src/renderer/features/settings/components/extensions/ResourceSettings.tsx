import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useRef, useState } from "react";
import type {
  ManagedResource,
  ResourceAction,
  ResourceGroup,
} from "@shared/resources/resourceManagement";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { useManagedCatalog } from "../../hooks/usePluginRead";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

const groups = [
  { value: "plugins", label: "我的插件" },
  { value: "market", label: "搜索插件市场" },
  { value: "skills", label: "技能" },
  { value: "tools", label: "CodexBun 宿主工具" },
  { value: "mcpServers", label: "MCP 服务" },
  { value: "mcpTools", label: "MCP 单项工具" },
] as const;

type ResourceSettingsProps = { workspacePath?: string; toolsOnly?: boolean };
export function ResourceSettings({ workspacePath, toolsOnly }: ResourceSettingsProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="settings-center-section">
      <h3>{toolsOnly ? "宿主与 MCP 工具" : "插件、技能与工具"}</h3>
      <button
        type="button"
        className="settings-link-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "收起资源管理" : "管理资源"}
      </button>
      {open && <ResourceCatalog workspacePath={workspacePath} toolsOnly={toolsOnly} />}
    </section>
  );
}

function ResourceCatalog({ workspacePath, toolsOnly }: ResourceSettingsProps) {
  const [group, setGroup] = useState<ResourceGroup>(toolsOnly ? "tools" : "plugins");
  const [query, setQuery] = useState("");
  const [refresh, reload] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const { catalog, loading, error: failed } = useManagedCatalog(group, workspacePath, refresh);
  const pending = useRef(false);
  async function change(row: ManagedResource, action: ResourceAction) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(action === "install" ? "正在安装，请等待运行环境准备完成…" : "正在保存…");
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeManagedResource(
        { group, key: row.key, action },
        { maxRequestTime: 310_000 },
      );
      setNotice(
        group === "tools" && action === "disable"
          ? "已关闭。已有聊天的后续调用也会被拒绝。"
          : "已保存。请在新聊天中使用更新后的资源。",
      );
    } catch {
      setNotice("更改未完成。请检查网络、引擎策略或重新读取状态后再试。");
    } finally {
      publishResourceChange();
      pending.current = false;
      setBusy(false);
    }
  }
  const needle = query.trim().toLowerCase();
  const rows = catalog?.entries.filter((row) =>
    (row.title + " " + row.description + " " + row.source).toLowerCase().includes(needle),
  );
  return (
    <>
      <SettingsSelectRow
        title="资源类别"
        description={
          toolsOnly
            ? "宿主工具设置仅用于 CodexBun，MCP 工具使用当前 Codex 用户的配置。"
            : "插件和技能使用当前 Codex 用户的配置。宿主工具设置仅用于 CodexBun。"
        }
        value={group}
        options={
          toolsOnly
            ? groups.filter(({ value }) => value === "tools" || value.startsWith("mcp"))
            : groups
        }
        disabled={busy}
        onChange={(value) => {
          setGroup(value as ResourceGroup);
          setQuery("");
          setNotice("");
        }}
      />
      <search>
        <label className="settings-center-form-row settings-resource-filter">
          <strong>搜索资源</strong>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={256}
          />
        </label>
      </search>
      <SettingsIconButton
        disabled={busy || loading}
        onClick={() => {
          setNotice("");
          reload((n) => n + 1);
        }}
        label="刷新目录"
        icon="refresh"
      />
      {busy ? <LoadingIndicator label={notice} /> : notice && <p role="status">{notice}</p>}
      {!busy && loading && catalog && <LoadingIndicator label="正在刷新目录" />}
      {failed && !catalog ? (
        <p role="alert">无法读取此目录，请刷新重试。</p>
      ) : !catalog ? (
        <div role="status" aria-label="正在读取目录">
          <LoadingSkeleton scene="settings-list" label="正在读取目录" />
        </div>
      ) : (
        <>
          {failed && <p role="status">刷新失败，仍显示上次读取的目录。</p>}
          {catalog.partial && <p role="status">部分来源暂不可用。</p>}
          {!rows?.length && <p role="status">没有匹配的资源。</p>}
          {rows?.map((row) =>
            row.state === "enabled" || row.state === "disabled" ? (
              <SettingsSwitchRow
                key={row.key}
                title={row.title}
                description={[row.source, row.description].filter(Boolean).join(" · ")}
                checked={row.state === "enabled"}
                disabled={busy || loading || failed}
                onChange={(enabled) => void change(row, enabled ? "enable" : "disable")}
              />
            ) : (
              <div className="settings-center-form-row" key={row.key}>
                <span>
                  <strong>{row.title}</strong>
                  <span>
                    {row.source} · {row.description}
                  </span>
                </span>
                {row.state === "blocked" ? (
                  <small>当前策略限制安装或管理</small>
                ) : (
                  <button
                    type="button"
                    className="settings-center-action"
                    disabled={busy || loading || failed}
                    aria-label={"安装并启用 " + row.title}
                    onClick={() => void change(row, "install")}
                  >
                    安装并启用
                  </button>
                )}
              </div>
            ),
          )}
        </>
      )}
    </>
  );
}
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
