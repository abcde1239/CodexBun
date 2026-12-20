import type { Packet } from "../client/appServer.ts";
const empty = (value: unknown) => Array.isArray(value) && !value.length;

export function isolatedTextOptions(disabled: { mcp_servers: object; plugins: object }) {
  return {
    ephemeral: true,
    sandbox: "read-only",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    dynamicTools: [],
    environments: [],
    config: {
      ...disabled,
      "memories.use_memories": false,
      "memories.generate_memories": false,
      project_doc_max_bytes: 0,
      web_search: "disabled",
      features: {
        apps: false,
        hooks: false,
        memories: false,
        code_mode: false,
        code_mode_host: false,
        goals: false,
        image_generation: false,
        multi_agent: false,
        multi_agent_v2: false,
        shell_tool: false,
        skip_host_skill_discovery: true,
        unified_exec: false,
        view_image: false,
      },
      tools: {
        update_plan: { enabled: false },
        experimental_request_user_input: { enabled: false },
      },
    },
  };
}
export function isolatedThreadId(start: Packet["result"], model: string, provider: string) {
  const thread = start?.thread;
  if (
    typeof thread?.id !== "string" ||
    !thread.id.trim() ||
    thread.parentThreadId != null ||
    thread.attachedToThreadId != null ||
    thread.projectId != null ||
    thread.ephemeral !== true ||
    start?.model !== model ||
    thread.model !== model ||
    start.modelProvider !== provider ||
    thread.modelProvider !== provider ||
    !empty(start.runtimeWorkspaceRoots) ||
    !empty(start.instructionSources) ||
    !empty(thread.environments) ||
    !empty(thread.turns) ||
    start.approvalPolicy !== "never" ||
    start.approvalsReviewer !== "user" ||
    start.sandbox?.type !== "readOnly" ||
    start.sandbox.networkAccess !== false ||
    start.activePermissionProfile != null
  )
    return;
  return thread.id;
}
export function isolatedAnswer() {
  let invalid = false;
  let threadId: string | undefined;
  let notifiedTurn: string | undefined;
  let terminal: string | undefined;
  let final: unknown;
  let received = false;
  let finish: () => void = () => {};
  const completed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  function fail() {
    invalid = true;
    finish();
  }
  function notification({ method, params }: Packet) {
    if (!method || !params || !threadId || params.threadId !== threadId) return;
    if (method === "model/rerouted") return fail();
    if (!["turn/started", "turn/completed", "item/started", "item/completed"].includes(method))
      return;
    const id = params.turnId ?? params.turn?.id;
    if (typeof id !== "string" || !id || (notifiedTurn && id !== notifiedTurn)) return fail();
    notifiedTurn = id;
    if (method === "turn/completed") {
      if (terminal || params.turn?.id !== id) return fail();
      terminal = params.turn.status;
      finish();
      return;
    }
    const item = params.item;
    if (!item) return;
    if (!["userMessage", "agentMessage", "reasoning"].includes(item.type)) return fail();
    if (method === "item/completed" && item.type === "agentMessage") {
      if (item.phase === "commentary" || item.phase === "partial_answer") return;
      if (received || terminal || (item.phase != null && item.phase !== "final_answer"))
        return fail();
      received = true;
      final = item.text;
    }
  }
  return {
    notification,
    fail,
    bind(id: string) {
      threadId = id;
    },
    get invalid() {
      return invalid;
    },
    async read(turnId: string) {
      await completed;
      if (
        !invalid &&
        notifiedTurn === turnId &&
        terminal === "completed" &&
        typeof final === "string"
      )
        return final;
    },
  };
}
