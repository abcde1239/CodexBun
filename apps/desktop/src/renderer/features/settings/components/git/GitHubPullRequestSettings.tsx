import { Notification } from "@renderer/features/app/components/Notification";
import {
  gitHubMergeOptions,
  prInstructions,
  useGitHubDraftPreference,
  useGitHubMergePreference,
} from "../../preferences/githubPullRequestPreferences";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { GitWritingInstructionsSetting } from "./GitWritingInstructionsSetting";

export function GitHubPullRequestSettings() {
  const draft = useGitHubDraftPreference();
  const merge = useGitHubMergePreference();
  return (
    <>
      <h3>GitHub Pull Requests</h3>
      <GitWritingInstructionsSetting
        preference={prInstructions}
        subject="PR 标题和说明"
        placeholder="例如：用中文概括改动，在说明中列出用户可见的变化。"
        description="在「设置 → 配置 → 供应商」选择 CodexBun 供应商后，生成 PR 时使用。本地摘要不应用自定义写作指令。"
      />
      <SettingsSwitchRow
        title="默认创建草稿 PR"
        description="设置仓库操作中创建 PR 时的草稿选项。"
        checked={draft.enabled}
        onChange={draft.choose}
      />
      <SettingsSelectRow
        title="默认 PR 合并方式"
        description="设置仓库操作中合并 PR 时预选的方式。"
        value={merge.value}
        options={gitHubMergeOptions}
        onChange={merge.choose}
      />
      {(draft.saveError || merge.saveError) && (
        <Notification type="error">已应用到此窗口，但未能保存 PR 偏好。</Notification>
      )}
    </>
  );
}
