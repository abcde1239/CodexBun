import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { FileMutation } from "@shared/workspace/fileManagement";
import { hasFileDraft } from "./FileEditor";

export function FileOperations({
  workspacePath,
  selected,
  changed,
}: {
  workspacePath: string;
  selected: string | null;
  changed: (path?: string | null) => void;
}) {
  const [kind, setKind] = useState<FileMutation["kind"]>("create");
  const [path, setPath] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <details className="file-operations">
      <summary aria-label="管理文件" title="管理文件">
        <ToolIcon name="more" />
      </summary>
      <form
        aria-label="管理项目文件"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          if (
            (kind === "rename" || kind === "delete") &&
            (!selected || hasFileDraft(workspacePath, selected))
          ) {
            setMessage("请先保存或放弃该文件的草稿，再执行此操作。");
            return;
          }
          setBusy(true);
          setMessage("");
          try {
            const rpc = await getDesktopRpc();
            let action: FileMutation;
            if (kind === "create") action = { kind, path, text: "" };
            else if (kind === "directory") action = { kind, path };
            else {
              const entry = await rpc.request.getProjectFileEntry({
                workspacePath,
                path: selected!,
              });
              action =
                kind === "rename"
                  ? { kind, path: selected!, revision: entry.revision, destination: path }
                  : { kind, path: selected!, revision: entry.revision };
            }
            const result = await rpc.request.mutateProjectFile(
              { workspacePath, action },
              { maxRequestTime: 90000 },
            );
            if (result) {
              setMessage("文件操作已完成。");
              changed(kind === "directory" ? undefined : result.path);
              setPath("");
            } else setMessage("已取消文件操作。");
          } catch (error) {
            setMessage(error instanceof Error ? error.message : "文件操作失败。");
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <legend>文件操作</legend>
          <label>
            操作
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as FileMutation["kind"])}
            >
              <option value="create">新建文件</option>
              <option value="directory">新建文件夹</option>
              <option value="rename">重命名所选文件</option>
              <option value="delete">删除所选文件</option>
            </select>
          </label>
          {(kind === "rename" || kind === "delete") && (
            <p>所选文件：{selected ?? "请先选择文件"}</p>
          )}
          {kind !== "delete" && (
            <label>
              {kind === "rename" ? "新的项目相对路径" : "项目相对路径"}
              <input
                required
                maxLength={2048}
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="例如 src/example.ts"
              />
            </label>
          )}
          <button type="submit" disabled={(kind === "rename" || kind === "delete") && !selected}>
            {busy ? "正在处理…" : "执行文件操作"}
          </button>
        </fieldset>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
