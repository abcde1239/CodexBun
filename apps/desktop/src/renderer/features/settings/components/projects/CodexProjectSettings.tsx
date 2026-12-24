import { useNotification } from "@renderer/features/app/components/Notification";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { useRef, useState } from "react";
import type { CodexProjectAction, CodexProjectExchange } from "@shared/workspace/workspace";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

export function CodexProjectSettings({
  blocked,
  refresh,
}: {
  blocked: boolean;
  refresh: () => Promise<void>;
}) {
  const [data, setData] = useState<CodexProjectExchange>();
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useNotification();
  const pending = useRef(false);
  async function run(action?: CodexProjectAction) {
    if (pending.current || (action && blocked)) return;
    pending.current = true;
    setBusy(true);
    notify();
    try {
      const { request } = await getDesktopRpc();
      let skipped = 0;
      if (action) {
        ({ skipped } = await request.changeCodexProject(action, { maxRequestTime: 125000 }));
        await refresh();
      }
      setData(await request.listCodexProjects(undefined, { maxRequestTime: 125000 }));
      if (action)
        notify(
          skipped
            ? `设置已保存。已有 ${skipped} 条会话无法核对或属于其他项目，已跳过。`
            : "设置已保存。",
          skipped ? "warning" : "success",
        );
    } catch (error) {
      notify(error instanceof Error ? error.message : "无法读取或更新 Codex 项目。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const linked = new Set(data?.local.map((row) => row.link?.projectId));
  return (
    <section className="settings-center-section">
      <h3>Codex 项目与会话</h3>
      <div className="settings-center-form-row">
        <span>
          <strong>项目关联</strong>
          <span>
            关联后，两端共用同一项目目录，不会复制或移动文件。若 Codex 中没有匹配的项目，将在关联到
            Codex 时创建。共享会话需单独开启。
          </span>
        </span>
        <button
          type="button"
          className="settings-center-action"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? "处理中…" : data ? "刷新" : "查看项目"}
        </button>
      </div>
      {data?.codex
        .filter((row) => !linked.has(row.id))
        .map((row) => (
          <div key={row.id} className="settings-center-form-row">
            <span>
              <strong dir="auto">{row.name}</strong>
              <span dir="auto">{row.roots.join(" · ")}</span>
            </span>
            <button
              type="button"
              className="settings-center-action"
              disabled={busy || blocked || !row.roots.length}
              onClick={() => void run({ kind: "import", projectId: row.id })}
            >
              关联到 CodexBun
            </button>
          </div>
        ))}
      {data?.local.map((row) =>
        row.link && data.codex.some((project) => project.id === row.link?.projectId) ? (
          <SettingsSwitchRow
            key={row.path}
            title={row.name + " · 共享会话"}
            description={row.path}
            checked={row.link.shareThreads}
            disabled={busy || blocked}
            onChange={(enabled) => void run({ kind: "sharing", workspacePath: row.path, enabled })}
          />
        ) : (
          <div key={row.path} className="settings-center-form-row">
            <span>
              <strong dir="auto">{row.name}</strong>
              <span dir="auto">{row.path}</span>
            </span>
            <button
              type="button"
              className="settings-center-action"
              disabled={busy || blocked}
              onClick={() => void run({ kind: "export", workspacePath: row.path })}
            >
              关联到 Codex
            </button>
          </div>
        ),
      )}
      {data && !data.codex.length && !data.local.length && <p>两个客户端均无已登记项目。</p>}
      {notice}
    </section>
  );
}
