import { resolveContextReference } from "../context/resolveContextReference.ts";
import { resolveOutputReference } from "../context/resolveOutputReference.ts";
import { maxDelegationReferences } from "../../../shared/conversation/delegation.ts";
import { allowsLocalPathSharing } from "../../../shared/conversation/externalAgents.ts";
import { randomUUID } from "node:crypto";
import type {
  AgentConfigAction,
  AgentReply,
  AgentRow,
  AgentScope,
  ExternalAction,
  ExternalSettings,
} from "../../../shared/conversation/externalAgents.ts";
import { createAgentProfiles } from "./agentProfiles.ts";
import { externalAgentHistory } from "./externalAgentHistory.ts";
import { recoveryJournal, scopeHash } from "./agentRecovery.ts";
import type { createExternalDelegations } from "./externalDelegations.ts";

type Registry = Pick<
  ReturnType<typeof createExternalDelegations>,
  | "active"
  | "assertCurrent"
  | "operation"
  | "control"
  | "detach"
  | "forget"
  | "list"
  | "observe"
  | "prepare"
  | "refreshCapabilities"
  | "register"
  | "restore"
  | "taskId"
>;
export type BindExternalChildren = (
  workspacePath: string,
  parentThreadId: string,
  signal: AbortSignal,
) => Registry;
export type ExternalAgentProfiles = ReturnType<typeof createAgentProfiles>;

type PeerBinding = Awaited<ReturnType<Registry["register"]>>;
type LiveRow = ReturnType<Registry["list"]>[number];

function liveRow(row: LiveRow, profileId: string, detail: boolean, savedTask?: string): AgentRow {
  const {
    delegationId,
    previousId,
    earlier,
    name,
    state,
    preview,
    result,
    task,
    unverified,
    canContinue,
    canCheck,
    cancelRequested,
  } = row;
  return {
    delegationId,
    ...(previousId !== undefined && { previousId }),
    ...(earlier && { earlier }),
    profileId,
    name: name ?? "Agent",
    state,
    preview,
    result: detail ? result : undefined,
    task: savedTask || task,
    ...(savedTask && { savedExcerpt: true as const }),
    ...(unverified && { unverified: true }),
    canContinue,
    canCheck,
    cancelRequested,
  };
}

type Session = ProposalSlot & {
  owner: AbortController;
  registry: Registry;
  peers: Map<string, PeerBinding>;
  registering: Map<string, Promise<string>>;
  calls: WeakMap<object, ProposalSlot>;
  pending: Map<string, { wake: AbortController; retention?: object }>;
};
type ProposalSlot = {
  latestPrepare?: symbol;
  proposal?: {
    ticket: string;
    profileId: string;
    previousId?: string;
    confirm: ReturnType<Registry["prepare"]>["confirm"];
    valid?: () => Promise<boolean>;
    address: string;
  };
};

type Outcome = "completed" | "failed" | "question" | "auth";
const noticeState: Partial<Record<AgentRow["state"], Outcome>> = {
  completed: "completed",
  failed: "failed",
  "waiting-input": "question",
  "waiting-auth": "auth",
};

// Windows sharing a settings directory must invalidate grants together.
type Invalidate = (
  profileId?: string,
  change?: boolean | "history" | { key: string; delegationId: string },
  modes?: string[],
) => void;
const invalidations = new Map<string, Set<Invalidate>>();
export function createExternalAgentSessions(
  bindExternalChildren: BindExternalChildren,
  directory: string,
  signal: AbortSignal,
  profiles: ExternalAgentProfiles = createAgentProfiles(directory),
  settled?: (scope: AgentScope) => void,
  outcome?: (scope: AgentScope, status: Outcome) => void,
) {
  const journal = recoveryJournal(directory);
  const history = externalAgentHistory(directory);
  // Consent belongs to future dispatches only. Revocation invalidates in-flight saves,
  // including when the profile is opted in again before those requests settle.
  const historyTokens = new Map<string, object>();
  const sessions = new Map<string, Session>();
  function clear() {
    historyTokens.clear();
    for (const s of sessions.values()) s.owner.abort();
    sessions.clear();
  }
  const listeners = invalidations.get(directory) ?? new Set<Invalidate>();
  const invalidate: Invalidate = (id, streaming, modes) => {
    if (typeof streaming === "object") {
      const pending = sessions.get(streaming.key)?.pending.get(streaming.delegationId);
      if (pending) pending.retention = undefined;
      return;
    }
    if (!id) return clear();
    if (streaming === "history" || streaming === undefined) historyTokens.delete(id);
    if (streaming === "history") return;
    for (const s of sessions.values()) {
      const peer = s.peers.get(id)?.peerId;
      // A pending discovery predates this check/removal and cannot install its card.
      s.registering.delete(id);
      if (streaming !== undefined) {
        if (peer) s.registry.refreshCapabilities(peer, streaming, modes);
        continue;
      }
      if (peer) s.registry.detach(peer);
      s.peers.delete(id);
      if (s.proposal?.profileId === id) s.proposal = undefined;
    }
  };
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
    peek(this: void, { workspacePath, parentThreadId }: AgentScope): AgentRow[] {
      try {
        signal.throwIfAborted();
        const session = sessions.get(JSON.stringify([workspacePath, parentThreadId]));
        if (!session) return [];
        const config = profiles.read();
        if (!config.enabled) return [];
        const rows = session.registry.list().reverse();
        return rows.map((row) => {
          const binding = [...session.peers].find(([, peer]) => peer.peerId === row.peerId);
          if (!binding) throw Error();
          const [profileId, peer] = binding;
          const profile = config.profiles.find((p) => p.id === profileId);
          if (
            !profile ||
            profile.address !== peer.endpoint ||
            profile.name !== peer.name ||
            profile.protocol !== peer.protocol ||
            (changing?.action === "remove" && changing.id === profileId)
          )
            throw Error();
          return liveRow(row, profileId, true);
        });
      } catch {
        return [];
      }
    },
    operation(this: void, { workspacePath, parentThreadId }: AgentScope, id: string) {
      return sessions.get(JSON.stringify([workspacePath, parentThreadId]))?.registry.operation(id);
    },
    settlement(this: void, { workspacePath, parentThreadId }: AgentScope, id: string) {
      const session = sessions.get(JSON.stringify([workspacePath, parentThreadId]));
      const pending = session?.pending.get(id);
      if (session && pending) return AbortSignal.any([session.owner.signal, pending.wake.signal]);
    },
    async settings(this: void, request: AgentConfigAction): Promise<ExternalSettings> {
      if (request.action === "list") return profiles.read();
      if (changing) throw Error("正在保存智能体设置");
      changing = request;
      try {
        let modes: string[] | undefined;
        if (request.action === "retainHistory" && request.enabled === false)
          for (const notify of listeners) notify(request.id, "history");
        const result = await profiles.configure(
          request,
          AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          (checked) => {
            modes = checked;
          },
        );
        if (!result.enabled) for (const notify of listeners) notify();
        if (request.action === "check") {
          const checked = result.profiles.find((p) => p.id === request.id);
          if (checked) for (const notify of listeners) notify(checked.id, checked.streaming, modes);
        }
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
    async task(
      this: void,
      req: ExternalAction,
      guard?: () => void,
      callOwner?: object,
    ): Promise<AgentReply> {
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
        const taskBinding = (profileId: string, taskId: string) =>
          scopeHash(JSON.stringify([scope, profileId, taskId]));
        const readHandles = () =>
          journal
            .read()
            .filter((r) => r.scope === scope && config.profiles.some((p) => p.id === r.profileId))
            .slice(-24);
        const handles = readHandles();
        function savedRows() {
          const current = profiles.read();
          if (!current.enabled || !current.profiles.some((p) => p.retainHistory)) return [];
          return history.list(scope, (id) =>
            current.profiles.some((p) => p.id === id && p.retainHistory),
          );
        }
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
          if (!handles.length && req.action !== "prepare" && !savedRows().length) {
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
          session = {
            owner,
            registry,
            calls: new WeakMap(),
            pending: new Map(),
            peers: new Map(),
            registering: new Map(),
          };
          sessions.set(key, session);
          const map = session.peers;
          registry.observe(
            ({ peerId, delegationId, previousId, taskId, contextId }) => {
              const profileId = Array.from(map).find(([, peer]) => peer.peerId === peerId)?.[0];
              if (!profileId || owner.signal.aborted) return;
              try {
                journal.change((r) => r.scope === scope && r.delegationId === delegationId, {
                  scope,
                  profileId,
                  delegationId,
                  previousId,
                  taskId,
                  contextId,
                });
              } catch {
                /* A storage failure must not interrupt an active stream. */
              }
            },
            outcome
              ? (state) => {
                  const status = noticeState[state];
                  if (status && !signal.aborted && !owner.signal.aborted)
                    void Promise.resolve(outcome({ workspacePath, parentThreadId }, status)).catch(
                      () => {},
                    );
                }
              : undefined,
          );
        }
        const { registry, peers, registering, owner } = session;
        for (const [id, peer] of peers)
          if (!config.profiles.some((p) => p.id === id)) {
            registry.detach(peer.peerId);
            peers.delete(id);
          }
        const rows = (): AgentRow[] => {
          const handles = readHandles();
          const displayHistory = req.action === "list" || req.action === "forget";
          const archived = displayHistory || req.action === "get" ? savedRows() : [];
          const savedFor = (delegationId: string, profileId: string) =>
            archived.find((r) => r.delegationId === delegationId && r.profileId === profileId);
          const live: AgentRow[] = registry
            .list(req.action === "list" ? req.detailId : undefined)
            .map((row) => {
              const { peerId, task, delegationId } = row;
              const profileId = Array.from(peers).find(([, peer]) => peer.peerId === peerId)?.[0];
              if (!profileId) throw Error();
              // Only the prompt can come from matching history; controls and results stay live.
              const savedTask =
                !task &&
                handles.some((h) => h.delegationId === delegationId && h.profileId === profileId)
                  ? savedFor(delegationId, profileId)?.turn.task
                  : undefined;
              return liveRow(
                row,
                profileId,
                req.action === "list" && req.detailId === delegationId,
                savedTask,
              );
            });
          const historic = (item: (typeof archived)[number]): AgentRow => {
            const { profileId, delegationId, previousId, state, turn, earlier } = item;
            const detail = req.action === "list" && req.detailId === delegationId;
            return {
              delegationId,
              profileId,
              ...(previousId && { previousId }),
              name: config.profiles.find((p) => p.id === profileId)?.name ?? "Agent",
              state,
              task: turn.task,
              ...(turn.task && { savedExcerpt: true }),
              preview: turn.answer?.slice(0, 240),
              ...(detail &&
                turn.answer && { result: { text: turn.answer, truncated: turn.partial } }),
              ...(detail && earlier?.length && { earlier }),
              historical: true,
              canContinue: false,
              canCheck: false,
              cancelRequested: false,
            };
          };
          for (const h of handles) {
            if (live.some((r) => r.delegationId === h.delegationId)) continue;
            const saved = displayHistory ? savedFor(h.delegationId, h.profileId) : undefined;
            if (saved) {
              live.push({ ...historic(saved), canCheck: true, recovered: true });
              continue;
            }
            const p = config.profiles.find((p) => p.id === h.profileId)!;
            live.push({
              delegationId: h.delegationId,
              ...(h.previousId && { previousId: h.previousId }),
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
          // Live work and existing recovery handles take priority; display-only
          // history does not consume an active delegation slot or bind a peer.
          if (displayHistory) {
            for (const saved of archived.toReversed()) {
              if (live.length >= 24) break;
              if (!live.some((r) => r.delegationId === saved.delegationId))
                live.push(historic(saved));
            }
          }
          return live;
        };
        async function ensure(profileId: string) {
          const profile = currentProfile(profileId);
          const peerId = peers.get(profileId)?.peerId;
          if (peerId) return peerId;
          const pending = registering.get(profileId);
          if (pending) return pending;

          async function registerPeer(): Promise<string> {
            const target = await profiles.target(profile);
            currentProfile(profileId);
            const peer = await registry.register(target);
            try {
              registry.assertCurrent();
              if (
                registering.get(profileId) !== registration ||
                peer.name !== profile.name ||
                peer.protocol !== profile.protocol ||
                currentProfile(profileId).address !== peer.endpoint
              )
                throw Error();
              const live = currentProfile(profileId);
              if (live.streaming !== profile.streaming && live.streaming !== peer.streaming)
                throw Error();
              peers.set(profileId, peer);
              return peer.peerId;
            } catch (error) {
              registry.detach(peer.peerId);
              throw error;
            }
          }
          const registration = registerPeer();
          registering.set(profileId, registration);
          try {
            return await registration;
          } finally {
            if (registering.get(profileId) === registration) registering.delete(profileId);
          }
        }
        // Manual previews supersede one another. Concurrent model calls each own a private
        // preview, scoped to this lease and never selectable by RPC or model arguments.
        let slot: ProposalSlot = session;
        if (callOwner) {
          slot = session.calls.get(callOwner) ?? {};
          if (req.action === "prepare") session.calls.set(callOwner, slot);
        }
        if (req.action === "prepare") {
          const version = Symbol();
          slot.latestPrepare = version;
          slot.proposal = undefined;
          const address = currentProfile(req.profileId).address;
          const { context, references } = req;
          const hasPointers =
            context !== undefined || references !== undefined || req.output !== undefined;
          if (
            "reference" in req ||
            !req.text.trim() ||
            (hasPointers && (!allowsLocalPathSharing(address) || req.previousId !== undefined)) ||
            // Lists and output pointers require the host tool's explicit approval flow.
            ((references !== undefined || req.output !== undefined) && !callOwner) ||
            (references !== undefined &&
              (context !== undefined ||
                !Array.isArray(references) ||
                references.length < 1 ||
                references.length > maxDelegationReferences))
          )
            throw Error();
          const peerId = await ensure(req.profileId);
          if (slot.latestPrepare !== version) throw Error();
          currentProfile(req.profileId);
          const current = rows();
          if (
            current.length >= 24 &&
            !current.some((r) => r.delegationId === req.previousId && r.state === "waiting-input")
          )
            throw Error();
          registry.assertCurrent();
          const selected = references ?? (context === undefined ? [] : [context]);
          const resolved = selected.length
            ? await Promise.all(
                Array.from(selected, (reference) =>
                  resolveContextReference(workspacePath, reference, owner.signal),
                ),
              )
            : [];
          const output =
            req.output === undefined
              ? undefined
              : await resolveOutputReference(workspacePath, req.output, owner.signal);
          if (slot.latestPrepare !== version || peers.get(req.profileId)?.peerId !== peerId)
            throw Error();
          if (currentProfile(req.profileId).address !== address) throw Error();
          // Text-only peers receive a data block, not host-authored task instructions.
          const pointers = {
            context: context === undefined ? undefined : resolved[0]?.pointer,
            references:
              references === undefined ? undefined : resolved.map(({ pointer }) => pointer),
            output: output?.pointer,
          };
          const text = hasPointers ? `${req.text}\n\n${JSON.stringify(pointers)}` : req.text;
          const checks = output ? [...resolved, output] : resolved;
          const { confirm, preview } = registry.prepare(peerId, text, req.previousId, req.text);
          const ticket = randomUUID();
          if (preview.endpoint !== address) throw Error();
          slot.proposal = {
            ticket,
            address,
            profileId: req.profileId,
            previousId: req.previousId,
            confirm,
            valid: checks.length
              ? async () =>
                  (await Promise.all(checks.map((reference) => reference.valid()))).every(Boolean)
              : undefined,
          };
          return { rows: current, ticket, ...(hasPointers && { preview: preview.text }) };
        }
        if (req.action === "confirm") {
          const proposal = slot.proposal;
          if (!proposal || proposal.ticket !== req.ticket) throw Error();
          slot.proposal = undefined;
          if (currentProfile(proposal.profileId).address !== proposal.address) throw Error();
          if (proposal.valid) {
            const version = slot.latestPrepare;
            const valid = await proposal.valid();
            registry.assertCurrent();
            if (currentProfile(proposal.profileId).address !== proposal.address) throw Error();
            if (!valid || version !== slot.latestPrepare)
              return { rows: rows(), staleReference: true };
          }
          const retain = currentProfile(proposal.profileId).retainHistory;
          let token = retain ? historyTokens.get(proposal.profileId) : undefined;
          if (retain && !token) historyTokens.set(proposal.profileId, (token = {}));
          const { delegationId, done } = proposal.confirm(guard);
          if (delegationId === proposal.previousId) {
            try {
              // The peer is reusing an ID for new input. Never enrich the prior
              // saved exchange with a response to the new one.
              history.seal(scope, proposal.profileId, delegationId);
            } catch {
              /* Content retention is optional. */
            }
          }
          const watch = { wake: new AbortController(), retention: token };
          const pending = session.pending;
          pending.set(delegationId, watch);
          const notify = async () => {
            const latest = pending.get(delegationId) === watch;
            if (latest) pending.delete(delegationId);
            watch.wake.abort();
            if (
              latest &&
              watch.retention &&
              historyTokens.get(proposal.profileId) === watch.retention
            ) {
              try {
                registry.assertCurrent();
                if (currentProfile(proposal.profileId).retainHistory) {
                  const row = registry
                    .list(delegationId)
                    .find((r) => r.delegationId === delegationId);
                  if (
                    row &&
                    !row.unverified &&
                    row.peerId === peers.get(proposal.profileId)?.peerId
                  ) {
                    const taskId = row.canCheck ? registry.taskId(delegationId) : undefined;
                    history.save(
                      scope,
                      proposal.profileId,
                      {
                        ...row,
                        profileId: proposal.profileId,
                        name: row.name ?? "Agent",
                      },
                      taskId ? taskBinding(proposal.profileId, taskId) : undefined,
                    );
                  }
                }
              } catch {
                // Content retention is optional and must not affect the delegation or its wakeup.
              }
            }
            if (!settled) return;
            if (signal.aborted || owner.signal.aborted) return;
            try {
              registry.assertCurrent();
              const route = { workspacePath, parentThreadId };
              await Promise.resolve(settled(route));
            } catch {
              /* A stale lease or a refresh failure must not affect the delegation. */
            }
          };
          void done.then(notify, notify);
          return { rows: rows(), delegationId };
        } else if (req.action === "forget") {
          if (registry.list().some((r) => r.delegationId === req.id)) registry.forget(req.id);
          for (const notify of listeners) notify(undefined, { key, delegationId: req.id });
          history.remove((r) => r.scope === scope && r.delegationId === req.id);
          journal.change((r) => r.scope === scope && r.delegationId === req.id);
          return { rows: rows().filter((r) => r.delegationId !== req.id) };
        } else if (req.action === "get" || req.action === "cancel") {
          const attached = registry.list().find((r) => r.delegationId === req.id);
          const h = handles.find((r) => r.delegationId === req.id);
          const queryProfile = attached
            ? [...peers].find(([, peer]) => peer.peerId === attached.peerId)?.[0]
            : h?.profileId;
          let pending: ReturnType<typeof history.pending>;
          if (req.action === "get" && queryProfile) {
            try {
              if (currentProfile(queryProfile).retainHistory)
                pending = history.pending(scope, queryProfile, req.id);
            } catch {
              /* Reading a remote task does not depend on local history. */
            }
          }
          if (!attached) {
            if (!h || req.action !== "get") throw Error();
            const peerId = await ensure(h.profileId);
            currentProfile(h.profileId);
            // Discovery can outlive a forget or another window updating the recovery handle.
            // Keep the binding for later replies and control, not just the discovery await.
            const isCurrent = (contextId?: string) => {
              const current = journal
                .read()
                .find((r) => r.scope === scope && r.delegationId === req.id);
              return (
                current?.profileId === h.profileId &&
                current.taskId === h.taskId &&
                current.previousId === h.previousId &&
                current.contextId === contextId
              );
            };
            if (!isCurrent(h.contextId)) throw Error();
            if (!registry.list().some((r) => r.delegationId === req.id))
              registry.restore({ ...h, peerId }, isCurrent);
          }
          const cancelOutcome = await registry.control(
            req.id,
            req.action,
            guard,
            pending && queryProfile
              ? (view, peerId, taskId) => {
                  try {
                    if (
                      pending &&
                      peers.get(queryProfile)?.peerId === peerId &&
                      pending.binding === taskBinding(queryProfile, taskId) &&
                      currentProfile(queryProfile).retainHistory
                    )
                      history.finish(scope, queryProfile, req.id, pending, view);
                  } catch {
                    /* A history error must not invalidate a verified remote receipt. */
                  }
                }
              : undefined,
          );
          if (req.action === "cancel") return { rows: rows(), cancelOutcome };
        } else if (req.action !== "list") throw Error();
        return { rows: rows() };
      } catch {
        throw Error("未能确认外部任务，请在原会话中核对。");
      }
    },
  };
}
