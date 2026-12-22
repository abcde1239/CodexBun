import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import type {
  ChooseWorktreeLocation,
  WorktreeLocation,
  WorktreeLocationMode,
} from "@shared/git/worktreeLocation";

export function WorktreeLocationSetting({
  read,
  choose,
}: {
  read: () => Promise<WorktreeLocation>;
  choose: (request: ChooseWorktreeLocation) => Promise<WorktreeLocation>;
}) {
  const [location, setLocation] = useState<WorktreeLocation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const version = useRef(0);
  useEffect(() => {
    const generation = ++version.current;
    setBusy(true);
    void read()
      .then(
        (result) => {
          if (generation === version.current) {
            setLocation(result);
            setError("");
          }
        },
        () => {
          if (generation === version.current) setError("无法读取工作树位置。");
        },
      )
      .finally(() => {
        if (generation === version.current) setBusy(false);
      });
    return () => {
      version.current++;
    };
  }, [read, reload]);
  async function change(mode: WorktreeLocationMode) {
    if (!location || busy) return;
    const generation = version.current;
    setBusy(true);
    setError("");
    try {
      const result = await choose({ mode, revision: location.revision });
      if (generation === version.current) setLocation(result);
    } catch (cause) {
      if (generation === version.current)
        setError(cause instanceof Error ? cause.message : "无法保存工作树位置。");
    } finally {
      if (generation === version.current) setBusy(false);
    }
  }
  return (
    <>
      <SettingsSelectRow
        title="新工作树位置"
        description="设置新建工作树的父目录。"
        value={location?.mode ?? ""}
        disabled={busy || !location}
        options={[
          ...(!location ? [{ value: "", label: "待读取" }] : []),
          { value: "sibling", label: "仓库同级目录" },
          { value: "managed", label: "CodexBun 工作树目录" },
          { value: "custom", label: "自选文件夹…" },
        ]}
        onChange={(value) => void change(value as WorktreeLocationMode)}
      />
      {location?.path && <p>{location.path}</p>}
      {location?.mode === "custom" && (
        <button
          type="button"
          className="settings-center-action"
          disabled={busy}
          onClick={() => void change("custom")}
        >
          更改文件夹…
        </button>
      )}
      {error && (
        <div>
          <Notification type="error">{error}</Notification>
          <button
            className="settings-center-action"
            type="button"
            disabled={busy}
            onClick={() => setReload((n) => n + 1)}
          >
            重新读取位置
          </button>
        </div>
      )}
    </>
  );
}
