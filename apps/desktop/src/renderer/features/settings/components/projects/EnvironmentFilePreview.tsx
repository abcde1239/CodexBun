import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useState } from "react";
import { SettingsSelect } from "../controls/SettingsSelect";
import type { LocalPreparation } from "@shared/git/localChatWorktree";
import type { ProgrammingRequests } from "@shared/settings/programming";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";

function FileContents({ path, name }: { path: string; name: string }) {
  const [file, setFile] = useState<LocalPreparation>();
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) =>
        rpc.request.previewEnvironmentFile(
          { workspacePath: path, name },
          { maxRequestTime: 15000 },
        ),
      )
      .then(
        (result) => {
          if (live) setFile(result);
        },
        () => {
          if (live) setFile({ status: "unavailable" });
        },
      );
    return () => {
      live = false;
    };
  }, [path, name]);
  if (!file)
    return (
      <div role="status" aria-label="正在读取环境文件">
        <LoadingSkeleton scene="source" label="正在读取环境文件" />
      </div>
    );
  if (file.status === "review")
    return (
      <pre className="settings-environment-file" aria-label="环境文件内容" tabIndex={0}>
        {file.text || "（空文件）"}
      </pre>
    );
  return (
    <p role="status">
      {file.status === "missing"
        ? "文件已移除，请刷新列表。"
        : "无法预览环境文件，请检查文件后刷新。"}
    </p>
  );
}
function ProjectFiles({ path }: { path: string }) {
  const [files, setFiles] = useState<
    ProgrammingRequests["listProjectEnvironmentFiles"]["response"] | null
  >();
  const [attempt, refresh] = useState(0);
  const [selected, select] = useState("environment.toml");
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) =>
        rpc.request.listProjectEnvironmentFiles({ workspacePath: path }, { maxRequestTime: 15000 }),
      )
      .then(
        (result) => {
          if (live) setFiles(result);
        },
        () => {
          if (live) setFiles(null);
        },
      );
    return () => {
      live = false;
    };
  }, [path, attempt]);
  const name = files?.names.includes(selected) ? selected : files?.names[0];
  return (
    <>
      <div className="settings-heading-actions">
        {files && files.names.length > 1 ? (
          <SettingsSelect
            aria-label="环境文件"
            value={name}
            options={files.names.map((item) => ({ value: item, label: item }))}
            onChange={(event) => select(event.currentTarget.value)}
          />
        ) : (
          <code>{name ? ".codex/environments/" + name : ".codex/environments"}</code>
        )}
        <SettingsIconButton
          icon="refresh"
          label="刷新环境文件"
          disabled={files === undefined}
          onClick={() => {
            setFiles(undefined);
            refresh((n) => n + 1);
          }}
        />
      </div>
      {files === undefined ? (
        <div role="status" aria-label="正在读取文件列表">
          <LoadingSkeleton scene="tree" label="正在读取文件列表" />
        </div>
      ) : !files ? (
        <Notification type="error">无法读取环境目录，请检查后刷新。</Notification>
      ) : (
        <>
          {files.truncated && <p role="status">目录较大，仅显示部分环境文件。</p>}
          {name ? (
            <FileContents key={name + ":" + attempt} path={path} name={name} />
          ) : (
            <p role="status">
              {files.truncated ? "当前范围内未找到环境文件。" : "此项目没有环境文件。"}
            </p>
          )}
        </>
      )}
    </>
  );
}
export function EnvironmentFilePreview({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="settings-mode-help" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>项目环境文件</summary>
      {open && <ProjectFiles key={path} path={path} />}
    </details>
  );
}
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
