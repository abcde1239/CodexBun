import { Notification } from "@renderer/features/app/components/Notification";
import { ChatGptLogin } from "@renderer/features/composer/components/controls/ChatGptLogin";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { observeProvider } from "@renderer/services/composer/providerEvents";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import {
  invalidateProviders,
  readProviders,
  readCcsFootprint,
} from "@renderer/services/settingsReads";
import { ProviderSettingsPanel } from "../agents/ProviderSettingsPanel";
import type { ProviderSettings } from "@shared/settings/providerSettings";
import { isDesktop } from "@renderer/services/platform/electrobun";
import type { CcsFootprint } from "@shared/composer/composerModel";
import { useEffect, useId, useState } from "react";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { useComposerModelCatalog } from "@renderer/features/composer/hooks/useComposerModels";
import {
  resolveDefaultComposerOptions,
  useDefaultComposerModelPreference,
} from "../../preferences/defaultComposerModelPreference";
import type { TurnOptions } from "@shared/composer/composerModel";
import "./default-composer-model-settings.css";

const effortLabels: Readonly<Record<string, string>> = {
  none: "无",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
};

export function DefaultComposerModelSettings({ workspacePath }: { workspacePath?: string }) {
  const {
    models,
    status,
    refreshing,
    refreshFailed,
    ccsMarker,
    startupIssue,
    recover,
    changeProvider,
  } = useComposerModelCatalog(workspacePath);
  const { preference, save } = useDefaultComposerModelPreference();
  const [saveError, setSaveError] = useState(false);
  const [providers, setProviders] = useState<ProviderSettings>();
  const [providerError, setProviderError] = useState(false);
  const active = providers?.profiles.find((p) => p.id === providers.activeId);
  const [footprint, setFootprint] = useState<CcsFootprint>("unknown");
  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    let receivedChange = false;
    const unsubscribe = observeProvider(({ settings }) => {
      receivedChange = true;
      setProviders(settings);
      setProviderError(false);
    });
    void readProviders()
      .then((state) => {
        if (current && !receivedChange) setProviders(state);
      })
      .catch(() => {
        if (current && !receivedChange) setProviderError(true);
      });
    void readCcsFootprint()
      .then((result) => {
        if (current) setFootprint(result);
      })
      .catch(() => {
        /* Optional hint. Unavailable does not mean no CCS. */
      });
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);
  const headingId = useId();
  const usable = status === "ready";
  const loading = status === "loading" || refreshing;
  const chosen = usable ? resolveDefaultComposerOptions(preference, models) : undefined;
  const model = models.find(({ id }) => id === chosen?.model);
  function update(next: TurnOptions) {
    setSaveError(!save(next));
  }
  const catalogStatus = refreshFailed
    ? "刷新失败，仍显示上次读取的模型。"
    : status === "error"
      ? "未能读取模型列表。"
      : status === "empty"
        ? "当前列表没有可用模型。"
        : preference.model && !chosen
          ? "已保存的模型不可用，新聊天将跟随 Codex。"
          : preference.effort && !chosen?.effort
            ? "已保存的强度不可用，将由 Codex 决定。"
            : "";

  return (
    <section
      className="settings-center-section settings-default-composer-model"
      aria-labelledby={headingId}
    >
      {!providers && (
        <>
          <h3 id={headingId}>模型供应商</h3>
          {providerError ? (
            <Notification type="error">无法读取 CodexBun 供应商设置。</Notification>
          ) : (
            isDesktop && <LoadingSkeleton scene="label" label="正在读取供应商" />
          )}
          {ccsMarker ? (
            <p>当前项目配置包含 CC Switch 标记。</p>
          ) : (
            footprint === "found" && <p>检测到 CC Switch 数据，尚未确认其管理当前项目。</p>
          )}
        </>
      )}
      {providers && !active && !ccsMarker && startupIssue === "login" && (
        <div className="settings-center-form-row">
          <strong>Codex 尚未登录</strong>
          <ChatGptLogin
            key={workspacePath}
            compact
            workspacePath={workspacePath}
            onSuccess={recover}
          />
        </div>
      )}
      {providers && (
        <ProviderSettingsPanel
          workspacePath={workspacePath}
          headingId={headingId}
          detected={footprint === "found"}
          settings={providers}
          managed={!!ccsMarker}
          onUpdate={(next) => {
            invalidateProviders();
            setProviders(next);
          }}
          onSwitch={() => {
            publishResourceChange();
            return changeProvider();
          }}
        />
      )}
      {!active && (
        <>
          <h3>新聊天默认参数</h3>
          <SettingsSelectRow
            name="default-model"
            title="默认模型"
            description="用于新建主聊，聊天内的选择优先。"
            value={chosen?.model ?? ""}
            disabled={!usable}
            options={[
              { value: "", label: "使用最近选择或跟随 Codex" },
              ...models.map(({ id, label, isDefault }) => ({
                value: id,
                label: isDefault ? `${label}（Codex 默认）` : label,
              })),
            ]}
            onChange={(id) => {
              if (!id) update({});
              else if (usable && models.some((entry) => entry.id === id)) update({ model: id });
            }}
          />
          <SettingsSelectRow
            name="default-effort"
            title="默认推理强度"
            description={
              !model
                ? "选择一个模型后才可指定推理强度。"
                : !model.efforts.length
                  ? "此模型未提供可选的推理强度。"
                  : ""
            }
            value={chosen?.effort ?? ""}
            disabled={!model?.efforts.length}
            options={[
              { value: "", label: "由 Codex 决定" },
              ...(model?.efforts ?? []).map((effort) => ({
                value: effort,
                label: Object.hasOwn(effortLabels, effort) ? effortLabels[effort] : effort,
              })),
            ]}
            onChange={(effort) => {
              if (!model || (effort && !model.efforts.includes(effort))) return;
              update({ model: model.id, ...(effort ? { effort } : {}) });
            }}
          />
        </>
      )}
      <div className="settings-center-form-row">
        <span>
          <strong>模型列表</strong>
          <span role="status">
            {loading ? (
              <LoadingSkeleton scene="label" label="正在读取模型" />
            ) : active && status === "ready" ? (
              "新连接使用供应商的默认模型，可在聊天中更改。"
            ) : (
              catalogStatus
            )}
          </span>
        </span>
        <div className="settings-default-composer-actions">
          {!active && (
            <button
              type="button"
              className="settings-center-action"
              aria-disabled={!preference.model}
              onClick={() => {
                if (preference.model) update({});
              }}
            >
              清除默认模型
            </button>
          )}
          {!active && (
            <SettingsIconButton
              aria-disabled={loading}
              onClick={() => {
                if (!loading) void recover();
              }}
              label="刷新模型"
              icon="refresh"
            />
          )}
        </div>
      </div>
      {saveError && <Notification type="error">未能保存默认参数。</Notification>}
    </section>
  );
}
