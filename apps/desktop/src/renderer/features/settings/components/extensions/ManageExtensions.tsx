import { Notification } from "@renderer/features/app/components/Notification";
import { extensionMessages as labels } from "./extensionLocale";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ResourceChange } from "@shared/resources/resourceManagement";
import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { useResourceRevision } from "@renderer/features/composer/hooks/useResourceRevision";
import {
  publishResourceChange,
  resourceRevision,
} from "@renderer/services/composer/resourceEvents";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { MarketplaceDialog } from "./MarketplaceDialog";
import { useManagedCatalog } from "../../hooks/usePluginRead";
import "./manage-extensions.css";

const tabs = [
  { group: "plugins", label: labels.plugins, search: labels.searchPlugins },
  { group: "mcpServers", label: "MCP", search: labels.searchMcp },
  { group: "skills", label: labels.skills, search: labels.searchSkills },
  { group: "marketplaces", label: labels.markets, search: labels.searchMarkets },
] as const;
type Group = (typeof tabs)[number]["group"];
type ManagementWrite = { request: ResourceChange; workspacePath?: string };

export type ManageExtensionsProps = {
  workspacePath?: string;
  onBrowseDirectory: () => void;
  onOpenPlugin?: (pluginId: string, key: string) => void;
};

export function ManageExtensions({
  workspacePath,
  onBrowseDirectory,
  onOpenPlugin,
}: ManageExtensionsProps) {
  const id = useId();
  const add = useRef<HTMLDetailsElement>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const removedRowFocus = useRef<HTMLElement | null>(null);
  const pending = useRef(false);
  const currentWorkspace = useRef(workspacePath);
  const viewEpoch = useRef(0);
  const dispatchAuthority = useRef<(request: ResourceChange) => boolean>(() => false);
  const [group, setGroup] = useState<Group>("plugins");
  const [focusIndex, setFocusIndex] = useState(0);
  const [queries, setQueries] = useState<Partial<Record<Group, string>>>({});
  const [refresh, setRefresh] = useState<Partial<Record<Group, number>>>({});
  const [pendingWrite, setPendingWrite] = useState<ManagementWrite>();
  const [background, setBackground] = useState<{ revision: number; groups: Group[] }>();
  const [acknowledgedPlugin, setAcknowledgedPlugin] = useState<{
    key: string;
    enabled: boolean;
    revision: number;
    workspacePath?: string;
    expires: number;
  }>();
  const [failedWrite, setFailedWrite] = useState<ManagementWrite>();
  const [adding, setAdding] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{
    key: string;
    title: string;
    revision: number;
    opener: HTMLElement;
  }>();
  const revision = useResourceRevision();
  const backgroundGroups = background?.revision === revision ? background.groups : [];
  const readOptions = (tab: Group) => ({
    enabled: tab === group || backgroundGroups.includes(tab),
    retainDisplay: true,
  });
  const plugins = useManagedCatalog(
    "plugins",
    undefined,
    refresh.plugins ?? 0,
    readOptions("plugins"),
  );
  const mcpServers = useManagedCatalog(
    "mcpServers",
    undefined,
    refresh.mcpServers ?? 0,
    readOptions("mcpServers"),
  );
  const skills = useManagedCatalog(
    "skills",
    workspacePath,
    refresh.skills ?? 0,
    readOptions("skills"),
  );
  const marketplaces = useManagedCatalog(
    "marketplaces",
    undefined,
    refresh.marketplaces ?? 0,
    readOptions("marketplaces"),
  );
  const catalogs = { plugins, mcpServers, skills, marketplaces };
  const installed = plugins.catalog?.entries.filter((row) => row.installed);
  const current = catalogs[group];
  const query = queries[group] ?? "";
  const needle = query.trim().toLocaleLowerCase();
  const rows = (group === "plugins" ? installed : current.catalog?.entries)?.filter((row) =>
    [row.title, row.description, row.publisher, row.source]
      .join(" ")
      .toLocaleLowerCase()
      .includes(needle),
  );
  const active = tabs.find((tab) => tab.group === group)!;

  useLayoutEffect(() => {
    currentWorkspace.current = workspacePath;
    viewEpoch.current++;
  }, [workspacePath]);

  useLayoutEffect(() => {
    if (group !== "marketplaces") {
      removedRowFocus.current = null;
      return;
    }
    const opener = removedRowFocus.current;
    if (!opener || pendingWrite || !marketplaces.fresh) return;
    removedRowFocus.current = null;
    if (!opener.isConnected && document.activeElement === document.body) {
      document.getElementById(`${id}-tab-marketplaces`)?.focus({ preventScroll: true });
    }
  }, [group, id, marketplaces.fresh, pendingWrite]);

  useEffect(() => {
    if (
      acknowledgedPlugin &&
      (acknowledgedPlugin.revision !== revision ||
        acknowledgedPlugin.workspacePath !== workspacePath ||
        plugins.fresh ||
        plugins.error)
    ) {
      setAcknowledgedPlugin(undefined);
    }
  }, [acknowledgedPlugin, plugins.fresh, plugins.error, revision, workspacePath]);
  useEffect(() => {
    if (!acknowledgedPlugin) return;
    const timer = window.setTimeout(
      () => setAcknowledgedPlugin(undefined),
      Math.max(0, acknowledgedPlugin.expires - performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [acknowledgedPlugin]);

  const nextBackground =
    !current.loading && !backgroundGroups.some((tab) => catalogs[tab].loading)
      ? tabs.find((tab) => tab.group !== group && catalogs[tab.group].loading)?.group
      : undefined;
  useEffect(() => {
    if (!nextBackground) return;
    const timer = window.setTimeout(() => {
      if (resourceRevision() !== revision) return;
      setBackground((previous) => ({
        revision,
        groups: [...(previous?.revision === revision ? previous.groups : []), nextBackground],
      }));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [group, revision, nextBackground]);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = rtl ? -1 : 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = index - step;
        break;
      case "ArrowRight":
        next = index + step;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length].group;
    document.getElementById(`${id}-tab-${target}`)?.focus();
  }

  const writeDisabled = Boolean(pendingWrite) || !current.fresh;
  const verifiedToggle =
    group === "plugins" &&
    plugins.loading &&
    !plugins.error &&
    acknowledgedPlugin?.revision === revision &&
    acknowledgedPlugin.workspacePath === workspacePath &&
    acknowledgedPlugin.expires > performance.now() &&
    installed?.filter((row) => row.key === acknowledgedPlugin.key).length === 1 &&
    installed.some(
      (row) =>
        row.key === acknowledgedPlugin.key && (row.state === "enabled" || row.state === "disabled"),
    )
      ? acknowledgedPlugin
      : undefined;
  const removable =
    group === "marketplaces" &&
    marketplaces.fresh &&
    removeTarget?.revision === revision &&
    marketplaces.catalog?.entries.some((row) => row.key === removeTarget.key && row.canRemove);
  const appliesHere = (write?: ManagementWrite) =>
    write?.request.group === group && (group !== "skills" || write.workspacePath === workspacePath);

  function mayDispatch(request: ResourceChange) {
    if (resourceRevision() !== revision || request.group !== group) return false;
    if (current.fresh) {
      return (
        "key" in request &&
        current.catalog?.entries.some((row) => {
          if (row.key !== request.key) return false;
          if (request.action === "remove") return row.canRemove;
          if (request.action === "update") return row.canUpdate;
          return (
            (group !== "plugins" || row.installed) &&
            (request.action === "enable" ? row.state === "disabled" : row.state === "enabled")
          );
        }) === true
      );
    }
    return (
      request.group === "plugins" &&
      "key" in request &&
      verifiedToggle?.key === request.key &&
      verifiedToggle.expires > performance.now() &&
      request.action === (verifiedToggle.enabled ? "disable" : "enable")
    );
  }
  useLayoutEffect(() => {
    dispatchAuthority.current = mayDispatch;
    return () => {
      dispatchAuthority.current = () => false;
    };
  });

  async function change(request: ResourceChange) {
    if (pending.current || !mayDispatch(request)) return;
    const epoch = viewEpoch.current;
    pending.current = true;
    const write = { request, workspacePath };
    setPendingWrite(write);
    setFailedWrite(undefined);
    let submitted = false;
    try {
      const rpc = await getDesktopRpc();
      if (
        resourceRevision() !== revision ||
        viewEpoch.current !== epoch ||
        !dispatchAuthority.current(request)
      )
        return;
      submitted = true;
      await rpc.request.changeManagedResource(request, { maxRequestTime: 310_000 });
      // The host verifies effective state before acknowledging installed plugin toggles.
      if (
        resourceRevision() === revision &&
        viewEpoch.current === epoch &&
        currentWorkspace.current === workspacePath &&
        request.group === "plugins" &&
        (request.action === "enable" || request.action === "disable")
      ) {
        setAcknowledgedPlugin({
          key: request.key,
          enabled: request.action === "enable",
          revision: revision + 1,
          workspacePath,
          expires: performance.now() + 50_000,
        });
      }
    } catch {
      setAcknowledgedPlugin(undefined);
      setFailedWrite(write);
    } finally {
      if (submitted) publishResourceChange();
      pending.current = false;
      setPendingWrite(undefined);
    }
  }

  return (
    <section className="manage-extensions" aria-labelledby={`${id}-title`}>
      <header className="manage-extensions-header">
        <div>
          <h1 id={`${id}-title`} tabIndex={-1} data-settings-heading>
            {labels.plugins}
          </h1>
          <p>{labels.manage}</p>
        </div>
        <div className="manage-extensions-actions">
          <button type="button" onClick={onBrowseDirectory}>
            {labels.browse}
          </button>
          <details
            ref={add}
            className="manage-extensions-add"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                event.currentTarget.open = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !event.currentTarget.open) return;
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }}
          >
            <summary>
              {labels.add} <span className="manage-extensions-chevron" aria-hidden="true" />
            </summary>
            <div>
              <button
                type="button"
                onClick={() => {
                  if (add.current) {
                    add.current.open = false;
                    add.current.querySelector("summary")?.focus();
                  }
                  setAdding(true);
                }}
              >
                {labels.addMarket}
              </button>
            </div>
          </details>
        </div>
      </header>
      <div className="manage-extensions-toolbar">
        <div
          role="tablist"
          aria-label={labels.categories}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setFocusIndex(tabs.indexOf(active));
            }
          }}
        >
          {tabs.map((tab, index) => {
            const data = catalogs[tab.group];
            const count =
              tab.group === "plugins" ? installed?.length : data.catalog?.entries.length;
            return (
              <button
                key={tab.group}
                id={`${id}-tab-${tab.group}`}
                type="button"
                role="tab"
                aria-selected={group === tab.group}
                tabIndex={focusIndex === index ? 0 : -1}
                onFocus={() => setFocusIndex(index)}
                onKeyDown={(event) => moveTab(event, index)}
                onClick={() => {
                  if (tab.group !== group) {
                    viewEpoch.current++;
                    setAcknowledgedPlugin(undefined);
                    setGroup(tab.group);
                  }
                  setFocusIndex(index);
                }}
              >
                {tab.label}
                {count !== undefined && (
                  <span>
                    {count}
                    {data.catalog?.partial ? "+" : ""}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <label className="manage-extensions-search">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <input
            type="search"
            aria-label={active.search}
            placeholder={active.search}
            value={query}
            maxLength={256}
            onChange={(event) => setQueries({ ...queries, [group]: event.currentTarget.value })}
          />
        </label>
      </div>
      {adding && (
        <MarketplaceDialog onDismiss={() => setAdding(false)} onAdded={() => setAdding(false)} />
      )}
      <dialog
        className="manage-extensions-confirm"
        ref={removeDialog}
        aria-labelledby={`${id}-remove-title`}
        aria-describedby={`${id}-remove-description`}
        onClose={() => setRemoveTarget(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation();
        }}
      >
        <h2 id={`${id}-remove-title`}>{labels.confirm}</h2>
        <p id={`${id}-remove-description`}>{labels.removeDescription(removeTarget?.title ?? "")}</p>
        <div className="manage-extensions-actions">
          <button type="button" autoFocus onClick={() => removeDialog.current?.close()}>
            {labels.cancel}
          </button>
          <button
            type="button"
            disabled={writeDisabled || !removable}
            onClick={() => {
              if (!removeTarget || !removable || resourceRevision() !== revision) return;
              removedRowFocus.current = removeTarget.opener;
              removeDialog.current?.close();
              void change({ group: "marketplaces", key: removeTarget.key, action: "remove" });
            }}
          >
            {labels.remove}
          </button>
        </div>
      </dialog>
      {appliesHere(failedWrite) && (
        <Notification type="error" onClose={() => setFailedWrite(undefined)}>
          {labels.failed}
        </Notification>
      )}
      <div role="tabpanel" aria-labelledby={`${id}-tab-${group}`} tabIndex={0}>
        {current.error && (
          <>
            <Notification type="error">
              {current.catalog ? labels.stale : labels.unavailable}
            </Notification>
            <button
              type="button"
              onClick={() => {
                setAcknowledgedPlugin(undefined);
                setRefresh({ ...refresh, [group]: (refresh[group] ?? 0) + 1 });
              }}
            >
              {labels.retry}
            </button>
          </>
        )}
        {current.loading && !current.catalog && (
          <div role="status" aria-label={labels.loading}>
            <LoadingSkeleton
              scene={group === "mcpServers" ? "settings-list" : "extension-list"}
              label={labels.loading}
            />
          </div>
        )}
        {current.loading && current.catalog && (
          <span className="manage-extensions-refresh">
            <LoadingIndicator label={labels.refreshing} />
          </span>
        )}
        {current.catalog?.partial && <p role="status">{labels.partial}</p>}
        {rows?.length === 0 && (
          <p role="status" className="manage-extensions-empty">
            {group === "marketplaces" ? labels.noMarkets : needle ? labels.noMatches : labels.empty}
          </p>
        )}
        {!!rows?.length && (
          <ul className="manage-extensions-list">
            {rows.map((row) => {
              const open = group === "plugins" && row.canBrowse ? onOpenPlugin : undefined;
              const saving =
                pendingWrite &&
                appliesHere(pendingWrite) &&
                "key" in pendingWrite.request &&
                pendingWrite.request.key === row.key;
              const marketplace = group === "marketplaces";
              const toggle = !marketplace && (row.state === "enabled" || row.state === "disabled");
              const checked =
                verifiedToggle?.key === row.key ? verifiedToggle.enabled : row.state === "enabled";
              const toggleDisabled =
                Boolean(pendingWrite) || (!current.fresh && verifiedToggle?.key !== row.key);
              return (
                <li
                  key={row.key}
                  data-marketplace={marketplace || undefined}
                  data-saving={saving || undefined}
                >
                  {group !== "mcpServers" && (
                    <span className="manage-extensions-icon">
                      <ResourceIcon
                        kind={group === "skills" ? "skills" : "plugins"}
                        presentation={row.icon ? { icon: row.icon } : undefined}
                      />
                    </span>
                  )}
                  <div className="manage-extensions-copy">
                    <strong>{row.title}</strong>
                    {marketplace && row.pluginCount !== undefined && (
                      <span>{labels.count(row.pluginCount)}</span>
                    )}
                    <span>{row.description || row.source}</span>
                  </div>
                  {saving && <LoadingIndicator label={labels.saving} />}
                  {toggle && (
                    <label className="settings-center-switch settings-center-switch-row manage-extensions-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={row.title}
                        checked={checked}
                        aria-disabled={toggleDisabled}
                        onChange={(event) => {
                          if (!toggleDisabled) {
                            void change({
                              group,
                              key: row.key,
                              action: event.currentTarget.checked ? "enable" : "disable",
                            });
                          }
                        }}
                      />
                      <span className="settings-center-switch-track" aria-hidden="true" />
                    </label>
                  )}
                  {row.state === "blocked" && (
                    <span className="manage-extensions-status">{labels.policy}</span>
                  )}
                  {open && (
                    <button
                      type="button"
                      className="manage-extensions-drill"
                      aria-label={labels.details(row.title)}
                      aria-disabled={!current.fresh}
                      onClick={() => {
                        if (current.fresh && resourceRevision() === revision)
                          open(row.source, row.key);
                      }}
                    >
                      <span className="manage-extensions-chevron" aria-hidden="true" />
                    </button>
                  )}
                  {marketplace && row.canUpdate && (
                    <button
                      type="button"
                      className="manage-extensions-upgrade"
                      aria-label={labels.upgradeName(row.title)}
                      aria-disabled={writeDisabled}
                      onClick={() => {
                        if (!writeDisabled)
                          void change({ group: "marketplaces", key: row.key, action: "update" });
                      }}
                    >
                      {labels.upgrade}
                    </button>
                  )}
                  {marketplace && row.canRemove && (
                    <button
                      type="button"
                      aria-label={labels.removeName(row.title)}
                      aria-disabled={writeDisabled}
                      onClick={(event) => {
                        if (writeDisabled || resourceRevision() !== revision) return;
                        setRemoveTarget({
                          key: row.key,
                          title: row.title,
                          revision,
                          opener: event.currentTarget,
                        });
                        removeDialog.current?.showModal();
                      }}
                    >
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7" />
                      </svg>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
