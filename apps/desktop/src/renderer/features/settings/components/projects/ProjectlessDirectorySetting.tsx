import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useRef, useState } from "react";
import type {
  ChooseProjectlessDirectory,
  ProjectlessDirectory,
} from "@shared/workspace/projectlessDirectory";

export function ProjectlessDirectorySetting({
  read,
  choose,
}: {
  read: () => Promise<ProjectlessDirectory>;
  choose: (request: ChooseProjectlessDirectory) => Promise<ProjectlessDirectory>;
}) {
  const [location, setLocation] = useState<ProjectlessDirectory>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const help = useId();
  useEffect(() => {
    const current = ++generation.current;
    setPending(true);
    void read()
      .then(
        (value) => {
          if (current === generation.current) {
            setLocation(value);
            setError("");
          }
        },
        () => {
          if (current === generation.current) setError("无法读取项目外聊天文件夹。");
        },
      )
      .finally(() => {
        if (current === generation.current) setPending(false);
      });
    return () => {
      generation.current++;
    };
  }, [read, reload]);

  async function change(mode: ChooseProjectlessDirectory["mode"]) {
    if (pending || !location) return;
    const current = generation.current;
    setPending(true);
    setError("");
    try {
      const value = await choose({ mode, revision: location.revision });
      if (current === generation.current) setLocation(value);
    } catch (cause) {
      if (current === generation.current)
        setError(cause instanceof Error ? cause.message : "无法更改项目外聊天文件夹。");
    } finally {
      if (current === generation.current) setPending(false);
    }
  }

  return (
    <>
      <div className="settings-center-form-row">
        <span>
          <strong>项目外聊天文件夹</strong>
          <span id={help}>选择项目外新建聊天的文件存储位置。已有聊天继续使用原文件夹。</span>
        </span>
        {pending && !location ? (
          <LoadingSkeleton scene="label" label="正在读取文件夹位置" />
        ) : (
          <bdi>{location?.path ?? "位置未知"}</bdi>
        )}
        <div className="worktree-settings-actions">
          <button
            className="settings-center-action"
            type="button"
            disabled={pending || !location}
            aria-label="更改项目外聊天文件夹"
            aria-describedby={help}
            onClick={() => void change("custom")}
          >
            更改
          </button>
          {location?.mode === "custom" && (
            <button
              className="settings-center-action"
              type="button"
              disabled={pending}
              onClick={() => void change("default")}
            >
              恢复默认
            </button>
          )}
        </div>
      </div>
      {error && (
        <div>
          <p role="alert" className="settings-center-error">
            {error}
          </p>
          <button
            className="settings-center-action"
            type="button"
            disabled={pending}
            onClick={() => setReload((value) => value + 1)}
          >
            重新读取位置
          </button>
        </div>
      )}
    </>
  );
}
