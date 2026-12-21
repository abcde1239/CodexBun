import { Notification } from "@renderer/features/app/components/Notification";
import { useId, useRef, useState } from "react";
import type {
  ManagedResource,
  ResourceAction,
  ResourceGroup,
} from "@shared/resources/resourceManagement";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { useManagedCatalog } from "../../hooks/usePluginRead";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { resourceListName } from "./resourcePresentation";
import { toolsMessages } from "./toolsLocale";
import "./resource-settings.css";

const toolGroups = [
  {
    value: "tools",
    label: toolsMessages.builtInTools,
    scope: toolsMessages.localAppScope,
    effect: toolsMessages.builtInEffect,
  },
  {
    value: "mcpServers",
    label: toolsMessages.mcpServers,
    scope: toolsMessages.userConfigScope,
    effect: toolsMessages.mcpServerEffect,
  },
  {
    value: "mcpTools",
    label: toolsMessages.mcpTools,
    scope: toolsMessages.userConfigScope,
    effect: toolsMessages.mcpToolEffect,
  },
] as const;
const fallbackGroups = [
  { value: "plugins", label: toolsMessages.plugins, scope: toolsMessages.userConfigScope },
  { value: "market", label: toolsMessages.market, scope: toolsMessages.userConfigScope },
  { value: "skills", label: toolsMessages.skills, scope: toolsMessages.workspaceScope },
] as const;
type ResourceSettingsProps = { workspacePath?: string; toolsOnly?: boolean };
export function ResourceSettings({ workspacePath, toolsOnly }: ResourceSettingsProps) {
  const [panel, setPanel] = useState<"initial" | "open" | "closed">("initial");
  const open = panel === "open";
  const id = useId();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function write(group: ResourceGroup, key: string, action: ResourceAction) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeManagedResource({ group, key, action }, { maxRequestTime: 310_000 });
      return true;
    } finally {
      publishResourceChange();
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="settings-center-section resource-settings">
      <div className="resource-settings-header">
        <h3>{toolsOnly ? toolsMessages.toolsHeading : toolsMessages.resourcesHeading}</h3>
        <button
          type="button"
          className="settings-center-action"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setPanel(open ? "closed" : "open")}
        >
          {open ? toolsMessages.collapseManagement : toolsMessages.manage}
        </button>
      </div>
      {/* Keep selection and write feedback on collapse; stop reads while hidden. */}
      <div id={id} hidden={!open}>
        {panel !== "initial" && (
          <ResourceCatalog
            key={JSON.stringify([workspacePath, toolsOnly])}
            workspacePath={workspacePath}
            toolsOnly={toolsOnly}
            open={open}
            write={write}
            busy={busy}
          />
        )}
      </div>
    </section>
  );
}

type CatalogWrite = (group: ResourceGroup, key: string, action: ResourceAction) => Promise<boolean>;
function ResourceCatalog({
  workspacePath,
  toolsOnly,
  open,
  busy,
  write,
}: ResourceSettingsProps & {
  open: boolean;
  busy: boolean;
  write: CatalogWrite;
}) {
  const groups = toolsOnly ? toolGroups : [...fallbackGroups, ...toolGroups];
  const [selected, setSelected] = useState<ResourceGroup>(groups[0].value);
  const [queries, setQueries] = useState<Partial<Record<ResourceGroup, string>>>({});
  const name = useId();
  const group = groups.find(({ value }) => value === selected) ?? groups[0];

  return (
    <>
      <fieldset className="resource-segments">
        <legend className="chat-sr-only">{toolsMessages.category}</legend>
        {groups.map(({ value, label }) => (
          <label key={value}>
            <input
              className="chat-sr-only"
              type="radio"
              name={name}
              checked={value === group.value}
              onChange={() => setSelected(value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <ResourceRows
        key={group.value}
        group={group}
        workspacePath={workspacePath}
        query={queries[group.value] ?? ""}
        setQuery={(query) => setQueries((all) => ({ ...all, [group.value]: query }))}
        write={write}
        busy={busy}
        open={open}
      />
    </>
  );
}

function ResourceRows({
  group,
  workspacePath,
  query,
  setQuery,
  write,
  busy,
  open,
}: {
  group: (typeof toolGroups)[number] | (typeof fallbackGroups)[number];
  workspacePath?: string;
  query: string;
  setQuery: (query: string) => void;
  write: CatalogWrite;
  busy: boolean;
  open: boolean;
}) {
  const [refresh, reload] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: true }>();
  const [expanded, setExpanded] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const { catalog, loading, error } = useManagedCatalog(group.value, workspacePath, refresh, {
    retainDisplay: true,
    enabled: open,
  });
  const needle = query.trim().toLocaleLowerCase();
  const rows = catalog?.entries
    .map((row, index) => ({
      row,
      label: resourceListName(row.title, toolsMessages.fallbackName(group.label, index + 1)),
    }))
    .filter(({ row, label }) =>
      [label, row.title, row.description, row.source, row.provider]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
    );
  const unique = new Map<string, number>();
  for (const { key } of catalog?.entries ?? []) unique.set(key, (unique.get(key) ?? 0) + 1);
  const canWrite = open && !busy && !loading && !error;
  async function change(row: ManagedResource, action: ResourceAction) {
    if (!canWrite || unique.get(row.key) !== 1) return;
    setNotice({ text: action === "install" ? toolsMessages.installing : toolsMessages.saving });
    try {
      if (!(await write(group.value, row.key, action))) return;
      setNotice({ text: toolsMessages.saved });
    } catch {
      setNotice({ text: toolsMessages.saveError, error: true });
    }
  }

  return (
    <div className="resource-panel">
      <div className="resource-controls">
        <search className="resource-search" aria-label={group.label}>
          <input
            ref={search}
            type="search"
            aria-label={toolsMessages.search}
            placeholder={toolsMessages.search}
            value={query}
            maxLength={256}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={toolsMessages.clearSearch}
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </search>
        <SettingsIconButton
          disabled={busy || loading}
          onClick={() => {
            setNotice(undefined);
            reload((n) => n + 1);
          }}
          label={toolsMessages.refresh}
          icon="refresh"
        />
      </div>
      {notice?.error ? (
        <Notification type="error" onClose={() => setNotice(undefined)}>
          {notice.text}
        </Notification>
      ) : (
        notice && (
          <p className="resource-feedback" role="status">
            {notice.text}
          </p>
        )
      )}
      {loading && catalog && <LoadingIndicator label={toolsMessages.refreshing} />}
      {error && (
        <p className="resource-feedback" role="alert">
          {catalog ? toolsMessages.refreshError : toolsMessages.readError}
        </p>
      )}
      {!catalog && !error && (
        <div role="status" aria-label={toolsMessages.loading}>
          <LoadingSkeleton scene="settings-list" label={toolsMessages.loading} />
        </div>
      )}
      {catalog?.partial && !error && (
        <p className="resource-feedback" role="status">
          {toolsMessages.partial}
        </p>
      )}
      {catalog && !rows?.length && (
        <p className="resource-feedback" role="status">
          {needle ? toolsMessages.noMatches : toolsMessages.empty}
        </p>
      )}
      {rows?.length ? (
        <ul className="resource-list" role="list">
          {rows.map(({ row, label }, index) => {
            const writable = unique.get(row.key) === 1;
            const id = writable ? row.key : JSON.stringify([row.key, index]);
            return (
              <ResourceRow
                key={id}
                row={row}
                label={label}
                group={group}
                expanded={expanded === id}
                toggle={() => setExpanded(expanded === id ? undefined : id)}
                writable={writable}
                disabled={!canWrite}
                change={(action) => void change(row, action)}
              />
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ResourceRow({
  row,
  label,
  group,
  expanded,
  toggle,
  writable,
  disabled,
  change,
}: {
  row: ManagedResource;
  label: string;
  group: (typeof toolGroups)[number] | (typeof fallbackGroups)[number];
  expanded: boolean;
  toggle: () => void;
  writable: boolean;
  disabled: boolean;
  change: (action: ResourceAction) => void;
}) {
  const id = useId();
  const blocked = row.state === "blocked" || row.availability === "blocked" || !writable;
  const toggleable = !blocked && (row.state === "enabled" || row.state === "disabled");
  const enabled = row.enabled ?? (toggleable ? row.state === "enabled" : undefined);
  const availability = row.availability
    ? toolsMessages.availability[row.availability]
    : toolsMessages.availability.unknown;
  const technical = row.kind === "host-tool" && row.owner === "host" ? row.description : undefined;
  return (
    <li className="resource-entry" data-expanded={expanded}>
      <div className="resource-entry-head">
        <button
          type="button"
          className="resource-disclosure"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={toggle}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m6 4 4 4-4 4" />
          </svg>
          <strong>
            <bdi>{label}</bdi>
          </strong>
        </button>
        <div className="resource-entry-action">
          {toggleable ? (
            <>
              {row.availability === "unavailable" && <small>{toolsMessages.unavailable}</small>}
              <label className="settings-center-switch-row resource-switch">
                <span className="settings-center-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={label}
                    aria-description={toolsMessages.scopeDescription(group.scope)}
                    checked={Boolean(enabled)}
                    disabled={disabled}
                    onChange={(event) => change(event.currentTarget.checked ? "enable" : "disable")}
                  />
                  <span className="settings-center-switch-track" aria-hidden="true" />
                </span>
              </label>
            </>
          ) : blocked ? (
            <small>{toolsMessages.readOnly}</small>
          ) : (group.value === "market" || group.value === "plugins") &&
            row.state === "available" ? (
            <button
              type="button"
              className="settings-center-action"
              disabled={disabled}
              onClick={() => change("install")}
              aria-label={toolsMessages.installResource(label)}
            >
              {toolsMessages.install}
            </button>
          ) : row.availability === "unavailable" ? (
            <small>{toolsMessages.unavailable}</small>
          ) : null}
        </div>
      </div>
      <div className="resource-entry-detail" id={id} hidden={!expanded}>
        {expanded && (
          <dl>
            {label !== row.title && row.title && (
              <div>
                <dt>{toolsMessages.catalogName}</dt>
                <dd>
                  <bdi>{row.title}</bdi>
                </dd>
              </div>
            )}
            {row.source && (
              <div>
                <dt>{toolsMessages.source}</dt>
                <dd>
                  {row.source}
                  {row.sourceType ? ` · ${toolsMessages.sources[row.sourceType]}` : ""}
                </dd>
              </div>
            )}
            {row.provider && (
              <div>
                <dt>{toolsMessages.provider}</dt>
                <dd>{row.provider}</dd>
              </div>
            )}
            {technical && (
              <div>
                <dt>{toolsMessages.technicalName}</dt>
                <dd>
                  <code>{technical}</code>
                </dd>
              </div>
            )}
            <div>
              <dt>{toolsMessages.scope}</dt>
              <dd>{group.scope}</dd>
            </div>
            {!toggleable && enabled !== undefined && (
              <div>
                <dt>{toolsMessages.configuredState}</dt>
                <dd>{enabled ? toolsMessages.enabled : toolsMessages.disabled}</dd>
              </div>
            )}
            <div>
              <dt>{toolsMessages.availabilityState}</dt>
              <dd>{availability}</dd>
            </div>
            {row.description && row.description !== technical && (
              <div>
                <dt>{toolsMessages.description}</dt>
                <dd>{row.description}</dd>
              </div>
            )}
            {"effect" in group && (
              <div>
                <dt>{toolsMessages.effect}</dt>
                <dd>{group.effect}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}
