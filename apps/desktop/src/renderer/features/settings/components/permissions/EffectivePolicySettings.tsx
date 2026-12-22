import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useState } from "react";
import {
  engineChoices,
  enginePreferences,
  type PreferenceKey,
  type EffectivePolicy,
  type NativeMemorySnapshot,
  type EngineKey,
  type PolicyKey,
  type SetEngineOverride,
} from "@shared/settings/effectivePolicy";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { DefaultChatPermissionSetting } from "./DefaultChatPermissionSetting";
import { SettingsIconButton } from "../controls/SettingsIconButton";

const labels: Record<PolicyKey, string> = {
  approval_policy: "批准策略",
  sandbox_mode: "沙盒设置",
  web_search: "网页搜索",
  model_verbosity: "输出详细程度",
  model_reasoning_summary: "推理摘要",
};
const modes = {
  "read-only": "只读 · 禁网",
  "full-access": "完全访问",
  "request-approval": "工作区写入 · 用户审批",
  "auto-review": "工作区写入 · 自动审核",
};
type Props = {
  workspacePath?: string;
  onRevealUserConfig?: () => Promise<boolean>;
};
const optionLabels: Record<string, string> = {
  disabled: "关闭",
  cached: "缓存搜索",
  live: "实时搜索",
  low: "简短",
  medium: "适中",
  high: "详细",
  auto: "自动",
  concise: "简洁",
  detailed: "详细",
  none: "关闭",
};
export function EffectivePolicySettings(props: Props) {
  return <PolicyPanel key={props.workspacePath ?? ""} {...props} />;
}
function PolicyPanel({ workspacePath, onRevealUserConfig }: Props) {
  const [report, setReport] = useState<EffectivePolicy>();
  const [attempt, reload] = useState(0);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [locationStatus, setLocationStatus] = useState("");
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getEffectivePolicy({ workspacePath }, { maxRequestTime: 15000 }))
      .then(
        (result) => {
          if (current) {
            setReport(result);
            setSaving(false);
            setError(false);
          }
        },
        () => {
          if (current) {
            setReport(undefined);
            setSaving(false);
            setError(true);
          }
        },
      );
    return () => {
      current = false;
    };
  }, [workspacePath, attempt]);
  function refresh() {
    setReport(undefined);
    setError(false);
    reload((n) => n + 1);
  }
  async function choose(key: PreferenceKey, value: string) {
    if (saving || (value && !enginePreferences[key].some((choice) => choice === value))) return;
    setSaving(true);
    setSaveError(false);
    try {
      const rpc = await getDesktopRpc();
      if (
        !(await rpc.request.setEngineOverride({ key, value: value || null } as SetEngineOverride))
      )
        throw new Error();
    } catch {
      setSaveError(true);
    } finally {
      reload((n) => n + 1);
    }
  }
  return (
    <section className="settings-center-section">
      <h3>智能体配置</h3>
      {onRevealUserConfig && (
        <>
          <div className="settings-center-form-row">
            <span>
              <strong>配置文件</strong>
              <span>当前用户的 config.toml</span>
            </span>
            <button
              type="button"
              aria-label="在文件管理器中定位用户 config.toml"
              className="settings-center-action"
              disabled={revealing}
              onClick={async () => {
                setRevealing(true);
                setLocationStatus("");
                try {
                  const found = await onRevealUserConfig();
                  setLocationStatus(
                    found ? "已请求在文件管理器中定位配置文件。" : "未找到用户 config.toml。",
                  );
                } catch {
                  setLocationStatus("无法定位用户 config.toml，请检查配置目录和文件权限。");
                } finally {
                  setRevealing(false);
                }
              }}
            >
              打开位置
            </button>
          </div>
          <span role="status">{locationStatus}</span>
        </>
      )}
      <div className="settings-heading-actions">
        <h3>智能体默认设置</h3>
        <SettingsIconButton
          icon="refresh"
          label="刷新引擎策略"
          disabled={saving || (!error && !report)}
          onClick={refresh}
        />
      </div>
      <DefaultChatPermissionSetting />
      {report && (
        <>
          <p>
            设置用于下次连接的 CodexBun 主聊天。选择「跟随
            Codex」可恢复继承。模型、供应商和组织策略决定可用能力。
          </p>
          <SettingsSelectRow
            title="跨会话记忆（实验性）"
            name="native_memory"
            description="同一 Codex 数据目录下的客户端可能共享记忆。选择“不使用记忆”后，新连接不读取或生成记忆。"
            value={report.overrides?.native_memory ?? ""}
            disabled={saving}
            options={[
              { value: "", label: "跟随 Codex" },
              { value: "offer", label: "尝试启用" },
              { value: "off", label: "不使用记忆" },
            ]}
            onChange={(value) => void choose("native_memory", value)}
          />
          {report.overrides?.native_memory !== "off" && workspacePath && report.memoryThreadId && (
            <MemoryPreview
              key={report.memoryThreadId}
              workspacePath={workspacePath}
              threadId={report.memoryThreadId}
            />
          )}
          {(Object.keys(engineChoices) as EngineKey[]).map((key) => {
            const row = report.rows.find((entry) => entry.key === key);
            const selected = report.overrides?.[key] ?? "";
            const choices = engineChoices[key].filter(
              (value) =>
                key !== "web_search" ||
                !report.allowedWebSearch ||
                report.allowedWebSearch.includes(value) ||
                selected === value,
            );
            return (
              <SettingsSelectRow
                key={key}
                title={labels[key]}
                description={
                  row
                    ? `启动配置 · ${row.value} · ${row.source}` +
                      (key === "model_reasoning_summary" && !selected
                        ? "。没有指定启动摘要时，恢复聊天会沿用引擎保存的摘要设置。"
                        : "")
                    : "启动配置暂不可用"
                }
                value={selected}
                disabled={saving}
                options={[
                  { value: "", label: "跟随 Codex" },
                  ...choices.map((value) => ({ value, label: optionLabels[value] })),
                ]}
                onChange={(value) => void choose(key, value)}
              />
            );
          })}
          {report.allowedWebSearch && (
            <p>
              组织允许的网页搜索模式 ·{" "}
              {report.allowedWebSearch.map((value) => optionLabels[value]).join("、") || "无"}
            </p>
          )}
        </>
      )}
      {saving && <LoadingSkeleton scene="control" label="正在核对启动配置" />}
      {saveError && (
        <Notification type="error" onClose={() => setSaveError(false)}>
          未能保存引擎设置，请重试。
        </Notification>
      )}
      {error || report?.readFailed ? (
        <Notification type="error">无法读取引擎配置，请检查 CLI 后重试。</Notification>
      ) : !report ? (
        <LoadingSkeleton scene="settings-list" label="正在读取引擎配置" />
      ) : (
        <>
          <p>
            配置读取目录 · <bdi style={{ overflowWrap: "anywhere" }}>{report.cwd}</bdi>
          </p>
          <dl className="settings-facts">
            {report.rows
              .filter((row) => !Object.hasOwn(engineChoices, row.key))
              .map((row) => (
                <div key={row.key}>
                  <dt>{labels[row.key]}</dt>
                  <dd>
                    {row.value} · {row.source}
                  </dd>
                </div>
              ))}
            <div>
              <dt>当前会话权限</dt>
              <dd>
                {report.verifiedMode
                  ? modes[report.verifiedMode] + " · 会话引擎回执"
                  : "暂无已核验的活动会话"}
              </dd>
            </div>
          </dl>
        </>
      )}
      {report && !report.readFailed && (
        <>
          <h3>配置来源</h3>
          {report.layers?.length ? (
            <ul>
              {report.layers.map((layer, index) => (
                <li key={index}>
                  {layer.source}
                  {layer.disabled && "（已停用）"}
                  {layer.path && (
                    <>
                      {" "}
                      · <bdi style={{ overflowWrap: "anywhere" }}>{layer.path}</bdi>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>引擎未返回配置层。</p>
          )}
        </>
      )}
      {report && (
        <>
          <h3>本次引擎配置警告</h3>
          {report.warnings?.length ? (
            <ul>
              {report.warnings.map((warning, index) => (
                <li key={index}>
                  {warning.message}
                  {warning.path && (
                    <>
                      {" "}
                      · <bdi style={{ overflowWrap: "anywhere" }}>{warning.path}</bdi>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>{report.readFailed ? "未能核对本次启动警告。" : "本次读取未收到配置警告。"}</p>
          )}
        </>
      )}
    </section>
  );
}

function MemoryPreview({ workspacePath, threadId }: { workspacePath: string; threadId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        className="settings-center-action"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "收起记忆摘要" : "查看记忆摘要"}
      </button>
      {open && <MemoryContent workspacePath={workspacePath} threadId={threadId} />}
    </div>
  );
}

function MemoryContent({ workspacePath, threadId }: { workspacePath: string; threadId: string }) {
  const [snapshot, setSnapshot] = useState<NativeMemorySnapshot>();
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) =>
        rpc.request.readNativeMemory({ workspacePath, threadId }, { maxRequestTime: 8000 }),
      )
      .then(
        (result) => {
          if (current) setSnapshot(result);
        },
        () => {
          if (current) setSnapshot({ state: "unavailable", summary: null });
        },
      );
    return () => {
      current = false;
    };
  }, [workspacePath, threadId]);
  if (!snapshot) return <LoadingSkeleton scene="control" label="正在读取记忆摘要" />;
  if (snapshot.state === "inactive") return <p>会话连接已变化，请刷新引擎策略。</p>;
  return (
    <>
      {snapshot.consolidatedThreads !== undefined && (
        <p>
          Codex 已整合 {snapshot.consolidatedThreads} 个会话
          {snapshot.ready === false ? " · 尚未达到就绪阈值" : ""}
        </p>
      )}
      {snapshot.state === "unavailable" ? (
        <Notification type="error">暂时无法读取记忆摘要，请检查引擎版本或稍后重试。</Notification>
      ) : (
        <div
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            maxHeight: "18rem",
            overflowY: "auto",
          }}
        >
          {snapshot.summary ?? "当前会话暂无可显示的记忆摘要。"}
          {snapshot.truncated && "\n（摘要过长，仅显示部分内容）"}
        </div>
      )}
    </>
  );
}
