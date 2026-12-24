// @vitest-environment jsdom
import type { CSSProperties, ReactNode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  computerApprovalVersionHeader,
  computerApprovalSessionVersionHeader,
  legacyComputerApprovalWireVersion,
  computerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
import type { MobileApproval } from "@codexbun/mobile-protocol/chats";
import type { Binding, DevicePermissions } from "@codexbun/mobile-protocol/pairing";
import { sharedChats } from "../../../mobile-server/src/chats/shares";
import { digest } from "../../../mobile-server/src/pairing/session";
import { PendingApprovals } from "../../src/features/approvals/PendingApprovals";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
const native = vi.hoisted(() => ({
  announce: vi.fn(),
  dismiss: vi.fn(),
  keyboardVisible: false,
  keyboardListeners: new Map<string, () => void>(),
  measure: undefined as ((width: number, height: number) => void) | undefined,
  reducedMotion: false,
}));
vi.mock("../../src/shared/ui/MotionPreferences", () => ({
  useReducedMotion: () => native.reducedMotion,
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: native.announce },
  ActivityIndicator: () => <i data-spinner="" />,
  Keyboard: {
    dismiss: native.dismiss,
    isVisible: () => native.keyboardVisible,
    addListener(event: string, callback: () => void) {
      native.keyboardListeners.set(event, callback);
      return { remove: () => native.keyboardListeners.delete(event) };
    },
  },
  View: ({
    children,
    style,
    accessibilityElementsHidden,
  }: {
    children: ReactNode;
    style?: CSSProperties;
    accessibilityElementsHidden?: boolean;
  }) => (
    <div aria-hidden={accessibilityElementsHidden} style={style}>
      {children}
    </div>
  ),
  ScrollView: ({
    children,
    style,
    onContentSizeChange,
  }: {
    children: ReactNode;
    style: { maxHeight: number };
    onContentSizeChange: typeof native.measure;
  }) => {
    if (onContentSizeChange) native.measure = onContentSizeChange;
    return (
      <div data-review-height={onContentSizeChange ? style.maxHeight : undefined}>{children}</div>
    );
  },
  Text: ({
    children,
    accessibilityLabel,
    accessibilityLiveRegion,
    numberOfLines,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
    numberOfLines?: number;
  }) => (
    <span
      aria-label={accessibilityLabel}
      aria-live={accessibilityLiveRegion as "polite" | undefined}
      data-lines={numberOfLines}
    >
      {children}
    </span>
  ),
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  usePalette: () => ({ send: "black", fill: "gray" }),
  ControlPressable: (props: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { busy?: boolean; expanded?: boolean; checked?: boolean };
    disabled?: boolean;
    style?: (state: { pressed: boolean }) => CSSProperties;
  }) => (
    <button
      aria-busy={props.accessibilityState?.busy}
      aria-checked={props.accessibilityState?.checked}
      aria-expanded={props.accessibilityState?.expanded}
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
      style={props.style?.({ pressed: false })}
    >
      {props.children}
    </button>
  ),
}));

const act = desktop.react.act;
const review: MobileApproval = {
  id: "review-0000000001",
  kind: "command",
  title: "执行命令",
  details: "sensitive command details",
  similarCommandPrefix: ["fixture"],
};

async function mount(fetch: (url: string, options: RequestInit) => Promise<Response>) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetch);
  const host = document.body.appendChild(document.createElement("div"));
  const root = desktop.dom.createRoot(host);
  const binding = { origin: "https://example.test", token: "phone" };
  return {
    host,
    binding,
    render: (thread = "chat", nextBinding: Binding = binding) =>
      act(async () =>
        root.render(<PendingApprovals binding={nextBinding} thread={thread} tracking />),
      ),
    button: (label: string) =>
      [...host.querySelectorAll("button")].find((button) => button.textContent === label),
    choice: (label: string) => {
      const button = [...host.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      );
      if (!button) throw new Error("Missing button " + label);
      return button;
    },
    async dispose() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const approvalReads = () =>
  vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () =>
    Response.json([review]),
  );

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  native.keyboardVisible = false;
  native.dismiss.mockClear();
  native.announce.mockClear();
  native.measure = undefined;
  native.reducedMotion = false;
});

test.each([
  { kind: "command", allowSession: undefined, label: "允许一次", decision: "accept" },
  { kind: "plugin", allowSession: true, label: "允许该会话", decision: "acceptForSession" },
] as const)(
  "phone submits $decision for $kind only when offered",
  async ({ kind, allowSession, label, decision }) => {
    const row: MobileApproval = { ...review, kind, allowSession };
    const post = Promise.withResolvers<Response>();
    const fetch = vi
      .fn(async (_: string, options: RequestInit) =>
        options.method === "GET" ? Response.json([]) : post.promise,
      )
      .mockResolvedValueOnce(Response.json([row]));
    const ui = await mount(fetch);
    try {
      await ui.render();
      expect(ui.host.textContent).not.toContain("含后续回合");
      expect(ui.host.textContent.includes("允许该会话")).toBe(!!allowSession);
      const choice = ui.choice(label);
      await act(async () => choice.click());
      expect(choice.getAttribute("aria-label")).toBe(`正在提交${label}…`);
      await act(async () => post.resolve(Response.json({ answered: true })));
      expect(ui.host.querySelector("button")).toBeNull();
      await tick(0);
      expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(["GET", "POST", "GET"]);
      for (const [url, options] of fetch.mock.calls) {
        expect(url).toBe("https://example.test/v1/threads/chat/approvals");
        expect(new Headers(options.headers).get(computerApprovalVersionHeader)).toBe(
          String(legacyComputerApprovalWireVersion),
        );
        expect(new Headers(options.headers).get(computerApprovalSessionVersionHeader)).toBe(
          String(computerApprovalWireVersion),
        );
      }
      expect(fetch.mock.calls[1][1].body).toBe(JSON.stringify({ id: row.id, decision }));
      expect(ui.host.querySelector("button")).toBeNull();
    } finally {
      await ui.dispose();
    }
  },
);

test("disables a visible card across transient and malformed reads until the same request is confirmed again", async () => {
  const fetch = approvalReads();
  const ui = await mount(fetch);
  try {
    await ui.render();
    expect(ui.choice("拒绝").disabled).toBe(false);
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick(4000);
    expect(ui.host.textContent).toContain(review.details);
    expect(ui.host.querySelector('[aria-live="polite"]')?.textContent).toBe("审批状态待核实");
    expect(ui.choice("拒绝").disabled).toBe(true);
    await act(async () => ui.choice("拒绝").click());
    fetch.mockResolvedValueOnce(Response.json({ rows: [] }));
    await tick(5000);
    expect(ui.choice("允许一次").disabled).toBe(true);
    await tick(10000);
    expect(ui.choice("拒绝").disabled).toBe(false);
    expect(ui.host.textContent).not.toContain("审批状态待核实");
    expect(fetch.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
  } finally {
    await ui.dispose();
  }
});

test("removes details of a desktop-handled or expired approval and exposes the next request", async () => {
  const next = { ...review, id: "next", details: "next command" };
  const fetch = approvalReads().mockResolvedValueOnce(Response.json([review, next]));
  const ui = await mount(fetch);
  try {
    await ui.render();
    fetch.mockResolvedValueOnce(Response.json([next]));
    await tick(4000);
    expect(ui.host.textContent).not.toContain(review.details);
    expect(ui.host.textContent).toContain("审批已处理或已失效");
    expect(ui.host.textContent).toContain(next.details);
    expect(ui.choice("拒绝").disabled).toBe(false);
  } finally {
    await ui.dispose();
  }
});

test.each([401, 403])(
  "removes approval details and stops reads after confirmed access loss (%s)",
  async (status) => {
    const fetch = approvalReads();
    const ui = await mount(fetch);
    try {
      await ui.render();
      fetch.mockResolvedValueOnce(Response.json({}, { status }));
      await tick(4000);
      expect(ui.host.textContent).toContain("手机审批权限已关闭或绑定已失效");
      expect(ui.host.textContent).not.toContain(review.details);
      expect(ui.host.textContent).not.toContain("fixture");
      expect(ui.host.querySelector("button")).toBeNull();
      await tick(120000);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      await ui.dispose();
    }
  },
);

test.each(["pending", "submitted", "expired"] as const)(
  "directory reauthorization restores the same route and rechecks an approval after relay restart (%s)",
  async (outcome) => {
    const submitted = outcome === "submitted";
    const token = "phone";
    const project = crypto.randomUUID();
    const permissions = { approveRequests: true } as DevicePermissions;
    const approvals = vi.fn(async () => [review]);
    const decideApproval = vi.fn(async () => {
      throw new Error("lost desktop response");
    });
    const bridge = {
      approvals,
      decideApproval,
      threads: async () => [{ id: "desktop-thread", name: "Fixture" }],
      projects: vi.fn(),
      history: vi.fn(),
      send: vi.fn(),
      stream: vi.fn(),
      progress: vi.fn(),
    };
    const startRelay = () =>
      sharedChats(
        () => digest(token),
        bridge,
        undefined,
        () => permissions,
      );
    let relay = startRelay();
    const list = () =>
      relay.http(new Request("https://example.test/v1/projects/" + project + "/threads"), token);
    const fetch = vi.fn((url: string, options: RequestInit) =>
      relay.http(new Request(url, options), token),
    );
    const { threads } = (await (await list()).json()) as { threads: { id: string }[] };
    const { id } = threads[0];
    const ui = await mount(fetch);
    try {
      await ui.render(id);
      expect(ui.choice("拒绝").disabled).toBe(false);
      if (submitted) {
        await act(async () => ui.choice("拒绝").click());
        expect(ui.host.textContent).toContain("已尝试提交拒绝");
      }
      relay = startRelay();
      await tick(submitted ? 0 : 4000);
      expect(ui.host.textContent).toContain("请刷新会话目录");
      expect(ui.host.textContent).not.toContain(review.details);
      expect(ui.host.querySelector("button")).toBeNull();
      expect(approvals).toHaveBeenCalledTimes(1);
      expect(await (await list()).json()).toEqual({ threads });
      if (outcome === "expired") approvals.mockResolvedValueOnce([]);
      await tick(5000);
      if (outcome === "expired") {
        expect(ui.host.textContent).toBe("审批已处理或已失效。");
      } else {
        expect(ui.host.textContent).toContain(review.details);
        expect(ui.choice("拒绝").disabled).toBe(submitted);
      }
      expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(
        submitted ? ["GET", "POST", "GET", "GET"] : ["GET", "GET", "GET"],
      );
      expect(decideApproval).toHaveBeenCalledTimes(submitted ? 1 : 0);
    } finally {
      await ui.dispose();
    }
  },
);

test.each(["thread", "token", "origin"] as const)(
  "never displays old approval details or applies late reads after changing %s",
  async (identity) => {
    const oldRead = Promise.withResolvers<Response>();
    const newRead = Promise.withResolvers<Response>();
    const fetch = approvalReads();
    const ui = await mount(fetch);
    try {
      await ui.render();
      expect(ui.host.textContent).toContain(review.details);
      fetch.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
      await tick(4000);
      const binding = { ...ui.binding };
      if (identity === "token") binding.token = "different-token";
      if (identity === "origin") binding.origin = "https://other.example.test";
      await ui.render(identity === "thread" ? "other" : "chat", binding);
      expect(ui.host.textContent).toBe("");
      await act(async () => oldRead.resolve(Response.json([review])));
      expect(ui.host.textContent).toBe("");
      const next = { ...review, id: "different-review", details: "new identity details" };
      await act(async () => newRead.resolve(Response.json([next])));
      expect(ui.host.textContent).toContain(next.details);
      expect(ui.host.textContent).not.toContain(review.details);
    } finally {
      await ui.dispose();
    }
  },
);

test.each([
  ["拒绝", "正在提交拒绝…", "decline"],
  ["允许一次", "正在提交允许一次…", "accept"],
  ["允许类似命令", "正在提交允许类似命令…", "allowSimilar"],
] as const)(
  "keeps action geometry and announces %s once, then reconciles a lost response through reads",
  async (label, busy, decision) => {
    native.reducedMotion = decision === "allowSimilar";
    const post = Promise.withResolvers<Response>();
    const fetch = vi.fn((url: string, options: RequestInit) =>
      options.method === "POST"
        ? post.promise
        : Promise.resolve(
            Response.json([url.includes("/other/") ? { ...review, id: "other" } : review]),
          ),
    );
    const ui = await mount(fetch);
    try {
      await ui.render();
      const selected = ui.choice(label);
      const other = ui.choice(label === "拒绝" ? "允许一次" : "拒绝");
      const actionLayout = () =>
        [...ui.host.querySelectorAll("button")].map((button) => ({
          label: button.firstElementChild?.textContent,
          layout: Array.from(button.style, (name) => [
            name,
            button.style.getPropertyValue(name),
          ]).filter(([name]) => name !== "opacity"),
        }));
      const restingLayout = actionLayout();
      await act(async () => {
        selected.click();
        other.click();
        selected.click();
      });
      expect(actionLayout()).toEqual(restingLayout);
      expect(selected.getAttribute("aria-label")).toBe(busy);
      expect(selected.getAttribute("aria-busy")).toBe("true");
      expect(other.getAttribute("aria-busy")).toBe("false");
      const progress = selected.querySelector<HTMLDivElement>('[aria-hidden="true"]');
      expect(progress?.style.position).toBe("absolute");
      expect(progress?.style.width).toBe("14px");
      if (native.reducedMotion) expect(progress?.textContent).toBe("…");
      else expect(progress?.querySelector("[data-spinner]")).not.toBeNull();
      expect([...ui.host.querySelectorAll("button")].every((button) => button.disabled)).toBe(true);
      expect(native.announce.mock.calls).toEqual([[busy]]);
      expect(fetch.mock.calls[1][1].body).toBe(JSON.stringify({ id: review.id, decision }));
      await act(async () => post.reject(new Error("lost response")));
      await tick(0);
      expect(ui.host.textContent).toContain("审批状态待核实");
      expect(ui.host.textContent).toContain("已尝试提交");
      expect(ui.choice(label).disabled).toBe(true);
      await ui.render("other");
      expect(ui.choice(label).disabled).toBe(false);
      await ui.render("chat");
      expect(ui.choice(label).disabled).toBe(true);
      await act(async () => ui.choice(label).click());
      fetch.mockResolvedValueOnce(Response.json([]));
      await tick(4000);
      expect(ui.host.textContent).toBe("审批已处理或已失效。");
      expect(fetch.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
      expect(native.announce.mock.calls).toEqual([[busy]]);
    } finally {
      await ui.dispose();
    }
  },
);

test("a 409 decision still requires an authoritative read before replacing the original card", async () => {
  const fetch = vi.fn(async (_: string, options: RequestInit) =>
    options.method === "POST" ? Response.json({}, { status: 409 }) : Response.json([review]),
  );
  const ui = await mount(fetch);
  try {
    await ui.render();
    await act(async () => ui.choice("拒绝").click());
    expect(ui.choice("允许一次").disabled).toBe(true);
    fetch.mockResolvedValueOnce(Response.json([]));
    await tick(0);
    expect(ui.host.textContent).toBe("审批已处理或已失效。");
  } finally {
    await ui.dispose();
  }
});

test("a read started before a decision cannot restore the answered request", async () => {
  const oldRead = Promise.withResolvers<Response>();
  const next = { ...review, id: "new-approval", details: "new request" };
  const fetch = approvalReads()
    .mockReturnValueOnce(Promise.resolve(Response.json([review])))
    .mockReturnValueOnce(oldRead.promise)
    .mockResolvedValueOnce(Response.json({ answered: true }))
    .mockResolvedValueOnce(Response.json([next]));
  const ui = await mount(fetch);
  try {
    await ui.render();
    await tick(4000);
    await act(async () => ui.choice("拒绝").click());
    expect(ui.host.textContent).not.toContain(review.details);
    await act(async () => oldRead.resolve(Response.json([review])));
    expect(ui.host.textContent).not.toContain(review.details);
    await tick(0);
    expect(ui.host.textContent).toContain(next.details);
    expect(ui.choice("允许一次").disabled).toBe(false);
    expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "GET",
    ]);
  } finally {
    await ui.dispose();
  }
});

test("an older relay's long approval stays readable and can be expanded and collapsed without parsing its details", async () => {
  native.keyboardVisible = true;
  const fetch = approvalReads();
  const ui = await mount(fetch);
  try {
    await ui.render();
    await act(async () => native.measure?.(320, 80));
    expect(ui.button("展开审阅")).toBeUndefined();
    await act(async () => native.measure?.(320, 230));
    expect(native.dismiss).not.toHaveBeenCalled();
    expect(ui.host.textContent).toContain("允许类似命令的前缀");
    expect(ui.host.querySelector("[data-lines]")).toBeNull();
    expect(ui.choice("拒绝").disabled).toBe(false);
    expect(ui.host.querySelector("[data-review-height]")?.getAttribute("data-review-height")).toBe(
      "96",
    );
    await act(async () => ui.choice("展开审阅").click());
    expect(native.dismiss).toHaveBeenCalledTimes(1);
    await act(async () => native.keyboardListeners.get("keyboardDidHide")?.());
    expect(ui.choice("收起审阅").getAttribute("aria-expanded")).toBe("true");
    expect(ui.host.querySelector("[data-review-height]")?.getAttribute("data-review-height")).toBe(
      "180",
    );
    expect(ui.host.textContent).toContain(review.details);
    await act(async () => ui.choice("收起审阅").click());
    expect(ui.choice("展开审阅").getAttribute("aria-expanded")).toBe("false");
    expect(ui.host.querySelector("[data-review-height]")?.getAttribute("data-review-height")).toBe(
      "96",
    );
    expect(native.dismiss).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await ui.dispose();
  }
});

test("uses the authoritative command as the preview and keeps broader approval scope visible", async () => {
  native.keyboardVisible = true;
  const command = 'git status --short -- "' + "long-synthetic-folder-".repeat(15) + '"';
  const cwd = "C:\\fixture\\workspace";
  const reason = "synthetic reason that names a different command";
  const fetch = approvalReads().mockResolvedValueOnce(
    Response.json([
      {
        ...review,
        commandReview: { command, cwd, reason },
        details: "legacy projection only",
      },
    ]),
  );
  const ui = await mount(fetch);
  try {
    await ui.render();
    expect(native.dismiss).not.toHaveBeenCalled();
    const preview = ui.host.querySelector('[data-lines="2"]');
    expect(preview?.textContent).toBe(command);
    expect(preview?.getAttribute("aria-label")).toBe(command);
    expect(ui.host.textContent).toContain("待审批 · 命令预览");
    expect(ui.choice("查看完整命令").getAttribute("aria-expanded")).toBe("false");
    expect(ui.host.textContent).toContain('允许类似命令的前缀：["fixture"]');
    expect(ui.choice("允许类似命令").disabled).toBe(false);
    expect(ui.host.textContent).not.toContain(reason);
    expect(ui.host.textContent).not.toContain("legacy projection only");
    await act(async () => ui.choice("查看完整命令").click());
    expect(native.dismiss).toHaveBeenCalledTimes(1);
    await act(async () => native.keyboardListeners.get("keyboardDidHide")?.());
    expect(ui.choice("收起审阅").getAttribute("aria-expanded")).toBe("true");
    expect(ui.host.querySelector("[data-lines]")).toBeNull();
    expect(ui.host.textContent).toContain(command);
    expect(ui.host.textContent).toContain("工作目录：" + cwd);
    expect(ui.host.textContent).toContain(reason);
    expect(ui.host.textContent).toContain('允许类似命令的前缀：["fixture"]');
  } finally {
    await ui.dispose();
  }
});

test("desktop-only approvals show the review instruction and only offer decline", async () => {
  const fetch = approvalReads().mockResolvedValueOnce(
    Response.json([
      {
        ...review,
        details: "此请求无法在手机上完整显示，请在电脑上审阅。",
        desktopOnly: true,
      },
    ]),
  );
  const ui = await mount(fetch);
  try {
    await ui.render();
    expect(ui.host.textContent).toContain("请在电脑上审阅");
    expect(ui.host.textContent).not.toContain("fixture");
    expect([...ui.host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "拒绝",
    ]);
  } finally {
    await ui.dispose();
  }
});

test.each([
  { choice: "允许本次任务", scope: "task" },
  { choice: "仅这一次", scope: "once" },
  { choice: "本会话允许", scope: "session" },
] as const)(
  "the phone sends $scope approval and shows its capabilities",
  async ({ choice, scope }) => {
    const row: MobileApproval = {
      ...review,
      similarCommandPrefix: undefined,
      title: "电脑操作",
      computerApproval: {
        version: 1,

        target: "项目群",
        recipient: "审阅模型",
        capabilities: ["screenshot", "page"],
        scopes: ["once", "task", "session"],
      },
    };
    let posted: unknown;
    const fetch = vi.fn(async (_: string, options: RequestInit) => {
      expect(new Headers(options.headers).get(computerApprovalVersionHeader)).toBe(
        String(legacyComputerApprovalWireVersion),
      );
      expect(new Headers(options.headers).get(computerApprovalSessionVersionHeader)).toBe(
        String(computerApprovalWireVersion),
      );
      if (!options.body) return Response.json(posted ? [] : [row]);
      if (typeof options.body !== "string") throw new Error("Expected JSON text");
      posted = JSON.parse(options.body);
      return Response.json({ answered: true });
    });
    const own = await mount(fetch);
    try {
      await own.render();
      expect(own.host.textContent).toContain("能力：截取画面并发送给模型、在已核验区域翻页");
      expect(own.host.textContent).toContain("接收方：审阅模型");
      expect(own.host.textContent).toContain("同一会话和接收方内有效");
      expect(own.host.textContent).not.toMatch(/额度|建议|剩余|任务上限|已用|[+][0-9]/u);
      expect(own.button("增加截图")).toBeUndefined();
      expect(own.button("调整额度")).toBeUndefined();
      expect(own.choice(choice).disabled).toBe(false);
      await act(async () => own.choice(choice).click());
      expect(posted).toEqual({
        id: row.id,
        decision: "computerApproval",
        computerApproval: { version: 1, scope },
      });
    } finally {
      await own.dispose();
    }
  },
);

test("file review hides paths until opened and resets for the next approval without sending a decision", async () => {
  const file = {
    id: "file-1",
    kind: "file",
    title: "修改文件",
    details: "src/old.ts → src/new.ts",
    fileOperations: { add: 1, update: 0, move: 1, delete: 2 },
  };
  const fetch = approvalReads()
    .mockResolvedValueOnce(Response.json([file]))
    .mockResolvedValueOnce(Response.json([{ ...file, id: "file-2", details: "next.ts" }]));
  const ui = await mount(fetch);
  try {
    await ui.render();
    expect(ui.host.textContent).toContain("新增 1 · 移动 1 · 删除 2");
    expect(ui.host.textContent).not.toContain(file.details);
    await act(async () => ui.choice("展开审阅").click());
    expect(ui.host.textContent).toContain(file.details);
    await act(async () => ui.choice("收起审阅").click());
    expect(ui.host.textContent).not.toContain(file.details);
    await act(async () => ui.choice("展开审阅").click());
    await tick(4000);
    expect(ui.host.textContent).not.toContain(file.details);
    expect(ui.host.textContent).not.toContain("next.ts");
    expect(ui.choice("展开审阅").getAttribute("aria-expanded")).toBe("false");
    expect(fetch.mock.calls.map(([, o]) => o.method)).toEqual(["GET", "GET"]);
  } finally {
    await ui.dispose();
  }
});
