export type McpSource = { workspacePath: string; threadId: string; turnId: string; itemId: string };
export type McpResourceView = {
  handle: string;
  uri: string;
  mimeType: string;
  text?: string;
  image?: string;
  html?: string;
  resourceDomains: string[];
  connectDomains: string[];
  toolInput?: unknown;
  toolResult?: unknown;
};
export type McpAppRequests = {
  openMcpResource: { params: McpSource & { index: number }; response: McpResourceView };
  callMcpAppTool: {
    params: { workspacePath: string; handle: string; name: string; arguments: unknown };
    response: unknown;
  };
  readMcpAppResource: {
    params: { workspacePath: string; handle: string; uri: string };
    response: unknown;
  };
  closeMcpResource: { params: { workspacePath: string; handle: string }; response: void };
};
