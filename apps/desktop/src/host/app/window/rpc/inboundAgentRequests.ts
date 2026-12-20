import { listenInboundAgent } from "../../a2a/listenInboundAgent.ts";
import { inboundPeers } from "../../a2a/inboundPeers.ts";
import { inboundHistory } from "../../../workspace/resources/inboundHistory.ts";
import {
  inboundDelegations,
  type InboundApproval,
} from "../../../workspace/resources/inboundDelegations.ts";
import type { InboundAction } from "@shared/conversation/externalAgents.ts";
import type { DesktopRequests, WindowWorkspace } from "./types.ts";

export function inboundAgentRequests(
  workspace: Pick<WindowWorkspace, "getWorkspace">,
  lifetime: AbortSignal,
  available: () => boolean,
  copy: (text: string) => void,
  approve: InboundApproval,
  binary?: string,
  directory?: string,
) {
  const journal = directory ? inboundHistory(directory) : undefined;
  let active: ReturnType<typeof start> | undefined;
  function stop() {
    const old = active;
    active = undefined;
    old?.close();
  }
  lifetime.addEventListener("abort", stop, { once: true });
  function project(path: string) {
    const selected = workspace.getWorkspace();
    if (
      !selected ||
      selected.kind === "projectless" ||
      selected.path !== path ||
      !available() ||
      lifetime.aborted
    )
      throw Error("请先选择项目");
    return selected;
  }
  function start(req: Extract<InboundAction, { action: "start" }>) {
    const path = req.workspacePath;
    const selected = project(path);
    const background = req.background === true;
    const multiTurn = req.multiTurn === true;
    const history = journal?.read(path);
    let expires = Date.now() + 10000;
    const owner = new AbortController();
    const current = () => {
      if (owner.signal.aborted || !available()) return false;
      const activeProject = workspace.getWorkspace();
      // Only background leases may outlive the original page's workspace instance.
      return background
        ? activeProject?.path === path && activeProject.kind !== "projectless"
        : activeProject === selected && Date.now() < expires;
    };
    const peers = inboundPeers(owner.signal);
    const tasks = inboundDelegations(
      current,
      (text, signal, id) => {
        const name = peers.name(id ?? "default");
        return name ? approve(text, signal, name) : Promise.resolve("deny" as const);
      },
      binary,
    );
    function changed() {
      if (!journal || owner.signal.aborted) return;
      try {
        journal.save(path, endpoint.activity());
      } catch {
        /* History is best effort; never retry execution. */
      }
    }
    const endpoint = listenInboundAgent(tasks.execute, owner.signal, {
      peers,
      multiTurn,
      changed,
      current,
    });
    const timer = setInterval(() => {
      if (!current()) stop();
    }, 1000);
    return {
      session: req.session,
      path,
      background,
      multiTurn,
      history,
      peers,
      current,
      tasks,
      endpoint,
      renew() {
        expires = Date.now() + 10000;
      },
      close() {
        clearInterval(timer);
        owner.abort();
      },
    };
  }
  const request: DesktopRequests["inboundAgent"] = (req) => {
    if (typeof req.session !== "string" || !req.session || req.session.length > 64)
      throw Error("无效授权");
    if (active && !active.current()) stop();
    if (req.action === "attach") {
      project(req.workspacePath);
      if (!active) return { history: journal?.read(req.workspacePath) };
      if (active.background && active.path === req.workspacePath) active.session = req.session;
    }
    if (req.action === "start" && !active) active = start(req);
    if (!active || active.session !== req.session) return {};
    if (req.action === "detach" && active.background) {
      active.session = "";
      return {};
    }
    if (req.action === "stop" || req.action === "detach") {
      const path = active.path;
      stop();
      return { history: journal?.read(path) };
    }
    if (req.action === "status") active.renew();
    const { endpoint, peers, background, multiTurn, history } = active;
    if (req.action === "grant") peers.grant(req.name);
    if (req.action === "revoke") endpoint.revoke(req.id);
    if (req.action === "copyPeer" || req.action === "copy") {
      const id = req.action === "copyPeer" ? req.id : "default";
      const token = peers.token(id);
      if (!token) throw Error("授权已失效");
      copy(token);
    }
    if (
      req.action === "cancel" &&
      endpoint.activity().some((row) => row.id === req.id && row.state === "working")
    )
      endpoint.cancel(req.id);
    const pending = active.tasks.awaiting();
    const rows = endpoint
      .activity()
      .map((row) =>
        row.id === pending && row.state === "working"
          ? { ...row, state: "approval" as const }
          : row,
      );
    return {
      address: endpoint.address,
      background,
      multiTurn,
      history,
      peers: peers.list(),
      rows,
      protocolRejections: endpoint.protocolRejections(),
    };
  };
  return { request, stop };
}
