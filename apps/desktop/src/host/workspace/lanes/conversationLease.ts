import type { Workspace } from "@shared/workspace/workspace.ts";
import type { AgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import type { VerifiedChildScope } from "../../codex/threads/projectThreads.ts";
import type { SendPolicy } from "../../codex/turns/permissionAdapter.ts";
import type { Conversation } from "../turns/mainChatSubmission.ts";

type LeaseState = {
  current: Workspace | null;
  controller?: AbortController;
  opening?: Promise<Conversation>;
  session?: Conversation;
  closing?: Promise<void>;
  windowClosed: boolean;
  scratch?: { workspace: Workspace };
  exhaustedScratch?: Workspace;
  latestTurn?: unknown;
  hydrated: boolean;
  mcpRead?: { controller: AbortController };
};

type Binding = {
  title: string;
  initialThreadName?: string;
  useProviderDefault?: boolean;
  childScope?: VerifiedChildScope;
  beforeBind?: (conversation: Conversation) => void | Promise<void>;
};

export function createConversationLease({
  state,
  retired,
  launch,
  bindNew,
}: {
  state: LeaseState;
  retired: WeakSet<Conversation>;
  launch: (
    workspace: Workspace,
    resumeThreadId: string | undefined,
    owner: AbortController,
    mode: SendPolicy,
    agentsConcurrencyLimit?: AgentsConcurrencyLimit,
    useProviderDefault?: boolean,
    initialThreadName?: string,
    childScope?: VerifiedChildScope,
  ) => Promise<Conversation>;
  bindNew: (workspace: Workspace, conversation: Conversation, binding?: Binding) => void;
}) {
  const childScopes = new WeakMap<Promise<Conversation>, VerifiedChildScope>();
  let scratchRetirement: Promise<void> | undefined;
  function connect(
    workspace: Workspace,
    resumeThreadId?: string,
    mode: SendPolicy = "read-only",
    agentsConcurrencyLimit?: AgentsConcurrencyLimit,
    binding?: Binding,
  ) {
    const childScope = binding?.childScope;
    if (childScope && (mode !== "read-only" || resumeThreadId !== childScope.threadId))
      throw new Error("已核验的子代理会话仅允许明确选择后的只读续聊。");
    if (state.opening) {
      const bound = childScopes.get(state.opening);
      if (
        bound?.threadId !== childScope?.threadId ||
        bound?.parentThreadId !== childScope?.parentThreadId
      )
        throw new Error("无法复用父线程归属不同的会话连接，消息未发送。");
    } else {
      const owner = new AbortController();
      state.controller = owner;
      state.opening = launch(
        workspace,
        resumeThreadId,
        owner,
        mode,
        agentsConcurrencyLimit,
        binding?.useProviderDefault,
        binding?.initialThreadName,
        childScope,
      )
        .then(async (conversation) => {
          try {
            if (binding?.beforeBind) await binding.beforeBind(conversation);
            if (
              state.controller !== owner ||
              owner.signal.aborted ||
              state.windowClosed ||
              state.closing ||
              state.current !== workspace
            )
              throw new Error("Workspace conversation is no longer active");
            if (!resumeThreadId) bindNew(workspace, conversation, binding);
            return (state.session = conversation);
          } catch (error) {
            await conversation.close();
            throw error;
          }
        })
        .catch((error: unknown) => {
          if (state.controller === owner) state.opening = undefined;
          throw error;
        });
      if (childScope) childScopes.set(state.opening, childScope);
    }
    return state.opening;
  }

  function retireScratchConnection(workspace: Workspace, conversation: Conversation) {
    if (
      state.scratch?.workspace !== workspace ||
      state.current !== workspace ||
      state.session !== conversation ||
      state.windowClosed ||
      state.closing
    )
      return;
    state.exhaustedScratch = workspace;
    retired.add(conversation);
    const owner = state.controller;
    state.session = undefined;
    state.opening = undefined;
    state.controller = undefined;
    state.latestTurn = undefined;
    state.hydrated = false;
    state.mcpRead?.controller.abort();
    // Keep the active submission reserved until retirement completes and the
    // correlated error has been delivered. release() would discard it early.
    // A concurrent window close still waits before disposing the scratch cwd.
    const cleanup = (scratchRetirement = Promise.resolve()
      .then(() => conversation.close())
      .catch(() => {
        /* A failed cleanup cannot reauthorize this connection. */
      })
      .finally(() => {
        scratchRetirement = undefined;
      }));
    owner?.abort();
    return cleanup;
  }

  function releaseConnection(detach = false) {
    if (state.closing) return state.closing;
    if (!state.opening) {
      state.session = undefined;
      return scratchRetirement ?? Promise.resolve();
    }
    // A window may close while the App Server handshake is still running.
    if (!state.session || retired.has(state.session)) state.controller?.abort();
    const closing = state.opening.then(
      (conversation) => conversation.close(),
      () => {},
    );
    function clear() {
      state.session = undefined;
      state.opening = undefined;
      state.controller = undefined;
      state.closing = undefined;
    }
    if (detach) {
      // A saved route installs its new connection synchronously. Closing the
      // old connection must not clear that new owner when it finishes.
      clear();
      return closing;
    }
    state.closing = closing.finally(clear);
    return state.closing;
  }

  return { connect, retireScratchConnection, releaseConnection };
}
