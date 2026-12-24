import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { useNotification } from "@renderer/features/app/components/Notification";
import { messages } from "../locale";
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
  const [notice, notify] = useNotification();
  const [busy, setBusy] = useState(false);
  return (
    <details className="file-operations">
      <summary aria-label={messages.manageFiles} title={messages.manageFiles}>
        <ToolIcon name="more" />
      </summary>
      <form
        aria-label={messages.manageProjectFiles}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          if (
            (kind === "rename" || kind === "delete") &&
            (!selected || hasFileDraft(workspacePath, selected))
          ) {
            notify(messages.saveOrDiscardFirst, "warning");
            return;
          }
          setBusy(true);
          notify();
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
              invalidateWorktree(workspacePath);
              notify(messages.operationDone, "success");
              changed(kind === "directory" ? undefined : result.path);
              setPath("");
            }
          } catch (error) {
            notify(error instanceof Error ? error.message : messages.operationFailed);
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <legend>{messages.fileOperations}</legend>
          <label>
            {messages.operation}
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as FileMutation["kind"])}
            >
              <option value="create">{messages.createFile}</option>
              <option value="directory">{messages.createDirectory}</option>
              <option value="rename">{messages.renameSelected}</option>
              <option value="delete">{messages.deleteSelected}</option>
            </select>
          </label>
          {(kind === "rename" || kind === "delete") && (
            <p>
              {messages.selectedFilePrefix}
              {selected ?? messages.chooseFileFirst}
            </p>
          )}
          {kind !== "delete" && (
            <label>
              {kind === "rename" ? messages.newRelativePath : messages.relativePath}
              <input
                required
                maxLength={2048}
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder={messages.pathExample}
              />
            </label>
          )}
          <button type="submit" disabled={(kind === "rename" || kind === "delete") && !selected}>
            {busy ? messages.working : messages.runOperation}
          </button>
        </fieldset>
        {notice}
      </form>
    </details>
  );
}
