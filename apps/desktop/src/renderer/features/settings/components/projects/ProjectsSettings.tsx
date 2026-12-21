import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useRef, useState } from "react";
import type { Workspace } from "@shared/workspace/workspace";
import { CodexProjectSettings } from "./CodexProjectSettings";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { ProjectOrganizationSettings } from "./ProjectOrganizationSettings";
import { CloneRepository } from "@renderer/features/git/components/CloneRepository";

export type SettingsProjectsAdapter = {
  items: readonly Workspace[];
  registeredCount: number;
  loaded: boolean;
  loadError: string;
  busy: boolean;
  blockedReason: string;
  refresh: () => Promise<void>;
  choose: () => Promise<boolean>;
  openWorktree?: (source: string, target: string) => Promise<boolean>;
  edit?: (project: Workspace) => void;
  actionError?: string;
};

export function ProjectsSettings({ projects }: { projects: SettingsProjectsAdapter }) {
  const [operation, setOperation] = useState<"refresh" | "choose" | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const unavailable = projects.registeredCount - projects.items.length;

  async function run(action: "refresh" | "choose") {
    if (pending.current || (action === "choose" && (projects.busy || projects.blockedReason)))
      return;
    pending.current = true;
    setOperation(action);
    setError("");
    try {
      await projects[action]();
    } catch {
      setError(action === "refresh" ? "无法刷新项目列表。" : "无法选择项目文件夹。");
    } finally {
      pending.current = false;
      setOperation(null);
    }
  }

  return (
    <>
      <section className="settings-center-section">
        <h3>项目文件夹</h3>
        <div className="settings-center-form-row">
          <span>
            <strong>添加项目</strong>
            <span>使用现有的文件夹选择器登记项目；此操作不会移动或复制文件。</span>
          </span>
          <button
            type="button"
            className="settings-center-action"
            disabled={Boolean(operation || projects.busy || projects.blockedReason)}
            onClick={() => void run("choose")}
          >
            {operation === "choose" ? "正在选择…" : "添加项目文件夹…"}
          </button>
        </div>
        {projects.blockedReason && <p role="status">{projects.blockedReason}</p>}
        {(error || projects.actionError) && (
          <Notification type="error">{error || projects.actionError}</Notification>
        )}
        <h3>已登记的项目</h3>
        <div className="settings-center-form-row">
          <span className={projects.loadError ? "settings-center-error" : undefined} role="status">
            {projects.loadError ||
              (!projects.loaded ? (
                <LoadingSkeleton scene="label" label="正在读取项目列表" />
              ) : unavailable > 0 ? (
                `已登记 ${projects.registeredCount} 个项目，其中 ${unavailable} 个当前无法读取。`
              ) : projects.registeredCount === 0 ? (
                "尚未登记项目。"
              ) : (
                `已登记 ${projects.registeredCount} 个项目。`
              ))}
          </span>
          <SettingsIconButton
            disabled={Boolean(operation || (!projects.loaded && !projects.loadError))}
            onClick={() => void run("refresh")}
            label={operation === "refresh" ? "正在刷新…" : projects.loadError ? "重试" : "刷新列表"}
            icon="refresh"
          />
        </div>
        {projects.edit &&
          projects.items.map((project) => (
            <div key={project.path} className="settings-center-form-row">
              <span>
                <strong dir="auto">{project.name}</strong>
                <span dir="auto">{project.path}</span>
              </span>
              <SettingsIconButton
                label={`编辑项目：${project.name}`}
                aria-haspopup="dialog"
                disabled={Boolean(operation || projects.busy || projects.blockedReason)}
                onClick={() => projects.edit?.(project)}
                icon="edit"
              />
            </div>
          ))}
      </section>
      <section className="settings-center-section">
        <CloneRepository />
      </section>
      {isDesktop && (
        <CodexProjectSettings
          blocked={Boolean(projects.busy || projects.blockedReason)}
          refresh={projects.refresh}
        />
      )}
      {projects.loaded && !projects.loadError && (
        <ProjectOrganizationSettings items={projects.items} />
      )}
    </>
  );
}
