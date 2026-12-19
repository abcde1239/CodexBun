import { createInterface } from "node:readline";
const uri = "ui://workbench/dashboard";
const html = `<!doctype html><h2>MCP workbench</h2><button id="call">Add one</button><output id="value">0</output><script>
let next=0;const pending=new Map();
function request(method,params){return new Promise(resolve=>{const id=++next;pending.set(id,resolve);parent.postMessage({jsonrpc:'2.0',id,method,params},'*')})}
addEventListener('message',e=>{if(e.source!==parent)return;const m=e.data;if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}});
request('ui/initialize',{}).then(()=>parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized'},'*'));
document.querySelector('#call').onclick=async()=>{const r=await request('tools/call',{name:'add',arguments:{value:1}});document.querySelector('#value').textContent=JSON.stringify(r.result??r.error)};
</script>`;
for await (const line of createInterface({ input: process.stdin })) {
  let packet: {
    id?: number | string;
    method?: string;
    params?: { name?: string; uri?: string; arguments?: { value?: unknown } };
  };
  try {
    packet = JSON.parse(line);
  } catch {
    continue;
  }
  if (packet.id === undefined) continue;
  let result: unknown;
  switch (packet.method) {
    case "initialize":
      result = {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "workbench-fixture", version: "1" },
        capabilities: { tools: {}, resources: {} },
      };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = {
        tools: [
          {
            name: "dashboard",
            description: "Return fixture dashboard",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
            _meta: { ui: { resourceUri: uri }, "ui/resourceUri": uri },
          },
          {
            name: "add",
            description: "Return one incremented value",
            inputSchema: {
              type: "object",
              properties: { value: { type: "number" } },
              required: ["value"],
            },
            annotations: { readOnlyHint: true },
            _meta: { ui: { visibility: ["app"] } },
          },
        ],
      };
      break;
    case "resources/list":
      result = { resources: [{ uri, name: "Dashboard", mimeType: "text/html;profile=mcp-app" }] };
      break;
    case "resources/templates/list":
      result = { resourceTemplates: [] };
      break;
    case "resources/read":
      result = {
        contents: [
          {
            uri,
            mimeType: "text/html;profile=mcp-app",
            text: html,
            _meta: { ui: { csp: { resourceDomains: [], connectDomains: [] } } },
          },
        ],
      };
      break;
    case "tools/call":
      result =
        packet.params?.name === "dashboard"
          ? {
              content: [
                { type: "text", text: "fixture-dashboard" },
                {
                  type: "resource_link",
                  uri,
                  name: "Dashboard",
                  mimeType: "text/html;profile=mcp-app",
                },
              ],
              structuredContent: { value: 0 },
            }
          : {
              content: [
                { type: "text", text: String(Number(packet.params?.arguments?.value) + 1) },
              ],
              structuredContent: { value: Number(packet.params?.arguments?.value) + 1 },
            };
      break;
    default:
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: packet.id,
          error: { code: -32601, message: "Unsupported fixture request" },
        }) + "\n",
      );
      continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: packet.id, result }) + "\n");
}
