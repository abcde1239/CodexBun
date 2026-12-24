// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AgentReply, AgentRow, ExternalAction } from "@shared/conversation/externalAgents";
import {
  ExternalChildren,
  externalTaskGroups,
  useExternalRows,
  type ExternalTaskRoute,
} from "@renderer/features/externalAgents/ExternalChildren";
import {
  ProjectTools,
  type ProjectToolRequest,
} from "@renderer/features/projectTools/components/ProjectTools";
import { ExternalTaskPanel } from "@renderer/features/sidechat/components/ExternalTaskPanel";
import { externalTaskPanelMessages as messages } from "@renderer/features/sidechat/components/ExternalTaskPanel.locale";

const request = vi.hoisted(() => ({
  externalAgentSettings: vi.fn(),
  externalAgentTask: vi.fn<(req: ExternalAction) => Promise<AgentReply>>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));

const scope = { workspacePath: "project", parentThreadId: "parent" };
function row(delegationId: string, previousId?: string, profileId = "peer"): AgentRow {
  return {
    delegationId,
    previousId,
    profileId,
    name: "Peer",
    state: "completed",
    canCheck: false,
    canContinue: true,
    cancelRequested: false,
  };
}
const first = row("first");
const next = row("next", "first");
const branch = row("branch", "first");
const profile = {
  id: "peer",
  name: "Peer",
  address: "https://example.org/",
  protocol: "1.0",
  streaming: true,
};
function reply(id?: string, text = `${id} result`): AgentReply {
  return {
    rows: [next, first, branch].map((row) =>
      row.delegationId === id
        ? {
            ...row,
            task: `${id} prompt`,
            result: { text, truncated: false },
          }
        : row,
    ),
  };
}
const composerField = (container: ParentNode) =>
  container.querySelector<HTMLTextAreaElement>(".a2a-task-composer textarea")!;
const editComposer = (container: ParentNode, text: string) =>
  act(async () => {
    const field = composerField(container);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submitComposer = (container: ParentNode) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>('.a2a-task-composer button[type="submit"]')!.click();
  });
const route = (delegationId: string, workspacePath = scope.workspacePath): ExternalTaskRoute => ({
  name: "Peer",
  delegationId,
  scope: { ...scope, workspacePath },
});
function harness() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.externalAgentSettings.mockResolvedValue({ enabled: true, profiles: [profile] });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return {
    container,
    render: (task: ExternalTaskRoute, blocked = false, main = false) =>
      act(async () =>
        root.render(<ExternalTaskPanel task={task} active blocked={blocked} main={main} />),
      ),
    rows: () => Array.from(container.querySelectorAll<HTMLButtonElement>("nav button")),
    get output() {
      return container.querySelector(".a2a-task-output")?.textContent;
    },
    async done() {
      await act(async () => root.unmount());
      container.remove();
    },
    root,
  };
}
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test("only present predecessors of the same profile form groups; missing, self and cyclic edges never hide records", () => {
  expect(
    externalTaskGroups([
      next,
      row("absent", "pruned"),
      first,
      row("foreign", "first", "other"),
      branch,
      row("self", "self"),
      row("cycle-one", "cycle-two"),
      row("cycle-two", "cycle-one"),
    ]).map((group) => group.map((item) => item.delegationId)),
  ).toEqual([
    ["absent"],
    ["first", "next", "branch"],
    ["foreign"],
    ["self"],
    ["cycle-one"],
    ["cycle-two"],
  ]);
});

test("the summary opens each numbered history record on its own exact route", async () => {
  const h = harness();
  try {
    request.externalAgentTask.mockResolvedValue(reply());
    const open = vi.fn();
    function Summary() {
      const observation = useExternalRows(scope.workspacePath, scope.parentThreadId, true, true);
      return <ExternalChildren {...observation} onOpen={open} />;
    }
    await act(async () => h.root.render(<Summary />));
    const buttons = Array.from(
      h.container.querySelectorAll<HTMLButtonElement>("button.thread-summary-child"),
    );
    expect(buttons).toHaveLength(3);
    expect(new Set(buttons.map((button) => button.textContent)).size).toBe(3);
    expect(buttons[0]!.disabled).toBe(false);
    await act(async () => buttons[0]!.click());
    await act(async () => buttons[2]!.click());
    expect(open.mock.calls).toEqual([
      [route("first"), buttons[0]],
      [route("branch"), buttons[2]],
    ]);
    expect(request.externalAgentTask).toHaveBeenCalledExactlyOnceWith(
      { ...scope, action: "list", detailId: undefined },
      expect.anything(),
    );
  } finally {
    await h.done();
  }
});

test("switching A to B and back never flashes stale details, resets controls, and keeps focus on navigation", async () => {
  const h = harness();
  const pendingBranch = Promise.withResolvers<AgentReply>();
  const newFirst = Promise.withResolvers<AgentReply>();
  let firstReads = 0;
  request.externalAgentTask.mockImplementation(async (req) => {
    if (req.action !== "list") throw Error("unexpected control");
    if (req.detailId === "branch") return pendingBranch.promise;
    if (req.detailId === "first" && firstReads++ > 0) return newFirst.promise;
    return reply(req.detailId);
  });
  try {
    await h.render(route("first"));
    expect(h.output).toBe("first result");
    let [a, , b] = h.rows();
    expect(a?.getAttribute("aria-current")).toBe("true");
    await editComposer(h.container, "Draft tied to first");
    expect(composerField(h.container).value).toBe("Draft tied to first");
    await act(async () => {
      b!.focus();
      b!.click();
    });
    expect(h.output).toBeUndefined();
    expect(h.container.querySelector(".a2a-task-content")?.textContent).not.toContain(
      "first prompt",
    );
    expect(h.container.querySelector(".a2a-task-composer, footer")).toBeNull();
    expect(b?.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(b);
    [a] = h.rows();
    await act(async () => a!.click());
    expect(h.output).toBeUndefined();
    await act(async () => pendingBranch.resolve(reply("branch")));
    expect(h.output).toBeUndefined();
    await act(async () => newFirst.resolve(reply("first", "fresh first result")));
    expect(h.output).toBe("fresh first result");
    expect(composerField(h.container).value).toBe("");
  } finally {
    await h.done();
  }
});

test("a late detail error keeps history navigable; a workspace switch cannot retain a reused record ID", async () => {
  const h = harness();
  const unavailable = Promise.withResolvers<AgentReply>();
  const other = Promise.withResolvers<AgentReply>();
  request.externalAgentTask.mockImplementation(async (req) => {
    if (req.action !== "list") throw Error("unexpected control");
    if (req.workspacePath === "elsewhere") return other.promise;
    if (req.detailId === "next") return unavailable.promise;
    return reply(req.detailId);
  });
  try {
    await h.render(route("first"));
    await act(async () => h.rows()[1]!.click());
    await act(async () => unavailable.reject(Error("temporary error")));
    expect(h.container.textContent).toContain(messages.error);
    expect(h.rows()).toHaveLength(3);
    expect(h.output).toBeUndefined();
    await act(async () => h.rows()[0]!.click());
    expect(h.output).toBe("first result");
    await h.render(route("first", "elsewhere"), true);
    expect(h.output).toBeUndefined();
    expect(h.rows()).toHaveLength(0);
    await act(async () => other.resolve(reply("first", "other workspace result")));
    expect(h.output).toBe("other workspace result");
    expect(h.rows().every((button) => button.disabled)).toBe(true);
  } finally {
    await h.done();
  }
});

test("panel rows use task snippets and compact status, label partial output, and honor reopening from the summary", async () => {
  const h = harness();
  request.externalAgentTask.mockImplementation(async (req) => {
    if (req.action === "prepare") return { rows: [], ticket: `for-${req.previousId}` };
    if (req.action !== "list") throw Error("unexpected control");
    const response = reply(req.detailId);
    return {
      rows: response.rows.map((item) => ({
        ...item,
        task: item.delegationId === "branch" ? undefined : ` Review ${item.delegationId} `,
        result: item.result && { ...item.result, truncated: item.delegationId === "first" },
      })),
    };
  });
  function Fixture() {
    const summary = useExternalRows(scope.workspacePath, scope.parentThreadId, true, true);
    const [opening, setOpening] = useState<ProjectToolRequest>();
    return (
      <>
        <div data-summary>
          <ExternalChildren
            {...summary}
            onOpen={(task) => setOpening({ tool: "a2a-task", task })}
          />
        </div>
        <ProjectTools
          workspace={{ path: scope.workspacePath, name: "Project" }}
          parentThreadId={scope.parentThreadId}
          onClose={() => {}}
          request={opening}
          visible
        />
      </>
    );
  }
  try {
    await act(async () => h.root.render(<Fixture />));
    const fromSummary = h.container.querySelector<HTMLButtonElement>("[data-summary] button");
    expect(fromSummary?.textContent).toContain("Peer");
    await act(async () => fromSummary!.click());
    const panel = h.container.querySelector('[data-tool-panel="a2a-task"]');
    expect(panel).not.toBeNull();
    const history = () => Array.from(panel!.querySelectorAll<HTMLButtonElement>("nav button"));
    const [a, b, c] = history();
    expect(a?.textContent).toContain("Review first");
    expect(b?.textContent).toContain("Review next");
    expect(history().every((button) => !/Peer|A2A/.test(button.textContent ?? ""))).toBe(true);
    expect(c?.querySelector(".thread-summary-child-label")).toBeNull();
    expect(h.container.textContent).toContain(messages.partialResult);
    expect(h.output).toBe("first result");
    await act(async () => b!.click());
    expect(h.output).toBe("next result");
    expect(h.container.textContent).not.toContain(messages.partialResult);
    await editComposer(panel!, "Draft for next");
    await submitComposer(panel!);
    expect(composerField(panel!).readOnly).toBe(true);
    expect(request.externalAgentTask).toHaveBeenCalledWith(
      {
        ...scope,
        action: "prepare",
        profileId: profile.id,
        previousId: "next",
        text: "Draft for next",
      },
      expect.anything(),
    );
    await act(async () => fromSummary!.click());
    expect(Array.from(h.container.querySelectorAll('[data-tool-panel="a2a-task"]'))).toEqual([
      panel,
    ]);
    expect(history()[0]?.getAttribute("aria-current")).toBe("true");
    expect(h.output).toBe("first result");
    expect(composerField(panel!).value).toBe("");
    expect(composerField(panel!).readOnly).toBe(false);
    await editComposer(panel!, "Draft for first");
    await submitComposer(panel!);
    expect(request.externalAgentTask).toHaveBeenCalledWith(
      {
        ...scope,
        action: "prepare",
        profileId: profile.id,
        previousId: "first",
        text: "Draft for first",
      },
      expect.anything(),
    );
  } finally {
    await h.done();
  }
});

test("same-task prior exchanges are read-only and stay with their selected record", async () => {
  const h = harness();
  try {
    const data = reply("first");
    data.rows.find((row) => row.delegationId === "first")!.earlier = [
      {
        task: "Earlier prompt",
        answer:
          "**Earlier question** [web](https://example.org/) [local](file:///C:/private.txt) ![remote](https://example.org/pixel.png) ![local image](./secret.png) ![inline](data:image/png;base64,AAAA) <img src=https://example.org/html.png>",
        partial: true,
      },
    ];
    request.externalAgentTask.mockResolvedValueOnce(data).mockResolvedValueOnce(reply("next"));
    await h.render(route("first"));
    const old = h.container.querySelector(".a2a-earlier")!;
    expect(old.querySelector("strong")?.textContent).toBe("Earlier question");
    expect(old.querySelector("details, button, img, a, iframe")).toBeNull();
    expect(old.textContent).toContain(messages.partialResult);
    expect(
      old.compareDocumentPosition(composerField(h.container)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () => h.rows()[1].click());
    expect(h.container.textContent).not.toContain("Earlier question");
    expect(h.output).toBe("next result");
  } finally {
    await h.done();
  }
});

test.each(["first", "branch"])(
  "inline preview confirms once and follows receipt %s",
  async (id) => {
    const h = harness();
    let sent = false;
    const actions: string[] = [];
    request.externalAgentTask.mockImplementation(async (req) => {
      if (req.action === "list") return reply(req.detailId, sent ? "newest result" : "old result");
      actions.push(req.action);
      if (req.action === "prepare")
        return { rows: [], ticket: "approval", preview: "Exact outbound text" };
      if (req.action !== "confirm") throw Error("unexpected action");
      sent = true;
      return { rows: [], delegationId: id };
    });
    try {
      await h.render(route("first"));
      expect(h.output).toBe("old result");
      await editComposer(h.container, " follow up ");
      await submitComposer(h.container);
      expect(actions).toEqual(["prepare"]);
      expect(composerField(h.container).value).toBe("Exact outbound text");
      expect(composerField(h.container).readOnly).toBe(true);
      expect(h.container.querySelector(".a2a-task-composer")?.textContent).toContain(
        profile.address,
      );
      expect(h.container.querySelector("dialog")).toBeNull();
      await submitComposer(h.container);
      expect(actions).toEqual(["prepare", "confirm"]);
      expect(request.externalAgentTask).toHaveBeenCalledWith(
        { ...scope, action: "confirm", ticket: "approval" },
        expect.anything(),
      );
      expect(h.output).toBe("newest result");
      const expected = id === "first" ? 0 : 2;
      expect(h.rows()[expected].getAttribute("aria-current")).toBe("true");
      expect(composerField(h.container).value).toBe("");
    } finally {
      await h.done();
    }
  },
);
