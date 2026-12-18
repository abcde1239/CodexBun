import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelect } from "../controls/SettingsSelect";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  defaultWindowShortcutBindings,
  getWindowShortcutLabel,
  isWindowShortcutInputIgnored,
  readWindowShortcut,
  windowCommandIds,
  windowCommandLabels,
  type WindowCommandId,
} from "@renderer/features/app/utils/windowCommands";
import type { WindowShortcutPreference } from "../../preferences/windowShortcutPreference";
import { useComposerSubmitPreference } from "../../preferences/composerSubmitPreference";
import {
  useComposerControlShortcuts,
  useMarkdownLinePreference,
  useMarkdownShortcutPreference,
} from "../../preferences/composerMarkdownPreference";
import "./window-shortcut-settings.css";

type Slot = "primary" | "alternative";

export function WindowShortcutSettings({
  preference,
  commands = windowCommandIds,
}: {
  preference: WindowShortcutPreference;
  commands?: readonly WindowCommandId[];
}) {
  const description = useId();
  const [recording, setRecording] = useState<{ command: WindowCommandId; slot: Slot }>();
  const [notice, setNotice] = useState("");

  function record(event: KeyboardEvent<HTMLButtonElement>, command: WindowCommandId, slot: Slot) {
    if (
      recording?.command !== command ||
      recording.slot !== slot ||
      event.repeat ||
      isWindowShortcutInputIgnored(event.nativeEvent)
    )
      return;
    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      setRecording(undefined);
      setNotice("已取消录制。");
      return;
    }
    // Leave Tab, Shift+Tab, native button activation and all unrecognized
    // strokes alone. The capture has no listener outside the armed button.
    const chord = readWindowShortcut(event.nativeEvent);
    if (!chord) return;
    event.preventDefault();
    const result = preference.choose(command, chord, slot);
    if (result.status === "saved") {
      setRecording(undefined);
      setNotice(`已更新「${windowCommandLabels[command]}」的快捷键。`);
    } else if (result.status === "conflict") {
      setNotice(`该组合已用于「${windowCommandLabels[result.command]}」，请选择其他按键。`);
    } else if (result.status === "unsupported") {
      setNotice("该组合未开放自定义，请按 Ctrl+Shift 和数字键 1–9。");
    } else {
      setNotice("未能保存快捷键，原快捷键保持不变。");
    }
  }

  return (
    <div className="window-shortcut-settings">
      <h3>窗口命令</h3>
      <p id={description} className="window-shortcut-hint">
        选择铅笔修改快捷键，或选择加号添加备选快捷键，然后按 Ctrl+Shift 和数字行上的 1–9。按 Esc
        可取消；输入文字时不触发窗口快捷键。
      </p>
      <dl>
        {commands.map((command) => {
          const label = windowCommandLabels[command];
          const chord = getWindowShortcutLabel(command, preference.bindings);
          const alternative = getWindowShortcutLabel(command, preference.bindings, "alternative");
          const unchanged =
            !alternative && preference.bindings[command] === defaultWindowShortcutBindings[command];
          return (
            <div className="settings-center-key-row" key={command}>
              <dt>{label}</dt>
              <dd className="window-shortcut-actions">
                {(["primary", "alternative"] as const).map((slot) => {
                  const primary = slot === "primary";
                  if (!primary && !chord) return null;
                  const binding = primary ? chord : alternative;
                  const action = primary
                    ? `更改「${label}」的快捷键`
                    : `${alternative ? "更改" : "添加"}「${label}」的备选快捷键`;
                  const armed = recording?.command === command && recording.slot === slot;
                  return (
                    <span className="window-shortcut-slot" key={slot}>
                      {binding ? <kbd>{binding}</kbd> : primary && <span>未设置</span>}
                      <button
                        type="button"
                        className="window-shortcut-record"
                        aria-label={action}
                        title={action}
                        aria-pressed={armed}
                        aria-describedby={description}
                        onClick={() => {
                          setRecording(armed ? undefined : { command, slot });
                          setNotice(armed ? "已取消录制。" : "正在录制快捷键。");
                        }}
                        onBlur={() => {
                          if (armed) {
                            setRecording(undefined);
                            setNotice("已取消录制。");
                          }
                        }}
                        onKeyDown={(event) => record(event, command, slot)}
                      >
                        {armed ? (
                          "请按组合键"
                        ) : (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path
                              d={
                                primary || alternative
                                  ? "m15 5 4 4M4 20l4-1 12-12a2.8 2.8 0 0 0-4-4L4 15z"
                                  : "M12 5v14M5 12h14"
                              }
                            />
                          </svg>
                        )}
                      </button>
                      {!primary && alternative && (
                        <SettingsIconButton
                          icon="remove"
                          label={`移除「${label}」的备选快捷键`}
                          onClick={(event) => {
                            const result = preference.removeAlternative(command);
                            if (result.status === "saved") {
                              event.currentTarget.parentElement
                                ?.querySelector<HTMLButtonElement>(".window-shortcut-record")
                                ?.focus();
                              setNotice(`已移除「${label}」的备选快捷键。`);
                            } else setNotice("未能保存快捷键，原快捷键保持不变。");
                          }}
                        />
                      )}
                    </span>
                  );
                })}
                <SettingsIconButton
                  label={`恢复「${label}」的默认快捷键`}
                  disabled={unchanged}
                  onClick={(event) => {
                    const result = preference.reset(command);
                    if (result.status === "saved") {
                      // The reset control becomes disabled. Move focus before
                      // that render so keyboard traversal can continue here.
                      event.currentTarget.parentElement
                        ?.querySelector<HTMLButtonElement>(".window-shortcut-record")
                        ?.focus({ preventScroll: true });
                      setNotice(`已恢复「${label}」的默认快捷键。`);
                    } else {
                      setNotice("未能恢复默认快捷键，原快捷键保持不变。");
                    }
                  }}
                  icon="reset"
                />
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="window-shortcut-hint" role="status">
        {notice}
      </p>
    </div>
  );
}

export function ShortcutSettings({
  composerSubmitPreferenceEnabled,
  windowShortcutPreference,
}: {
  composerSubmitPreferenceEnabled: boolean;
  windowShortcutPreference?: WindowShortcutPreference;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const focusedCommand = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // Editing the very chord used as the query can remove the focused row.
    if (focusedCommand.current && !focusedCommand.current.isConnected) {
      if (document.activeElement === document.body) input.current?.focus();
      focusedCommand.current = null;
    }
  });
  const { mode } = useComposerSubmitPreference();
  const modifier = composerSubmitPreferenceEnabled && mode === "ctrl-enter";
  const markdown = useMarkdownShortcutPreference();
  const controls = useComposerControlShortcuts();
  const lines = useMarkdownLinePreference();
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replaceAll("control", "ctrl")
      .replaceAll("escape", "esc")
      .replaceAll("arrowleft", "←")
      .replaceAll("arrowright", "→")
      .replace(/\s*\+\s*/g, "+")
      .trim();
  const terms = normalize(search).split(/\s+/);
  const matches = (title: string, ...values: (string | undefined)[]) => {
    const text = normalize([title, ...values].join(" "));
    return (!category || title === category) && terms.every((term) => text.includes(term));
  };
  const commands = windowShortcutPreference
    ? windowCommandIds.filter((id) =>
        matches(
          "窗口命令",
          windowCommandLabels[id],
          getWindowShortcutLabel(id, windowShortcutPreference.bindings),
          getWindowShortcutLabel(id, windowShortcutPreference.bindings, "alternative"),
        ),
      )
    : [];
  const groups = [
    {
      title: "主聊天输入框",
      rows: [
        ["发送消息", modifier ? "Ctrl+Enter" : "Enter"],
        ["插入新行", modifier ? "Enter" : "Shift+Enter"],
        ...(composerSubmitPreferenceEnabled
          ? [
              ["打开更多操作", "Shift+F10", "聚焦输入框工具栏时"],
              [
                "加粗",
                "Ctrl+B",
                markdown.value === "off" ? "在「输入区」启用 Markdown 格式快捷键" : "",
              ],
              [
                "斜体",
                "Ctrl+I",
                markdown.value === "off" ? "在「输入区」启用 Markdown 格式快捷键" : "",
              ],
              [
                "续写列表或展开代码围栏",
                "Shift+Enter",
                lines.value === "off" ? "在「输入区」启用 Markdown 换行辅助" : "",
              ],
              ...["定位模型与推理强度", "定位权限", "定位停止按钮"].map((label, index) => [
                label,
                `Alt+${index + 1}`,
                controls.value === "off" ? "在「输入区」启用控件快捷键" : "",
              ]),
            ]
          : []),
      ],
    },
    {
      title: "项目工具",
      rows: [
        ["打开或关闭项目工具", "Ctrl+Shift+B"],
        ["切换工具完整视图", "Ctrl+Shift+F", "项目工具打开时"],
        ["打开项目终端", "Ctrl+`"],
        ["关闭工具标签", "Delete", "聚焦工具标签时"],
        [
          "选择终端源目录",
          "Alt+1–9",
          "源目录列表打开时",
          Array.from({ length: 9 }, (_, i) => `Alt+${i + 1}`).join(" "),
        ],
      ],
    },
    {
      title: "消息编辑",
      rows: [
        ["发送修改", "Ctrl+Enter"],
        ["取消编辑", "Esc"],
      ],
    },
    { title: "设置中心", rows: [["关闭设置", "Esc"]] },
  ];
  const visibleGroups = groups
    .map(({ title, rows }) => ({
      title,
      rows: rows.filter((row) => matches(title, ...row)),
    }))
    .filter((group) => group.rows.length);
  function clearFilters() {
    setSearch("");
    setCategory("");
    input.current?.focus();
  }
  return (
    <section
      className="settings-center-section"
      onFocusCapture={(event) => {
        focusedCommand.current = event.target.closest(".window-shortcut-settings")
          ? event.target
          : null;
      }}
    >
      <search aria-label="筛选快捷键" className="window-shortcut-filters">
        <input
          ref={input}
          className="settings-shortcut-search"
          type="search"
          aria-label="搜索快捷键"
          placeholder="搜索命令或组合键"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              search &&
              !event.repeat &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !isWindowShortcutInputIgnored(event.nativeEvent)
            ) {
              event.preventDefault();
              setSearch("");
            }
          }}
        />
        <SettingsSelect
          aria-label="快捷键类别"
          value={category}
          options={[
            { value: "", label: "所有类别" },
            ...groups.map(({ title }) => ({ value: title, label: title })),
            ...(windowShortcutPreference ? [{ value: "窗口命令", label: "窗口命令" }] : []),
          ]}
          onChange={(event) => setCategory(event.currentTarget.value)}
        />
      </search>
      {windowShortcutPreference && commands.length > 0 && (
        <WindowShortcutSettings preference={windowShortcutPreference} commands={commands} />
      )}
      {visibleGroups.map(({ title, rows }) => (
        <div key={title}>
          <h3>{title}</h3>
          <dl>
            {rows.map(([label, key, hint]) => (
              <div className="settings-center-key-row" key={label}>
                <dt>
                  {label}
                  {hint && <small className="window-shortcut-condition">{hint}</small>}
                </dt>
                <dd>
                  <kbd>{key}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {!windowShortcutPreference && !category && !search.trim() && (
        <p>窗口命令快捷键仅在自绘桌面窗口中可设置。</p>
      )}
      {!commands.length && !visibleGroups.length && (
        <div className="window-shortcut-empty">
          <p role="status">没有匹配的快捷键。</p>
          <button type="button" onClick={clearFilters}>
            清除筛选
          </button>
        </div>
      )}
    </section>
  );
}
