import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useState } from "react";
import type { HookCatalog } from "@shared/resources/hookCatalog";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";

const sources: Record<string, string> = {
  system: "系统配置",
  user: "用户配置",
  project: "项目配置",
  plugin: "插件",
  mdm: "设备管理",
  sessionFlags: "启动参数",
  cloudManagedConfig: "云端托管配置",
  cloudRequirements: "云端要求",
  legacyManagedConfigFile: "托管文件",
  legacyManagedConfigMdm: "设备管理",
  unknown: "未知来源",
};
const events: Record<string, string> = {
  preModelRequest: "模型请求前",
  postModelRequest: "模型请求后",
  preToolUse: "工具调用前",
  postToolUse: "工具调用后",
  permissionRequest: "请求权限时",
  preCompact: "会话压缩前",
  postCompact: "会话压缩后",
  sessionStart: "会话开始",
  sessionEnd: "会话结束",
  userPromptSubmit: "用户提交消息时",
  subagentStart: "子代理启动",
  subagentStop: "子代理停止",
  stop: "回合结束",
  interrupt: "回合中断",
};
const trust: Record<string, string> = {
  trusted: "已信任",
  untrusted: "未信任",
  managed: "受管理",
  modified: "内容已更改",
};
const label = (labels: Record<string, string>, key: string, fallback: string) =>
  Object.hasOwn(labels, key) ? labels[key] : fallback;
export function HookSettings({
  workspacePath,
  openPlugins,
}: {
  workspacePath?: string;
  openPlugins?: () => void;
}) {
  const [catalog, setCatalog] = useState<HookCatalog>();
  const [error, setError] = useState(false);
  const [attempt, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.listWorkspaceHooks({ workspacePath }, { maxRequestTime: 15000 }))
      .then(
        (result) => {
          if (active) setCatalog(result);
        },
        () => {
          if (active) setError(true);
        },
      );
    return () => {
      active = false;
    };
  }, [workspacePath, attempt]);
  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>生命周期钩子</h3>
        <SettingsIconButton
          icon="refresh"
          label="刷新钩子"
          disabled={!error && !catalog}
          onClick={() => {
            setError(false);
            setCatalog(undefined);
            refresh((n) => n + 1);
          }}
        />
      </div>
      {error ? (
        <Notification type="error">
          无法读取钩子。请检查 Codex CLI 是否支持 hooks/list，然后刷新。
        </Notification>
      ) : !catalog ? (
        <LoadingSkeleton scene="settings-list" label="正在读取钩子" />
      ) : (
        <>
          <p>
            读取目录 · <bdi style={{ overflowWrap: "anywhere" }}>{catalog.cwd}</bdi>
          </p>
          {catalog.issues > 0 && (
            <p role="status">引擎报告了 {catalog.issues} 项警告、错误或无法识别的记录。</p>
          )}
          {!catalog.hooks.length ? (
            <p>{catalog.issues ? "当前没有可显示的钩子。" : "此目录没有已配置的钩子。"}</p>
          ) : (
            <dl className="settings-facts">
              {catalog.hooks.map((hook, i) => (
                <div key={i}>
                  <dt title={hook.event}>{label(events, hook.event, hook.event)}</dt>
                  <dd>
                    {[
                      label(sources, hook.source, "未知来源"),
                      hook.plugin,
                      hook.handler,
                      hook.enabled ? "已启用" : "已停用",
                      label(trust, hook.trust, "信任状态未知"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
      {openPlugins && (
        <button type="button" className="settings-link-row" onClick={openPlugins}>
          <span>
            <strong>管理插件</strong>
            <span>在插件目录中启用或停用提供钩子的插件。</span>
          </span>
        </button>
      )}
    </section>
  );
}
