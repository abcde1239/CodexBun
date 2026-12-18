import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  archiveAgeDays,
  type ArchiveAge,
  type ArchivedStorageFile,
  type ArchivedStorageResult,
} from "@shared/settings/deviceStorage";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import "./archived-storage.css";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

type Preview = Extract<ArchivedStorageResult, { status: "preview" }>;
type Props = { formatSize: (bytes: number) => string; onDisposed: () => void };

function SessionFiles({
  files,
  selected,
  toggle,
}: {
  files: ArchivedStorageFile[];
  selected: Set<string>;
  toggle: (files: ArchivedStorageFile[], checked: boolean) => void;
}) {
  const count = files.filter((file) => selected.has(file.key)).length;
  return (
    <fieldset className="archived-storage-group">
      <legend>
        <label>
          <input
            type="checkbox"
            checked={count === files.length}
            ref={(node) => {
              if (node) node.indeterminate = count > 0 && count < files.length;
            }}
            onChange={(event) => toggle(files, event.currentTarget.checked)}
          />
          <bdi>{files[0]!.title}</bdi> · {count}/{files.length} 个文件
        </label>
      </legend>
      {files.map((file) => (
        <label className="settings-center-form-row" key={file.key}>
          <span>
            <bdi>{file.name}</bdi>
            <span>{file.bytes.toLocaleString()} B</span>
          </span>
          <input
            type="checkbox"
            checked={selected.has(file.key)}
            onChange={(event) => toggle([file], event.currentTarget.checked)}
          />
        </label>
      ))}
    </fieldset>
  );
}

export function ArchivedStorageSettings({ formatSize, onDisposed }: Props) {
  const [days, setDays] = useState<ArchiveAge>(90);
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const lock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const inspectButton = useRef<HTMLButtonElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    if (confirm) {
      dialog.current?.showModal();
      cancel.current?.focus();
    }
  }, [confirm]);
  function reset() {
    setPreview(undefined);
    setSelected(new Set());
    setIssues([]);
    setNotice("");
  }
  async function run(dispose: boolean) {
    if (lock.current || (dispose && (!confirm || !preview || !selected.size))) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    setIssues([]);
    try {
      const rpc = await getDesktopRpc();
      const result = await rpc.request.manageArchivedStorage(
        dispose && preview
          ? { action: "dispose", version: preview.version, keys: [...selected] }
          : { action: "inspect", days },
        { maxRequestTime: 60000 },
      );
      reset();
      if (result.status === "preview") {
        setPreview(result);
        if (!result.files.length) setNotice("没有符合条件的归档工作文件。");
      } else if (result.status === "changed") {
        setNotice("预览已失效。请重新检查文件并确认。");
      } else {
        setNotice(
          `已删除 ${result.deleted} 个文件（${formatSize(result.bytes)}）。` +
            (result.failed.length ? `有 ${result.failed.length} 个文件未能删除，请重新检查。` : ""),
        );
        setIssues([...result.failed, ...result.retained.map((path) => "保留文件的位置：" + path)]);
        if (result.deleted) onDisposed();
      }
    } catch {
      reset();
      setNotice(
        dispose ? "未取得删除结果，请重新检查文件和存储用量。" : "无法核对文件归属，请重新检查。",
      );
    } finally {
      if (dispose) {
        dialog.current?.close();
        setConfirm(false);
      }
      lock.current = false;
      setBusy(false);
      if (dispose) requestAnimationFrame(() => inspectButton.current?.focus());
    }
  }
  const groups = new Map<string, ArchivedStorageFile[]>();
  for (const file of preview?.files ?? []) {
    const group = groups.get(file.directory);
    if (group) group.push(file);
    else groups.set(file.directory, [file]);
  }
  const selection = (preview?.files ?? []).filter((file) => selected.has(file.key));
  const bytes = selection.reduce((sum, item) => sum + item.bytes, 0);
  function toggle(files: ArchivedStorageFile[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const file of files) {
        if (checked) next.add(file.key);
        else next.delete(file.key);
      }
      return next;
    });
  }
  function dismiss() {
    if (lock.current) return;
    dialog.current?.close();
    setConfirm(false);
    trigger.current?.focus();
  }
  return (
    <>
      <h3>清理归档会话的工作文件</h3>
      <SettingsSelectRow
        title="归档与文件闲置时间"
        description="仅列出 CodexBun 无项目会话中符合期限的普通工作文件。共享 CODEX_HOME 中的聊天记录仅统计用量。"
        value={String(days)}
        disabled={busy}
        options={archiveAgeDays.map((n) => ({ value: String(n), label: n + " 天及更早" }))}
        onChange={(value) => {
          reset();
          setDays(Number(value) as ArchiveAge);
        }}
      />
      <button
        className="settings-center-action"
        type="button"
        ref={inspectButton}
        disabled={busy}
        onClick={() => void run(false)}
      >
        检查归档工作文件
      </button>
      {busy && (
        <LoadingSkeleton
          scene={confirm ? "control" : "tree"}
          label={confirm ? "正在删除" : "正在核对归档与文件"}
        />
      )}
      {preview?.partial && (
        <p role="status">部分文件未能核对或已达到扫描上限，仅列出已核对的文件。</p>
      )}
      {[...groups].map(([directory, files]) => (
        <SessionFiles key={directory} files={files} selected={selected} toggle={toggle} />
      ))}
      {Boolean(preview?.files.length) && (
        <button
          ref={trigger}
          className="settings-center-action"
          type="button"
          disabled={!selection.length || busy}
          onClick={() => setConfirm(true)}
        >
          预览所选文件的删除影响
        </button>
      )}
      {confirm && (
        <dialog
          ref={dialog}
          className="archived-storage-dialog"
          aria-labelledby={title}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
        >
          <h3 id={title}>永久删除 {selection.length} 个工作文件？</h3>
          <p>
            所选文件共 {formatSize(bytes)}
            。删除后无法从归档恢复这些文件，聊天中指向它们的链接可能失效。会话登记、共享聊天记录和工作目录会保留。
          </p>
          <ul>
            {selection.map((file) => (
              <li key={file.key}>
                <bdi>
                  {file.title} · {file.directory}/{file.name}
                </bdi>
                （{formatSize(file.bytes)}）
              </li>
            ))}
          </ul>
          <div className="settings-organization-actions">
            <button
              type="button"
              className="settings-center-action"
              ref={cancel}
              disabled={busy}
              onClick={dismiss}
            >
              取消
            </button>
            <button
              type="button"
              className="settings-center-action"
              disabled={busy}
              onClick={() => void run(true)}
            >
              永久删除所选文件
            </button>
          </div>
        </dialog>
      )}
      <p role="status">{notice}</p>
      {issues.length > 0 && (
        <ul>
          {issues.map((item) => (
            <li key={item}>
              <bdi>{item}</bdi>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
