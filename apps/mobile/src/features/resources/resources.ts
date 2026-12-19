import { selectMessages } from "@codexbun/presentation/locale";

export const resourcesMessages = selectMessages({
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
