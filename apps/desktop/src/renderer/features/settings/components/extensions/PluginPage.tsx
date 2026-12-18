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
import "./plugin-page.css";
import { useManagedCatalog } from "../../hooks/usePluginRead";

import {
  PluginResourceIcon,
  ResourceActions,
  ResourceCard,
  resourceActionLabels,
} from "./PluginResourceCard";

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
  const createPluginReason = useId();
  const railSearch = useRef<HTMLInputElement>(null);
  const railSearchToggle = useRef<HTMLButtonElement>(null);
  const gallerySearch = useRef<HTMLInputElement>(null);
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
  const managementOpen = view === "plugins" && !detailOpen && Boolean(renderManagement);
  const installed = useManagedCatalog("plugins", undefined, installedRefresh, {
    enabled: !managementOpen,
  });
  const other = useManagedCatalog(
    view === "plugins" ? null : view,
    view === "skills" ? workspacePath : undefined,
    refresh,
  );
  const result = view === "plugins" ? installed : other;
  const mine = installed.catalog?.entries.filter((row) => row.installed) ?? [];
  const installedNeedle = installedQuery.trim().toLocaleLowerCase();
  const installedRows = mine.filter((row) =>
    [row.title, row.source].join(" ").toLocaleLowerCase().includes(installedNeedle),
  );
  const detailRows = selectedKey
    ? (result?.catalog?.entries ?? []).filter((row) => row.key === selectedKey)
    : selected
      ? mine.filter((row) => row.source === selected)
      : [];
  const detail = detailRows.length === 1 ? detailRows[0] : undefined;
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
      : (replacement ?? title.current)
    )?.focus({
      preventScroll: true,
    });
  }, [catalogPending, location, detailOpen, selected, selectedKey, view]);
  const needle = query.trim().toLocaleLowerCase();
  const rows = (result?.catalog?.entries ?? []).filter(
    (row) =>
      (view !== "plugins" || row.installed) &&
      (view !== "market" || Boolean(needle) || (row.origin ?? "public") === gallerySource) &&
      [row.title, row.description, row.source, row.category]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
  );
  const sections = new Map<string, ManagedResource[]>();
  for (const row of rows) {
    const group =
      view === "market" && needle
        ? ""
        : view === "skills"
          ? row.source || "技能"
          : row.category || "其他插件";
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
    if (next === view && !detailOpen && !query && (next !== "market" || gallerySource === "public"))
      return;
    visit({ ...marketHome, view: next });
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
    if (view === "market" && !detailOpen) return snapshot();
    return history.lastGallery();
  }
  function goToGalleryBreadcrumb() {
    visit(lastGallery());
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
    openGallery: () => show("market"),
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
        setMessage(
          resourceActionLabels[change.action] + "失败，请检查市场来源、网络或 Codex 策略后重试。",
        );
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
      browse: goToGalleryBreadcrumb,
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
          <button
            type="button"
            aria-current={view !== "skills" && !selected ? "page" : undefined}
            onClick={() => show("market")}
          >
            <ResourceIcon kind="plugins" />
            插件
          </button>
          <button
            type="button"
            aria-current={view === "skills" ? "page" : undefined}
            onPointerEnter={prepareSkills}
            onFocus={prepareSkills}
            onClick={() => show("skills")}
          >
            <ResourceIcon kind="skills" />
            技能
          </button>
        </nav>
        <div className="plugin-installed">
          <h3>已安装</h3>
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
              <bdi>{row.title}</bdi>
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
                      插件
                    </button>
                  </li>
                  <li aria-current="page">
                    <bdi>{detail?.title ?? "插件详情"}</bdi>
                  </li>
                </ol>
              </nav>
              <header className="plugin-detail-header">
                <div className="plugin-detail-title">
                  {detail && <PluginResourceIcon row={detail} />}
                  <div className="plugin-detail-heading">
                    <h1 tabIndex={-1} ref={title}>
                      <bdi>{detail?.title ?? "插件详情"}</bdi>
                    </h1>
                    {(detail?.publisher || detail?.description) && (
                      <p>
                        {detail.publisher && (
                          <>
                            由 <bdi>{detail.publisher}</bdi> 发布
                          </>
                        )}
                        {detail.publisher && detail.description && (
                          <span aria-hidden="true"> · </span>
                        )}
                        {detail.description && <bdi>{detail.description}</bdi>}
                      </p>
                    )}
                  </div>
                </div>
                {detail && view !== "skills" && (
                  <div className="plugin-detail-actions">
                    <ResourceActions
                      row={detail}
                      detail
                      busy={busy || result.loading || result.error}
                      act={(action) =>
                        void change({ group: view, key: detail.key, action }, detail.title)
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
              {busy ? (
                <LoadingIndicator label={message} />
              ) : (
                message && <p role="status">{message}</p>
              )}
              {detail?.canBrowse && view !== "skills" ? (
                <PluginDetails
                  key={JSON.stringify([workspacePath, view, detail.key])}
                  group={view}
                  row={detail}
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
                    {view === "skills" ? "技能" : view === "plugins" ? "管理扩展" : "插件"}
                  </h1>
                  <p>
                    {view === "skills"
                      ? "管理当前工作区可用的技能。"
                      : view === "market"
                        ? "连接插件，让 CodexBun 在你的各类工具中协同工作。"
                        : "管理已安装的插件。"}
                  </p>
                </div>
                <div className="plugin-toolbar">
                  <div
                    className="plugin-search"
                    role="search"
                    aria-label={view === "skills" ? "技能目录" : "插件目录"}
                  >
                    <SearchGlyph />
                    <input
                      ref={gallerySearch}
                      type="search"
                      aria-label={view === "skills" ? "搜索技能" : "搜索插件"}
                      placeholder={view === "skills" ? "搜索技能" : "搜索插件"}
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
                  {view === "market" && (
                    <button
                      type="button"
                      aria-label="管理扩展"
                      data-hover-tag="管理扩展"
                      onClick={() => show("plugins")}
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
                          disabled
                          aria-describedby={createPluginReason}
                          title="当前环境不提供创建插件"
                        >
                          <ResourceIcon kind="plugins" />
                          创建插件
                        </button>
                        <span className="chat-sr-only" id={createPluginReason}>
                          当前环境不提供创建插件
                        </span>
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
                  {view === "plugins" && (
                    <button type="button" onClick={() => show("market")}>
                      返回插件
                    </button>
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
                  {result.catalog.partial && (
                    <p role="status">部分市场来源暂不可用，已显示可读取的条目。</p>
                  )}
                  {!rows.length && (
                    <p role="status">
                      {needle
                        ? view === "skills"
                          ? "未找到技能。"
                          : "没有匹配的结果。"
                        : view === "plugins"
                          ? "暂无已安装插件。"
                          : "目录中暂无条目。"}
                    </p>
                  )}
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
                        aria-label={name ? undefined : "搜索结果"}
                      >
                        {name && <h2>{name}</h2>}
                        <div className="plugin-grid">
                          {entries.map((row) => (
                            <ResourceCard
                              key={row.key}
                              row={row}
                              view={view}
                              open={
                                view !== "skills" && row.canBrowse
                                  ? (target) => openDetail(view, row, target)
                                  : undefined
                              }
                              manage={
                                view === "market" && row.installed
                                  ? () => show("plugins")
                                  : undefined
                              }
                              usePrompt={view === "market" ? onUsePrompt : undefined}
                              busy={busy || result.loading || result.error}
                              act={(action) =>
                                void change({ group: view, key: row.key, action }, row.title)
                              }
                            />
                          ))}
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
