import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  defaultWallpaperTheme,
  workbenchThemes,
  isWallpaperThemeId,
  themeNameLimit,
  themeSurfaceMinimum,
  type StoredWallpaperTheme,
  type WallpaperTheme,
  type WallpaperThemeDraft,
  type WallpaperThemeSummary,
} from "@shared/app/workbenchTheme";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { wallpaperThemes } from "@renderer/services/platform/wallpaperThemes";
import {
  applySavedWorkbenchTheme,
  useWorkbenchThemePreference,
  useWallpaperImage,
  wallpaperThemeVariables,
  forgetWorkbenchTheme,
} from "../../preferences/workbenchThemePreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { WallpaperThemeColors } from "./WallpaperThemeColors";
import { ThemeColorEditor } from "./ThemeColorEditor";
import { ThemeGallery } from "./ThemeGallery";
import "./workbench-theme-setting.css";

type NumberSetting = {
  key:
    | "wallpaperOpacity"
    | "overlayOpacity"
    | "chatWallpaperOpacity"
    | "sidebarOpacity"
    | "sidebarBlur"
    | "projectListOpacity"
    | "listRowOpacity"
    | "readingOpacity"
    | "readingBlur"
    | "topbarOpacity"
    | "composerOpacity"
    | "composerBlur"
    | "composerRadius"
    | "composerShadow";
  title: string;
  min?: number;
  max?: number;
  unit?: string;
  withoutWallpaper?: boolean;
};

const wallpaperSliders: NumberSetting[] = [
  { key: "wallpaperOpacity", title: "首页壁纸不透明度" },
  { key: "overlayOpacity", title: "遮罩不透明度" },
  { key: "chatWallpaperOpacity", title: "会话壁纸不透明度" },
];

const surfaceSliders: NumberSetting[] = [
  {
    key: "sidebarOpacity",
    title: "侧栏底色不透明度",
    min: themeSurfaceMinimum,
    withoutWallpaper: true,
  },
  { key: "sidebarBlur", title: "侧栏背景模糊", max: 24, unit: " px", withoutWallpaper: true },
  { key: "projectListOpacity", title: "项目列表面板底色不透明度", withoutWallpaper: true },
  { key: "listRowOpacity", title: "项目与会话行高亮不透明度", withoutWallpaper: true },
  { key: "readingOpacity", title: "阅读区底色不透明度", min: themeSurfaceMinimum },
  { key: "topbarOpacity", title: "项目顶部栏不透明度", min: themeSurfaceMinimum },
  { key: "readingBlur", title: "阅读区与顶部栏背景模糊", max: 24, unit: " px" },
  { key: "composerOpacity", title: "输入框底色不透明度", min: themeSurfaceMinimum },
  { key: "composerBlur", title: "输入框背景模糊", max: 24, unit: " px" },
  { key: "composerRadius", title: "输入框圆角", max: 32, unit: " px" },
  { key: "composerShadow", title: "输入框阴影不透明度", max: 30 },
];
const coverOptions = [
  { value: "cover", label: "填满" },
  { value: "contain", label: "完整显示" },
];
const positionOptions = [
  { value: "center", label: "居中" },
  { value: "top", label: "对齐顶部" },
  { value: "bottom", label: "对齐底部" },
];
const previewOptions = [
  { value: "home", label: "首页" },
  { value: "chat", label: "长对话" },
];
const overlayOptions = [
  { value: "auto", label: "随色彩模式" },
  { value: "light", label: "浅色遮罩" },
  { value: "dark", label: "深色遮罩" },
];

function ThemeSliders({
  fields,
  draft,
  onChange,
}: {
  fields: NumberSetting[];
  draft: WallpaperThemeDraft;
  onChange: (key: NumberSetting["key"], value: number) => void;
}) {
  return fields.map(({ key, title, min = 0, max = 100, unit = "%", withoutWallpaper }) => (
    <label key={key} className="settings-center-form-row workbench-theme-slider">
      <strong>{title}</strong>
      <span>
        <input
          type="range"
          min={min}
          max={max}
          value={draft.settings[key]}
          disabled={
            (!withoutWallpaper && !draft.image) ||
            (key === "chatWallpaperOpacity" && !draft.settings.showInChat)
          }
          onChange={(event) => onChange(key, event.currentTarget.valueAsNumber)}
        />
        <span aria-hidden="true">
          {draft.settings[key]}
          {unit}
        </span>
      </span>
    </label>
  ));
}

export function WorkbenchThemeSetting() {
  const theme = useWorkbenchThemePreference();
  const [catalog, setCatalog] = useState<WallpaperThemeSummary[]>([]);
  const [draft, setDraft] = useState<WallpaperThemeDraft>();
  const [manage, setManage] = useState(false);
  const [previewMode, setPreviewMode] = useState<"light" | "dark">("light");
  const [scene, setScene] = useState("home");
  const [operation, setOperation] = useState<"import" | "library" | "editor">();
  const [feedback, setFeedback] = useState<{
    message: string;
    place: "library" | "editor";
    role: "alert" | "status";
  }>();
  const editorId = useId();
  const createDescription = useId();
  const importDescription = useId();
  const createButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);
  const restoreImportFocus = useRef(false);
  const editing = Boolean(draft);
  const busy = Boolean(operation);
  const custom = isWallpaperThemeId(theme.value);
  const unavailable = custom && !catalog.some((item) => item.id === theme.value);

  useLayoutEffect(() => {
    if (editing) nameInput.current?.focus();
    else if (wasEditing.current) createButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  useLayoutEffect(() => {
    if (busy || !restoreImportFocus.current) return;
    restoreImportFocus.current = false;
    if (document.activeElement === document.body) importButton.current?.focus();
  }, [busy]);

  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    void wallpaperThemes
      .list()
      .then((items) => {
        if (current)
          setCatalog((saved) => [
            ...items,
            ...saved.filter(({ id }) => !items.some((item) => item.id === id)),
          ]);
      })
      .catch(() => {
        if (current)
          setFeedback({ message: "未能读取已保存的主题。", place: "library", role: "alert" });
      });
    return () => {
      current = false;
    };
  }, []);

  async function run(
    task: NonNullable<typeof operation>,
    action: () => Promise<void>,
    fallback: string,
  ) {
    setFeedback(undefined);
    setOperation(task);
    try {
      await action();
    } catch (cause) {
      setFeedback({
        message: cause instanceof Error ? cause.message : fallback,
        place: task === "editor" ? "editor" : "library",
        role: "alert",
      });
    } finally {
      setOperation(undefined);
    }
  }

  function install(saved: StoredWallpaperTheme) {
    setCatalog((rows) => [
      ...rows.filter(({ id }) => id !== saved.id),
      { id: saved.id, name: saved.settings.name },
    ]);
    applySavedWorkbenchTheme(saved);
  }

  function update<Key extends keyof WallpaperTheme>(key: Key, value: WallpaperTheme[Key]) {
    setDraft(
      (current) =>
        current && {
          ...current,
          settings: { ...current.settings, [key]: value },
        },
    );
  }

  const options = [
    ...workbenchThemes,
    ...catalog.map(({ id, name }) => ({ value: id, label: name })),
    ...(unavailable ? [{ value: theme.value, label: "已选主题（暂不可用）" }] : []),
  ];
  const picture = useWallpaperImage(draft?.image);
  const showPicture = picture && (scene === "home" || draft?.settings.showInChat);
  return (
    <section className="settings-center-section appearance-section">
      <div className="workbench-theme-heading">
        <h3>工作台与壁纸</h3>
        {isDesktop && (
          <button
            type="button"
            className="settings-center-action theme-gallery-trigger"
            aria-haspopup="dialog"
            disabled={busy}
            onClick={() => {
              setFeedback(undefined);
              setManage(true);
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 20 20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              {[3, 11].flatMap((x) =>
                [3, 11].map((y) => (
                  <rect key={`${x}-${y}`} x={x} y={y} width="6" height="6" rx="1.5" />
                )),
              )}
            </svg>
            管理主题
          </button>
        )}
      </div>
      {manage && (
        <ThemeGallery
          catalog={catalog}
          selected={theme.value}
          onChoose={theme.choose}
          onDismiss={() => setManage(false)}
          onRemoved={(id) => {
            forgetWorkbenchTheme(id);
            setCatalog((rows) => rows.filter((item) => item.id !== id));
          }}
        />
      )}
      <div className="workbench-theme-library">
        <div className="workbench-theme-selection">
          <SettingsSelectRow
            title="工作台主题"
            description="调整首页、项目侧栏和聊天输入框的外观。"
            value={theme.value}
            options={options}
            disabled={busy}
            onChange={(value) => {
              setFeedback(undefined);
              theme.choose(value);
            }}
          />
          {isDesktop && custom && !unavailable && (
            <div className="workbench-theme-actions workbench-theme-current-actions">
              {!editing && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      "library",
                      async () => {
                        setPreviewMode(
                          document.documentElement.dataset.theme === "dark" ? "dark" : "light",
                        );
                        setDraft(await wallpaperThemes.read(theme.value));
                        setScene("home");
                      },
                      "未能打开主题。",
                    )
                  }
                >
                  编辑副本
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(
                    "library",
                    async () => {
                      const path = await wallpaperThemes.export(theme.value);
                      if (path)
                        setFeedback({
                          message: `已导出到 ${path}`,
                          place: "library",
                          role: "status",
                        });
                    },
                    "未能导出主题。",
                  )
                }
              >
                导出
              </button>
            </div>
          )}
        </div>
        {isDesktop && (
          <div className="workbench-theme-entrypoints">
            <button
              ref={createButton}
              className="workbench-theme-entry"
              type="button"
              disabled={busy}
              aria-labelledby={`${createDescription}-title`}
              aria-describedby={createDescription}
              aria-expanded={editing}
              aria-controls={editing ? editorId : undefined}
              onClick={() => {
                if (editing) {
                  nameInput.current?.focus();
                  return;
                }
                setPreviewMode(
                  document.documentElement.dataset.theme === "dark" ? "dark" : "light",
                );
                setDraft({ settings: defaultWallpaperTheme });
                setScene("home");
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6m-8 2v6m-3-3h6" />
              </svg>
              <span>
                <strong id={`${createDescription}-title`}>
                  {editing ? "继续编辑" : "新建主题"}
                </strong>
                <span id={createDescription}>
                  {editing ? "返回当前主题草稿" : "自定义配色与壁纸"}
                </span>
              </span>
            </button>
            <button
              ref={importButton}
              className="workbench-theme-entry"
              type="button"
              disabled={busy}
              aria-labelledby={`${importDescription}-title`}
              aria-describedby={importDescription}
              onClick={() => {
                restoreImportFocus.current = document.activeElement === importButton.current;
                void run(
                  "import",
                  async () => {
                    const saved = await wallpaperThemes.import();
                    if (!saved) return;
                    install(saved);
                    setFeedback({
                      message: saved.originalName
                        ? `已有同名主题，已另存并应用「${saved.settings.name}」`
                        : `已导入并应用「${saved.settings.name}」`,
                      place: "library",
                      role: "status",
                    });
                  },
                  "未能导入主题。",
                );
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3v11m-4-4 4 4 4-4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
              </svg>
              <span>
                <strong id={`${importDescription}-title`}>
                  {operation === "import" ? "正在导入…" : "导入主题包"}
                </strong>
                <span id={importDescription}>从本机选择 .codexbun-theme 文件</span>
              </span>
            </button>
          </div>
        )}
      </div>
      {feedback?.place === "library" && (
        <p
          className={feedback.role === "alert" ? "settings-center-error" : "workbench-theme-status"}
          role={feedback.role}
        >
          {feedback.message}
        </p>
      )}
      {theme.saveError && (
        <p className="settings-center-error" role="status">
          已应用到此窗口，但未能保存工作台主题选择。
        </p>
      )}
      {draft && (
        <fieldset id={editorId} className="workbench-theme-editor" disabled={busy}>
          <legend>壁纸主题</legend>
          <div className="workbench-theme-editor-header">
            <label className="workbench-theme-name">
              <strong>主题名称</strong>
              <input
                type="text"
                ref={nameInput}
                value={draft.settings.name}
                maxLength={themeNameLimit}
                onChange={(event) => update("name", event.currentTarget.value)}
              />
            </label>
            <div className="workbench-theme-actions workbench-theme-wallpaper-actions">
              <button
                type="button"
                onClick={() =>
                  void run(
                    "editor",
                    async () => {
                      const image = await wallpaperThemes.pick();
                      if (image) setDraft((current) => current && { ...current, image });
                    },
                    "未能打开壁纸。",
                  )
                }
              >
                {draft.image ? "更换壁纸" : "选择壁纸"}
              </button>
              {draft.image && (
                <button type="button" onClick={() => setDraft({ settings: draft.settings })}>
                  移除壁纸
                </button>
              )}
            </div>
          </div>
          <SettingsSelectRow
            title="预览场景"
            description="查看壁纸与组件底色的组合。"
            value={scene}
            options={previewOptions}
            onChange={setScene}
          />
          <div
            className="wallpaper-preview theme-wallpaper-surface"
            data-preview-mode={previewMode}
            data-picture={showPicture ? scene : undefined}
            data-wallpaper-in-pane={draft.settings.frameInPane ? "" : undefined}
            data-hide-wallpaper-welcome={draft.settings.showWelcome === false ? "" : undefined}
            data-theme-palette={draft.settings.palette}
            style={wallpaperThemeVariables(draft, picture) as CSSProperties}
            role="img"
            aria-label={scene === "home" ? "工作台首页外观预览" : "长对话外观预览"}
          >
            <div className="wallpaper-preview-sidebar theme-wallpaper-rail" aria-hidden="true">
              <div className="theme-wallpaper-project-list">
                <span className="wallpaper-preview-selection">项目</span>
              </div>
            </div>
            <div className="wallpaper-preview-main" aria-hidden="true">
              <div className="wallpaper-preview-topbar">项目</div>
              <div className="wallpaper-preview-reading">
                {scene === "home" ? "新会话" : "会话正文"}
              </div>
              <div className="wallpaper-preview-composer theme-wallpaper-input">
                输入消息 <span className="wallpaper-preview-send">↑</span>
              </div>
            </div>
          </div>
          <div className="workbench-theme-editor-group">
            <h4>配色</h4>
            <WallpaperThemeColors colors={draft.settings.colors} preview />
            {draft.settings.palette === "paper-blue" && (
              <SettingsSelectRow
                title="主题配色"
                description="选择此主题包的原配色或基础配色。"
                value={draft.settings.palette}
                options={[
                  { value: "paper-blue", label: "主题包原配色" },
                  { value: "system", label: "基础配色" },
                ]}
                onChange={(value) => update("palette", value === "paper-blue" ? value : "system")}
              />
            )}
            <ThemeColorEditor
              mode={previewMode}
              setMode={setPreviewMode}
              colors={draft.settings.colors}
              onChange={(value) => update("colors", value)}
            />
          </div>
          <div className="workbench-theme-editor-group">
            <h4>壁纸显示</h4>
            <SettingsSelectRow
              title="壁纸填充"
              description="控制图片适配窗口的方式。"
              value={draft.settings.cover}
              options={coverOptions}
              disabled={!draft.image}
              onChange={(value) => update("cover", value === "contain" ? "contain" : "cover")}
            />
            <SettingsSelectRow
              title="壁纸位置"
              description="设置裁切时保留的区域。"
              value={draft.settings.position}
              options={positionOptions}
              disabled={!draft.image}
              onChange={(value) =>
                update("position", value === "top" || value === "bottom" ? value : "center")
              }
            />
            <SettingsSwitchRow
              title="按主区取景"
              description="侧栏展开时，壁纸仍按聊天区域的宽高取景。"
              checked={draft.settings.frameInPane}
              disabled={!draft.image}
              onChange={(value) => update("frameInPane", value)}
            />
            <SettingsSwitchRow
              title="显示空白会话欢迎标题"
              description="关闭后为壁纸留出中央区域。"
              checked={draft.settings.showWelcome}
              disabled={!draft.image}
              onChange={(value) => update("showWelcome", value)}
            />
            <SettingsSwitchRow
              title="在长对话显示壁纸"
              description="分别调整会话壁纸强度和正文阅读区的底色。"
              checked={draft.settings.showInChat}
              disabled={!draft.image}
              onChange={(value) => update("showInChat", value)}
            />
            <SettingsSelectRow
              title="壁纸遮罩"
              description="为图片加一层浅色或深色。"
              value={draft.settings.overlayTone}
              options={overlayOptions}
              disabled={!draft.image}
              onChange={(value) =>
                update("overlayTone", value === "light" || value === "dark" ? value : "auto")
              }
            />
            <ThemeSliders fields={wallpaperSliders} draft={draft} onChange={update} />
          </div>
          <div className="workbench-theme-editor-group">
            <h4>界面细节</h4>
            <ThemeSliders fields={surfaceSliders} draft={draft} onChange={update} />
          </div>
          <div className="workbench-theme-actions workbench-theme-footer">
            <button
              type="button"
              onClick={() => {
                setDraft(undefined);
                if (feedback?.place === "editor") setFeedback(undefined);
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="workbench-theme-save"
              disabled={!draft.settings.name.trim()}
              onClick={() =>
                void run(
                  "editor",
                  async () => {
                    install(await wallpaperThemes.save(draft));
                    setDraft(undefined);
                  },
                  "未能保存主题。",
                )
              }
            >
              保存为新主题
            </button>
          </div>
        </fieldset>
      )}
      {feedback?.place === "editor" && (
        <p className="settings-center-error" role="alert">
          {feedback.message}
        </p>
      )}
    </section>
  );
}
