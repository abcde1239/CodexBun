// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { reconcileItem } from "@shared/conversation/timelineItems.ts";
import * as activity from "@renderer/features/threads/utils/turnActivity";
import { TurnMessages } from "@renderer/features/threads/components/messages/TurnMessages";

type Turn = ComponentProps<typeof TurnMessages>["turn"];
const commentary = {
  kind: "reply",
  itemId: "commentary",
  phase: "commentary",
  text: "Checking files",
  final: true,
} as const;
const final = {
  kind: "reply",
  itemId: "final",
  phase: "final_answer",
  text: "Final answer",
  final: true,
} as const;
const compact = { kind: "contextCompaction", itemId: "compact", status: "completed" } as const;
const failed = {
  kind: "mcpToolCall",
  itemId: "failed",
  tool: "fetch",
  server: "failed-server",
  status: "failed",
  final: true,
} as const;
const turn: Turn = {
  requestId: "one",
  prompt: "Question",
  status: "completed",
  approvals: [],
  closedApprovalKeys: [],
  items: [commentary, failed, compact, final],
  durationMs: 559_000,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
});

const render = (patch: Partial<Turn> = {}) =>
  act(async () =>
    root.render(<TurnMessages workspacePath="project" turn={{ ...turn, ...patch }} />),
  );
const toggle = () => host.querySelector<HTMLButtonElement>(".chat-turn-fold-toggle")!;
const rows = () => [...host.querySelectorAll<HTMLDivElement>(".chat-turn-fold-row")];

test("completed rows are shared by snapshot, never by request id", () => {
  const snapshot: Turn = { ...turn, status: "completed", items: [final] };
  const rows = activity.turnActivityRows(snapshot);
  expect(activity.turnActivityRows(snapshot)).toBe(rows);
  expect(activity.completedReplies(snapshot)[0]).toBe(rows[0].item);
  const updated = { ...snapshot, items: [{ ...final, text: "revised" }] };
  expect(activity.turnActivityRows(updated)[0].item).toBe(updated.items[0]);
  expect(activity.completedReplies(updated)[0].text).toBe("revised");
});

test("stream updates skip settled activity grouping but still replace the previous link action", async () => {
  const group = vi.spyOn(activity, "turnActivityRows");
  const oldOpen = vi.fn(),
    newOpen = vi.fn();
  const settled: Turn = { ...turn, items: [{ ...final, text: "[report](report.pdf)" }] };
  const show = (open: typeof oldOpen, text: string) =>
    act(async () =>
      root.render(
        <>
          <TurnMessages workspacePath="D:/repo" turn={settled} onOpenProjectFile={open} />
          <TurnMessages
            workspacePath="D:/repo"
            turn={{
              ...turn,
              requestId: "stream",
              status: "pending",
              items: [{ ...final, final: false, text }],
            }}
          />
        </>,
      ),
    );
  try {
    await show(oldOpen, "first");
    await show(oldOpen, "second");
    expect(group.mock.calls.filter(([row]) => row === settled)).toHaveLength(1);
    expect(host.textContent).toContain("second");
    await show(newOpen, "third");
    const link = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("report"),
    );
    await act(async () => link!.click());
    expect(newOpen).toHaveBeenCalledWith("report.pdf");
    expect(oldOpen).not.toHaveBeenCalled();
  } finally {
    group.mockRestore();
  }
});

test("mounts cold folded commands on first reveal and preserves nested details across toggles", async () => {
  const command = {
    kind: "command",
    itemId: "cold",
    command: "git status",
    cwd: "project",
    status: "completed",
    output: "result",
    exitCode: 0,
    final: true,
  } as const;
  await render({ items: [command, final] });
  const row = rows()[0];
  expect(row.hidden).toBe(true);
  expect(toggle().getAttribute("aria-controls")).toBe(row.id);
  expect(row.querySelector("details")).toBeNull();
  await act(async () => toggle().click());
  const group = row.querySelector("details")!;
  const shell = group.querySelector("details")!;
  await act(async () => group.querySelector("summary")!.click());
  await act(async () => shell.querySelector("summary")!.click());
  expect(shell.textContent).toContain("result");
  await act(async () => toggle().click());
  expect(row.hidden).toBe(true);
  await act(async () => toggle().click());
  expect(row.querySelector("details details")).toBe(shell);
  expect(group.open && shell.open).toBe(true);
});

test("folds eligible middle rows without moving or hiding failure, unknown, prompt or final", async () => {
  const unknown = { ...compact, itemId: "unknown", status: "unknown" } as const;
  await render({ items: [commentary, failed, compact, unknown, final] });
  expect(toggle().textContent).toBe("用时 9m 19s");
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(rows().map((row) => row.hidden)).toEqual([true, false, true, false, false]);
  expect(rows()[3].textContent).toContain("上下文压缩结果未知");
  expect(rows()[4].textContent).toContain("Final answer");
  const controlled = rows().filter((row) => row.hidden);
  expect(toggle().getAttribute("aria-controls")?.split(" ")).toEqual(
    controlled.map(({ id }) => id),
  );
  toggle().focus();
  await act(async () => toggle().click());
  expect(document.activeElement).toBe(toggle());
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(controlled.every((row) => !row.hidden)).toBe(true);
  await render({
    items: [commentary, failed, compact, unknown, { ...final, text: "Updated final" }],
  });
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(rows()[0]).toBe(controlled[0]);
  await act(async () => toggle().click());
  expect(controlled.every((row) => row.hidden)).toBe(true);
});

test("keeps streaming and interrupted activity readable", async () => {
  const running = { ...compact, status: "running" } as const;
  await render({ status: "pending", items: [commentary, running, { ...final, final: false }] });
  expect(toggle()).toBeNull();
  expect(host.textContent).toContain("正在压缩上下文 · 可能需要几分钟");
  await render({ status: "interrupted", items: [commentary, running, final] });
  expect(toggle()).toBeNull();
  expect(host.textContent).toContain("上下文压缩结果未知");
});

test("omits an empty fold and uses an untimed label for real activity without duration", async () => {
  await render({ items: [final] });
  expect(toggle()).toBeNull();
  await render({ items: [commentary, final], durationMs: undefined });
  expect(toggle().textContent).toBe("回合活动");
  await render({ items: [commentary, { ...final, text: " " }] });
  expect(toggle()).toBeNull();
});

test("folds known work for a settled trailing unphased reply while keeping ambiguous prose visible", async () => {
  const earlier = { ...commentary, phase: undefined };
  const trailing = { ...final, phase: undefined };
  await render({ items: [earlier, compact, trailing] });
  expect(rows().map((row) => row.hidden)).toEqual([false, true, false]);
  expect(rows()[1].textContent).toContain("压缩上下文已完成");
  await render({ items: [commentary, trailing] });
  expect(toggle()).toBeNull();
  await render({ items: [earlier, trailing] });
  expect(toggle()).toBeNull();
  await render({ items: [compact, commentary] });
  expect(toggle()).toBeNull();
  await render({ items: [earlier, compact] });
  expect(toggle()).toBeNull();
});

test.each([false, true])(
  "only current inner focus keeps live completion expanded (%s)",
  async (focused) => {
    const command = {
      kind: "command",
      itemId: "command",
      command: "ls",
      cwd: "project",
      status: "completed",
      exitCode: 0,
      output: "files",
      final: true,
    } as const;
    const items = [command, final];
    await render({ status: "pending", items });
    expect(rows()[0].hasAttribute("data-fold-motion")).toBe(true);
    expect(rows()[1].hasAttribute("data-fold-motion")).toBe(false);
    const details = host.querySelector<HTMLDetailsElement>(".command-activity")!;
    details.open = true;
    await act(async () => {
      details.querySelector("summary")!.focus();
      if (!focused) details.querySelector("summary")!.blur();
    });
    await render({ items });
    expect(toggle().getAttribute("aria-expanded")).toBe(String(focused));
    expect(host.querySelector(".command-activity")).toBe(details);
    expect(details.open).toBe(true);
    if (focused) expect(document.activeElement).toBe(details.querySelector("summary"));
  },
);

test("settled shell failures fold with or without an exit code; denied and unresolved actions stay visible", async () => {
  const nonzero = {
    kind: "command",
    itemId: "nonzero",
    command: "exit 7",
    cwd: "project",
    status: "failed",
    exitCode: 7,
    output: "error output",
    final: true,
  } as const;
  const denied = { ...nonzero, itemId: "denied", status: "declined", exitCode: null } as const;
  const unresolved = {
    ...nonzero,
    itemId: "unresolved",
    status: "inProgress",
    exitCode: null,
  } as const;
  const noCode = { ...nonzero, itemId: "no-code", exitCode: null } as const;
  await render({ items: [nonzero, commentary, noCode, compact, denied, unresolved, final] });
  expect(rows().map((row) => row.hidden)).toEqual([true, true, true, true, false, false]);
  await act(async () => toggle().click());
  expect(rows()[0].textContent).toContain("7");
  expect(rows()[4].textContent).toContain("已拒绝");
  expect(rows()[4].textContent).toContain("结果未知");
  const disclosure = rows()[2].querySelector("details")!;
  expect(disclosure.open).toBe(false);
  await act(async () => disclosure.querySelector("summary")!.click());
  expect(disclosure.open).toBe(true);
  await act(async () => disclosure.querySelector("summary")!.click());
  expect(disclosure.open).toBe(false);
});

test.each<Extract<Turn["items"][number], { kind: "command" | "toolDetail" }>>([
  {
    kind: "command",
    itemId: "first",
    command: "echo first",
    cwd: "project",
    status: "completed",
    output: "first",
    exitCode: 0,
    final: true,
  },
  {
    kind: "toolDetail",
    toolType: "webSearch",
    itemId: "first",
    title: "网页搜索",
    text: "first query",
    status: "completed",
    final: true,
  },
  {
    kind: "toolDetail",
    toolType: "dynamicToolCall",
    itemId: "first",
    title: "browser_exec",
    computerTool: true,
    text: "first action",
    status: "completed",
    final: true,
  },
])(
  "breaks adjacent $kind activity at a supplement without remounting the first group",
  async (first) => {
    await render({ status: "pending", items: [first] });
    const initial = rows()[0];
    const second = { ...first, itemId: "second" };
    const followUps = [
      { id: "supplement", prompt: "More", imageCount: 0, activityIndex: 1 },
      { id: "second-supplement", prompt: "Again", imageCount: 0, activityIndex: 1 },
    ];
    await render({ items: [first, second, final], followUps });
    expect(rows()).toHaveLength(3);
    const [before, after] = rows();
    const supplements = [...host.querySelectorAll(".chat-user-prompt")].slice(1);
    expect(supplements.map((row) => row.textContent)).toEqual([
      "本回合补充：More",
      "本回合补充：Again",
    ]);
    expect(before).toBe(initial);
    expect(before.compareDocumentPosition(supplements[0])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(supplements[1].compareDocumentPosition(after)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(supplements.map((row) => row.closest("[hidden]"))).toEqual([null, null]);
    expect(before.hidden).toBe(first.kind === "command" || first.toolType === "webSearch");
    expect(after.hidden).toBe(before.hidden);
  },
);

test("opens and closes settled web searches with the turn while keeping search exceptions visible", async () => {
  const search = {
    kind: "toolDetail",
    toolType: "webSearch",
    itemId: "search",
    title: "网页搜索",
    text: "Vitest docs",
    status: "inProgress",
    final: false,
  } as const;
  await render({ status: "pending", items: [search] });
  expect(toggle()).toBeNull();
  expect(rows()[0].hidden).toBe(false);
  expect(rows()[0].textContent).toContain("正在搜索网页");
  const card = rows()[0].querySelector<HTMLDetailsElement>("details")!;
  expect(card.open).toBe(false);

  const completed = { ...search, status: "completed", final: true } as const;
  const failedSearch = {
    ...search,
    itemId: "failed-search",
    status: "failed",
    final: true,
  } as const;
  const unresolved = { ...search, itemId: "unknown-search" } as const;
  await render({ items: [completed, failedSearch, unresolved, final] });
  expect(rows().map((row) => row.hidden)).toEqual([true, false, false, false]);
  expect(rows()[1].textContent).toContain("失败");
  expect(rows()[2].textContent).toContain("结果未知");
  await act(async () => toggle().click());
  expect(rows()[0].hidden).toBe(false);
  expect(rows()[0].querySelector("details")).toBe(card);
  await act(async () => card.querySelector("summary")!.click());
  expect(card.open).toBe(true);
  expect(card.querySelector("pre")?.textContent).toBe("Vitest docs");
  await act(async () => card.querySelector("summary")!.click());
  expect(card.open).toBe(false);
  await act(async () => toggle().click());
  expect(rows()[0].hidden).toBe(true);
});

test("adjacent searches share a disclosure and preserve the focused query as more searches arrive", async () => {
  const search = {
    kind: "toolDetail",
    toolType: "webSearch",
    itemId: "first",
    title: "网页搜索",
    text: "first query\nrelated query",
    status: "completed",
    final: true,
  } as const;
  const second = { ...search, itemId: "second", text: "second query" };
  await render({ status: "pending", items: [search] });
  const group = rows()[0].querySelector("details")!;
  const heading = group.querySelector("summary")!;
  expect(group.open).toBe(false);
  await act(async () => heading.click());
  const first = group.querySelector("details")!;
  const preview = first.querySelector("summary")!;
  expect(preview.textContent).toBe("first query");
  await act(async () => {
    preview.focus();
    preview.click();
  });
  expect(first.open).toBe(true);
  expect(first.querySelector("pre")?.textContent).toBe(search.text);
  await render({
    status: "pending",
    items: [search, { ...second, status: "inProgress", final: false }],
  });
  expect(heading.textContent).toBe("正在搜索网页 · 2 次");
  expect(group.open).toBe(true);
  expect(group.querySelectorAll("details")[1].open).toBe(false);
  expect(document.activeElement).toBe(preview);
  await render({ items: [search, second, commentary, { ...search, itemId: "third" }, final] });
  expect(heading.textContent).toBe("搜索了网页 · 2 次");
  expect(rows()).toHaveLength(4);
  expect(rows()[0].hidden).toBe(false);
  expect(rows()[2].querySelector("details")?.open).toBe(false);
  expect(first.open).toBe(true);
  await act(async () => heading.click());
  expect(group.open).toBe(false);
  await act(async () => heading.click());
  expect(first.open).toBe(true);
});

function readActivityMotion() {
  // Parse the production rules, then use the DOM selector engine for state changes.
  // JSDOM does not render CSS animations or evaluate forced colors.
  const css = readFileSync(
    new NodeURL(
      "../../../../src/renderer/features/threads/components/activity/activity-icon.css",
      import.meta.url,
    ),
    "utf8",
  );
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = css;
  try {
    const rules = [...style.sheet!.cssRules];
    const motion = rules.find((rule): rule is CSSMediaRule => rule.type === CSSRule.MEDIA_RULE)!;
    expect(motion.conditionText).toBe("(forced-colors: none)");
    const animation = [...motion.cssRules].find(
      (rule): rule is CSSStyleRule =>
        rule.type === CSSRule.STYLE_RULE &&
        !!(rule as CSSStyleRule).style.getPropertyValue("animation"),
    )!;
    return {
      selector: animation.selectorText,
      gestures: rules.filter((rule): rule is CSSStyleRule => rule.type === CSSRule.STYLE_RULE),
      keyframes: rules.filter(
        (rule): rule is CSSKeyframesRule => rule.type === CSSRule.KEYFRAMES_RULE,
      ),
    };
  } finally {
    style.remove();
  }
}

const activityIcon = (row: Element) =>
  row.querySelector(":scope > summary > [data-activity-icon]")!;
function matchesMotion(row: Element, selector: string) {
  const parts = [...activityIcon(row).querySelectorAll("[data-activity-part]")];
  expect(parts.length).toBeGreaterThan(0);
  return parts.every((part) => part.matches(selector));
}

test("routes real transcript glyphs to distinct in-SVG gestures", async () => {
  const command = {
    kind: "command",
    command: "echo hi",
    cwd: "project",
    output: "",
    exitCode: null,
    status: "inProgress",
    final: false,
  } as const;
  const tools = [
    "reasoning",
    "webSearch",
    "imageView",
    "dynamicToolCall",
    "hook",
    "review",
    "planProgress",
  ] as const;
  const items: Turn["items"] = [
    { ...command, itemId: "terminal" },
    { ...command, itemId: "read", activity: "read" },
    { ...command, itemId: "list", activity: "listFiles" },
    { ...command, itemId: "search", activity: "search" },
    { kind: "fileChange", itemId: "edit", changes: [], status: "inProgress", final: false },
    { ...failed, itemId: "mcp", status: "inProgress", final: false },
    ...tools.map(
      (toolType) =>
        ({
          kind: "toolDetail",
          itemId: toolType,
          toolType,
          title: toolType,
          text: "",
          status: "inProgress",
          final: false,
        }) as const,
    ),
    {
      kind: "collabActivity",
      itemId: "agent",
      tool: "spawnAgent",
      status: "inProgress",
      final: false,
    },
    {
      kind: "toolDetail",
      itemId: "computer",
      toolType: "dynamicToolCall",
      title: "computer_use",
      text: "",
      status: "inProgress",
      final: false,
      computerTool: true,
    },
  ];
  await render({ status: "pending", items });
  const icons = [...host.querySelectorAll<SVGElement>("svg[data-activity-icon]")];
  const expected = [
    "terminal",
    "read",
    "list",
    "search",
    "changes",
    "mcp",
    "wrench",
    "reasoning",
    "image",
    "dynamic",
    "hook",
    "review",
    "plan",
    "collab",
    "computer",
  ];
  expect(new Set(icons.map((icon) => icon.dataset.activityIcon))).toEqual(new Set(expected));
  const computer = host.querySelector(".computer-step-group")!;
  expect(activityIcon(computer).getAttribute("data-activity-icon")).toBe("computer");
  expect(activityIcon(computer.querySelector("details")!).getAttribute("data-activity-icon")).toBe(
    "computer",
  );

  const { gestures, keyframes } = readActivityMotion();
  const namesByVariant = new Map<string, Set<string>>();
  for (const icon of icons) {
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.querySelector(":scope > :not([data-activity-extra])")).not.toBeNull();
    const variant = icon.dataset.activityIcon!;
    const names = namesByVariant.get(variant) ?? new Set<string>();
    namesByVariant.set(variant, names);
    const parts = [...icon.querySelectorAll("[data-activity-part]")];
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      const name = gestures
        .filter((rule) => part.matches(rule.selectorText))
        .map((rule) => rule.style.getPropertyValue("--activity-gesture").trim().split(" ")[0])
        .filter(Boolean)
        .at(-1);
      expect(keyframes.map((rule) => rule.name)).toContain(name);
      names.add(name!);
    }
  }
  const allNames = [...namesByVariant.values()].flatMap((names) => [...names]);
  expect(new Set(allNames).size).toBe(allNames.length);
});

test("scopes blocked motion to both the activity summary and its nested running tool", async () => {
  const active = { ...failed, itemId: "running", status: "inProgress", final: false } as const;
  const done = { ...active, itemId: "done", status: "completed", final: true } as const;
  const items = [active, done];
  await render({ status: "pending", items });
  const group = host.querySelector<HTMLDetailsElement>("[data-tool-activity-group]")!;
  const running = group.querySelector('details[data-status="inProgress"]')!;
  const settled = group.querySelector('details[data-status="completed"]')!;
  const preview = running.querySelector("summary")!;
  const label = preview.textContent;
  const icon = activityIcon(running);
  const { selector } = readActivityMotion();
  const html = document.documentElement;
  const oldMotion = html.getAttribute("data-motion");
  try {
    html.dataset.motion = "off";
    expect(matchesMotion(group, selector)).toBe(false);
    html.dataset.motion = "on";
    expect(matchesMotion(group, selector)).toBe(true);
    expect(matchesMotion(running, selector)).toBe(false);

    await act(async () => group.querySelector("summary")!.click());
    expect(group.open).toBe(true);
    expect(matchesMotion(group, selector)).toBe(false);
    expect(matchesMotion(running, selector)).toBe(true);
    expect(matchesMotion(settled, selector)).toBe(false);

    await render({ status: "pending", items, stop: { status: "requested" } });
    expect(matchesMotion(running, selector)).toBe(false);
    expect(group.hasAttribute("data-activity-running")).toBe(false);
    expect(group.open).toBe(true);
    expect(running.getAttribute("data-status")).toBe("inProgress");
    expect(preview.textContent).toBe(label);
    expect(activityIcon(running)).toBe(icon);

    await render({ status: "pending", items });
    expect(matchesMotion(running, selector)).toBe(true);
    await render({ status: "completed", items: [{ ...done, itemId: active.itemId }, done] });
    expect(matchesMotion(running, selector)).toBe(false);
    expect(running.getAttribute("data-status")).toBe("completed");
    expect(activityIcon(running)).toBe(icon);
  } finally {
    if (oldMotion === null) delete html.dataset.motion;
    else html.dataset.motion = oldMotion;
  }
});

test.each([
  ["computer_use", "browser_exec"],
  ["browser_exec", "computer_use"],
])(
  "%s and %s stay compact without hiding failure or losing open details during updates",
  async (desktopName, browserName) => {
    const direct = {
      kind: "toolDetail",
      toolType: "dynamicToolCall",
      itemId: "first-step",
      title: desktopName,
      computerTool: true,
      text: "Captured window",
      status: "inProgress",
      final: false,
    } as const;
    const second = { ...direct, title: browserName, itemId: "second-step" } as const;
    const anotherServer = {
      kind: "mcpToolCall",
      tool: browserName,
      server: "other-server",
      status: "inProgress",
      final: false,
      itemId: "other",
    } as const;
    const complete = { ...direct, status: "completed", final: true } as const;
    const failedStep = {
      ...second,
      status: "failed",
      final: true,
      text: "Window closed",
    } as const;
    await render({ status: "pending", items: [direct] });
    const group = rows()[0].querySelector("details")!;
    const summary = group.querySelector("summary")!;
    expect(summary.textContent).toBe("正在操作电脑 · 1 步");
    expect(group.open).toBe(false);
    await act(async () => summary.click());
    const first = group.querySelector("details")!;
    const preview = first.querySelector("summary")!;
    expect(preview.textContent).toContain("第 1 步");
    await act(async () => {
      preview.focus();
      preview.click();
    });
    expect(first.open).toBe(true);
    expect(first.querySelector("pre")?.textContent).toBe(direct.text);

    const third = { ...direct, itemId: "third-step" };
    await render({ status: "pending", items: [complete, failedStep, third] });
    expect(rows()[0].querySelector("details")).toBe(group);
    expect(group.open).toBe(true);
    expect(first.open).toBe(true);
    expect(document.activeElement).toBe(preview);
    expect(summary.textContent).toContain("正在操作电脑 · 3 步");
    expect(summary.textContent).not.toContain("步失败");
    const failedCard = group.querySelectorAll("details")[1];
    expect(failedCard.querySelector("summary")?.textContent).toContain("第 2 步");
    expect(failedCard.open).toBe(false);
    await act(async () => failedCard.querySelector("summary")!.click());
    expect(failedCard.querySelector("pre")?.textContent).toBe("Window closed");

    await render({
      items: [
        complete,
        failedStep,
        third,
        commentary,
        { ...complete, itemId: "after-commentary" },
        anotherServer,
        { ...complete, itemId: "after-other" },
        final,
      ],
    });
    expect(group.open).toBe(true);
    expect(rows()[0].hidden).toBe(false);
    await act(async () => summary.click());
    expect(group.open).toBe(false);
    expect(summary.textContent).toContain("电脑操作 · 3 步");
    expect(summary.textContent).not.toContain("步失败");
    expect(summary.textContent).not.toContain("结果未知");
    expect(
      [...host.querySelectorAll<HTMLDetailsElement>(".computer-step-group")]
        .slice(1)
        .map((card) => [card.open, card.querySelector("summary")?.textContent]),
    ).toEqual([
      [false, "电脑步骤已完成 · 1 步"],
      [false, "电脑步骤已完成 · 1 步"],
    ]);
    expect(rows()[3].querySelector("summary")?.textContent).toContain("other-server");
  },
);

test.each([
  ["notFound", "completed", "未找到目标"],
  ["needsConnection", "completed", "需连接日常 Chrome"],
  ["declined", "failed", "未获授权"],
  ["authorizationExpired", "failed", "授权已失效"],
  ["interrupted", "failed", "已中止"],
  ["sessionExpired", "completed", "浏览器会话已过期"],
  ["browserFailed", "completed", "浏览器操作失败"],
  ["unverified", "completed", "浏览器操作未确认"],
  ["nativeUnverified", "completed", "原生操作未核实"],
  ["nativeRefused", "completed", "原生操作未执行"],
  ["browserInterrupted", "completed", "浏览器操作中断，结果未核实"],
  [undefined, "failed", "失败"],
] as const)(
  "keeps computer outcome %s inside the step details",
  async (computerOutcome, status, label) => {
    const receipt = {
      type: "toolDetail",
      toolType: "dynamicToolCall",
      itemId: "built-in",
      threadId: "thread",
      turnId: "turn",
      title: "computer_use",
      computerTool: true,
      computerOutcome,
      status,
      text: "receipt",
    } as const;
    const old = { ...receipt, status: "inProgress", computerOutcome: undefined } as const;
    await render({ items: reconcileItem(reconcileItem([], receipt), old) });
    const group = host.querySelector<HTMLDetailsElement>(".computer-step-group")!;
    const summary = group.querySelector("summary")!;
    expect(group.open).toBe(false);
    expect(summary.textContent).toBe("电脑操作 · 1 步");
    expect(summary.textContent).not.toContain(label);
    if (computerOutcome) expect(summary.textContent).not.toContain("步失败");
    await act(async () => summary.click());
    expect(group.open).toBe(true);
    if (computerOutcome) {
      const step = group.querySelector("details");
      expect(step?.querySelector("summary")?.textContent).not.toContain(label);
      expect(
        step?.querySelector(".command-activity-detail .command-activity-state")?.textContent,
      ).toBe(label);
      expect(step?.getAttribute("data-status")).toBe(
        computerOutcome === "browserFailed" ||
          computerOutcome === "sessionExpired" ||
          computerOutcome === "nativeRefused"
          ? "failed"
          : "unknown",
      );
    }
  },
);

test("shows a pending browser dialog as paused and keeps earlier pauses as history", async () => {
  const paused = {
    kind: "toolDetail",
    toolType: "dynamicToolCall",
    itemId: "paused-browser",
    title: "browser_exec",
    computerTool: true,
    computerOutcome: "paused",
    status: "completed",
    final: true,
    text: "The browser suspended the action for a dialog.",
  } as const;
  const next = { ...paused, itemId: "next-browser", computerOutcome: undefined };
  const groups = () => [...host.querySelectorAll<HTMLDetailsElement>(".computer-step-group")];
  const summary = (index = 0) => groups()[index].querySelector("summary")!;
  const waiting = "等待处理对话框";
  const historical = "浏览器操作曾暂停";

  await render({ status: "pending", items: [paused, commentary] });
  expect(summary().textContent).toContain(waiting);
  expect(groups()[0].hasAttribute("data-activity-running")).toBe(false);
  await act(async () => summary().click());
  const step = groups()[0].querySelector("details")!;
  expect(step.getAttribute("data-status")).toBe("unknown");
  expect(step.querySelector(".command-activity-state")?.textContent).toContain(waiting);
  await act(async () => step.querySelector("summary")!.click());

  await render({ status: "completed", items: [paused, commentary, final] });
  expect(summary().textContent).not.toContain(historical);
  expect(summary().textContent).not.toContain(waiting);
  expect(step.querySelector(".command-activity-state")?.textContent).toContain(historical);
  expect(step.open).toBe(true);
  expect(step.querySelector("pre")?.textContent).toBe(paused.text);

  await render({ status: "pending", items: [paused, next] });
  expect(summary().querySelector(".command-activity-title")?.textContent).toBe("电脑操作 · 2 步");
  expect(summary().textContent).not.toContain(historical);
  expect(summary().textContent).not.toContain(waiting);

  await render({ status: "pending", items: [paused, commentary, next] });
  expect(summary().textContent).not.toContain(historical);
  expect(summary().textContent).not.toContain(waiting);
  expect(step.open).toBe(true);
  expect(summary(1).textContent).toBe("电脑步骤已完成 · 1 步");

  const closedDialog = {
    ...paused,
    itemId: "closed-dialog",
    computerOutcome: "previouslyPaused",
    text: '{"paused":true,"dialog":null,"do_not_replay":true}',
  } as const;
  await render({ status: "pending", items: [closedDialog] });
  expect(summary().textContent).toBe("电脑操作 · 1 步");
  expect(groups()[0].hasAttribute("data-activity-running")).toBe(false);
  await act(async () => summary().click());
  const closedDialogStep = groups()[0].querySelector("details")!;
  expect(closedDialogStep.querySelector(".command-activity-state")?.textContent).toContain(
    historical,
  );
  expect(closedDialogStep.querySelector("summary")?.textContent).not.toContain(waiting);
  expect(closedDialogStep.getAttribute("data-status")).toBe("unknown");
  await act(async () => closedDialogStep.querySelector("summary")!.click());
  expect(closedDialogStep.querySelector("pre")?.textContent).toBe(closedDialog.text);
});

test("a readback leaves the earlier action unverified while running, failing or completing", async () => {
  const click = {
    kind: "toolDetail",
    toolType: "dynamicToolCall",
    itemId: "click",
    title: "computer_use",
    text: "click receipt",
    status: "completed",
    final: true,
    computerTool: true,
    computerOutcome: "nativeUnverified",
  } as const;
  const readback = {
    ...click,
    itemId: "readback",
    computerOutcome: undefined,
    computerReadback: true,
  } as const;
  const summary = () => host.querySelector(".computer-step-group > summary")!.textContent;
  await render({
    status: "pending",
    items: [click, { ...readback, status: "inProgress", final: false }],
  });
  expect(summary()).toContain("正在复核当前状态");
  expect(summary()).not.toContain("原生操作未核实");
  expect(host.querySelector(".computer-step-group .command-activity-state")?.textContent).toContain(
    "原生操作未核实",
  );
  await render({ status: "pending", items: [click, { ...readback, status: "failed" }] });
  expect(summary()).not.toContain("复核读取失败");
  expect(
    host.querySelectorAll(".computer-step-group .command-activity-state")[1]?.textContent,
  ).toBe("复核读取失败");
  expect(summary()).not.toContain("正在复核");
  await render({ status: "completed", items: [click, readback] });
  expect(summary()).not.toContain("原生操作未核实");
  expect(host.querySelector(".computer-step-group .command-activity-state")?.textContent).toContain(
    "原生操作未核实",
  );
  expect(summary()).not.toContain("电脑步骤已完成");
});

test("groups completed computer approval receipts in an independent, initially closed disclosure", async () => {
  const closed = {
    type: "commandApprovalClosed",
    threadId: "thread",
    turnId: "turn",
    itemId: "item",
    approvalKey: "approval",
  } as const;
  const approved = {
    ...closed,
    approvalKey: "approved",
    computerApprovalReceipt: {
      version: 1,
      target: "Example workspace",
      recipient: "Example model",
      capabilities: ["read"],
      decision: "approved",
      scope: "once",
    },
  } satisfies NonNullable<Turn["computerApprovalReceipts"]>[number];
  const declined = {
    ...approved,
    approvalKey: "declined",
    computerApprovalReceipt: { ...approved.computerApprovalReceipt, decision: "declined" },
  } as const;
  const disclosure = () => host.querySelector<HTMLDetailsElement>(".computer-approval-receipts");

  await render({ computerApprovalReceipts: [closed] });
  expect(disclosure()).toBeNull();
  await render({ computerApprovalReceipts: [approved, closed] });
  const card = disclosure()!;
  const heading = card.querySelector("summary")!;
  expect(card.open).toBe(false);
  expect(heading.textContent).toBe("电脑审批 · 1 项");
  await act(async () => heading.click());
  expect(card.open).toBe(true);
  expect(card.querySelector("p")?.textContent).toBe(
    "电脑审批 · 已批准（仅这一次） · 目标：Example workspace · 能力：读取可见文字和控件 · 接收方：Example model",
  );
  expect(toggle().getAttribute("aria-expanded")).toBe("false");

  await render({ computerApprovalReceipts: [approved, closed, declined] });
  expect(disclosure()).toBe(card);
  expect(card.open).toBe(true);
  expect(heading.textContent).toBe("电脑审批 · 2 项");
  expect(card.querySelectorAll("p")).toHaveLength(2);
  expect(card.querySelectorAll("p")[1].textContent).toContain("已拒绝并停止");
  await act(async () => heading.click());
  expect(card.open).toBe(false);
});

test("keeps retry reasons inside the existing duration disclosure after recovery", async () => {
  await render({
    retryHistory: { total: 2, reasons: [{ detail: "等待上游响应超时。", count: 2 }] },
  });
  const history = host.querySelector<HTMLElement>(".retry-history")!;
  expect(history.hidden).toBe(true);
  expect(toggle().getAttribute("aria-controls")?.split(" ")).toContain(history.id);
  await act(async () => toggle().click());
  expect(history.hidden).toBe(false);
  expect(history.textContent).toContain("等待上游响应超时。 ×2");
  expect(host.querySelectorAll(".chat-turn-fold-toggle")).toHaveLength(1);
});
