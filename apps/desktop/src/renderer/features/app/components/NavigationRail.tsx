import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import { SettingsButton } from "@renderer/features/settings/components/controls/SettingsButton";

// CodexMonitor dd61b9a: SidebarHeader / SidebarBottomRail separate project
// navigation and settings. The permanent narrow rail follows the desktop reference.
export function NavigationRail({
  onShowProjects,
  onOpenSettings,
  updateButton,
  expanded,
  onOpenUsage,
  usageOpen,
  settingsOpen,
  pluginsOpen,
  onOpenPlugins,
}: {
  onShowProjects: () => void;
  updateButton?: React.ReactNode;
  onOpenSettings: () => void;
  onOpenUsage?: () => void;
  usageOpen?: boolean;
  pluginsOpen?: boolean;
  onOpenPlugins?: () => void;
  expanded: boolean;
  settingsOpen: boolean;
}) {
  return (
    <nav className="navigation-rail" aria-label="全局导航">
      <div className="navigation-rail-top">
        <button
          className="rail-home"
          type="button"
          aria-label="显示项目导航"
          data-hover-tag="显示项目导航"
          aria-controls="workspace-sidebar"
          aria-expanded={expanded}
          aria-current={!pluginsOpen && !settingsOpen && !usageOpen ? "page" : undefined}
          onClick={onShowProjects}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
            <path d="M3 10.3 10.7 4a2 2 0 0 1 2.6 0l7.7 6.3V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />
          </svg>
        </button>
        <button
          className="rail-home rail-usage"
          type="button"
          aria-label="用量统计"
          data-hover-tag="用量统计"
          aria-current={usageOpen ? "page" : undefined}
          disabled={!onOpenUsage}
          onClick={onOpenUsage}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 4v16h16M8 15v-4m5 4V6m5 9V9" />
          </svg>
        </button>
        {onOpenPlugins && (
          <button
            className="rail-home"
            type="button"
            data-hover-tag="插件"
            aria-label="插件"
            aria-current={pluginsOpen ? "page" : undefined}
            onClick={onOpenPlugins}
          >
            <ResourceIcon kind="plugins" />
          </button>
        )}
      </div>
      <div className="navigation-rail-bottom">
        {updateButton}
        <SettingsButton iconOnly current={settingsOpen} onOpen={onOpenSettings} />
      </div>
    </nav>
  );
}
