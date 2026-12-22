import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { DailyChromeProfileSettings } from "@shared/computer/dailyChromeProfile";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

const title = "日常 Chrome 资料";
const recent = "last-used";
const defaultOption = { value: "", label: "不指定" };
const recentOption = { value: recent, label: "最近使用的资料" };

export function DailyChromeProfileSettingsRow() {
  const [settings, setSettings] = useState<DailyChromeProfileSettings>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);

  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getDailyChromeProfileSettings())
      .then(
        (result) => {
          if (live) setSettings(result);
        },
        () => {
          if (live) setError("无法读取 Chrome 资料，请重试。");
        },
      );
    return () => {
      live = false;
    };
  }, [attempt]);

  async function save(chromeProfile: string) {
    if (!settings || chromeProfile === settings.chromeProfile || writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      const rpc = await getDesktopRpc();
      setSettings(await rpc.request.setDailyChromeProfile({ chromeProfile }));
    } catch {
      setSettings(undefined);
      setError("无法确认 Chrome 资料已保存，请重新读取。");
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  const profiles = settings?.chromeProfiles ?? [];
  const hasRecent = profiles.some((profile) => profile.recent);
  const selection = settings?.chromeProfile ?? "";
  const unavailable =
    selection !== "" &&
    (selection === recent ? !hasRecent : !profiles.some((p) => p.id === selection));
  const names = new Map([
    [defaultOption.label, 1],
    [recentOption.label, 1],
  ]);
  for (const { name } of profiles) names.set(name, (names.get(name) ?? 0) + 1);
  const options = [
    defaultOption,
    { ...recentOption, disabled: !hasRecent },
    ...profiles.map(({ id, name }) => ({
      value: id,
      label: (names.get(name) ?? 0) > 1 ? `${name}（${id}）` : name,
    })),
  ];
  if (unavailable && selection !== recent) {
    options.push({ value: selection, label: `已不可用（${selection}）`, disabled: true });
  }

  const description = unavailable
    ? "所选资料已不可用。请选择其他资料，或改为不指定。"
    : settings && !profiles.length
      ? "未找到本机 Chrome 资料。创建资料后重新打开此页。"
      : "@Computer 新开日常 Chrome 窗口时使用。共享标签页需单独连接。";

  return (
    <>
      <SettingsSelectRow
        title={title}
        description={description}
        value={selection}
        options={options}
        disabled={saving || !settings}
        onChange={(value) => void save(value)}
      />
      {error && (
        <div className="settings-center-error">
          <Notification type="error">{error}</Notification>
          <button
            className="settings-center-action"
            type="button"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            重新读取 Chrome 资料
          </button>
        </div>
      )}
    </>
  );
}
