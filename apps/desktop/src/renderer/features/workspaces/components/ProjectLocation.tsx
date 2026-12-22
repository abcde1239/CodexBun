import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { WorktreeCreationSteps } from "@shared/git/localChatWorktree";
import type { GitComparisonTip } from "@shared/git/gitComparison.ts";
import type { Workspace } from "@shared/workspace/workspace";
import { ExternalWebLinkDialog } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { LocalChatWorktreeDialog } from "./LocalChatWorktreeDialog";
import "./projectLocation.css";

export type ProjectPickerOptions = {
  projects: Workspace[];
  projectsLoaded: boolean;
  projectsError: string;
  refreshProjects: () => Promise<void>;
  projectless?: boolean;
  pickWorktree?: (
    base: GitComparisonTip,
    draft: string,
    steps?: WorktreeCreationSteps,
  ) => Promise<boolean>;
  pickProjectless?: (draft: string) => Promise<boolean>;
  blocked: boolean;
  pick: (path: string | null, draft: string) => Promise<boolean>;
};
function ComputerIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="m3 17-2 3h22l-2-3" />
    </svg>
  );
}
type Menu = "location" | "project";
export function ProjectLocation({
  name,
  path,
  draft,
  projects,
  projectsLoaded,
  projectsError,
  refreshProjects,
  blocked,
  pick,
  projectless,
  pickProjectless,
  pickWorktree,
}: ProjectPickerOptions & { name: string; path: string; draft: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<CSSProperties>();
  const [worktreeDialog, setWorktreeDialog] = useState(false);
  const [cloudDialog, setCloudDialog] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const local = menu === "location";
  const filter = query.trim().toLowerCase();
  const matches = projects.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(filter));
  function close() {
    setMenu(null);
    trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!menu) return;
    if (blocked) {
      setMenu(null);
      return;
    }
    function place() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const below = innerHeight - rect.bottom - 10,
        above = rect.top - 10;
      const down = local || (above < 220 && below > above);
      setPosition({
        left: Math.max(8, Math.min(rect.left, innerWidth - 272)),
        ...(down ? { top: rect.bottom + 4 } : { bottom: innerHeight - rect.top + 4 }),
        maxHeight: Math.max(40, down ? below : above),
      });
    }
    function dismiss(e: PointerEvent) {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setMenu(null);
    }
    panel.current?.showPopover?.();
    place();
    search.current?.focus({ preventScroll: true });
    if (panel.current) panel.current.scrollTop = 0;
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [menu, local, blocked]);
  const open = (next: Menu, button: HTMLButtonElement) => {
    trigger.current = button;
    setQuery("");
    setMenu(menu === next ? null : next);
    if (next === "project" && menu !== next) void refreshProjects();
  };
  function choose(target: string | null) {
    close();
    if (!blocked && target !== path) void pick(target, draft);
  }
  return (
    <div
      className="project-location"
      ref={root}
      onBlur={(e) => {
        if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget))
          setMenu(null);
      }}
      onKeyDown={(e) => {
        if (menu && !e.nativeEvent.isComposing && ["ArrowDown", "ArrowUp"].includes(e.key)) {
          const buttons = Array.from(
            panel.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [],
          );
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            e.key === "ArrowDown"
              ? buttons[index + 1]
              : index < 0
                ? buttons.at(-1)
                : buttons[index - 1];
          e.preventDefault();
          (next ?? search.current)?.focus();
        }
        if (menu && e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
      }}
    >
      {(["location", "project"] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          className="target-trigger"
          title={
            blocked
              ? "请先完成当前操作，或移除草稿附件，再切换目标。"
              : menu
                ? undefined
                : kind === "project"
                  ? projectless
                    ? "不在项目中工作"
                    : path
                  : "工作位置"
          }
          aria-haspopup="dialog"
          aria-expanded={menu === kind}
          aria-controls={menu === kind ? id : undefined}
          disabled={blocked}
          onClick={(e) => open(kind, e.currentTarget)}
        >
          {kind === "location" ? (
            <>
              <ComputerIcon />
              此计算机
            </>
          ) : (
            <>
              <ToolIcon name="files" />
              <bdi>{projectless ? "无项目" : name}</bdi>
            </>
          )}
        </button>
      ))}
      {menu && (
        <div
          ref={panel}
          popover="manual"
          className="target-popup"
          id={id}
          role="dialog"
          aria-label={local ? "选择工作位置" : "选择项目"}
          style={position}
        >
          <label>
            <ToolIcon name="search" />
            <input
              type="search"
              ref={search}
              aria-label={local ? "工作位置" : "搜索项目"}
              placeholder={local ? "工作位置" : "搜索项目"}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </label>
          {local ? (
            <>
              {"此计算机 本地 local".includes(filter) && (
                <button type="button" aria-current="true" onClick={close}>
                  <ComputerIcon />
                  此计算机<i aria-hidden="true">✓</i>
                </button>
              )}
              {pickWorktree && "工作树 本地分支 worktree".includes(filter) && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    setWorktreeDialog(true);
                  }}
                >
                  <ToolIcon name="changes" />
                  新建本地工作树
                </button>
              )}
              {"codex 云端 cloud 网页 浏览器".includes(filter) && (
                <button
                  type="button"
                  title="在浏览器中开始云任务，不传送草稿或项目"
                  onClick={() => {
                    close();
                    setCloudDialog(true);
                  }}
                >
                  <ToolIcon name="expand" />
                  云端<small>在浏览器中打开</small>
                </button>
              )}
              {![
                "此计算机 本地 local",
                "codex 云端 cloud 网页 浏览器",
                ...(pickWorktree ? ["工作树 本地分支 worktree"] : []),
              ].some((label) => label.includes(filter)) && <p role="status">没有匹配的位置</p>}
            </>
          ) : (
            <>
              <div className="target-results">
                {projectsError ? (
                  <>
                    <Notification type="error">{projectsError}</Notification>
                    <button type="button" onClick={() => void refreshProjects()}>
                      重试
                    </button>
                  </>
                ) : !projectsLoaded ? (
                  <LoadingSkeleton scene="projects" label="正在读取项目" />
                ) : matches.length ? (
                  matches.map((p) => (
                    <button
                      key={p.path}
                      type="button"
                      title={p.path}
                      aria-label={`${p.name} · ${p.path}`}
                      aria-current={p.path === path || undefined}
                      onClick={() => choose(p.path)}
                    >
                      <ToolIcon name="files" />
                      <bdi>{p.name}</bdi>
                      {projects.some((other) => other.name === p.name && other.path !== p.path) && (
                        <small>{p.path}</small>
                      )}
                      {p.path === path && <i aria-hidden="true">✓</i>}
                    </button>
                  ))
                ) : (
                  <p role="status">没有匹配的项目</p>
                )}
              </div>
              <button type="button" title="选择本地文件夹并登记为项目" onClick={() => choose(null)}>
                ＋ 新建项目
              </button>
              {pickProjectless && (
                <button
                  type="button"
                  aria-label="不在项目中工作"
                  title="开始本地只读聊天并自动保存历史"
                  aria-current={projectless || undefined}
                  onClick={() => {
                    close();
                    if (!blocked && !projectless) void pickProjectless(draft);
                  }}
                >
                  <ToolIcon name="close" />
                  不在项目中工作<small>本地</small>
                  {projectless && <i aria-hidden="true">✓</i>}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {worktreeDialog && pickWorktree && (
        <LocalChatWorktreeDialog
          name={name}
          path={path}
          select={(tip, steps) =>
            !blocked ? pickWorktree(tip, draft, steps) : Promise.resolve(false)
          }
          onClose={() => {
            setWorktreeDialog(false);
            trigger.current?.focus();
          }}
        />
      )}
      {cloudDialog && (
        <ExternalWebLinkDialog
          target={{ url: "https://chatgpt.com/codex", host: "chatgpt.com" }}
          note="本地会话不会切换。草稿、附件和项目文件不会传到云端。"
          onClose={() => {
            setCloudDialog(false);
            trigger.current?.focus();
          }}
        />
      )}
    </div>
  );
}
