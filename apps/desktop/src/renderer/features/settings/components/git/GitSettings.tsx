import { Notification } from "@renderer/features/app/components/Notification";
import {
  useGitDiffPreference,
  useGitDiffPreloadPreference,
  useGitLeasePushPreference,
} from "../../preferences/gitDiffPreference";
import { GitBranchPrefixSetting } from "./GitBranchPrefixSetting";
import { GitCommitInstructionsSetting } from "./GitCommitInstructionsSetting";
import { GitHubPullRequestSettings } from "./GitHubPullRequestSettings";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

export function GitSettings() {
  const { enabled, saveError, choose } = useGitDiffPreference();
  const preload = useGitDiffPreloadPreference();
  const leasePush = useGitLeasePushPreference();
  return (
    <section className="settings-center-section">
      <h3>分支</h3>
      <GitBranchPrefixSetting />
      <SettingsSwitchRow
        title="显示租约推送"
        description="在仓库操作中显示租约推送。每次需核对远端提交后确认。"
        checked={leasePush.enabled}
        onChange={leasePush.choose}
      />
      <h3>提交</h3>
      <GitCommitInstructionsSetting />
      <h3>差异预览</h3>
      <SettingsSwitchRow
        title="忽略空白更改"
        description="在工作树差异和提交比较中忽略空白数量的变化。"
        checked={enabled}
        onChange={choose}
      />
      <SettingsSwitchRow
        title="预载 Git 差异"
        description="本机默认关闭。开启后，进入项目时预读 Git 状态和第一项差异。可在「环境」中为单个项目覆盖此设置。"
        checked={preload.enabled}
        onChange={preload.choose}
      />
      {(saveError || preload.saveError || leasePush.saveError) && (
        <Notification type="error">已应用到此窗口，但未能保存 Git 偏好。</Notification>
      )}
      <GitHubPullRequestSettings />
    </section>
  );
}
