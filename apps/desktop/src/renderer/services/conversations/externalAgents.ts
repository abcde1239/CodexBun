import type {
  AgentConfigAction,
  ExternalAction,
  InboundAction,
} from "@shared/conversation/externalAgents";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";
export const changed = "external-agent-change";
export const configured = "external-agent-settings";
let pending: ReturnType<typeof configureAgents> | undefined;
export function readAgentSettings() {
  if (pending) return pending;
  const request = configureAgents({ action: "list" }).finally(() => {
    if (pending === request) pending = undefined;
  });
  pending = request;
  return request;
}
export async function configureAgents(action: AgentConfigAction) {
  if (!isDesktop) return { enabled: false, profiles: [] };
  const data = await (
    await getDesktopRpc()
  ).request.externalAgentSettings(action, { maxRequestTime: 12000 });
  if (action.action !== "list") {
    // A read started before this write can no longer serve new subscribers or focus events.
    pending = undefined;
    window.dispatchEvent(new CustomEvent(configured, { detail: data }));
  }
  return data;
}
export async function agentTask(req: ExternalAction) {
  const reply = await (
    await getDesktopRpc()
  ).request.externalAgentTask(req, { maxRequestTime: 12000 });
  if (req.action !== "list" && req.action !== "prepare") window.dispatchEvent(new Event(changed));
  return reply;
}

export async function inboundAgent(req: InboundAction) {
  return (await getDesktopRpc()).request.inboundAgent(req, { maxRequestTime: 4000 });
}
