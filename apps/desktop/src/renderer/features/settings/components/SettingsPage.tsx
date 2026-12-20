import { useLayoutEffect, useRef, useState } from "react";
import type { useThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import type { useTypographyPreferences } from "../preferences/typographyPreference";
import type { WindowShortcutPreference } from "../preferences/windowShortcutPreference";
import type { SettingsProjectsAdapter } from "./projects/ProjectsSettings";
import { SettingsIcon } from "./controls/SettingsButton";
import { settingsNavigation } from "../locale";
import { isDesktop } from "@renderer/services/platform/electrobun";
import {
  SettingsSection,
  settingsSections,
  type SettingsSectionId,
  type SettingsCodexContext,
} from "./SettingsCenterSections";

const narrowQuery = "(max-width: 720px)";

export type SettingsPageProps = {
  titleId: string;
  initialSection?: SettingsSectionId | "codex";
  appearance: ReturnType<typeof useThemePreference>;
  typography: ReturnType<typeof useTypographyPreferences>;
  projects?: SettingsProjectsAdapter;
  codex?: SettingsCodexContext;
  composerSubmitPreferenceEnabled?: boolean;
  gitDiffPreferenceEnabled?: boolean;
  windowShortcutPreference?: WindowShortcutPreference;
};

export default function SettingsPage({
  initialSection = "general",
  composerSubmitPreferenceEnabled = false,
  gitDiffPreferenceEnabled = false,
  ...props
}: SettingsPageProps) {
  const capabilities = {
    projects: Boolean(props.projects),
    codex: Boolean(props.codex),
    extensions: Boolean(props.codex?.extensions),
    composerSubmitPreferenceEnabled,
    gitDiffPreferenceEnabled,
  };
  const requested = initialSection === "codex" ? "configuration" : initialSection;
  const section = isSectionAvailable(requested, capabilities) ? requested : "general";
  return (
    <SettingsContent
      key={section}
      {...props}
      initialSection={section}
      capabilities={capabilities}
    />
  );
}

type SettingsCapabilities = {
  extensions: boolean;
  projects: boolean;
  codex: boolean;
  composerSubmitPreferenceEnabled: boolean;
  gitDiffPreferenceEnabled: boolean;
};

function isSectionAvailable(section: SettingsSectionId, capabilities: SettingsCapabilities) {
  if (section === "extensions") return isDesktop && capabilities.extensions;
  if (section === "codeReview") return isDesktop && capabilities.codex && capabilities.projects;
  if (section === "hooks" || section === "browser") return isDesktop;
  if (section === "computerUse") return isDesktop && /Windows/i.test(navigator.userAgent);
  if (section === "pets" || section === "archived" || section === "storage") return isDesktop;
  if (section === "projects" || section === "environments") return capabilities.projects;
  if (section === "agents" || section === "worktrees")
    return capabilities.codex && capabilities.projects;
  if (section === "configuration" || section === "mobile") return capabilities.codex;
  if (section === "composer") return capabilities.composerSubmitPreferenceEnabled;
  if (section === "git") return capabilities.gitDiffPreferenceEnabled;
  return true;
}

function SettingsContent({
  titleId,
  initialSection,
  appearance,
  typography,
  projects,
  codex,
  capabilities,
  windowShortcutPreference,
}: SettingsPageProps & { initialSection: SettingsSectionId; capabilities: SettingsCapabilities }) {
  const search = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const currentItem = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusNext = useRef<"heading" | "search" | "chrome-bridge" | "chrome-manage" | undefined>(
    undefined,
  );
  const [chromeShortcut, setChromeShortcut] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SettingsSectionId>(initialSection);
  const [narrowDetail, setNarrowDetail] = useState(
    () => initialSection !== "general" && Boolean(window.matchMedia?.(narrowQuery).matches),
  );
  const term = query.trim().toLowerCase();
  const words = term.split(/\s+/u);
  const showPreloadScope = words.some(
    (word) => word.includes("预载") || word === "preload" || word.includes("プリロード"),
  );
  const matches = settingsSections.filter(
    ({ id, label, keywords }) =>
      isSectionAvailable(id, capabilities) &&
      (term !== "codex" || id === "configuration") &&
      words.every((word) => `${label} ${keywords}`.toLowerCase().includes(word)),
  );
  const groups = new Set(matches.map(({ group }) => group));
  const active = matches.find(({ id }) => id === selected) ?? matches[0];

  function goToSection(section: SettingsSectionId, focus: typeof focusNext.current = "heading") {
    setQuery("");
    setSelected(section);
    setChromeShortcut(focus === "chrome-bridge");
    focusNext.current = focus;
    if (window.matchMedia?.(narrowQuery).matches) setNarrowDetail(true);
  }

  useLayoutEffect(() => {
    if (detail.current) detail.current.scrollTop = 0;
    currentItem.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active?.id]);

  useLayoutEffect(() => {
    if (initialSection !== "general" && window.matchMedia?.(narrowQuery).matches)
      (
        heading.current ?? detail.current?.querySelector<HTMLElement>("[data-settings-heading]")
      )?.focus({ preventScroll: true });
    else search.current?.focus({ preventScroll: true });
  }, [initialSection]);

  useLayoutEffect(() => {
    if (focusNext.current === "heading")
      (
        heading.current ?? detail.current?.querySelector<HTMLElement>("[data-settings-heading]")
      )?.focus({ preventScroll: true });
    if (focusNext.current === "search") search.current?.focus({ preventScroll: true });
    if (focusNext.current === "chrome-bridge" || focusNext.current === "chrome-manage") {
      const selector =
        focusNext.current === "chrome-bridge"
          ? "[data-settings-chrome-bridge]"
          : "[data-settings-chrome-manage]";
      const target = detail.current?.querySelector<HTMLElement>(selector) ?? heading.current;
      target?.scrollIntoView?.({ block: "nearest" });
      target?.focus({ preventScroll: true });
    }
    focusNext.current = undefined;
  }, [narrowDetail, active?.id]);

  return (
    <>
      <div className="settings-center-sidebar" data-detail={narrowDetail}>
        <h1 id={titleId}>{settingsNavigation.title}</h1>
        <div className="settings-center-search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.7" cy="10.7" r="5.7" />
            <path d="m15 15 4.5 4.5" />
          </svg>
          <input
            ref={search}
            type="search"
            aria-label={settingsNavigation.searchLabel}
            placeholder={settingsNavigation.searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <nav aria-label={settingsNavigation.categories}>
          {matches.length > 0 ? (
            [...groups].map((group) => (
              <div key={group}>
                <p className="settings-center-group">{settingsNavigation.groups[group]}</p>
                <ul aria-label={settingsNavigation.groups[group]}>
                  {matches
                    .filter((section) => section.group === group)
                    .map(({ id: section, label }) => (
                      <li key={section}>
                        <button
                          type="button"
                          ref={active?.id === section ? currentItem : undefined}
                          aria-current={active?.id === section ? "page" : undefined}
                          onClick={() => {
                            setSelected(section);
                            setChromeShortcut(false);
                            if (window.matchMedia?.(narrowQuery).matches) {
                              focusNext.current = "heading";
                              setNarrowDetail(true);
                            }
                          }}
                        >
                          <SectionIcon section={section} />
                          {label}
                          {showPreloadScope &&
                            (section === "git"
                              ? ` · ${settingsNavigation.globalPreload}`
                              : section === "environments"
                                ? ` · ${settingsNavigation.projectPreload}`
                                : "")}
                          <svg
                            className="settings-center-disclosure"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                          >
                            <path d="m9 6 6 6-6 6" />
                          </svg>
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            ))
          ) : (
            <p className="settings-center-empty" role="status">
              {settingsNavigation.noResults}
            </p>
          )}
        </nav>
      </div>
      <div ref={detail} className="settings-center-detail" data-detail={narrowDetail}>
        <button
          className="settings-center-back"
          type="button"
          onClick={() => {
            focusNext.current = "search";
            setNarrowDetail(false);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m14 6-6 6 6 6" />
          </svg>
          {settingsNavigation.back}
        </button>
        {active && (
          <div key={active.id} className="settings-center-content">
            {active.id === "extensions" ? (
              codex?.extensions
            ) : (
              <>
                <header>
                  <h2 tabIndex={-1} ref={heading}>
                    {active.label}
                  </h2>
                </header>
                <SettingsSection
                  section={active.id}
                  onNavigate={goToSection}
                  openChromeSettings={() => goToSection("browser", "chrome-bridge")}
                  returnToComputer={
                    chromeShortcut ? () => goToSection("computerUse", "chrome-manage") : undefined
                  }
                  appearance={appearance}
                  typography={typography}
                  projects={projects}
                  codex={codex}
                  windowShortcutPreference={windowShortcutPreference}
                  composerSubmitPreferenceEnabled={capabilities.composerSubmitPreferenceEnabled}
                />
              </>
            )}
            {active.id === "shortcuts" && capabilities.composerSubmitPreferenceEnabled && (
              <button
                type="button"
                className="settings-link-row"
                onClick={() => goToSection("composer")}
              >
                前往输入区
              </button>
            )}
            {active.id === "git" && capabilities.projects && (
              <button
                type="button"
                className="settings-link-row"
                onClick={() => goToSection("environments")}
              >
                查看项目 Git 预载设置
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

// Paths share the same 24px line-icon geometry as the existing settings controls.
const referenceIcons: Partial<Record<SettingsSectionId, string>> = {
  pets: "M8 14c1.5-2 2.5-3 4-3s2.5 1 4 3c2 2 2 5-1 5-1 0-2-1-3-1s-2 1-3 1c-3 0-3-3-1-5ZM6 9h.01M10 6h.01M14 6h.01M18 9h.01",
  configuration: "m12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6Zm-5 8 2 2-2 2m5 0h3",
  hooks: "M6 3v9a6 6 0 0 0 12 0V8l-4 4",
  codeReview: "M9 5H4v15h15v-5M8 12l3 3 9-10",
  browser:
    "M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V7a2.5 2.5 0 0 1 2.5-2.5ZM6.5 8h.1M9 8h.1",
  computerUse: "m4 4 15 5.5a1 1 0 0 1 0 1.9l-6.1 2.1-2.4 6a1 1 0 0 1-1.9 0L3.2 5a.8.8 0 0 1 .8-1Z",
  storage: "M3 7V5.5a2 2 0 0 1 2-2h4l2.5 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
  archived: "M3 4.5h18v4H3zM5 8.5v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-10m-10 4h6",
  mobile: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm3 15h4M9 7h6",
  worktrees: "M3 7h5c4 0 4 10 8 10h5m-5-5 5 5-5 5M3 17h5m4-9c1-2 2-3 4-3h5m-4-3 4 3-4 4",
};

function SectionIcon({ section }: { section: SettingsSectionId }) {
  if (section === "general") return <SettingsIcon />;
  const path = referenceIcons[section];
  if (path)
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={path} />
      </svg>
    );
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {section === "appearance" ? (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19" />
        </>
      ) : section === "notifications" ? (
        <path d="M18 8a6 6 0 0 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9Zm-8 12a2 2 0 0 0 4 0" />
      ) : section === "agents" ? (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5" />
        </>
      ) : section === "environments" ? (
        <>
          <rect x="3" y="4" width="18" height="15" rx="2" />
          <path d="m7 9 3 3-3 3m6 0h4" />
        </>
      ) : section === "projects" ? (
        <path d="M3 17V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      ) : section === "about" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5m0-8h.01" />
        </>
      ) : section === "git" ? (
        <>
          <circle cx="6" cy="5" r="2" />
          <circle cx="6" cy="19" r="2" />
          <circle cx="18" cy="6" r="2" />
          <path d="M6 7v10m0-3c0-5 12-1 12-6" />
        </>
      ) : section === "composer" ? (
        <path d="m13 18 6-6-3-3-6 6-.5 3.5L13 18ZM6 8h6M6 12h4M6 16h2M5 4h14a2 2 0 0 1 2 2v1m0 8v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
      ) : (
        <>
          <rect x="3" y="6" width="18" height="12" rx="2" />
          <path d="M7 10h.01M10.3 10h.01m3.4 0h.01M17 10h.01M7 14h.01M10 14h4m3 0h.01" />
        </>
      )}
    </svg>
  );
}
