import { selectMessages } from "@codexbun/presentation/locale";

export const resourcesMessages = selectMessages({
  "en-US": {
    pluginsAndApps: "Plugins, skills, and apps",
    skillsAndApps: "Skills and apps",
    skills: "Skills",
    refreshResources: "Refresh resources",
    loadingResources: "Loading resources…",
    noMatchingResources: "No matching resources to select",
    verifiedResourcesOnly: "Only verified resources are shown",
    catalogReadFailed:
      "Couldn't load the catalog. Make sure this conversation is open on your computer and the service is up to date.",
    resourceDetails: "Resource details",
    loadingResource: "Loading resource",
    resourceReadFailed: "Couldn't load this resource. Refresh or select it again.",
    noPluginSkills: "This plugin has no skills to browse.",
    filePreview: "File preview",
    filePreviewUnavailable:
      "Can't preview this file. It may be too large, in an unsupported format, or unavailable from your computer.",
    loadingFile: "Loading file…",
  },
  "ja-JP": {
    pluginsAndApps: "プラグイン、スキル、アプリ",
    skillsAndApps: "スキルとアプリ",
    skills: "スキル",
    refreshResources: "リソースを更新",
    loadingResources: "リソースを読み込み中…",
    noMatchingResources: "条件に一致するリソースはありません",
    verifiedResourcesOnly: "確認できたリソースのみ表示",
    catalogReadFailed:
      "カタログを読み込めませんでした。PC でこの会話を開き、サービスが最新版か確認してください。",
    resourceDetails: "リソースの詳細",
    loadingResource: "リソースを読み込み中",
    resourceReadFailed: "このリソースを読み込めません。更新するか、選択し直してください。",
    noPluginSkills: "このプラグインに閲覧できるスキルはありません。",
    filePreview: "ファイルのプレビュー",
    filePreviewUnavailable:
      "ファイルをプレビューできません。サイズが大きすぎるか、形式が未対応か、PC 上のファイルにアクセスできない可能性があります。",
    loadingFile: "ファイルを読み込み中…",
  },
  "zh-CN": {
    pluginsAndApps: "插件、技能与应用",
    skillsAndApps: "技能与应用",
    skills: "技能",
    refreshResources: "刷新资源",
    loadingResources: "正在读取资源…",
    noMatchingResources: "没有匹配的可选资源",
    verifiedResourcesOnly: "仅显示可验证的资源",
    catalogReadFailed: "目录未能读取，请确认电脑已打开此会话并运行新版服务。",
    resourceDetails: "资源详情",
    loadingResource: "正在读取资源",
    resourceReadFailed: "无法读取此资源，请刷新或重新选择。",
    noPluginSkills: "此插件没有可浏览的技能。",
    filePreview: "文件预览",
    filePreviewUnavailable: "无法预览文件。文件可能过大、格式不支持，或当前无法访问电脑上的文件。",
    loadingFile: "正在读取文件…",
  },
});
