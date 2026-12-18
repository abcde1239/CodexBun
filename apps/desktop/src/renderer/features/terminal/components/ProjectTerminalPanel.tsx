import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { attachProjectTerminal, type TerminalState } from "./projectTerminalSession";
import "./project-terminal.css";

type Props = {
  workspacePath: string;
  visible?: boolean;
  sourceDirectories?: readonly string[];
  onSourceDirectoryChange?: (path: string) => void;
};

const noSources: readonly string[] = [];

// The tools pane owns the tab and its lifetime. This component owns the shell viewport.
export function ProjectTerminalPanel({
  workspacePath,
  visible = true,
  sourceDirectories = noSources,
  onSourceDirectoryChange,
}: Props) {
  if (!workspacePath) return null;
  return (
    <ProjectTerminal
      key={workspacePath}
      workspacePath={workspacePath}
      visible={visible}
      sourceDirectories={sourceDirectories}
      onSourceDirectoryChange={onSourceDirectoryChange}
    />
  );
}

function ProjectTerminal({
  workspacePath,
  visible,
  sourceDirectories,
  onSourceDirectoryChange,
}: Props & { visible: boolean; sourceDirectories: readonly string[] }) {
  const [attempt, restart] = useState(0);
  const [sourceDirectory, setSourceDirectory] = useState<string>();
  const [sourceSelectionEnded, endSourceSelection] = useState(false);
  const dismiss = useCallback(() => endSourceSelection(true), []);
  const choosing = !sourceSelectionEnded && sourceDirectories.length > 0;
  return (
    <TerminalAttempt
      key={attempt}
      workspacePath={workspacePath}
      sourceDirectory={sourceDirectory}
      onSourceDirectoryChange={onSourceDirectoryChange}
      sources={choosing ? [workspacePath, ...sourceDirectories] : []}
      visible={visible}
      choose={(path) => {
        endSourceSelection(true);
        if (path !== workspacePath) {
          setSourceDirectory(path);
          restart((current) => current + 1);
        }
      }}
      dismiss={dismiss}
      restart={() => {
        endSourceSelection(true);
        restart((current) => current + 1);
      }}
    />
  );
}

type AttemptProps = {
  workspacePath: string;
  sourceDirectory?: string;
  onSourceDirectoryChange?: (path: string) => void;
  sources: readonly string[];
  visible: boolean;
  choose: (path: string) => void;
  dismiss: () => void;
  restart: () => void;
};

function TerminalAttempt({
  workspacePath,
  sourceDirectory,
  onSourceDirectoryChange,
  sources,
  visible,
  choose,
  dismiss,
  restart,
}: AttemptProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const session = useRef<ReturnType<typeof attachProjectTerminal> | null>(null);
  const [state, setState] = useState<TerminalState>({ kind: "opening" });
  const [promptBottom, setPromptBottom] = useState<number>();
  const selectionEnded = useRef(false);
  // Revoke the old input route during the same commit that mounts its replacement.
  useLayoutEffect(() => {
    const owner = attachProjectTerminal(viewport.current!, workspacePath, setState, {
      sourceDirectory,
      onInput: () => {
        selectionEnded.current = true;
        dismiss();
      },
      updatePromptBottom: setPromptBottom,
    });
    session.current = owner;
    return () => {
      session.current = null;
      owner.dispose();
    };
  }, [workspacePath, sourceDirectory, dismiss]);
  useLayoutEffect(() => session.current?.setVisible(visible), [visible]);
  useLayoutEffect(() => {
    if (visible && state.kind === "running")
      onSourceDirectoryChange?.(sourceDirectory ?? workspacePath);
  }, [visible, state.kind, onSourceDirectoryChange, sourceDirectory, workspacePath]);
  const showSources =
    visible && sources.length > 0 && state.kind === "running" && promptBottom !== undefined;

  function select(path: string) {
    if (selectionEnded.current) return;
    selectionEnded.current = true;
    flushSync(() => choose(path));
    if (path === workspacePath) session.current?.focus();
  }

  function selectByShortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (
      !showSources ||
      selectionEnded.current ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      !/^[1-9]$/.test(event.key)
    )
      return;
    const path = sources[Number(event.key) - 1];
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) select(path);
  }

  const mayRestart = state.kind === "error" || state.kind === "exited";
  const message =
    state.kind === "error"
      ? state.message
      : state.kind === "exited"
        ? state.exitCode === null
          ? "终端已退出。"
          : `终端已退出（代码 ${state.exitCode}）。`
        : state.kind === "opening"
          ? "正在启动终端…"
          : (state.notice ?? (state.truncated ? "部分较早的终端输出已省略。" : ""));

  return (
    <div className="project-terminal" hidden={!visible} onKeyDownCapture={selectByShortcut}>
      <div className="project-terminal-viewport" ref={viewport} />
      {showSources && (
        <div
          className="project-terminal-sources"
          role="group"
          aria-label="终端源目录"
          style={{ top: `min(${promptBottom}px, calc(100% - 32px))` }}
        >
          <div>源目录</div>
          {sources.map((path, index) => (
            <button
              key={path}
              type="button"
              title={path}
              data-primary={index === 0}
              aria-keyshortcuts={index < 9 ? `Alt+${index + 1}` : undefined}
              onClick={() => select(path)}
            >
              {index < 9 && <span aria-hidden="true">{index + 1}</span>}
              <bdi>{path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}</bdi>
            </button>
          ))}
          <div>按 Alt + 数字切换目录</div>
        </div>
      )}
      <div className="project-terminal-overlay" data-running={state.kind === "running"}>
        <div className="project-terminal-status" hidden={!message && !mayRestart}>
          <p role="status">{message}</p>
          {mayRestart && (
            <button type="button" onClick={restart}>
              重新启动终端
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
