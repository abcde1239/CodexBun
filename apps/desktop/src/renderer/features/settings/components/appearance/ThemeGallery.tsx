import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  isWallpaperThemeId,
  workbenchThemes,
  type WallpaperThemeDraft,
  type WallpaperThemeSummary,
} from "@shared/app/workbenchTheme";
import { wallpaperThemes } from "@renderer/services/platform/wallpaperThemes";
import { useWallpaperImage } from "../../preferences/workbenchThemePreference";
import { appearanceMessages } from "./appearanceLocale";
import "./theme-gallery.css";

function ThemeSample({ id }: { id: string }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [sample, setSample] = useState<WallpaperThemeDraft | null>();
  const image = useWallpaperImage(sample?.image);
  useEffect(() => {
    const element = frame.current;
    if (!element || !isWallpaperThemeId(id)) return;
    let current = true;
    const load = () =>
      void wallpaperThemes.thumbnail(id).then(
        (data) => {
          if (current) setSample(data);
        },
        () => {
          if (current) setSample(null);
        },
      );
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (!current || !entry.isIntersecting) return;
            observer?.disconnect();
            load();
          });
    if (observer) observer.observe(element);
    else load();
    return () => {
      current = false;
      observer?.disconnect();
    };
  }, [id]);
  const settings = sample?.settings;
  const styles: Record<string, string> = {};
  for (const mode of ["light", "dark"] as const) {
    const colors = settings?.colors[mode];
    if (!colors) continue;
    const palette = {
      page: colors["surface-page"],
      rail: colors["rail-background"] ?? colors["surface-sidebar"],
      ink: colors["text-primary"],
      accent: colors.accent ?? colors["send-fill"],
      field: colors["input-surface"],
    };
    for (const [role, value] of Object.entries(palette))
      if (value) styles[`--tile-${role}-${mode}`] = value;
  }
  if (image) {
    styles["--tile-image"] = `url("${image}")`;
    styles["--tile-opacity"] = String((settings?.wallpaperOpacity ?? 100) / 100);
    styles["--tile-overlay"] = `${settings?.overlayOpacity ?? 0}%`;
    if (settings && settings.overlayTone !== "auto")
      styles["--tile-tone"] = settings.overlayTone === "light" ? "white" : "black";
    styles["--tile-size"] = settings?.cover ?? "cover";
    styles["--tile-position"] = settings?.position ?? "center";
  }
  return (
    <span
      ref={frame}
      className="theme-sample-pair"
      aria-hidden="true"
      style={styles as CSSProperties}
    >
      {(["light", "dark"] as const).map((mode) => (
        <span
          key={mode}
          className="theme-sample"
          data-preset={settings?.palette}
          style={{ colorScheme: mode }}
        >
          <span className="theme-sample-rail">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="theme-sample-chat">
            <i />
            <i />
            <i />
          </span>
          <span className="theme-sample-input" />
        </span>
      ))}
      {sample === null && (
        <span className="theme-sample-error">{appearanceMessages.gallery.previewUnavailable}</span>
      )}
    </span>
  );
}

export function ThemeGallery({
  catalog,
  selected,
  onChoose,
  onDismiss,
  onRemoved,
}: {
  catalog: WallpaperThemeSummary[];
  selected: string;
  onChoose: (id: string) => void;
  onDismiss: () => void;
  onRemoved: (id: string) => void;
}) {
  const gallery = useRef<HTMLDialogElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<WallpaperThemeSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = useId();
  const question = useId();
  useLayoutEffect(() => {
    const element = gallery.current!;
    element.showModal();
    element.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    return () => element.close();
  }, []);
  useLayoutEffect(() => {
    const element = confirmation.current;
    if (!element) return;
    element.showModal();
    element.querySelector("button")?.focus();
    return () => element.close();
  }, [target]);
  function cancel() {
    if (busy) return;
    setError("");
    setTarget(undefined);
  }
  async function remove(item: WallpaperThemeSummary) {
    setBusy(true);
    setError("");
    try {
      await wallpaperThemes.remove(item.id);
      onRemoved(item.id);
      setTarget(undefined);
      confirmation.current?.close();
      gallery.current
        ?.querySelector<HTMLButtonElement>(".theme-gallery-close")
        ?.focus({ preventScroll: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : appearanceMessages.gallery.deleteError);
    } finally {
      setBusy(false);
    }
  }
  const items = [
    ...workbenchThemes.map(({ value }) => ({ id: value, name: appearanceMessages.defaultTheme })),
    ...catalog,
  ];
  return (
    <dialog
      ref={gallery}
      aria-labelledby={title}
      className="theme-gallery"
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!target) onDismiss();
      }}
    >
      <header>
        <h2 id={title}>{appearanceMessages.gallery.title}</h2>
        <button
          type="button"
          className="theme-gallery-close"
          aria-label={appearanceMessages.gallery.close}
          onClick={onDismiss}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15" />
          </svg>
        </button>
      </header>
      <div className="theme-gallery-grid">
        {items.map((item) => {
          const active = item.id === selected;
          const custom = isWallpaperThemeId(item.id);
          return (
            <div key={item.id} className="theme-tile" role="group" aria-label={item.name}>
              <button
                type="button"
                className="theme-tile-select"
                aria-pressed={active}
                aria-label={appearanceMessages.applyTheme(item.name)}
                title={item.name}
                onClick={() => onChoose(item.id)}
              >
                <ThemeSample id={item.id} />
                <span className="theme-tile-name">
                  <bdi>{item.name}</bdi>
                </span>
                {active && (
                  <span className="theme-tile-check" aria-hidden="true">
                    <svg viewBox="0 0 20 20">
                      <path d="m4.5 10 3.5 3.5 7.5-8" />
                    </svg>
                  </span>
                )}
              </button>
              {custom && (
                <button
                  type="button"
                  className="theme-tile-remove"
                  title={appearanceMessages.gallery.delete}
                  aria-label={appearanceMessages.deleteTheme(item.name)}
                  onClick={() => setTarget(item)}
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M3 5.5h14M7.5 5V3.7q0-1 1-1h3q1 0 1 1V5M5 6l.8 10q.1 1.4 1.5 1.4h5.4q1.4 0 1.5-1.4L15 6M8.5 8.5v5.6m3-5.6v5.6" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {target && (
        <dialog
          ref={confirmation}
          className="theme-gallery-confirm"
          aria-labelledby={question}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}
        >
          <h2 id={question}>
            {appearanceMessages.gallery.questionBefore}
            <bdi>{target.name}</bdi>
            {appearanceMessages.gallery.questionAfter}
          </h2>
          <p>
            {target.id === selected && appearanceMessages.gallery.restoreDefault}
            {appearanceMessages.gallery.localOnly}
          </p>
          {error && (
            <Notification type="error" onClose={() => setError("")}>
              {error}
            </Notification>
          )}
          <div className="workbench-theme-actions">
            <button type="button" onClick={cancel} disabled={busy}>
              {appearanceMessages.cancel}
            </button>
            <button type="button" disabled={busy} onClick={() => void remove(target)}>
              {appearanceMessages.gallery.confirmDelete}
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}
