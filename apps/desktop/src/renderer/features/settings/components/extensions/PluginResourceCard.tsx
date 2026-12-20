import type { ReactNode } from "react";
import type { ManagedResource, ResourceAction } from "@shared/resources/resourceManagement";
import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import type { View } from "../../state/pluginNavigation";
import { pluginListDescription } from "./resourcePresentation";
import { pluginMessages } from "./pluginLocale";

const { actions: copy } = pluginMessages;

export function PluginResourceIcon({
  row,
  skill = false,
}: {
  row: ManagedResource;
  skill?: boolean;
}) {
  return (
    <span className="plugin-icon">
      <ResourceIcon
        kind={skill ? "skills" : "plugins"}
        presentation={row.icon ? { icon: row.icon } : undefined}
      />
    </span>
  );
}

export function ResourceCard({
  row,
  label,
  facts,
  view,
  busy,
  act,
  open,
  manage,
  usePrompt,
}: {
  row: ManagedResource;
  label: string;
  facts?: ReactNode;
  view: View;
  busy: boolean;
  act: (action: ResourceAction) => void;
  open?: (target: HTMLElement) => void;
  manage?: () => void;
  usePrompt?: (prompt: string, source: string) => void;
}) {
  const { starterPrompt } = row;
  const description =
    view === "market" || view === "plugins" ? pluginListDescription(row.description) : undefined;
  const tryPlugin =
    row.installed && row.state === "enabled" && starterPrompt && usePrompt
      ? () => usePrompt(starterPrompt, row.source)
      : undefined;
  return (
    <article data-navigable={Boolean(open)}>
      <PluginResourceIcon row={row} skill={view === "skills"} />
      <div className="plugin-copy">
        <h3>
          {open ? (
            <button
              type="button"
              className="plugin-card-link"
              data-plugin-card-key={row.key}
              onClick={(event) => open(event.currentTarget)}
            >
              <bdi>{label}</bdi>
            </button>
          ) : (
            <bdi>{label}</bdi>
          )}
        </h3>
        {description && (
          <p className="plugin-summary" dir="auto">
            {description}
          </p>
        )}
        {facts}
        {row.state === "disabled" && <small>{copy.disabled}</small>}
      </div>
      <ResourceActions
        row={row}
        label={label}
        busy={busy}
        act={act}
        manage={manage}
        tryPlugin={tryPlugin}
      />
    </article>
  );
}

export function ResourceActions({
  row,
  label,
  busy,
  act,
  detail = false,
  manage,
  tryPlugin,
}: {
  row: ManagedResource;
  label: string;
  busy: boolean;
  act: (action: ResourceAction) => void;
  detail?: boolean;
  manage?: () => void;
  tryPlugin?: () => void;
}) {
  const actions: ResourceAction[] = manage ? [] : [row.state === "enabled" ? "disable" : "enable"];
  if (row.canUpdate) actions.push("update");
  if (row.installed) actions.push("uninstall");
  function closeMenu(button: HTMLButtonElement) {
    const menu = button.closest("details");
    if (!menu) return;
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }
  return (
    <div className="plugin-card-action">
      {row.state === "blocked" ? (
        <small>{copy.restrictedByPolicy}</small>
      ) : row.state === "available" ? (
        <button
          type="button"
          className={detail ? "plugin-add" : "plugin-install"}
          aria-label={copy.installLabel(label)}
          title={copy.installLabel(label)}
          disabled={busy}
          onClick={() => act("install")}
        >
          {detail ? (
            copy.installPlugin
          ) : (
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
            >
              <path d="M8 1v14M1 8h14" />
            </svg>
          )}
        </button>
      ) : (
        <details
          className={manage ? "plugin-actions plugin-gallery-actions" : "plugin-actions"}
          name="plugin-actions"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && e.currentTarget.open) {
              e.stopPropagation();
              e.currentTarget.open = false;
              e.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary aria-label={copy.manageLabel(label)} title={copy.manageLabel(label)}>
            •••
          </summary>
          <div>
            {tryPlugin && (
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  closeMenu(event.currentTarget);
                  tryPlugin();
                }}
              >
                {copy.tryNow}
              </button>
            )}
            {manage && (
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  closeMenu(event.currentTarget);
                  manage();
                }}
              >
                {copy.settings}
              </button>
            )}
            {actions.map((action) => (
              <button
                key={action}
                type="button"
                disabled={busy}
                className={manage && action === "uninstall" ? "plugin-gallery-remove" : undefined}
                onClick={(event) => {
                  closeMenu(event.currentTarget);
                  act(action);
                }}
              >
                {copy.labels[action]}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
