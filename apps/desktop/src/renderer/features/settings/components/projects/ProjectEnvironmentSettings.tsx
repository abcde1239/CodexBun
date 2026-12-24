import { useNotification } from "@renderer/features/app/components/Notification";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useState } from "react";
import type { Workspace } from "@shared/workspace/workspace";
import {
  defaultWorkProfile,
  profileValues,
  saveProjectWorkProfile,
  useProjectWorkProfile,
  type ProjectWorkProfile,
} from "../../preferences/projectWorkProfile";
import { ProjectSetupSnippet } from "./ProjectSetupSnippet";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { EnvironmentFilePreview } from "./EnvironmentFilePreview";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { EnvironmentActions } from "./EnvironmentActions";

export type ProjectEnvironmentSettingsProps = { items: readonly Workspace[]; currentPath?: string };
const landingOptions = [
  { value: "picker", label: "工具选择器" },
  { value: "files", label: "文件" },
  { value: "changes", label: "更改" },
] as const;
const preloadOptions = [
  { value: "inherit", label: "跟随全局 Git 设置" },
  { value: "off", label: "仅按需读取" },
  { value: "on", label: "预载状态和首项差异" },
] as const;
function Editor({ path }: { path: string }) {
  const saved = useProjectWorkProfile(path);
  const [edit, setEdit] = useState<{ base: ProjectWorkProfile; next: ProjectWorkProfile } | null>(
    null,
  );
  const [notice, notify] = useNotification();
  const [message, setMessage] = useState("");
  const { landing, preload } = profileValues(edit?.next ?? saved);
  const conflict = edit !== null && edit.base !== saved;
  const dirty = edit !== null && edit.next !== saved;
  function change(next: ProjectWorkProfile) {
    setEdit({ base: edit?.base ?? saved, next });
    setMessage("");
    notify();
  }
  function cancel() {
    setEdit(null);
    setMessage("");
    notify();
  }
  function apply() {
    if (!edit || !dirty || conflict) return;
    const result = saveProjectWorkProfile(path, edit.base, edit.next);
    if (result === "saved") {
      setEdit(null);
      notify("已保存项目偏好。", "success");
    } else if (result === "stale") setMessage("项目偏好已更改，请重新载入。");
    else notify("未能保存；已生效的设置保持不变。可重试或取消。");
  }
  return (
    <>
      <SettingsSelectRow
        title="首次打开项目工具"
        description="进入此项目后，第一次手动打开工具栏时显示的内容。文件链接和显式工具请求优先。"
        value={landing}
        options={landingOptions}
        onChange={(v) => {
          const value = landingOptions.find((opt) => opt.value === v)?.value;
          if (value) change(`${value}:${preload}`);
        }}
      />
      <SettingsSelectRow
        title="项目 Git 预载"
        description="预载会在后台读取当前项目的 Git 状态及首项差异；按需读取会等到打开更改工具。"
        value={preload}
        options={preloadOptions}
        onChange={(v) => {
          const value = preloadOptions.find((opt) => opt.value === v)?.value;
          if (value) change(`${landing}:${value}`);
        }}
      />
      <div className="settings-center-form-row">
        <SettingsIconButton
          disabled={(edit?.next ?? saved) === defaultWorkProfile}
          onClick={() => change(defaultWorkProfile)}
          label="恢复默认值"
          icon="reset"
        />
        <div>
          <button
            type="button"
            className="settings-center-action"
            disabled={!edit}
            onClick={cancel}
          >
            {conflict ? "重新载入" : "取消修改"}
          </button>{" "}
          <button
            type="button"
            className="settings-center-action"
            disabled={!dirty || conflict}
            onClick={apply}
          >
            保存项目偏好
          </button>
        </div>
      </div>
      {notice}
      <p role="status">
        {conflict
          ? "此项目的设置已在其他窗口更改，请重新载入。"
          : message || (dirty ? "更改尚未保存。" : "")}
      </p>
    </>
  );
}
export function ProjectEnvironmentSettings({
  items,
  currentPath,
}: ProjectEnvironmentSettingsProps) {
  const registered = items.filter((p) => p.kind !== "projectless" && p.path);
  const [selected, setSelected] = useState<string>();
  const project = registered.find((p) => p.path === (selected ?? currentPath)) ?? registered[0];
  return (
    <section className="settings-center-section">
      <h3>项目工作环境</h3>
      {project ? (
        <>
          <SettingsSelectRow
            title="配置项目"
            description="只切换设置对象，不切换聊天。切换前请保存修改；未保存的内容不会带到另一个项目。"
            value={project.path}
            options={registered.map((p) => ({ value: p.path, label: `${p.name} · ${p.path}` }))}
            onChange={setSelected}
          />
          {isDesktop && <EnvironmentFilePreview key={`file:${project.path}`} path={project.path} />}
          <ProjectSetupSnippet key={`setup:${project.path}`} path={project.path} />
          <EnvironmentActions key={`actions:${project.path}`} workspacePath={project.path} />
          <h3>工具偏好</h3>
          <Editor key={project.path} path={project.path} />
        </>
      ) : (
        <p>登记可用的项目文件夹后，可在这里设置其工具偏好。</p>
      )}
    </section>
  );
}
