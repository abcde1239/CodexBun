import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import desktop from "../../../../../../package.json" with { type: "json" };
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import type { McpResourceView, McpSource } from "@shared/resources/mcpApps";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import {
  useFullUrl,
  useWebDestination,
  useRememberSites,
} from "@renderer/features/settings/preferences/browserPreferences";
import { openExternalHttpsLink } from "@renderer/services/platform/externalWebLink";
import { parseExternalWebLink } from "@shared/computer/externalWebLink";
import { confirmViewAction } from "@renderer/services/platform/hostApprovals";
import "./mcp-resource.css";
export const McpOwner = createContext<Omit<McpSource, "itemId"> | null>(null);
const escape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
export function mcpSandboxDocument(resource: McpResourceView) {
  const assets = resource.resourceDomains.join(" "),
    connections = resource.connectDomains.join(" ");
  const csp = `default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src 'unsafe-inline' ${assets}; style-src 'unsafe-inline' ${assets}; img-src data: blob: ${assets}; font-src data: ${assets}; media-src data: blob: ${assets}; connect-src ${connections || "'none'"}; frame-src 'none'`;
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${escape(csp)}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${resource.html ?? ""}</body></html>`;
}
function InteractiveResource({
  resource,
  owner,
}: {
  resource: McpResourceView;
  owner: Omit<McpSource, "itemId">;
}) {
  const destination = useWebDestination().value;
  const full = useFullUrl().value === "on";
  const remember = useRememberSites().value === "on";
  const browserPreferences = useEffectEvent(() => ({ destination, full, remember }));
  const iframe = useRef<HTMLIFrameElement>(null);
  const approvalOwner = useRef<AbortController>(null);
  const [height, setHeight] = useState(400),
    [error, setError] = useState("");
  const loads = useRef(0),
    revoked = useRef(false),
    pending = useRef(false);
  useEffect(() => {
    revoked.current = false;
    const controller = new AbortController();
    approvalOwner.current = controller;
    async function confirmAction(title: string, details: string) {
      if (pending.current) return false;
      pending.current = true;
      try {
        return (
          (await confirmViewAction(title, details, controller.signal)) &&
          !revoked.current &&
          iframe.current?.checkVisibility?.() !== false
        );
      } finally {
        pending.current = false;
      }
    }
    const receive = async (event: MessageEvent) => {
      if (
        revoked.current ||
        iframe.current?.checkVisibility?.() === false ||
        event.source !== iframe.current?.contentWindow ||
        event.origin !== "null"
      )
        return;
      const message = event.data;
      if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
      const id = message.id;
      const reply = (result?: unknown, error?: string) => {
        if (id !== undefined && !revoked.current)
          iframe.current?.contentWindow?.postMessage(
            {
              jsonrpc: "2.0",
              id,
              ...(error ? { error: { code: -32603, message: error } } : { result: result ?? {} }),
            },
            "*",
          );
      };
      try {
        if (
          JSON.stringify(message).length > 40000 ||
          (id !== undefined &&
            typeof id !== "string" &&
            !(typeof id === "number" && Number.isFinite(id)))
        )
          return;
      } catch {
        return;
      }
      const params = message.params ?? {};
      try {
        switch (message.method) {
          case "ui/initialize":
            reply({
              protocolVersion: "2026-01-26",
              hostInfo: { name: "CodexBun", version: desktop.version },
              hostCapabilities: {
                serverTools: {},
                serverResources: {},
                openLinks: {},
                message: {},
              },
              hostContext: {
                theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
                displayMode: "inline",
                availableDisplayModes: ["inline", "fullscreen"],
                platform: "desktop",
              },
            });
            break;
          case "ui/notifications/initialized": {
            iframe.current?.contentWindow?.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/tool-input",
                params: { arguments: resource.toolInput ?? {} },
              },
              "*",
            );
            iframe.current?.contentWindow?.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/tool-result",
                params: resource.toolResult ?? {},
              },
              "*",
            );
            break;
          }
          case "ui/notifications/size-changed":
            if (Number.isFinite(params.height))
              setHeight(Math.max(120, Math.min(1000, params.height)));
            break;
          case "ping":
            reply({});
            break;
          case "resources/read": {
            if (pending.current) return reply(undefined, "正在处理另一个请求。");
            pending.current = true;
            try {
              reply(
                await (
                  await getDesktopRpc()
                ).request.readMcpAppResource(
                  {
                    workspacePath: owner.workspacePath,
                    handle: resource.handle,
                    uri: String(params.uri),
                  },
                  { maxRequestTime: 120000 },
                ),
              );
            } finally {
              pending.current = false;
            }
            break;
          }
          case "tools/call": {
            if (pending.current) return reply(undefined, "正在处理另一个请求。");
            pending.current = true;
            try {
              reply(
                await (
                  await getDesktopRpc()
                ).request.callMcpAppTool(
                  {
                    workspacePath: owner.workspacePath,
                    handle: resource.handle,
                    name: String(params.name),
                    arguments: params.arguments ?? {},
                  },
                  { maxRequestTime: 150000 },
                ),
              );
            } finally {
              pending.current = false;
            }
            break;
          }
          case "ui/open-link": {
            const { destination, full, remember } = browserPreferences();
            const url = parseExternalWebLink(params.url);
            if (!url) throw new Error("仅支持 HTTPS 外链。");
            if (!(await confirmAction("打开工具界面的外部链接？", full ? url.url : url.host)))
              throw new Error("已取消打开链接。");
            await openExternalHttpsLink(url.url, destination, remember);
            reply({});
            break;
          }
          case "ui/message": {
            const content = Array.isArray(params.content) ? params.content : [];
            const text = content
              .filter(
                (part: { type?: string; text?: unknown }) =>
                  part.type === "text" && typeof part.text === "string",
              )
              .map((part: { text: string }) => part.text)
              .join("\n")
              .slice(0, 8000);
            if (!text || !(await confirmAction("将工具内容加入当前草稿？", text)))
              throw new Error("未添加工具内容。");
            window.dispatchEvent(
              new CustomEvent("codexbun:ask-context", {
                detail: { workspacePath: owner.workspacePath, threadId: owner.threadId, text },
              }),
            );
            reply({});
            break;
          }
          case "ui/request-display-mode": {
            if (params.mode === "fullscreen") await iframe.current?.requestFullscreen();
            else if (document.fullscreenElement) await document.exitFullscreen();
            reply({ mode: params.mode === "fullscreen" ? "fullscreen" : "inline" });
            break;
          }
          default:
            if (id !== undefined)
              iframe.current?.contentWindow?.postMessage(
                { jsonrpc: "2.0", id, error: { code: -32601, message: "不支持此交互方法。" } },
                "*",
              );
        }
      } catch (failure) {
        const text = failure instanceof Error ? failure.message : "工具交互失败。";
        setError(text);
        reply(undefined, text);
      }
    };
    window.addEventListener("message", receive);
    return () => {
      revoked.current = true;
      controller.abort();
      window.removeEventListener("message", receive);
    };
  }, [resource, owner]);
  return (
    <div className="mcp-resource-view">
      {error && <Notification type="error">{error}</Notification>}
      <iframe
        title="MCP 工具交互界面"
        ref={iframe}
        sandbox="allow-scripts"
        allow="fullscreen"
        referrerPolicy="no-referrer"
        style={{ height }}
        srcDoc={mcpSandboxDocument(resource)}
        onLoad={() => {
          if (++loads.current > 1) {
            revoked.current = true;
            approvalOwner.current?.abort();
            void getDesktopRpc()
              .then((rpc) =>
                rpc.request.closeMcpResource({
                  workspacePath: owner.workspacePath,
                  handle: resource.handle,
                }),
              )
              .catch(() => {});
            setError("工具页面已导航，交互授权已撤销，请重新打开。");
          }
        }}
      />
    </div>
  );
}
export function McpResource({
  itemId,
  index,
  name,
  app,
}: {
  itemId: string;
  index: number;
  name: string;
  app?: true;
}) {
  const owner = useContext(McpOwner);
  const [resource, setResource] = useState<McpResourceView>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [interactive, setInteractive] = useState(false);
  useEffect(() => {
    if (!resource || !owner) return;
    return () => {
      void getDesktopRpc()
        .then((rpc) =>
          rpc.request.closeMcpResource({
            workspacePath: owner.workspacePath,
            handle: resource.handle,
          }),
        )
        .catch(() => {});
    };
  }, [resource, owner]);
  if (!owner) return null;
  return (
    <section className="mcp-resource">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          if (resource) {
            setResource(undefined);
            setInteractive(false);
            return;
          }
          setBusy(true);
          setError("");
          try {
            setResource(
              await (
                await getDesktopRpc()
              ).request.openMcpResource({ ...owner, itemId, index }, { maxRequestTime: 120000 }),
            );
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "资源读取失败。");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <LoadingSkeleton scene="control" label="正在读取资源" />
        ) : resource ? (
          "关闭资源"
        ) : app ? (
          "打开工具交互界面"
        ) : (
          `查看资源：${name}`
        )}
      </button>
      {error && <Notification type="error">{error}</Notification>}
      {resource && (
        <>
          <p>{resource.uri}</p>
          {resource.html !== undefined ? (
            interactive ? (
              <InteractiveResource key={resource.handle} resource={resource} owner={owner} />
            ) : (
              <div>
                <p>此界面可以请求调用原 MCP 服务的工具，每次调用仍需确认。</p>
                {[...resource.resourceDomains, ...resource.connectDomains].length > 0 && (
                  <p>
                    会连接：
                    {[...new Set([...resource.resourceDomains, ...resource.connectDomains])].join(
                      "、",
                    )}
                  </p>
                )}
                <button type="button" onClick={() => setInteractive(true)}>
                  加载交互内容
                </button>
              </div>
            )
          ) : resource.image ? (
            <img src={resource.image} alt={name} loading="lazy" />
          ) : (
            <pre tabIndex={0}>{resource.text ?? "没有可预览的文本。"}</pre>
          )}
        </>
      )}
    </section>
  );
}
