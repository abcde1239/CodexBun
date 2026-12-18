// Curated entry points. Codex owns installation, enablement and turn admission.
export const builtinPlugins = [
  {
    ids: ["documents@openai-primary-runtime", "word@codexbun-office"],
    title: "Word 文档",
    detail: "创建、修改和审阅 DOCX 文件。",
  },
  {
    ids: ["spreadsheets@openai-primary-runtime", "excel@codexbun-office"],
    title: "Excel 表格",
    detail: "分析 XLSX 数据，整理公式和图表。",
  },
  {
    ids: ["presentations@openai-primary-runtime", "powerpoint@codexbun-office"],
    title: "PowerPoint 演示文稿",
    detail: "制作、修改和检查 PPTX 幻灯片。",
  },
  { ids: ["pdf@openai-primary-runtime"], title: "PDF", detail: "阅读、生成和检查 PDF 页面。" },
  {
    ids: ["template-creator@openai-primary-runtime"],
    title: "常用模板",
    detail: "将已有材料整理成可复用的报告、表格或演示模板。",
  },
  {
    ids: ["visualize@openai-bundled"],
    title: "可视化",
    detail: "用图表或交互视图解释数据和方案。",
  },
  {
    ids: ["chrome@openai-bundled"],
    title: "Chrome 浏览器",
    detail: "在已连接的 Chrome 标签页中查资料或操作网页。",
  },
  {
    ids: ["browser@openai-bundled"],
    title: "内置浏览器",
    detail: "使用宿主提供的浏览器打开和检查网页。",
  },
  {
    ids: ["outlook-email@openai-curated"],
    title: "Outlook 邮件",
    detail: "连接 Outlook 账户，检索邮件并整理待回复事项。",
  },
  {
    ids: ["gmail@openai-curated"],
    title: "Gmail 邮件",
    detail: "连接 Gmail，搜索往来邮件并起草回复。",
  },
  {
    ids: ["outlook-calendar@openai-curated"],
    title: "Outlook 日历",
    detail: "查看已连接的 Outlook 日程和会议安排。",
  },
  {
    ids: ["google-calendar@openai-curated"],
    title: "Google 日历",
    detail: "查询 Google Calendar 日程，整理每日会议安排。",
  },
  {
    ids: ["google-drive@openai-curated"],
    title: "Google 云端硬盘",
    detail: "查找 Google Drive 文件并汇总共享资料。",
  },
  {
    ids: ["sharepoint@openai-curated"],
    title: "SharePoint",
    detail: "查找团队站点中的共享文件和工作资料。",
  },
  {
    ids: ["dropbox@openai-api-curated", "dropbox@openai-curated"],
    title: "Dropbox",
    detail: "搜索已连接的网盘文件并汇总资料。",
  },
  {
    ids: ["notion@openai-api-curated", "notion@openai-curated"],
    title: "Notion",
    detail: "检索笔记、项目文档和团队知识库。",
  },
  {
    ids: ["teams@openai-curated"],
    title: "Microsoft Teams",
    detail: "查找团队聊天、频道讨论和会议上下文。",
  },
  {
    ids: ["slack@openai-api-curated", "slack@openai-curated"],
    title: "Slack",
    detail: "搜索工作频道中的讨论，提取决定和待办。",
  },
  {
    ids: ["canva@openai-api-curated", "canva@openai-curated"],
    title: "Canva",
    detail: "使用已连接的设计素材制作海报和演示内容。",
  },
] as const;

export type BuiltinPluginId = (typeof builtinPlugins)[number]["ids"][number];
export const builtinPluginIds: readonly BuiltinPluginId[] = builtinPlugins.flatMap<BuiltinPluginId>(
  (plugin) => plugin.ids,
);
export type BuiltinPluginState = "installed" | "not-installed" | "disabled" | "blocked";
export type BuiltinPluginCatalog = Partial<Record<BuiltinPluginId, BuiltinPluginState>>;
