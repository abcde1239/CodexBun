import { Notification } from "@renderer/features/app/components/Notification";
import { InboundAgentSettings } from "../../../externalAgents/InboundAgentSettings";
import { ExternalSettingsSection } from "../../../externalAgents/ExternalSettingsSection";
import { useState } from "react";
import { agentsConcurrencyLimits } from "@shared/settings/agentsConcurrency";
import {
  parseAgentsConcurrencyPreference,
  saveAgentsConcurrencyPreference,
  useAgentsConcurrencyPreference,
} from "../../preferences/agentsConcurrencyPreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

const options = [
  { value: "inherit", label: "继承 Codex 设置" },
  ...agentsConcurrencyLimits.map((limit) => ({ value: String(limit), label: String(limit) })),
];

export function AgentsSettings({ workspacePath }: { workspacePath?: string }) {
  return (
    <>
      <section className="settings-center-section">
        <h3>项目子智能体</h3>
        {workspacePath ? (
          <details className="settings-mode-help" key={workspacePath}>
            <summary>项目高级设置</summary>
            <ProjectAgentsConcurrency workspacePath={workspacePath} />
          </details>
        ) : (
          <p>请先选择一个已登记的项目。</p>
        )}
      </section>
      <ExternalSettingsSection />
      {workspacePath && <InboundAgentSettings key={workspacePath} workspacePath={workspacePath} />}
    </>
  );
}

function ProjectAgentsConcurrency({ workspacePath }: { workspacePath: string }) {
  const value = useAgentsConcurrencyPreference(workspacePath);
  const [saveError, setSaveError] = useState(false);
  return (
    <>
      <dl className="settings-facts">
        <div>
          <dt>当前项目</dt>
          <dd>{workspacePath}</dd>
        </div>
      </dl>
      <SettingsSelectRow
        title="并发子智能体数"
        description="此项目的新主聊首次发送消息时采用这个上限。选择继承可使用引擎默认值。"
        value={String(value)}
        options={options}
        onChange={(raw) =>
          setSaveError(
            !saveAgentsConcurrencyPreference(workspacePath, parseAgentsConcurrencyPreference(raw)),
          )
        }
      />
      {saveError && <Notification type="error">未能保存此项目的代理偏好。</Notification>}
    </>
  );
}
