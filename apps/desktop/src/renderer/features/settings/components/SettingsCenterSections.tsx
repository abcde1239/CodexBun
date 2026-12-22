import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { GeneralWindowSettings } from "./general/GeneralWindowSettings";
import { LanguageSetting } from "./general/LanguageSetting";
import { generalSettings, settingsNavigation } from "../locale";
import { ProjectlessDirectorySetting } from "./projects/ProjectlessDirectorySetting";
import type { ChooseProjectlessDirectory } from "@shared/workspace/projectlessDirectory";
import { FullAccessAvailabilitySetting } from "./permissions/FullAccessAvailabilitySetting";
import { DefaultEnvironmentSettings } from "./projects/DefaultEnvironmentSettings";
import { BrowserSettings } from "./browser/BrowserSettings";
import { HookSettings } from "./extensions/HookSettings";
import { ComputerUseSettings } from "./browser/ComputerUseSettings";
import { EffectivePolicySettings } from "./permissions/EffectivePolicySettings";
import type { useThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import { DefaultChatPermissionSetting } from "./permissions/DefaultChatPermissionSetting";
import type { useTypographyPreferences } from "../preferences/typographyPreference";
import { CliDiagnosticSettings } from "./general/CliDiagnosticSettings";
import { DeviceStorageSettings } from "./storage/DeviceStorageSettings";
import { ArchivedChatsSettings } from "./storage/ArchivedChatsSettings";
import { AgentsSettings } from "./agents/AgentsSettings";
import { AboutSettings } from "./general/AboutSettings";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { DefaultComposerModelSettings } from "./composer/DefaultComposerModelSettings";
import { ResourceSettings } from "./extensions/ResourceSettings";
import { ComposerSettings } from "./composer/ComposerSettings";
import { WorktreeRecoverySettings } from "./git/WorktreeRecoverySettings";
import { WorktreeLocationSetting } from "./git/WorktreeLocationSetting";
import type { ChooseWorktreeLocation } from "@shared/git/worktreeLocation";
import { WorktreeSettings } from "./git/WorktreeSettings";
import { GitSettings } from "./git/GitSettings";
import { ProjectReviewSettings } from "./projects/ProjectReviewSettings";
import { ProjectEnvironmentSettings } from "./projects/ProjectEnvironmentSettings";
import { ProjectsSettings, type SettingsProjectsAdapter } from "./projects/ProjectsSettings";
import { NotificationSettings } from "./general/NotificationSettings";
import { AppearanceSettings } from "./appearance/AppearanceSettings";
import { ShortcutSettings } from "./general/WindowShortcutSettings";
import type { WindowShortcutPreference } from "../preferences/windowShortcutPreference";
import { MobilePairingSettings } from "./general/MobilePairingSettings";
import { DesktopPetSettings } from "./appearance/DesktopPetSettings";

const readProjectlessDirectory = async () =>
  (await getDesktopRpc()).request.getProjectlessDirectory();
const chooseProjectlessDirectory = async (params: ChooseProjectlessDirectory) =>
  (await getDesktopRpc()).request.chooseProjectlessDirectory(params, { maxRequestTime: Infinity });
const readWorktreeLocation = async () => (await getDesktopRpc()).request.getWorktreeLocation();
const chooseWorktreeLocation = async (params: ChooseWorktreeLocation) =>
  (await getDesktopRpc()).request.chooseWorktreeLocation(params, { maxRequestTime: Infinity });
export const settingsSections = [
  {
    id: "general",
    group: "app",
    label: settingsNavigation.sections.general,
    keywords:
      "权限 许可 只读 帮我批准 完全访问 文件 写入 工具 沙箱 网络 项目外聊天文件夹 关闭窗口 确认 默认完整视图 工具标签页 默认编辑器 集成终端 shell 编辑器 项目文件链接 文件预览 打开方式 general permissions approval 语言 言語 language 権限",
  },
  {
    id: "appearance",
    group: "app",
    label: settingsNavigation.sections.appearance,
    keywords:
      "工作台 主题 管理主题 删除主题 导入主题 壁纸 颜色 深色 浅色 跟随系统 字体 排版 代码 等宽 字号 透明度 界面动效 动画 减少动态效果 过渡 motion animation appearance color theme font dark light テーマ",
  },
  {
    id: "notifications",
    group: "app",
    label: settingsNavigation.sections.notifications,
    keywords:
      "侧栏 铃铛 未读 角标 红点 尾标 notifications bell unread badge" +
      (isDesktop ? " 审批 回复完成 后台 提问 子代理 异常 声音 提示音 系统通知" : ""),
  },
  {
    id: "extensions",
    group: "app",
    label: settingsNavigation.sections.extensions,
    keywords: "管理扩展 插件市场 技能 安装 plugins extensions skills mcp marketplace",
  },
  {
    id: "configuration",
    group: "app",
    label: settingsNavigation.sections.configuration,
    keywords:
      "codex 供应商 API provider CLI 路径 警告 网页搜索 输出详略 推理摘要 默认模型 模型 默认 参数 推理强度 推理 强度 configuration default model effort reasoning" +
      (isDesktop
        ? " 智能体配置 智能体默认设置 CLI 安装 路径 版本 诊断 自动升级 自动更新 用户配置 config.toml 详细度 推理摘要 verbosity summary 策略 来源 审批 沙箱 网页搜索 插件 市场 搜索 技能 工具 plugin skill MCP Windows 桌面操作"
        : ""),
  },
  {
    id: "pets",
    group: "app",
    label: settingsNavigation.sections.pets,
    keywords: "桌面宠物 大小 缩放 导入 上传 自定义 显示 隐藏 pet pets petdex",
  },
  {
    id: "shortcuts",
    group: "app",
    label: settingsNavigation.sections.shortcuts,
    keywords:
      "键盘 搜索 按用途 筛选 录制 替代按键 冲突 发送 换行 关闭 enter shift escape shortcuts keyboard",
  },
  {
    id: "composer",
    group: "app",
    label: settingsNavigation.sections.composer,
    keywords:
      "列表 围栏 Markdown 辅助 编辑器 输入区 撰写 回车 发送 换行 回复进行时的发送方式 引导当前回复 排队发送 审查投递 独立会话 代码审查 review delivery steer queue follow-up enter ctrl composer send editor",
  },
  {
    id: "about",
    group: "app",
    label: settingsNavigation.sections.about,
    keywords: "关于 版本 应用信息 应用更新 检查更新 发行说明 about version update release",
  },
  {
    id: "archived",
    group: "dataPrivacy",
    label: settingsNavigation.sections.archived,
    keywords: "归档 恢复 项目 查找 archived restore chats",
  },
  {
    id: "storage",
    group: "dataPrivacy",
    label: settingsNavigation.sections.storage,
    keywords: "设备 存储 空间 大小 文件 旧归档 工作树 缓存 清理 storage disk cache",
  },
  {
    id: "computerUse",
    group: "integrations",
    label: settingsNavigation.sections.computerUse,
    keywords:
      "电脑操控 计算机 窗口 点击 输入 网页 HTTPS Chrome 登录 @Computer cua-driver 桌面操作 审批 工具 授权 撤销 截图 剪贴板",
  },
  {
    id: "browser",
    group: "integrations",
    label: settingsNavigation.sections.browser,
    keywords:
      "内置 浏览器 系统 网页 链接 URL 网址 历史 数据 Cookie browser 专用 Chrome 日常 Chrome 资料 共享 登录 扩展 桥接 extension",
  },
  {
    id: "hooks",
    group: "coding",
    label: settingsNavigation.sections.hooks,
    keywords: "生命周期 配置 插件 钩子 hooks 事件 信任",
  },
  {
    id: "codeReview",
    group: "coding",
    label: settingsNavigation.sections.codeReview,
    keywords: "代码审查 项目 定义 引用 跳转 语言服务 review navigation symbols references",
  },
  {
    id: "git",
    group: "coding",
    label: settingsNavigation.sections.git,
    keywords:
      "git 租约推送 force-with-lease 提交说明 起草 提交指令 分支 前缀 branch prefix 提交历史 差异 更改 空白 空格 PR 草稿 创建 合并 生成指令 标题 说明 pull request instructions squash rebase 全局预载 预载 工作树 diff preload プリロード whitespace changes worktree",
  },
  {
    id: "environments",
    group: "coding",
    label: settingsNavigation.sections.environments,
    keywords:
      "项目 环境文件 environment.toml 工作区 初始化 工具 项目预载 Git 预载 preload プリロード 脚本 setup environment profile workspace",
  },
  {
    id: "worktrees",
    group: "coding",
    label: settingsNavigation.sections.worktrees,
    keywords:
      "工作树 工作区 根目录 环境 初始化 准备 快照 恢复 自动回收 闲置 纳入 保留数量 拉取 fetch git worktree worktrees",
  },
  {
    id: "projects",
    group: "coding",
    label: settingsNavigation.sections.projects,
    keywords:
      "项目 文件夹 工作区 登记 仓库 分组 排序 项目关联 Codex CodexBun 迁移 导入 导出 共享 会话 project workspace folder link import export share",
  },
  {
    id: "agents",
    group: "coding",
    label: settingsNavigation.sections.agents,
    keywords: "项目 子智能体 并行 并发 数量 代理 agent subagent threads A2A 外部智能体 实验性",
  },
  {
    id: "mobile",
    group: "codexBun",
    label: settingsNavigation.sections.mobile,
    keywords:
      "手机 安卓 移动端 跨端 会话 配对 二维码 扫码 确认码 配对码 持久 授权 设备权限 隧道 公网 frp https cloudflare pairing mobile phone android qr",
  },
] as const;

export type SettingsCodexContext = {
  workspacePath?: string;
  openPlugins?: () => void;
  extensions?: import("react").ReactNode;
};

export type SettingsSectionId = (typeof settingsSections)[number]["id"];

export function SettingsSection({
  section,
  onNavigate,
  openChromeSettings,
  returnToComputer,
  appearance,
  typography,
  projects,
  codex,
  windowShortcutPreference,
  composerSubmitPreferenceEnabled,
}: {
  onNavigate?: (section: SettingsSectionId) => void;
  openChromeSettings?: () => void;
  returnToComputer?: () => void;
  section: SettingsSectionId;
  appearance: ReturnType<typeof useThemePreference>;
  typography: ReturnType<typeof useTypographyPreferences>;
  projects?: SettingsProjectsAdapter;
  codex?: SettingsCodexContext;
  windowShortcutPreference?: WindowShortcutPreference;
  composerSubmitPreferenceEnabled: boolean;
}) {
  if (section === "general") {
    return (
      <>
        {isDesktop && (
          <section className="settings-center-section">
            <LanguageSetting />
          </section>
        )}
        <section className="settings-center-section">
          <h3>{generalSettings.permissions}</h3>
          <DefaultChatPermissionSetting showVisibility />
          {isDesktop && <FullAccessAvailabilitySetting />}
        </section>
        {isDesktop && (
          <>
            <DefaultEnvironmentSettings>
              <ProjectlessDirectorySetting
                read={readProjectlessDirectory}
                choose={chooseProjectlessDirectory}
              />
            </DefaultEnvironmentSettings>
            <section className="settings-center-section">
              <GeneralWindowSettings />
            </section>
          </>
        )}
      </>
    );
  }
  if (section === "appearance")
    return <AppearanceSettings appearance={appearance} typography={typography} />;
  if (section === "pets") return <DesktopPetSettings />;
  if (section === "notifications") return <NotificationSettings />;
  if (section === "browser") return <BrowserSettings returnToComputer={returnToComputer} />;
  if (section === "hooks")
    return (
      <HookSettings
        key={codex?.workspacePath}
        workspacePath={codex?.workspacePath}
        openPlugins={codex?.openPlugins}
      />
    );
  if (section === "computerUse")
    return <ComputerUseSettings openChromeSettings={openChromeSettings} />;
  if (section === "storage") return <DeviceStorageSettings />;
  if (section === "archived") return <ArchivedChatsSettings />;
  if (section === "mobile") return <MobilePairingSettings />;
  if (section === "about") return <AboutSettings />;
  if (section === "worktrees") {
    const path = codex?.workspacePath;
    const registered =
      path && projects?.items.some((p) => p.path === path && p.kind !== "projectless");
    return (
      <>
        {isDesktop && (
          <section className="settings-center-section">
            <h3>工作树位置</h3>
            <WorktreeLocationSetting read={readWorktreeLocation} choose={chooseWorktreeLocation} />
          </section>
        )}
        {isDesktop && <WorktreeRecoverySettings />}
        {projects?.loadError ? (
          <section className="settings-center-section">
            <Notification type="error">{projects.loadError}</Notification>
            <button
              type="button"
              className="settings-center-action"
              onClick={() => void projects.refresh()}
            >
              重试读取项目
            </button>
          </section>
        ) : projects && !projects.loaded ? (
          <LoadingSkeleton scene="projects" label="正在读取项目列表" />
        ) : registered && projects ? (
          <WorktreeSettings key={path} path={path} projects={projects} />
        ) : (
          <p role="status">请先打开已登记的本地 Git 项目。</p>
        )}
      </>
    );
  }
  if (section === "codeReview") {
    const path = codex?.workspacePath;
    const registered = projects?.items.some((p) => p.path === path && p.kind !== "projectless");
    return <ProjectReviewSettings key={path} workspacePath={registered ? path : undefined} />;
  }
  if (section === "git") return <GitSettings />;
  if (section === "configuration")
    return (
      <>
        {isDesktop && (
          <EffectivePolicySettings
            onRevealUserConfig={async () => (await getDesktopRpc()).request.revealUserCodexConfig()}
            key={`policy:${codex?.workspacePath ?? ""}`}
            workspacePath={codex?.workspacePath}
          />
        )}
        <DefaultComposerModelSettings workspacePath={codex?.workspacePath} />
        {onNavigate && projects && codex && (
          <button type="button" className="settings-link-row" onClick={() => onNavigate("agents")}>
            项目子智能体并发设置
          </button>
        )}
        {isDesktop && <CliDiagnosticSettings />}
        {isDesktop && codex?.openPlugins && (
          <section className="settings-center-section">
            <h3>插件与技能</h3>
            <button
              type="button"
              className="settings-link-row"
              onClick={codex.openPlugins}
              aria-label="打开插件市场"
            >
              <span>
                <strong>插件市场</strong>
                <span>查找插件和技能，管理已安装的资源。</span>
              </span>
            </button>
          </section>
        )}
        {isDesktop && (
          <ResourceSettings
            toolsOnly={Boolean(codex?.openPlugins)}
            key={`resources:${codex?.workspacePath ?? ""}`}
            workspacePath={codex?.workspacePath}
          />
        )}
      </>
    );
  if (section === "agents") {
    const path = codex?.workspacePath;
    const registered =
      projects?.loaded &&
      !projects.loadError &&
      projects.items.some((item) => item.kind !== "projectless" && item.path === path);
    return <AgentsSettings workspacePath={registered ? path : undefined} />;
  }
  if (section === "environments") {
    if (!projects) return null;
    if (!projects.loaded || projects.loadError)
      return projects.loadError ? (
        <section className="settings-center-section">
          <Notification type="error">{projects.loadError}</Notification>
          <button
            type="button"
            className="settings-center-action"
            onClick={() => void projects.refresh()}
          >
            重试读取项目
          </button>
        </section>
      ) : (
        <LoadingSkeleton scene="projects" label="正在读取项目列表" />
      );
    return <ProjectEnvironmentSettings items={projects.items} currentPath={codex?.workspacePath} />;
  }
  if (section === "projects") return projects ? <ProjectsSettings projects={projects} /> : null;
  if (section === "composer") return composerSubmitPreferenceEnabled ? <ComposerSettings /> : null;
  if (section === "shortcuts") {
    return (
      <ShortcutSettings
        composerSubmitPreferenceEnabled={composerSubmitPreferenceEnabled}
        windowShortcutPreference={windowShortcutPreference}
      />
    );
  }
  return null;
}
