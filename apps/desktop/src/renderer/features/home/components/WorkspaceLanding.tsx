import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useState, type ReactNode } from "react";

import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";

type LandingProps = Pick<
  WindowWorkspace,
  | "desktop"
  | "workspace"
  | "loading"
  | "projectsLoaded"
  | "registeredProjectCount"
  | "projects"
  | "projectsError"
  | "refreshProjects"
  | "choose"
  | "selecting"
  | "busy"
> & { notice: ReactNode; onProjectless?: () => void };

export function WorkspaceLanding({
  desktop,
  workspace,
  loading,
  projectsLoaded,
  registeredProjectCount,
  projects,
  projectsError,
  refreshProjects,
  choose,
  onProjectless,
  selecting,
  busy,
  notice,
}: LandingProps) {
  const [retrying, setRetrying] = useState(false);
  let title = "CodexBun";
  let subtitle = "当前为网页预览。请在 CodexBun 桌面窗口中打开项目。";
  let canChoose = false;
  let canRetry = false;
  let empty = false;
  if (desktop) {
    if (loading) {
      subtitle = "正在读取当前项目…";
    } else if (workspace === undefined) {
      subtitle = "未能读取当前项目，请重新选择文件夹。";
      canChoose = true;
    } else if (projectsError) {
      title = "无法读取项目列表";
      subtitle = projectsError;
      canRetry = true;
    } else if (!projectsLoaded) {
      subtitle = "正在读取项目列表…";
    } else if (workspace === null && registeredProjectCount === 0) {
      empty = true;
      title = "打开你的第一个项目";
      subtitle = "选择此计算机上的文件夹，开始新的编程会话。";
      canChoose = true;
    } else if (projects.length === 0) {
      title = "已登记的项目暂不可用";
      subtitle = "请检查项目文件夹是否仍可访问，或打开其他本地文件夹。";
      canChoose = true;
      canRetry = true;
    } else {
      title = "选择一个项目";
      subtitle = "从侧边栏选择一个项目，或打开其他本地文件夹。";
      canChoose = true;
    }
  }

  async function retry() {
    setRetrying(true);
    try {
      await refreshProjects();
    } finally {
      setRetrying(false);
    }
  }

  if (desktop && (loading || (workspace === null && !projectsLoaded && !projectsError))) {
    return (
      <main id="home" className="home-with-chat" tabIndex={-1}>
        <header className="project-bar" aria-busy="true">
          <span className="chat-sr-only">{subtitle}</span>
          <span className="startup-title-slot">
            <LoadingSkeleton scene="label" label="" />
          </span>
        </header>
        {notice}
      </main>
    );
  }
  return (
    <main
      id="home"
      className="home-workspace"
      data-landing={empty ? "empty" : undefined}
      tabIndex={-1}
    >
      <header className="home-hero">
        {empty && <ToolIcon name="files" />}
        <h1>{title}</h1>
        <p className="home-subtitle">{subtitle}</p>
      </header>
      {(canChoose || canRetry) && (
        <div className="home-actions">
          {canChoose && (
            <button className="home-select" type="button" onClick={choose} disabled={busy}>
              <ToolIcon name="files" />
              {selecting ? "正在选择…" : "打开文件夹"}
            </button>
          )}
          {canChoose && onProjectless && (
            <button
              className="home-select"
              type="button"
              disabled={busy}
              title="开始只读聊天并自动保存历史"
              onClick={onProjectless}
            >
              不在项目中工作
            </button>
          )}
          {canRetry && (
            <button
              className="home-select"
              type="button"
              onClick={retry}
              disabled={busy || retrying}
            >
              {retrying ? "正在重试…" : "重试读取项目列表"}
            </button>
          )}
        </div>
      )}
      {notice}
    </main>
  );
}
