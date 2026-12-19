import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import {
  createPluginHistory,
  marketHome,
  type View,
  type GallerySource,
  type PluginLocation,
  type PluginPageHandle,
  type PluginPageNavigation,
} from "../../state/pluginNavigation";
import { PluginDetails, type OpenPluginSkill } from "./PluginDetails";
import { MarketplaceDialog } from "./MarketplaceDialog";
import { useSettingsFocus } from "../controls/useSettingsFocus";
import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import type {
  ManagedResource,
  ResourceChange,
  ResourceAction,
} from "@shared/resources/resourceManagement";
import { listManagedResources } from "@renderer/services/composer/managedResources";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { resourceListName } from "./resourcePresentation";
import "./plugin-page.css";
import { useManagedCatalog } from "../../hooks/usePluginRead";

import {
  PluginResourceIcon,
  ResourceActions,
  ResourceCard,
  resourceActionLabels,
} from "./PluginResourceCard";

const views = {
  market: { label: "发现插件", search: "搜索插件", empty: "目录中暂无条目。", item: "插件" },
  plugins: { label: "已安装", search: "搜索已安装目录", empty: "暂无已安装插件。", item: "插件" },
  skills: { label: "技能", search: "搜索技能", empty: "当前工作区暂无技能。", item: "技能" },
  mcpServers: {
    label: "MCP 服务",
    search: "搜索 MCP 服务",
    empty: "当前配置暂无 MCP 服务。",
    item: "MCP 服务",
  },
} satisfies Record<View, { label: string; search: string; empty: string; item: string }>;

function catalogueNames(rows: ManagedResource[], view: View) {
  return new Map(
    rows.map((row, index) => [
      row,
      resourceListName(row.title, `${views[view].item} ${index + 1}`),
    ]),
  );
}

function PluginFacts({
  row,
  label,
  server,
  includeDescription,
}: {
  row: ManagedResource;
  label: string;
  server?: boolean;
  includeDescription?: boolean;
}) {
  return (
    <details className="plugin-facts">
      <summary>{server || includeDescription ? "详情" : "插件信息"}</summary>
      <dl>
        {label !== row.title && row.title && (
          <div>
            <dt>目录名称</dt>
            <dd>
              <bdi>{row.title}</bdi>
            </dd>
          </div>
        )}
        {row.publisher && (
          <div>
            <dt>发布者</dt>
            <dd>
              <bdi>{row.publisher}</bdi>
            </dd>
          </div>
        )}
        {row.source && (
          <div>
            <dt>来源</dt>
            <dd>
              <bdi>{row.source}</bdi>
            </dd>
          </div>
        )}
        {row.provider && row.provider !== row.source && (
          <div>
            <dt>提供者</dt>
            <dd>
              <bdi>{row.provider}</bdi>
            </dd>
          </div>
        )}
        {includeDescription && row.description && (
          <div>
            <dt>说明</dt>
            <dd dir="auto">{row.description}</dd>
          </div>
        )}
        {server && (
          <div>
            <dt>设置范围</dt>
            <dd>当前 Codex 用户配置。开启不代表服务已连接。</dd>
          </div>
        )}
      </dl>
      {row.canBrowse && !server && !includeDescription && (
        <p className="plugin-detail-capability-note">目录未提供此插件的工具明细。</p>
      )}
    </details>
  );
}

function GallerySkeleton({ sidebar = false }: { sidebar?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={sidebar ? "plugin-sidebar-skeleton" : "plugin-grid plugin-gallery-skeleton"}
    >
      {Array.from({ length: sidebar ? 4 : 6 }, (_, i) => (
        <div key={i} aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

function SearchGlyph() {
  return (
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
  );
}

export function PluginPage({
  ref,
  workspacePath,
  initialPluginId,
  sidebarCollapsed = false,
  renderManagement,
  onManagementChange,
  initialNavigation,
  onBack,
  onForwardAvailabilityChange,
  onOpenSkill,
  onUsePrompt,
}: {
  ref?: Ref<PluginPageHandle>;
  workspacePath?: string;
  initialPluginId?: string;
  sidebarCollapsed?: boolean;
  onManagementChange?: (active: boolean) => void;
  renderManagement?: (actions: {
    browse: () => void;
    open: (pluginId: string, key: string) => void;
    back: () => void;
  }) => import("react").ReactNode;
  initialNavigation?: PluginPageNavigation;
  onBack: () => void;
  onForwardAvailabilityChange?: (available: boolean) => void;
  onOpenSkill?: OpenPluginSkill;
  onUsePrompt?: (prompt: string, pluginId?: string) => void;
}) {
  const [location, setLocation] = useState<PluginLocation>(
    initialNavigation?.current ??
      (initialPluginId ? { ...marketHome, view: "plugins", plugin: initialPluginId } : marketHome),
  );
  const { view, query, source: gallerySource, plugin: selected, key: selectedKey } = location;
  const [installedQuery, setInstalledQuery] = useState(initialNavigation?.installedQuery ?? "");
  const [railSearching, setRailSearching] = useState(
    initialNavigation?.railSearching ?? Boolean(initialNavigation?.installedQuery),
  );
  const railSearchId = useId();
  const railSearch = useRef<HTMLInputElement>(null);
  const railSearchToggle = useRef<HTMLButtonElement>(null);
  const gallerySearch = useRef<HTMLInputElement>(null);
  const manageButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (railSearching) railSearch.current?.focus();
  }, [railSearching]);
  const [history] = useState(() => createPluginHistory(initialNavigation));
  const locationRevision = useRef(0);
  const [adding, setAdding] = useState(false);
  const addMenu = useRef<HTMLDetailsElement>(null);
  const [refresh, setRefresh] = useState(0);
  const [installedRefresh, setInstalledRefresh] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const opener = useRef<{ element: HTMLElement; key: string }>(undefined);
  const restoreGallery = useRef<"returning" | "loading">(
    initialNavigation ? "returning" : undefined,
  );
  const detailOpen = Boolean(selected || selectedKey);
  const managementOpen = location.management === true && Boolean(renderManagement);
  const copy = views[view];
  const installed = useManagedCatalog("plugins", undefined, installedRefresh, {
    enabled: !managementOpen,
    retainDisplay: true,
  });
  const other = useManagedCatalog(
    view === "plugins" ? null : view,
    view === "skills" ? workspacePath : undefined,
    refresh,
    { enabled: !managementOpen, retainDisplay: true },
  );
  const result = view === "plugins" ? installed : other;
  const mine = installed.catalog?.entries.filter((row) => row.installed) ?? [];
  const installedNames = catalogueNames(mine, "plugins");
  const entries = view === "plugins" ? mine : (result.catalog?.entries ?? []);
  const names = view === "plugins" ? installedNames : catalogueNames(entries, view);
  const installedNeedle = installedQuery.trim().toLocaleLowerCase();
  const installedRows = mine.filter((row) =>
    [installedNames.get(row), row.title, row.source]
      .join(" ")
      .toLocaleLowerCase()
      .includes(installedNeedle),
  );
  const detailRows = selectedKey
    ? (result?.catalog?.entries ?? []).filter((row) => row.key === selectedKey)
    : selected
      ? mine.filter((row) => row.source === selected)
      : [];
  const detail = detailRows.length === 1 ? detailRows[0] : undefined;
  const detailName = detail ? (names.get(detail) ?? "插件详情") : "插件详情";
  useLayoutEffect(() => {
    onManagementChange?.(managementOpen);
    return () => onManagementChange?.(false);
  }, [managementOpen, onManagementChange]);
  const catalogPending = result.loading && !result.catalog;
  const installedPending = installed.loading && !installed.catalog;
  const prepareSkills = () => {
    if (view !== "skills") void listManagedResources("skills", workspacePath).catch(() => {});
  };
  const canGoForward = history.canGoForward();
  useLayoutEffect(() => {
    onForwardAvailabilityChange?.(canGoForward);
  }, [canGoForward, onForwardAvailabilityChange]);
  useLayoutEffect(() => {
    if (!restoreGallery.current) title.current?.focus({ preventScroll: true });
  }, [detailOpen, selected, selectedKey, view]);
  useLayoutEffect(() => {
    const restoring = restoreGallery.current;
    if (!restoring) return;
    if (catalogPending) {
      if (restoring === "returning") title.current?.focus({ preventScroll: true });
      restoreGallery.current = "loading";
      return;
    }
    restoreGallery.current = undefined;
    if (scroll.current) scroll.current.scrollTop = location.scrollTop;
    if (restoring === "loading" && document.activeElement !== title.current) return;
    const target = opener.current;
    const replacement = Array.from(
      scroll.current?.querySelectorAll<HTMLButtonElement>("[data-plugin-card-key]") ?? [],
    ).find((button) => button.dataset.pluginCardKey === location.focusKey);
    (target?.key === location.focusKey && target?.element.isConnected
      ? target.element
      : location.focusKey === "manage-extensions"
        ? (manageButton.current ?? title.current)
        : (replacement ?? title.current)
    )?.focus({
      preventScroll: true,
    });
  }, [catalogPending, location, detailOpen, selected, selectedKey, view]);
  const needle = query.trim().toLocaleLowerCase();
  const rows = entries.filter(
    (row) =>
      (view !== "market" || Boolean(needle) || (row.origin ?? "public") === gallerySource) &&
      [names.get(row), row.title, row.description, row.source, row.provider, row.category]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
  );
  const sections = new Map<string, ManagedResource[]>();
  for (const row of rows) {
    const group =
      view === "mcpServers" || view === "skills" || (view === "market" && needle)
        ? ""
        : resourceListName(row.category ?? "", "其他插件");
    const list = sections.get(group);
    if (list) list.push(row);
    else sections.set(group, [row]);
  }
  function snapshot(): PluginLocation {
    return {
      ...location,
      scrollTop: restoreGallery.current ? location.scrollTop : (scroll.current?.scrollTop ?? 0),
    };
  }
  function restore(next: PluginLocation) {
    locationRevision.current++;
    history.endSearch();
    restoreGallery.current = "returning";
    setLocation(next);
    setAdding(false);
    if (addMenu.current) addMenu.current.open = false;
    setMessage("");
  }
  function visit(next: PluginLocation, from = snapshot()) {
    history.visit(from);
    restore(next);
  }
  function setQuery(query: string) {
    if (query === location.query) return;
    history.search(snapshot(), query);
    if (scroll.current) scroll.current.scrollTop = 0;
    locationRevision.current++;
    setLocation({ ...location, query, focusKey: undefined, scrollTop: 0 });
  }
  function setGallerySource(source: GallerySource) {
    if (source !== gallerySource) visit({ ...marketHome, source });
  }
  function show(next: View) {
    if (next === view && !detailOpen && !managementOpen) return;
    visit(history.lastList(next) ?? { ...marketHome, view: next });
  }
  function resetGallery() {
    if (view === "market" && !detailOpen && !managementOpen && !query && gallerySource === "public")
      return;
    visit(marketHome);
  }
  function openManagement() {
    const from = snapshot();
    visit(
      { ...from, management: true, plugin: "", key: "", focusKey: undefined },
      { ...from, focusKey: "manage-extensions" },
    );
  }
  function openDetail(next: "market" | "plugins", row: ManagedResource, target: HTMLElement) {
    if (selectedKey === row.key && view === next) return;
    opener.current = { element: target, key: row.key };
    visit(
      { ...marketHome, view: next, plugin: row.source, key: row.key },
      { ...snapshot(), focusKey: row.key },
    );
  }
  function lastGallery() {
    if (view === "market" && !detailOpen && !managementOpen) return snapshot();
    return history.lastList("market") ?? marketHome;
  }
  function lastPluginList() {
    const previous = history.lastList();
    return previous && (previous.view === "market" || previous.view === "plugins")
      ? previous
      : lastGallery();
  }
  function goToGalleryBreadcrumb() {
    visit(lastPluginList());
  }
  function goBack() {
    if (adding || addMenu.current?.open) {
      setAdding(false);
      if (addMenu.current) addMenu.current.open = false;
      addMenu.current?.querySelector("summary")?.focus();
      return true;
    }
    const previous = history.goBack(snapshot);
    if (!previous) return false;
    restore(previous);
    return true;
  }
  function goForward() {
    const next = history.goForward(snapshot);
    if (!next) return false;
    restore(next);
    return true;
  }
  useImperativeHandle(ref, () => ({
    goBack,
    goForward,
    openGallery: resetGallery,
    snapshotNavigation: (galleryOnly) =>
      galleryOnly
        ? {
            current: lastGallery(),
            installedQuery: "",
            railSearching: false,
            back: [],
            forward: [],
          }
        : {
            current: snapshot(),
            installedQuery,
            railSearching,
            ...history.snapshot(),
          },
  }));
  function refreshCatalog() {
    setMessage("");
    if (view === "plugins") setInstalledRefresh((n) => n + 1);
    else setRefresh((n) => n + 1);
  }
  async function change(change: Extract<ResourceChange, { action: ResourceAction }>, name: string) {
    if (pending.current) return;
    const activeControl = document.activeElement;
    let revision = locationRevision.current;
    const stillAtOrigin = () => revision === locationRevision.current;
    pending.current = true;
    setBusy(true);
    setMessage("正在" + resourceActionLabels[change.action] + "…");
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeManagedResource(change, { maxRequestTime: 310_000 });
      if (stillAtOrigin()) {
        if (change.action === "uninstall") {
          restore({ ...marketHome, view, source: gallerySource });
          revision = locationRevision.current;
        }
        setMessage(name + " · " + resourceActionLabels[change.action] + "成功");
      }
    } catch {
      if (stillAtOrigin()) {
        setMessage(resourceActionLabels[change.action] + "失败，请重试。");
      }
    } finally {
      if (
        stillAtOrigin() &&
        activeControl === document.activeElement &&
        scroll.current?.contains(activeControl)
      ) {
        title.current?.focus({ preventScroll: true });
      }
      publishResourceChange();
      pending.current = false;
      setBusy(false);
    }
  }
  const focusRoot = useSettingsFocus(!managementOpen);
  if (managementOpen && renderManagement) {
    return renderManagement({
      browse: () => visit(lastGallery()),
      open: (plugin, key) => visit({ ...marketHome, view: "plugins", plugin, key }),
      back: () => {
        if (!goBack()) onBack();
      },
    });
  }
  return (
    <section
      aria-label="自定义"
      ref={focusRoot}
      className="plugin-page"
      data-sidebar-collapsed={sidebarCollapsed}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.repeat && !e.nativeEvent.isComposing && !e.defaultPrevented) {
          e.stopPropagation();
          if (!goBack()) onBack();
        }
      }}
    >
      <aside className="plugin-sidebar" id="plugin-sidebar" hidden={sidebarCollapsed}>
        <div className="plugin-rail-heading">
          <h2>自定义</h2>
          <button
            ref={railSearchToggle}
            type="button"
            aria-label="搜索已安装插件"
            aria-expanded={railSearching}
            aria-controls={railSearchId}
            onClick={() => {
              if (railSearching) setInstalledQuery("");
              setRailSearching(!railSearching);
            }}
          >
            <SearchGlyph />
          </button>
        </div>
        <div
          className="plugin-search plugin-rail-search"
          role="search"
          aria-label="已安装插件"
          id={railSearchId}
          hidden={!railSearching}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setInstalledQuery("");
            setRailSearching(false);
            railSearchToggle.current?.focus();
          }}
        >
          <SearchGlyph />
          <input
            ref={railSearch}
            type="search"
            aria-label="搜索已安装插件"
            placeholder="搜索已安装插件"
            value={installedQuery}
            onChange={(event) => setInstalledQuery(event.target.value)}
          />
          {installedQuery && (
            <button
              type="button"
              aria-label="清除已安装插件搜索"
              onClick={() => {
                setInstalledQuery("");
                railSearch.current?.focus();
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </div>
        <nav className="plugin-rail-nav" aria-label="自定义">
          {(Object.keys(views) as View[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-current={view === name && !detailOpen ? "page" : undefined}
              onPointerEnter={name === "skills" ? prepareSkills : undefined}
              onFocus={name === "skills" ? prepareSkills : undefined}
              onClick={() => show(name)}
            >
              <ResourceIcon kind={name === "skills" ? "skills" : "plugins"} />
              {views[name].label}
            </button>
          ))}
        </nav>
        <div className="plugin-installed">
          <h3>已安装快捷方式</h3>
          <span className="chat-sr-only" role="status">
            {installedPending ? "正在读取已安装插件" : ""}
          </span>
          {installedRows.map((row) => (
            <button
              type="button"
              key={row.key}
              aria-current={
                (selectedKey ? selectedKey === row.key : detail === row) ? "page" : undefined
              }
              onClick={(event) => openDetail("plugins", row, event.currentTarget)}
            >
              <PluginResourceIcon row={row} />
              <bdi>{installedNames.get(row)}</bdi>
            </button>
          ))}
          {installedPending ? (
            <GallerySkeleton sidebar />
          ) : !installed.catalog ? (
            <small>
              已安装列表暂不可用。
              {!installed.loading && (
                <button type="button" onClick={() => setInstalledRefresh((n) => n + 1)}>
                  重试已安装列表
                </button>
              )}
            </small>
          ) : !mine.length ? (
            <small>暂无已安装插件</small>
          ) : !installedRows.length ? (
            <small role="status">没有匹配的已安装插件。</small>
          ) : null}
        </div>
      </aside>
      <main className="plugin-main" ref={scroll}>
        <span className="chat-sr-only" role="status">
          {catalogPending ? "正在读取目录" : ""}
        </span>
        <div className={detailOpen ? "plugin-content" : "plugin-content plugin-gallery-content"}>
          {detailOpen ? (
            <>
              <nav className="plugin-breadcrumb" aria-label="插件导航路径">
                <ol>
                  <li>
                    <button
                      className="plugin-detail-back"
                      type="button"
                      onClick={goToGalleryBreadcrumb}
                    >
                      {views[lastPluginList().view].label}
                    </button>
                  </li>
                  <li aria-current="page">
                    <bdi>{detailName}</bdi>
                  </li>
                </ol>
              </nav>
              <header className="plugin-detail-header">
                <div className="plugin-detail-title">
                  {detail && <PluginResourceIcon row={detail} />}
                  <div className="plugin-detail-heading">
                    <h1 tabIndex={-1} ref={title}>
                      <bdi>{detailName}</bdi>
                    </h1>
                    {detail?.state === "disabled" && <p className="plugin-detail-status">已停用</p>}
                  </div>
                </div>
                {detail && (view === "market" || view === "plugins") && (
                  <div className="plugin-detail-actions">
                    <ResourceActions
                      row={detail}
                      label={detailName}
                      detail
                      busy={busy || result.loading || result.error}
                      act={(action) =>
                        void change({ group: view, key: detail.key, action }, detailName)
                      }
                    />
                    {detail.installed &&
                      detail.state === "enabled" &&
                      detail.starterPrompt &&
                      onUsePrompt && (
                        <button
                          type="button"
                          className="plugin-add plugin-detail-try"
                          title="使用示例打开新聊天草稿"
                          aria-label="立即试用：使用示例打开新聊天草稿"
                          disabled={busy || result.loading || result.error}
                          onClick={() => {
                            if (detail.starterPrompt) {
                              onUsePrompt(detail.starterPrompt, detail.source);
                            }
                          }}
                        >
                          立即试用
                        </button>
                      )}
                  </div>
                )}
              </header>
              {detail && (
                <PluginFacts
                  key={detail.key}
                  row={detail}
                  label={detailName}
                  includeDescription={!detail.canBrowse}
                />
              )}
              {busy ? (
                <LoadingIndicator label={message} />
              ) : (
                message && <p role="status">{message}</p>
              )}
              {detail?.canBrowse && (view === "market" || view === "plugins") ? (
                <PluginDetails
                  key={JSON.stringify([workspacePath, view, detail.key])}
                  group={view}
                  row={detail}
                  label={detailName}
                  busy={busy || result.loading || result.error}
                  workspacePath={workspacePath}
                  onOpenSkill={onOpenSkill}
                  onUsePrompt={onUsePrompt}
                />
              ) : result.loading ? (
                <GallerySkeleton />
              ) : !detail ? (
                <div className="plugin-read-error" role="status">
                  <p>
                    {result.error
                      ? "无法读取目录。"
                      : detailRows.length > 1
                        ? "有多个来源，请从列表选择插件。"
                        : "该插件在当前目录中不可用。"}
                  </p>
                  {result.error && (
                    <button type="button" onClick={refreshCatalog}>
                      重试
                    </button>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <header className="plugin-gallery-header">
                <div>
                  <h1 tabIndex={-1} ref={title}>
                    {copy.label}
                  </h1>
                </div>
                <div className="plugin-toolbar">
                  <div className="plugin-search" role="search" aria-label={`${copy.label}目录`}>
                    <SearchGlyph />
                    <input
                      ref={gallerySearch}
                      type="search"
                      aria-label={copy.search}
                      placeholder={copy.search}
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape" || !query || event.nativeEvent.isComposing)
                          return;
                        event.preventDefault();
                        event.stopPropagation();
                        setQuery("");
                      }}
                    />
                    {query && (
                      <button
                        type="button"
                        className="plugin-search-clear"
                        aria-label="清除搜索"
                        onClick={() => {
                          setQuery("");
                          gallerySearch.current?.focus();
                        }}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy || result.loading}
                    aria-label="刷新目录"
                    aria-busy={Boolean(result.loading && result.catalog)}
                    data-hover-tag="刷新目录"
                    onClick={refreshCatalog}
                  >
                    {result.loading && result.catalog ? (
                      <LoadingIndicator />
                    ) : (
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M20 5v5h-5M4 19v-5h5M5.4 9a7 7 0 0 1 12-3l2.6 3M4 15l2.6 3a7 7 0 0 0 12-3" />
                      </svg>
                    )}
                  </button>
                  {renderManagement && (
                    <button
                      ref={manageButton}
                      type="button"
                      className="plugin-manage-button"
                      aria-label="管理扩展"
                      data-hover-tag="管理扩展"
                      onClick={openManagement}
                    >
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinejoin="round"
                      >
                        <path
                          d="m9.3 3-.5 2.2-2 .9-2-.8-1.7 2.9 1.7 1.7v2.2L3.1 14l1.7 2.9 2-.8 2 .9.5 2.2h3.4l.5-2.2 2-.9 2 .8 1.7-2.9-1.7-1.9V10l1.7-1.7-1.7-2.9-2 .8-2-.9-.5-2.2z"
                          transform="translate(1 1)"
                        />
                        <circle cx="12" cy="12" r="2.7" />
                      </svg>
                      管理扩展
                    </button>
                  )}
                  {view === "market" && (
                    <details
                      className="plugin-actions plugin-add-menu"
                      ref={addMenu}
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
                      <summary className="plugin-add">
                        添加
                        <svg
                          aria-hidden="true"
                          width="12"
                          height="12"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                        >
                          <path d="m3 6 5 5 5-5" />
                        </svg>
                      </summary>
                      <div>
                        <button
                          type="button"
                          aria-label="添加市场"
                          disabled={busy}
                          onClick={() => {
                            if (addMenu.current) addMenu.current.open = false;
                            addMenu.current?.querySelector("summary")?.focus();
                            setAdding(true);
                          }}
                        >
                          <span aria-hidden="true">＋</span>
                          添加市场
                        </button>
                      </div>
                    </details>
                  )}
                  <button type="button" className="plugin-back" onClick={onBack}>
                    返回
                  </button>
                </div>
              </header>
              {adding && (
                <MarketplaceDialog
                  onDismiss={() => setAdding(false)}
                  onAdded={() => {
                    setAdding(false);
                    visit({ ...marketHome, source: "local" });
                    setMessage("添加市场成功");
                  }}
                />
              )}
              {view === "market" && !needle && (
                <div className="plugin-tabs" role="group" aria-label="插件范围">
                  <button
                    type="button"
                    aria-pressed={gallerySource === "public"}
                    onClick={() => setGallerySource("public")}
                  >
                    公开
                  </button>
                  {(result.catalog?.entries.some((row) => row.origin === "personal") ||
                    gallerySource === "personal") && (
                    <button
                      type="button"
                      aria-pressed={gallerySource === "personal"}
                      onClick={() => setGallerySource("personal")}
                    >
                      个人
                    </button>
                  )}
                  {(result.catalog?.entries.some((row) => row.origin === "local") ||
                    gallerySource === "local") && (
                    <button
                      type="button"
                      aria-pressed={gallerySource === "local"}
                      onClick={() => setGallerySource("local")}
                    >
                      其他来源
                    </button>
                  )}
                </div>
              )}
              {!adding &&
                (busy ? (
                  <LoadingIndicator label={message} />
                ) : (
                  message && <p role="status">{message}</p>
                ))}
              {catalogPending ? (
                <GallerySkeleton />
              ) : !result.catalog ? (
                <div className="plugin-read-error" role="status">
                  <p>无法读取目录。</p>
                  <button type="button" onClick={refreshCatalog}>
                    重试
                  </button>
                </div>
              ) : (
                <>
                  {result.error && <p role="status">刷新失败，仍显示上次读取的目录。</p>}
                  {result.catalog.partial && !result.error && (
                    <p role="status">
                      {view === "market"
                        ? "部分市场来源暂不可用。"
                        : "部分来源暂不可用，已显示可读取的条目。"}
                    </p>
                  )}
                  {!rows.length && <p role="status">{needle ? "没有匹配的结果。" : copy.empty}</p>}
                  {!rows.length && needle && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery("");
                        gallerySearch.current?.focus();
                      }}
                    >
                      清除搜索
                    </button>
                  )}
                  {[...sections]
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([name, entries]) => (
                      <section
                        className={name ? "plugin-category" : "plugin-search-results"}
                        key={name}
                        aria-label={name ? undefined : needle ? "搜索结果" : copy.label}
                      >
                        {name && <h2>{name}</h2>}
                        <div className="plugin-grid">
                          {entries.map((row) => {
                            const label = names.get(row) ?? copy.item;
                            return view === "mcpServers" ? (
                              <article key={row.key} className="plugin-mcp-card">
                                <span className="plugin-icon" aria-hidden="true">
                                  <svg
                                    viewBox="0 0 24 24"
                                    width="20"
                                    height="20"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.5"
                                  >
                                    <rect x="4" y="5" width="16" height="6" rx="2" />
                                    <rect x="4" y="13" width="16" height="6" rx="2" />
                                    <path d="M7 8h2m-2 8h2" />
                                  </svg>
                                </span>
                                <div className="plugin-copy">
                                  <h3>
                                    <bdi>{label}</bdi>
                                  </h3>
                                  <PluginFacts row={row} label={label} server includeDescription />
                                </div>
                                {row.state === "blocked" ? (
                                  <small>受限制</small>
                                ) : row.enabled === false ? (
                                  <small>已关闭</small>
                                ) : row.enabled === true ? (
                                  <small>已开启</small>
                                ) : null}
                              </article>
                            ) : (
                              <ResourceCard
                                key={row.key}
                                row={row}
                                label={label}
                                facts={
                                  (view === "skills" || !row.canBrowse) &&
                                  (row.description ||
                                    row.source ||
                                    row.publisher ||
                                    row.provider ||
                                    label !== row.title) ? (
                                    <PluginFacts row={row} label={label} includeDescription />
                                  ) : undefined
                                }
                                view={view}
                                open={
                                  view !== "skills" && row.canBrowse
                                    ? (target) => openDetail(view, row, target)
                                    : undefined
                                }
                                manage={
                                  view === "market" && row.installed
                                    ? renderManagement
                                      ? openManagement
                                      : () => show("plugins")
                                    : undefined
                                }
                                usePrompt={view === "market" ? onUsePrompt : undefined}
                                busy={busy || result.loading || result.error}
                                act={(action) =>
                                  void change({ group: view, key: row.key, action }, label)
                                }
                              />
                            );
                          })}
                        </div>
                      </section>
                    ))}
                </>
              )}
            </>
          )}
        </div>
      </main>
    </section>
  );
}
