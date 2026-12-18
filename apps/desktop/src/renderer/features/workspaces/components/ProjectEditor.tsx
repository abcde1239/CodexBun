import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Workspace } from "@shared/workspace/workspace";
import { workspaceError } from "../utils/workspaceError";
import "./project-editor.css";

export type ProjectEditorActions = {
  pick: (workspacePath: string) => Promise<string | null>;
  save: (workspacePath: string, name: string, sourceDirectories: string[]) => Promise<void>;
  remove: (workspacePath: string) => Promise<void>;
};

function FolderIcon({ add = false }: { add?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {add ? (
        <path d="M3 9h18m0 2V7a2 2 0 0 0-2-2h-7l-2-2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h7m7-6v8m-4-4h8" />
      ) : (
        <path d="M3 9h18m0-2a2 2 0 0 0-2-2h-7l-2-2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2Z" />
      )}
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function folderName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || path
  );
}

export function ProjectEditor({
  project,
  actions,
  confirmRemoval = false,
  renameOnly = false,
  onClose,
}: {
  project: Workspace;
  actions: ProjectEditorActions;
  confirmRemoval?: boolean;
  renameOnly?: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const restoreActionFocus = useRef<HTMLElement | null>(null);
  const [operation, setOperation] = useState<"pick" | "save" | "remove" | null>(null);
  const [name, setName] = useState(project.name);
  const [folders, setFolders] = useState(() => [...(project.sourceDirectories ?? [])]);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(confirmRemoval);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    input.current?.focus();
    if (renameOnly) input.current?.select();
    return () => {
      if (element.open) element.close();
    };
  }, [renameOnly]);

  useLayoutEffect(() => {
    if (confirmRemove) keepButton.current?.focus();
  }, [confirmRemove]);

  useLayoutEffect(() => {
    if (operation || !dialog.current?.open) return;
    restoreActionFocus.current?.focus();
    restoreActionFocus.current = null;
  }, [operation]);

  async function run(action: NonNullable<typeof operation>) {
    if (pending.current) return;
    pending.current = true;
    const active = document.activeElement;
    restoreActionFocus.current = active instanceof HTMLElement ? active : null;
    setOperation(action);
    setError("");
    try {
      if (action === "pick") {
        const path = await actions.pick(project.path);
        if (path) {
          if (path === project.path || folders.includes(path)) {
            setError("此文件夹已在项目中。");
          } else {
            setFolders([...folders, path]);
          }
        }
      } else {
        if (action === "save") await actions.save(project.path, name.trim(), folders);
        else await actions.remove(project.path);
        dialog.current?.close();
      }
    } catch (cause) {
      const label = { pick: "无法选择文件夹", save: "无法保存项目", remove: "无法移除项目" }[
        action
      ];
      setError(workspaceError(`${label}，请重试。`, cause));
    } finally {
      pending.current = false;
      setOperation(null);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="project-editor"
      data-rename={renameOnly || undefined}
      aria-busy={!!operation}
      aria-labelledby={`${id}-title`}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onCancel={(event) => {
        if (pending.current) event.preventDefault();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !confirmRemove && (!renameOnly || name.trim() !== project.name))
            void run("save");
        }}
      >
        <header className="project-editor-header">
          <h1 id={`${id}-title`}>{renameOnly ? "重命名项目" : "编辑项目"}</h1>
          <button
            type="button"
            className="project-editor-icon"
            aria-label="关闭编辑项目"
            disabled={Boolean(operation)}
            onClick={() => dialog.current?.close()}
          >
            <CloseIcon />
          </button>
        </header>
        <label className="project-editor-name">
          <span>
            <FolderIcon />
          </span>
          <input
            ref={input}
            aria-label="项目名称"
            required
            value={name}
            disabled={Boolean(operation)}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        {!renameOnly && (
          <>
            <h2 id={`${id}-sources`}>源文件夹</h2>
            <div className="project-editor-sources">
              <ul aria-labelledby={`${id}-sources`}>
                {[project.path, ...folders].map((path, index) => (
                  <li key={path}>
                    <FolderIcon />
                    <span className="project-editor-path" dir="auto" title={path}>
                      {folderName(path)}
                    </span>
                    {index === 0 ? (
                      <span className="project-editor-primary">主要</span>
                    ) : (
                      <button
                        type="button"
                        className="project-editor-icon"
                        aria-label={`移除文件夹：${path}`}
                        disabled={Boolean(operation)}
                        onClick={() => {
                          setFolders(folders.filter((entry) => entry !== path));
                          addButton.current?.focus();
                        }}
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <button
                ref={addButton}
                type="button"
                className="project-editor-add"
                disabled={Boolean(operation)}
                onClick={() => void run("pick")}
              >
                <FolderIcon add />
                {operation === "pick" ? "正在选择…" : "添加文件夹"}
              </button>
            </div>
          </>
        )}
        {error && (
          <p className="project-editor-error" role="alert">
            {error}
          </p>
        )}
        {confirmRemove && (
          <div className="project-editor-confirm">
            <p id={`${id}-remove`}>从本地项目列表移除该项目？磁盘上的文件会保留。</p>
            <button
              ref={keepButton}
              type="button"
              aria-describedby={`${id}-remove`}
              disabled={Boolean(operation)}
              onClick={() => {
                setConfirmRemove(false);
                removeButton.current?.focus();
              }}
            >
              保留项目
            </button>
            <button
              type="button"
              className="project-editor-danger"
              disabled={Boolean(operation)}
              onClick={() => void run("remove")}
            >
              {operation === "remove" ? "正在移除…" : "确认移除"}
            </button>
          </div>
        )}
        <footer className="project-editor-footer">
          {!renameOnly && (
            <button
              ref={removeButton}
              type="button"
              className="project-editor-danger"
              aria-expanded={confirmRemove}
              disabled={Boolean(operation)}
              onClick={() => setConfirmRemove(true)}
            >
              移除本地项目
            </button>
          )}
          <button
            type="button"
            disabled={Boolean(operation)}
            onClick={() => dialog.current?.close()}
          >
            取消
          </button>
          <button
            type="submit"
            className="project-editor-save"
            disabled={Boolean(
              operation ||
              !name.trim() ||
              confirmRemove ||
              (renameOnly && name.trim() === project.name),
            )}
          >
            {operation === "save" ? "正在保存…" : "保存"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
