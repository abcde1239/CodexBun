import { Notification } from "@renderer/features/app/components/Notification";
import { locale } from "@codexbun/presentation/locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DeviceStorageReport, StorageCategory } from "@shared/settings/deviceStorage";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { ArchivedStorageSettings } from "./ArchivedStorageSettings";

const names: Record<StorageCategory, string> = {
  worktreeSnapshots: "可恢复的工作树快照",
  managedWorktrees: "CodexBun 工作树目录",
  codexWorktrees: "Codex 工作树目录",
  sessions: "Codex 会话记录",
  archivedSessions: "Codex 归档文件",
  localChats: "无项目聊天与工作文件",
  threads: "项目索引与侧栏缓存",
  usage: "用量统计",
  pets: "已导入的宠物",
};

function formatSize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return bytes.toLocaleString(locale, { maximumFractionDigits: 1 }) + " " + units[unit];
}

export function DeviceStorageSettings() {
  const [report, setReport] = useState<DeviceStorageReport>();
  const [attempt, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnToPreview = useRef(false);
  useLayoutEffect(() => {
    if (confirm) cancelButton.current?.focus();
    else if (returnToPreview.current) {
      returnToPreview.current = false;
      previewButton.current?.focus();
    }
  }, [confirm]);
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getDeviceStorage(undefined, { maxRequestTime: 15000 }))
      .then(
        (result) => {
          if (live) {
            setReport(result);
            setError("");
          }
        },
        () => {
          if (live) {
            setError("无法读取设备存储，请刷新重试。");
            setReport(undefined);
          }
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  function reload() {
    setConfirm(false);
    setLoading(true);
    refresh((n) => n + 1);
  }
  async function clear() {
    const cache = report?.sidebarCache;
    if (!cache || lock.current || loading) return;
    lock.current = true;
    setClearing(true);
    setError("");
    try {
      const cleared = await (
        await getDesktopRpc()
      ).request.clearSidebarCache({ version: cache.version });
      setNotice(cleared ? "已清理侧栏启动缓存。" : "缓存已变化，已保留当前版本。");
      reload();
    } catch {
      setError("清理失败，请刷新后重试。");
      setConfirm(false);
    } finally {
      setClearing(false);
      lock.current = false;
      refreshButton.current?.focus();
    }
  }
  const total = report?.rows.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  const [days, setDays] = useState("90");
  const archived = report?.rows.find((row) => row.category === "archivedSessions");
  const bucket = archived?.archivedRollouts?.find((item) => String(item.days) === days);
  const partial = report?.rows.some((row) => row.partial);
  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>存储用量</h3>
        <SettingsIconButton
          ref={refreshButton}
          icon="refresh"
          label="刷新存储用量"
          aria-disabled={loading || clearing}
          onClick={() => {
            if (!loading && !clearing) {
              setNotice("");
              reload();
            }
          }}
        />
      </div>
      {loading && !report && <LoadingSkeleton scene="storage" label="正在统计文件大小" />}
      {loading && report && <LoadingSkeleton scene="control" label="正在刷新存储用量" />}
      {error && <Notification type="error">{error}</Notification>}
      {report && (
        <>
          <div className="settings-center-form-row">
            <span>
              <strong>已统计的文件大小</strong>
              <span>
                包含与官方 Codex 共用的记录及其工作树目录。其他位置的项目仓库和工作树另行存放。
              </span>
            </span>
            <strong>
              {partial && "至少 "}
              {formatSize(total)}
            </strong>
          </div>
          {report.rows.map((row) => (
            <div key={row.category} className="settings-center-form-row">
              <span>
                <strong>{names[row.category]}</strong>
                <span dir="auto">{row.path}</span>
              </span>
              <span>
                {row.partial && "至少 "}
                {formatSize(row.bytes)} · {row.files.toLocaleString(locale)} 个文件
              </span>
            </div>
          ))}
          {partial && (
            <p role="status">部分位置含链接、暂时不可读或已达到扫描上限，已显示可核实的大小。</p>
          )}
          {archived?.archivedRollouts && bucket && (
            <>
              <h3>旧归档记录</h3>
              <SettingsSelectRow
                title="上次修改时间"
                description="按文件修改时间估算与官方 Codex 共用的会话记录占用。"
                value={days}
                options={archived.archivedRollouts.map((item) => ({
                  value: String(item.days),
                  label: item.days + " 天及更早",
                }))}
                onChange={setDays}
              />
              <p role="status">
                {archived.partial && "已扫描部分中，"}
                {bucket.files.toLocaleString(locale)} 个归档记录文件，共 {formatSize(bucket.bytes)}
                。
              </p>
            </>
          )}
          <ArchivedStorageSettings formatSize={formatSize} onDisposed={reload} />
          <h3>可清理的缓存</h3>
          <div className="settings-center-form-row">
            <span>
              <strong>侧栏启动快照</strong>
              <span>
                {report.sidebarCache
                  ? `1 个缓存文件 · ${formatSize(report.sidebarCache.bytes)}。下次启动时会重新读取会话列表。`
                  : report.sidebarCacheUnavailable
                    ? "无法读取侧栏快照，请刷新重试。"
                    : "当前没有可清理的侧栏快照。"}
              </span>
            </span>
            {report.sidebarCache && !confirm && (
              <button
                ref={previewButton}
                type="button"
                className="settings-center-action"
                disabled={loading}
                onClick={() => setConfirm(true)}
              >
                清理缓存…
              </button>
            )}
          </div>
          {confirm && (
            <div className="settings-organization-actions">
              <button
                type="button"
                className="settings-center-action"
                disabled={clearing}
                onClick={() => void clear()}
              >
                {clearing ? (
                  <LoadingSkeleton scene="control" label="正在清理快照" />
                ) : (
                  "确认清理快照"
                )}
              </button>
              <button
                type="button"
                className="settings-center-action"
                disabled={clearing}
                onClick={() => {
                  returnToPreview.current = true;
                  setConfirm(false);
                }}
                ref={cancelButton}
              >
                取消
              </button>
            </div>
          )}
        </>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
