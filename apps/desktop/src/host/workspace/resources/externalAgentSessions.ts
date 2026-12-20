import { randomUUID } from "node:crypto";
import type {
  AgentConfigAction,
  AgentReply,
  AgentRow,
  ExternalAction,
  ExternalSettings,
} from "../../../shared/conversation/externalAgents.ts";
import { createAgentProfiles } from "./agentProfiles.ts";
import { recoveryJournal, scopeHash } from "./agentRecovery.ts";
import type { createExternalDelegations } from "./externalDelegations.ts";

type Registry = Pick<
  ReturnType<typeof createExternalDelegations>,
  | "active"
  | "assertCurrent"
  | "control"
  | "detach"
  | "forget"
  | "list"
  | "observe"
  | "prepare"
  | "register"
  | "restore"
>;
export type BindExternalChildren = (
  workspacePath: string,
  parentThreadId: string,
  signal: AbortSignal,
) => Registry;
export type ExternalAgentProfiles = ReturnType<typeof createAgentProfiles>;

type Session = {
  owner: AbortController;
  registry: Registry;
  peers: Map<string, string>;
  registering: Map<string, Promise<string>>;
  latestPrepare?: symbol;
  proposal?: { ticket: string; profileId: string; confirm: () => void };
};

// Windows sharing a settings directory must invalidate grants together.
const invalidations = new Map<string, Set<(profileId?: string) => void>>();
export function createExternalAgentSessions(
  bindExternalChildren: BindExternalChildren,
  directory: string,
  signal: AbortSignal,
  profiles: ExternalAgentProfiles = createAgentProfiles(directory),
) {
  const journal = recoveryJournal(directory);
  const sessions = new Map<string, Session>();
  function clear() {
    for (const s of sessions.values()) s.owner.abort();
    sessions.clear();
  }
  const listeners = invalidations.get(directory) ?? new Set<(profileId?: string) => void>();
  function invalidate(id?: string) {
    if (!id) return clear();
    for (const s of sessions.values()) {
      const peer = s.peers.get(id);
      if (peer) s.registry.detach(peer);
      s.peers.delete(id);
      if (s.proposal?.profileId === id) s.proposal = undefined;
    }
  }
  if (!signal.aborted) {
    invalidations.set(directory, listeners);
    listeners.add(invalidate);
    signal.addEventListener(
      "abort",
      () => {
        listeners.delete(invalidate);
        if (!listeners.size) invalidations.delete(directory);
        clear();
      },
      { once: true },
    );
  }
  let changing: AgentConfigAction | undefined;
  function currentProfile(id: string) {
    if (changing?.action === "remove" && changing.id === id) throw Error();
    return profiles.profile(id);
  }
  return {
    async settings(this: void, request: AgentConfigAction): Promise<ExternalSettings> {
      if (request.action === "list") return profiles.read();
      if (changing) throw Error("正在保存智能体设置");
      changing = request;
      try {
        const result = await profiles.configure(
          request,
          AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        );
        if (!result.enabled) for (const notify of listeners) notify();
        if (request.action === "remove") {
          for (const notify of listeners) notify(request.id);
          journal.change((r) => r.profileId === request.id);
        }
        return result;
      } catch {
        throw Error("无法更新智能体，请检查服务地址、凭据和连接。");
      } finally {
        changing = undefined;
      }
    },
    async task(this: void, req: ExternalAction): Promise<AgentReply> {
      try {
        signal.throwIfAborted();
        const config = profiles.read();
        if (!config.enabled) {
          clear();
          if (req.action !== "list") throw Error();
          return { rows: [] };
        }
        const { workspacePath, parentThreadId } = req;
        const key = JSON.stringify([workspacePath, parentThreadId]);
        const scope = scopeHash(key);
        const handles = journal
          .read()
          .filter((r) => r.scope === scope && config.profiles.some((p) => p.id === r.profileId))
          .slice(-24);
        let session = sessions.get(key);
        if (session) {
          try {
            session.registry.assertCurrent();
          } catch {
            session.owner.abort();
            sessions.delete(key);
            session = undefined;
          }
        }
        if (!session) {
          if (!handles.length && req.action !== "prepare") {
            if (req.action === "list") return { rows: [] };
            throw Error();
          }
          if (req.action === "confirm") throw Error();
          if (sessions.size >= 32) {
            const oldest = Array.from(sessions).find(([, s]) => !s.registry.active())?.[0];
            if (!oldest) throw Error();
            const prior = sessions.get(oldest)!;

            prior.owner.abort();
            sessions.delete(oldest);
          }
          const owner = new AbortController();
          const registry = bindExternalChildren(workspacePath, parentThreadId, owner.signal);
          session = { owner, registry, peers: new Map(), registering: new Map() };
          sessions.set(key, session);
          const map = session.peers;
          registry.observe(({ peerId, delegationId, taskId, contextId }) => {
            const profileId = Array.from(map).find(([, id]) => id === peerId)?.[0];
            if (!profileId || owner.signal.aborted) return;
            try {
              journal.change((r) => r.delegationId === delegationId, {
                scope,
                profileId,
                delegationId,
                taskId,
                contextId,
              });
            } catch {
              /* A storage failure must not interrupt an active stream. */
            }
          });
        }
        const { registry, peers, registering } = session;
        for (const [id, peer] of peers)
          if (!config.profiles.some((p) => p.id === id)) {
            registry.detach(peer);
            peers.delete(id);
          }
        const rows = (): AgentRow[] => {
          const live: AgentRow[] = registry
            .list()
            .map(
              ({
                peerId,
                name,
                delegationId,
                state,
                preview,
                result,
                task,
                canContinue,
                canCheck,
                cancelRequested,
              }) => {
                const profileId = Array.from(peers).find(([, id]) => id === peerId)?.[0];
                if (!profileId) throw Error();
                return {
                  delegationId,
                  profileId,
                  name: name ?? "Agent",
                  state,
                  preview,
                  result,
                  task,
                  canContinue,
                  canCheck,
                  cancelRequested,
                };
              },
            );
          for (const h of handles) {
            if (live.some((r) => r.delegationId === h.delegationId)) continue;
            const p = config.profiles.find((p) => p.id === h.profileId)!;
            live.push({
              delegationId: h.delegationId,
              profileId: p.id,
              name: p.name,
              state: "unknown",
              task: undefined,
              preview: undefined,
              result: undefined,
              canContinue: false,
              canCheck: true,
              recovered: true,
              cancelRequested: false,
            });
          }
          return live;
        };
        async function ensure(profileId: string) {
          const profile = currentProfile(profileId);
          const peerId = peers.get(profileId);
          if (peerId) return peerId;
          const pending = registering.get(profileId);
          if (pending) return pending;

          const registration = (async () => {
            const target = await profiles.target(profile);
            currentProfile(profileId);
            const peer = await registry.register(target);
            try {
              registry.assertCurrent();
              if (
                peer.name !== profile.name ||
                peer.protocol !== profile.protocol ||
                currentProfile(profileId).address !== peer.endpoint
              )
                throw Error();
              peers.set(profileId, peer.peerId);
              return peer.peerId;
            } catch (error) {
              registry.detach(peer.peerId);
              throw error;
            }
          })();
          registering.set(profileId, registration);
          try {
            return await registration;
          } finally {
            registering.delete(profileId);
          }
        }
        if (req.action === "prepare") {
          // Only the newest prepare in this session can publish a confirmation ticket.
          const version = Symbol();
          session.latestPrepare = version;
          session.proposal = undefined;
          const peerId = await ensure(req.profileId);
          if (session.latestPrepare !== version) throw Error();
          currentProfile(req.profileId);
          const current = rows();
          if (
            current.length >= 24 &&
            !current.some((r) => r.delegationId === req.previousId && r.state === "waiting-input")
          )
            throw Error();
          const { confirm } = registry.prepare(peerId, req.text, req.previousId);
          const ticket = randomUUID();
          session.proposal = { ticket, profileId: req.profileId, confirm };
          return { rows: current, ticket };
        }
        if (req.action === "confirm") {
          const proposal = session.proposal;
          if (!proposal || proposal.ticket !== req.ticket) throw Error();
          session.proposal = undefined;
          currentProfile(proposal.profileId);
          proposal.confirm();
        } else if (req.action === "forget") {
          if (registry.list().some((r) => r.delegationId === req.id)) registry.forget(req.id);
          journal.change((r) => r.scope === scope && r.delegationId === req.id);
          return { rows: rows().filter((r) => r.delegationId !== req.id) };
        } else if (req.action === "get" || req.action === "cancel") {
          if (!registry.list().some((r) => r.delegationId === req.id)) {
            const h = handles.find((r) => r.delegationId === req.id);
            if (!h || req.action !== "get") throw Error();
            const peerId = await ensure(h.profileId);
            currentProfile(h.profileId);
            registry.restore({ ...h, peerId });
          }
          await registry.control(req.id, req.action);
        } else if (req.action !== "list") throw Error();
        return { rows: rows() };
      } catch {
        throw Error("未能确认外部任务，请在原会话中核对。");
      }
    },
  };
}
