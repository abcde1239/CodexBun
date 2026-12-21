import { Notification } from "@renderer/features/app/components/Notification";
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
import { appearanceMessages } from "./appearanceLocale";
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
  { key: "wallpaperOpacity", title: appearanceMessages.wallpaper.homeOpacity },
  { key: "overlayOpacity", title: appearanceMessages.wallpaper.overlayOpacity },
  { key: "chatWallpaperOpacity", title: appearanceMessages.wallpaper.chatOpacity },
];

const surfaceSliders: NumberSetting[] = [
  {
    key: "sidebarOpacity",
    title: appearanceMessages.wallpaper.sidebarOpacity,
    min: themeSurfaceMinimum,
    withoutWallpaper: true,
  },
  {
    key: "sidebarBlur",
    title: appearanceMessages.wallpaper.sidebarBlur,
    max: 24,
    unit: " px",
    withoutWallpaper: true,
  },
  {
    key: "projectListOpacity",
    title: appearanceMessages.wallpaper.projectListOpacity,
    withoutWallpaper: true,
  },
  {
    key: "listRowOpacity",
    title: appearanceMessages.wallpaper.listRowOpacity,
    withoutWallpaper: true,
  },
  {
    key: "readingOpacity",
    title: appearanceMessages.wallpaper.readingOpacity,
    min: themeSurfaceMinimum,
  },
  {
    key: "topbarOpacity",
    title: appearanceMessages.wallpaper.topbarOpacity,
    min: themeSurfaceMinimum,
  },
  { key: "readingBlur", title: appearanceMessages.wallpaper.readingBlur, max: 24, unit: " px" },
  {
    key: "composerOpacity",
    title: appearanceMessages.wallpaper.composerOpacity,
    min: themeSurfaceMinimum,
  },
  { key: "composerBlur", title: appearanceMessages.wallpaper.composerBlur, max: 24, unit: " px" },
  {
    key: "composerRadius",
    title: appearanceMessages.wallpaper.composerRadius,
    max: 32,
    unit: " px",
  },
  { key: "composerShadow", title: appearanceMessages.wallpaper.composerShadow, max: 30 },
];
const coverOptions = [
  { value: "cover", label: appearanceMessages.wallpaper.cover },
  { value: "contain", label: appearanceMessages.wallpaper.contain },
];
const positionOptions = [
  { value: "center", label: appearanceMessages.wallpaper.center },
  { value: "top", label: appearanceMessages.wallpaper.top },
  { value: "bottom", label: appearanceMessages.wallpaper.bottom },
];
const previewOptions = [
  { value: "home", label: appearanceMessages.wallpaper.home },
  { value: "chat", label: appearanceMessages.wallpaper.longChat },
];
const overlayOptions = [
  { value: "auto", label: appearanceMessages.wallpaper.autoOverlay },
  { value: "light", label: appearanceMessages.wallpaper.lightOverlay },
  { value: "dark", label: appearanceMessages.wallpaper.darkOverlay },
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
          setFeedback({
            message: appearanceMessages.workbench.readError,
            place: "library",
            role: "alert",
          });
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
          settings: {
            ...current.settings,
            // Keep matching scenes in sync until the user chooses a distinct chat strength.
            ...(key === "wallpaperOpacity" &&
            typeof value === "number" &&
            current.settings.wallpaperOpacity === current.settings.chatWallpaperOpacity
              ? { chatWallpaperOpacity: value }
              : {}),
            [key]: value,
          },
        },
    );
  }

  const options = [
    ...workbenchThemes.map((option) => ({ ...option, label: appearanceMessages.defaultTheme })),
    ...catalog.map(({ id, name }) => ({ value: id, label: name })),
    ...(unavailable
      ? [{ value: theme.value, label: appearanceMessages.workbench.unavailable }]
      : []),
  ];
  const picture = useWallpaperImage(draft?.image);
  const showPicture = picture && (scene === "home" || draft?.settings.showInChat);
  return (
    <section className="settings-center-section appearance-section">
      <div className="workbench-theme-heading">
        <h3>{appearanceMessages.workbench.heading}</h3>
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
            {appearanceMessages.workbench.manage}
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
            title={appearanceMessages.workbench.title}
            description={appearanceMessages.workbench.description}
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
                      appearanceMessages.workbench.openError,
                    )
                  }
                >
                  {appearanceMessages.workbench.editCopy}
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
                          message: appearanceMessages.exported(path),
                          place: "library",
                          role: "status",
                        });
                    },
                    appearanceMessages.workbench.exportError,
                  )
                }
              >
                {appearanceMessages.workbench.export}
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
                setDraft({
                  settings: {
                    ...defaultWallpaperTheme,
                    name: appearanceMessages.workbench.draftName,
                  },
                });
                setScene("home");
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6m-8 2v6m-3-3h6" />
              </svg>
              <span>
                <strong id={`${createDescription}-title`}>
                  {editing
                    ? appearanceMessages.workbench.continueEditing
                    : appearanceMessages.workbench.create}
                </strong>
                <span id={createDescription}>
                  {editing
                    ? appearanceMessages.workbench.resumeDraft
                    : appearanceMessages.workbench.customize}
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
                        ? appearanceMessages.importedDuplicate(saved.settings.name)
                        : appearanceMessages.imported(saved.settings.name),
                      place: "library",
                      role: "status",
                    });
                  },
                  appearanceMessages.workbench.importError,
                );
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3v11m-4-4 4 4 4-4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
              </svg>
              <span>
                <strong id={`${importDescription}-title`}>
                  {operation === "import"
                    ? appearanceMessages.workbench.importing
                    : appearanceMessages.workbench.import}
                </strong>
                <span id={importDescription}>{appearanceMessages.workbench.importDescription}</span>
              </span>
            </button>
          </div>
        )}
      </div>
      {feedback?.place === "library" &&
        (feedback.role === "alert" ? (
          <Notification type="error" onClose={() => setFeedback(undefined)}>
            {feedback.message}
          </Notification>
        ) : (
          <p className="workbench-theme-status" role="status">
            {feedback.message}
          </p>
        ))}
      {theme.saveError && (
        <Notification type="error">{appearanceMessages.workbench.selectionSaveError}</Notification>
      )}
      {draft && (
        <fieldset id={editorId} className="workbench-theme-editor" disabled={busy}>
          <legend>{appearanceMessages.workbench.editor}</legend>
          <div className="workbench-theme-editor-header">
            <label className="workbench-theme-name">
              <strong>{appearanceMessages.workbench.name}</strong>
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
                    appearanceMessages.wallpaper.openError,
                  )
                }
              >
                {draft.image
                  ? appearanceMessages.wallpaper.change
                  : appearanceMessages.wallpaper.choose}
              </button>
              {draft.image && (
                <button type="button" onClick={() => setDraft({ settings: draft.settings })}>
                  {appearanceMessages.wallpaper.remove}
                </button>
              )}
            </div>
          </div>
          <SettingsSelectRow
            title={appearanceMessages.wallpaper.previewScene}
            description={appearanceMessages.wallpaper.previewSceneDescription}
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
            aria-label={
              scene === "home"
                ? appearanceMessages.wallpaper.previewHome
                : appearanceMessages.wallpaper.previewChat
            }
          >
            <div className="wallpaper-preview-sidebar theme-wallpaper-rail" aria-hidden="true">
              <div className="theme-wallpaper-project-list">
                <span className="wallpaper-preview-selection">
                  {appearanceMessages.wallpaper.previewProject}
                </span>
              </div>
            </div>
            <div className="wallpaper-preview-main" aria-hidden="true">
              <div className="wallpaper-preview-topbar">
                {appearanceMessages.wallpaper.previewProject}
              </div>
              <div className="wallpaper-preview-reading">
                {scene === "home"
                  ? appearanceMessages.wallpaper.previewNewChat
                  : appearanceMessages.wallpaper.previewMessage}
              </div>
              <div className="wallpaper-preview-composer theme-wallpaper-input">
                {appearanceMessages.wallpaper.previewInput}{" "}
                <span className="wallpaper-preview-send">↑</span>
              </div>
            </div>
          </div>
          <div className="workbench-theme-editor-group">
            <h4>{appearanceMessages.wallpaper.colors}</h4>
            <WallpaperThemeColors colors={draft.settings.colors} preview />
            {draft.settings.palette === "paper-blue" && (
              <SettingsSelectRow
                title={appearanceMessages.wallpaper.palette}
                description={appearanceMessages.wallpaper.paletteDescription}
                value={draft.settings.palette}
                options={[
                  { value: "paper-blue", label: appearanceMessages.wallpaper.originalColors },
                  { value: "system", label: appearanceMessages.wallpaper.baseColors },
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
            <h4>{appearanceMessages.wallpaper.display}</h4>
            <SettingsSelectRow
              title={appearanceMessages.wallpaper.fill}
              description={appearanceMessages.wallpaper.fillDescription}
              value={draft.settings.cover}
              options={coverOptions}
              disabled={!draft.image}
              onChange={(value) => update("cover", value === "contain" ? "contain" : "cover")}
            />
            <SettingsSelectRow
              title={appearanceMessages.wallpaper.position}
              description={appearanceMessages.wallpaper.positionDescription}
              value={draft.settings.position}
              options={positionOptions}
              disabled={!draft.image}
              onChange={(value) =>
                update("position", value === "top" || value === "bottom" ? value : "center")
              }
            />
            <SettingsSwitchRow
              title={appearanceMessages.wallpaper.frameMain}
              description={appearanceMessages.wallpaper.frameMainDescription}
              checked={draft.settings.frameInPane}
              disabled={!draft.image}
              onChange={(value) => update("frameInPane", value)}
            />
            <SettingsSwitchRow
              title={appearanceMessages.wallpaper.showWelcome}
              description={appearanceMessages.wallpaper.showWelcomeDescription}
              checked={draft.settings.showWelcome}
              disabled={!draft.image}
              onChange={(value) => update("showWelcome", value)}
            />
            <SettingsSwitchRow
              title={appearanceMessages.wallpaper.showInChat}
              description={appearanceMessages.wallpaper.showInChatDescription}
              checked={draft.settings.showInChat}
              disabled={!draft.image}
              onChange={(value) => update("showInChat", value)}
            />
            <SettingsSelectRow
              title={appearanceMessages.wallpaper.overlay}
              description={appearanceMessages.wallpaper.overlayDescription}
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
            <h4>{appearanceMessages.wallpaper.details}</h4>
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
              {appearanceMessages.cancel}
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
                  appearanceMessages.workbench.saveError,
                )
              }
            >
              {appearanceMessages.workbench.saveAsNew}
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
