import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { ComposerPluginRows } from "../resources/ComposerPluginRows";
import { useComposerPlanAvailability } from "../../hooks/useComposerPlanAvailability";
import { getProjectDirectory } from "@renderer/services/projectTools/files";
import { projectFileErrors, type ProjectDirectory } from "@shared/workspace/projectFiles";
import "./composer-add-menu.css";

type Page = { directory: string } | "actions" | "more" | null;
type Props = {
  workspacePath: string;
  disabled: boolean;
  filePickerDisabled: boolean;
  sketchDisabled?: boolean;
  filePickerHint: string;
  children?: ReactNode;
  moreTriggerRef?: RefObject<HTMLButtonElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  openDirectoryRef?: RefObject<(() => void) | null>;
  onPickFiles: () => void;
  onSketch: () => void;
  onResources?: () => void;
  context?: { pinned: boolean; visible: boolean; toggle: () => void; togglePinned: () => void };
  pluginSelection?: {
    selected: readonly ComposerResourceReference[];
    canReference: boolean;
    onSelect: (plugin: ComposerResourceReference) => boolean;
  };
  onStop?: () => void;
  onQueue?: () => void;
  onSteer?: () => void;
  onPeek?: () => void;
  plan?: { selected: boolean; onToggle: () => void };
  onReference: (path: string) => void;
};

function Icon({ name }: { name: "files" | "image" | "sketch" | "plus" | "plan" }) {
  const paths = {
    files: "M8 15V7a4 4 0 0 1 8 0v10a6 6 0 0 1-12 0V9m8-2v10a2 2 0 0 1-4 0v-2",
    image: "M3 4h18v16H3z M3 16l6-6 5 5 3-3 4 4 M16 8h.01",
    sketch: "M2 16c3-5 12-15 15-12s-8 11-7 14c1 2 7-6 9-5s-2 6 2 5",
    plus: "M12 4v16M4 12h16",
    plan: "M9 18h6m-5 3h4M9 15c0-2-3-3-3-7a6 6 0 0 1 12 0c0 4-3 5-3 7z",
  };
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function DirectoryRows({
  workspacePath,
  directory,
  navigate,
  insert,
}: {
  workspacePath: string;
  directory: string;
  navigate: (path: string) => void;
  insert: (path: string) => void;
}) {
  const [result, setResult] = useState<ProjectDirectory | "error" | null>(null);
  useEffect(() => {
    let active = true;
    void getProjectDirectory(workspacePath, directory).then(
      (value) => {
        if (active) setResult(value);
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
    };
  }, [workspacePath, directory]);
  if (result === "error") return <p role="status">{projectFileErrors.unavailable}</p>;
  if (!result)
    return (
      <div role="status" aria-label="正在读取目录">
        <LoadingSkeleton scene="tree" label="正在读取目录" />
      </div>
    );
  return (
    <>
      {directory && (
        <button type="button" onClick={() => insert(directory + "/")}>
          引用此文件夹
        </button>
      )}
      {result.entries.map((entry) => (
        <button
          type="button"
          key={entry.relativePath}
          onClick={() =>
            entry.kind === "directory" ? navigate(entry.relativePath) : insert(entry.relativePath)
          }
        >
          <bdi>{entry.name}</bdi>
          {entry.kind === "directory" && <small>打开文件夹</small>}
        </button>
      ))}
      {!result.entries.length && <p role="status">目录为空</p>}
      {result.truncated && <p role="status">仅显示部分条目</p>}
    </>
  );
}

function PlanAction({
  workspacePath,
  selected,
  toggle,
}: {
  workspacePath: string;
  selected: boolean;
  toggle: () => void;
}) {
  const available = useComposerPlanAvailability(workspacePath, true);
  return (
    <button
      type="button"
      aria-label="计划模式（下一条消息）"
      aria-pressed={selected}
      disabled={!selected && available !== true}
      onClick={toggle}
    >
      <Icon name="plan" />
      计划模式
      <small>
        {selected
          ? "已选下条消息"
          : available === undefined
            ? "正在确认引擎支持…"
            : available
              ? "用于下一条消息"
              : "当前引擎不可用"}
      </small>
    </button>
  );
}

export function ComposerAddMenu({
  workspacePath,
  disabled,
  filePickerDisabled,
  sketchDisabled = filePickerDisabled,
  filePickerHint,
  children,
  moreTriggerRef,
  triggerRef,
  openDirectoryRef,
  onPickFiles,
  onSketch,
  onResources,
  context,
  pluginSelection,
  onStop,
  onQueue,
  onSteer,
  onPeek,
  plan,
  onReference,
}: Props) {
  const [page, setPage] = useState<Page>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const localMore = useRef<HTMLButtonElement>(null);
  const more = moreTriggerRef ?? localMore;
  const hasMore = Boolean(context || onResources || plan || onStop || onQueue || onSteer || onPeek);
  const isMore = page === "more";
  const open = page !== null && !disabled && (!isMore || hasMore);
  // Keep secondary actions off the attachment menu and out of the primary toolbar layout.
  useEffect(() => {
    const toolbar = triggerRef.current?.closest<HTMLElement>(".composer-input-actions");
    if (!toolbar || disabled || !hasMore) return;
    function invoke(event: Event) {
      const target = event.target;
      if (!(target instanceof Element) || target.closest('[role="dialog"], [popover]')) return;
      event.preventDefault();
      event.stopPropagation();
      more.current = target.closest<HTMLButtonElement>("button:enabled") ?? triggerRef.current;
      setPage("more");
    }
    function keyboard(event: KeyboardEvent) {
      if (
        !event.isComposing &&
        !event.repeat &&
        (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
      )
        invoke(event);
    }
    toolbar.addEventListener("contextmenu", invoke);
    toolbar.addEventListener("keydown", keyboard);
    return () => {
      toolbar.removeEventListener("contextmenu", invoke);
      toolbar.removeEventListener("keydown", keyboard);
    };
  }, [disabled, hasMore, triggerRef, more]);
  useImperativeHandle(
    openDirectoryRef,
    () => () => {
      if (!disabled) setPage({ directory: "" });
    },
    [disabled],
  );
  useEffect(() => {
    if (disabled || (isMore && !hasMore)) setPage(null);
  }, [disabled, isMore, hasMore]);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const node = panel.current;
    node.scrollTop = 0;
    (node.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? node).focus({
      preventScroll: true,
    });
    const anchor = node.closest<HTMLElement>(".composer-input");
    if (!anchor) return;
    const size = () =>
      node.style.setProperty(
        "--add-room",
        `${Math.max(0, anchor.getBoundingClientRect().top - 12)}px`,
      );
    size();
    window.addEventListener("resize", size);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(size) : null;
    observer?.observe(anchor);
    return () => {
      window.removeEventListener("resize", size);
      observer?.disconnect();
    };
  }, [open, page]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !panel.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      )
        setPage(null);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, triggerRef]);
  const close = () => {
    setPage(null);
    (isMore && more.current?.isConnected && !more.current.disabled
      ? more.current
      : triggerRef.current
    )?.focus();
  };
  const planAction = plan && (
    <PlanAction
      workspacePath={workspacePath}
      selected={plan.selected}
      toggle={() => {
        close();
        plan.onToggle();
      }}
    />
  );
  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="composer-action composer-add"
        aria-label="添加文件等内容"
        data-hover-tag="添加文件等内容"
        data-hover-key="@"
        aria-haspopup="dialog"
        aria-expanded={open && !isMore}
        aria-controls={open && !isMore ? id : undefined}
        disabled={disabled}
        onClick={() => setPage(open && !isMore ? null : "actions")}
      >
        <Icon name="plus" />
      </button>
      {children}
      {open && page !== null && (
        <div
          id={id}
          ref={panel}
          tabIndex={-1}
          role="dialog"
          aria-label={isMore ? "更多操作" : "添加到消息"}
          className="composer-add-panel"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const rows = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
            );
            const index = rows.indexOf(document.activeElement as HTMLButtonElement);
            event.preventDefault();
            rows[
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? rows.length - 1
                  : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
            ]?.focus();
          }}
        >
          {page === "actions" ? (
            <>
              <p>添加</p>
              <button type="button" onClick={() => setPage({ directory: "" })}>
                <Icon name="files" />
                文件和文件夹
              </button>
              <button
                type="button"
                disabled={filePickerDisabled}
                title={filePickerHint}
                onClick={() => {
                  flushSync(close);
                  onPickFiles();
                }}
              >
                <Icon name="image" />
                上传图片和文件
              </button>
              {planAction}
              <button
                type="button"
                disabled={sketchDisabled}
                onClick={() => {
                  flushSync(close);
                  onSketch();
                }}
              >
                <Icon name="sketch" />
                绘图<small>绘制草图</small>
              </button>
              {pluginSelection && (
                <ComposerPluginRows
                  key={workspacePath}
                  workspacePath={workspacePath}
                  selected={pluginSelection.selected}
                  canReference={pluginSelection.canReference}
                  onSelect={(plugin) => {
                    if (pluginSelection.onSelect(plugin)) setPage(null);
                  }}
                />
              )}
            </>
          ) : page === "more" ? (
            <>
              <p>更多操作</p>
              {planAction}
              {onResources && (
                <button
                  type="button"
                  onClick={() => {
                    flushSync(close);
                    onResources();
                  }}
                >
                  浏览资源目录
                </button>
              )}
              {onStop && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onStop();
                  }}
                >
                  停止回复
                </button>
              )}
              {onQueue && (
                <button
                  type="button"
                  data-hover-tag="按顺序以只读权限发送"
                  onClick={() => {
                    close();
                    onQueue();
                  }}
                >
                  排队发送
                </button>
              )}
              {onSteer && (
                <button
                  type="button"
                  data-hover-tag="补充消息给当前回合，沿用本回合权限"
                  onClick={() => {
                    close();
                    onSteer();
                  }}
                >
                  引导当前回复
                </button>
              )}
              {onPeek && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => {
                    close();
                    onPeek();
                  }}
                >
                  预览同项目会话
                </button>
              )}
              {context && (
                <>
                  {!context.pinned && (
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        context.toggle();
                      }}
                    >
                      {context.visible ? "隐藏上下文详情" : "查看上下文详情"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      context.togglePinned();
                    }}
                  >
                    {context.pinned ? "恢复隐藏上下文详情" : "常显上下文详情"}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                项目路径 · <bdi>{page.directory || "项目根目录"}</bdi>
              </p>
              <button
                type="button"
                onClick={() =>
                  setPage(
                    page.directory
                      ? { directory: page.directory.split("/").slice(0, -1).join("/") }
                      : "actions",
                  )
                }
              >
                ← 返回{page.directory ? "上一级" : "添加"}
              </button>
              <DirectoryRows
                key={page.directory}
                workspacePath={workspacePath}
                directory={page.directory}
                navigate={(directory) => setPage({ directory })}
                insert={(path) => {
                  setPage(null);
                  onReference(path);
                }}
              />
            </>
          )}
        </div>
      )}
    </>
  );
}
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
