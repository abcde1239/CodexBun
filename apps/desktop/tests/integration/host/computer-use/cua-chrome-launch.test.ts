import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  createDailyChromeConnections,
  dailyChromeList,
  dailyChromeSnapshot,
} from "@host/platform/windows/cua/cuaBrowserClient.ts";
import { launchDailyChrome as launchWithClient } from "@host/platform/windows/browser/cuaChromeLaunch.ts";

const { spawn, findSystemChrome, classifyChromeProcesses } = vi.hoisted(() => ({
  spawn: vi.fn(),
  findSystemChrome: vi.fn(),
  classifyChromeProcesses: vi.fn(),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));
vi.mock("@host/platform/windows/browser/cuaChromeInstall.ts", () => ({
  findSystemChrome,
  classifyChromeProcesses,
}));

const { resolveDailyChromeProfile, openDailyChromeProfileWindow } = vi.hoisted(() => ({
  resolveDailyChromeProfile: vi.fn(),
  openDailyChromeProfileWindow: vi.fn(),
}));
vi.mock("@host/platform/windows/browser/dailyChromeProfiles.ts", async (original) => ({
  ...(await original<typeof import("@host/platform/windows/browser/dailyChromeProfiles.ts")>()),
  resolveDailyChromeProfile,
  openDailyChromeProfileWindow,
}));

const driver = resolve("fixture/cua-driver.exe");
const trustedChrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const pickerTitle = "Who's using Chrome?";
const picker = { pid: 121, window_id: 131, title: pickerTitle };
const browser = { pid: 121, window_id: 132, title: "New Tab - Google Chrome" };
const isolated = { pid: 901, window_id: 902, title: "Isolated - Google Chrome" };
const lead = vi.fn();
type Args = Record<string, unknown>;

type LaunchArgs = Parameters<typeof launchWithClient>;

async function launchDailyChrome(
  signal: LaunchArgs[1],
  guard: LaunchArgs[2],
  selection?: LaunchArgs[4],
  retry?: LaunchArgs[5],
  profile?: LaunchArgs[6],
  revalidateProfile?: LaunchArgs[7],
) {
  const connections = createDailyChromeConnections();
  try {
    const client = await connections.borrow(driver, "daily-launch", signal, guard);
    try {
      return await launchWithClient(
        client,
        signal,
        guard,
        () => {},
        selection,
        retry,
        profile,
        revalidateProfile,
      );
    } finally {
      client.release();
    }
  } finally {
    connections.close();
  }
}

beforeEach(() => {
  findSystemChrome.mockResolvedValue(trustedChrome);
  classifyChromeProcesses.mockImplementation(
    async (pids: number[]) =>
      new Map(pids.map((pid) => [pid, pid === isolated.pid ? "other" : "daily"])),
  );
});
afterEach(() => vi.resetAllMocks());

function arrange(tool: (name: string, args: Args) => Args) {
  const calls: { name: string; args: Args }[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });
  child.stdin.on("finish", () => child.emit("exit"));
  child.stdin.on("data", (bytes: Buffer) => {
    const request = JSON.parse(bytes.toString());
    if (!request.id) return;
    let result;
    if (request.method === "initialize") {
      result = { protocolVersion: "2025-06-18", serverInfo: { name: "cua-driver" } };
    } else {
      const { name, arguments: args } = request.params;
      calls.push({ name, args });
      result = { structuredContent: name === "end_session" ? { status: "ok" } : tool(name, args) };
    }
    child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  });
  spawn.mockReturnValue(child);
  return calls;
}

function selector(revision: number, names = ["Alex", "Work"], layout: boolean | "grid" = false) {
  const token = (index: number) => `s${String(revision).padStart(8, "0")}:${index}`;
  const cards = names.flatMap((label, index) => {
    const id = 10 * (index + 1);
    const column = layout === "grid" ? index % 2 : layout ? 0 : index;
    const row = layout === "grid" ? Math.floor(index / 2) : layout ? index : 0;
    const x = 10 + column * 180;
    const y = 50 + row * 200;
    return [
      { role: "Pane", element_index: id },
      {
        role: "Button",
        label,
        element_index: id + 1,
        parent_index: id,
        element_token: token(id + 1),
        frame: { x, y, width: 150, height: 160 },
      },
      {
        role: "Button",
        label: `More actions for ${label}`,
        element_index: id + 2,
        parent_index: id,
        element_token: token(id + 2),
        frame: { x: x + 125, y: y + 10, width: 18, height: 20 },
      },
      {
        role: "Text",
        label: index === 0 ? "alex@example.test" : "work@mycompany.test",
        element_index: id + 3,
        parent_index: id,
      },
    ];
  });
  return {
    ...picker,
    window_title: pickerTitle,
    ui_tree_revision: revision,
    elements_complete: true,
    elements: [
      { role: "Heading", label: pickerTitle, element_index: 0, in_web_content: true },
      {
        role: "Button",
        label: "以访客身份浏览",
        element_index: 1,
        element_token: token(1),
        frame: { x: 5, y: 5, width: 80, height: 30 },
      },
      {
        role: "Button",
        label: "Add",
        element_index: 2,
        element_token: token(2),
        frame: { x: 500, y: 50, width: 150, height: 160 },
      },
      ...cards.reverse(),
    ],
  };
}

const chromeCaption = "Google Chrome";
const genericPicker = { ...picker, title: chromeCaption };

function flattenedSelector(revision: number, rightX = 322) {
  const token = (id: number) => `s${String(revision).padStart(8, "0")}:${id}`;
  const button = (id: number, label: string, x: number, y: number, w: number, h: number) => ({
    role: "Button",
    label,
    element_index: id,
    parent_index: 0,
    in_web_content: true,
    element_token: token(id),
    frame: { x, y, w, h },
  });
  return {
    ...genericPicker,
    window_title: chromeCaption,
    ui_tree_revision: revision,
    elements_complete: true,
    elements: [
      { role: "Document", label: pickerTitle, element_index: 0 },
      button(2, "Alex (alex@example.test)", 10, 80, 285, 312),
      button(5, "More actions", 245, 87, 43, 43),
      button(7, "Work (work@mycompany.test)", rightX, 80, 284, 312),
      button(10, "More actions", rightX + 234, 87, 43, 43),
      button(12, "Add Chrome profile, button", 633, 80, 285, 312),
      button(13, "Guest", 5, 435, 213, 63),
      button(14, "Show on startup", 932, 444, 46, 29),
    ],
  };
}

const omnibox = {
  role: "Edit",
  label: "Address and search bar",
  element_index: 3,
  in_web_content: false,
};
const regular = { ...browser, elements: [omnibox] };

function flow(
  options: { first?: boolean; pickerState?: (revision: number) => Args; fresh?: () => Args } = {},
) {
  const state = options.pickerState ?? selector;
  let shown = options.first ?? true;
  let selected = false;
  let reads = 0;
  return arrange((name) => {
    switch (name) {
      case "list_windows":
        return { windows: [isolated, ...(shown ? [selected ? browser : picker] : [])] };
      case "launch_app":
        shown = true;
        return { status: "ok" };
      case "get_window_state":
        return selected ? regular : ++reads === 1 ? state(1) : (options.fresh?.() ?? state(2));
      case "click":
        selected = true;
        return { status: "ok" };
      default:
        throw new Error(`Unexpected RPC: ${name}`);
    }
  });
}

const signal = () => new AbortController().signal;

test("system Chrome launch returns spatial names and masked accounts without clicking", async () => {
  const calls = flow({ first: false });
  const result = await launchDailyChrome(signal(), lead);
  expect(result).toMatchObject({
    status: "unconfirmed",
    picker: {
      pid: picker.pid,
      window_id: picker.window_id,
      candidates: [
        { side: "left", label: "左侧 · Alex（账号 a•••@e•••）" },
        { side: "right", label: "右侧 · Work（账号 w•••@m•••）" },
      ],
    },
  });
  expect(
    calls
      .filter(({ name }) => name === "launch_app")
      .map(({ args: { session: _session, ...args } }) => args),
  ).toEqual([{ path: trustedChrome }]);
  expect(calls.map(({ name }) => name)).not.toContain("click");
  expect(spawn.mock.calls[0]?.[1]).toEqual(["mcp", "--direct", "--text-only"]);
});

test("existing selector is observed without launching or selecting", async () => {
  const calls = flow();
  expect((await launchDailyChrome(signal(), lead)).message).toContain(
    "请根据可核实的信息确定所需的资料",
  );
  expect(calls.map(({ name }) => name)).toEqual([
    "list_windows",
    "get_window_state",
    "end_session",
  ]);
});

test("a clarified side can reverify the same selector without launching again", async () => {
  flow();
  const first = await launchDailyChrome(signal(), lead);
  expect(first).toMatchObject({
    status: "unconfirmed",
    recovery: { kind: "picker", window: { pid: picker.pid, window_id: picker.window_id } },
  });
  if (first.status !== "unconfirmed" || first.recovery?.kind !== "picker")
    throw new Error("Missing selector receipt");
  const calls = flow();
  const result = await launchDailyChrome(signal(), lead, "right", first.recovery);
  expect(result).toMatchObject({
    status: "confirmed",
    window: { pid: browser.pid, window_id: browser.window_id },
  });
  expect(calls.filter(({ name }) => name === "click")).toHaveLength(1);
  expect(calls.some(({ name }) => name === "launch_app")).toBe(false);
});

test("a changed selector requires fresh clarification instead of applying its old side answer", async () => {
  flow();
  const first = await launchDailyChrome(signal(), lead);
  if (first.status !== "unconfirmed" || first.recovery?.kind !== "picker")
    throw new Error("Missing selector receipt");
  const reads = arrange((name) => {
    if (name === "list_windows") return { windows: [picker] };
    if (name === "get_window_state") return selector(1, ["Work", "Alex"]);
    throw new Error(`Unexpected ${name}`);
  });
  const stale = await launchDailyChrome(signal(), lead, "right", first.recovery);
  expect(stale).toMatchObject({
    status: "unconfirmed",
    message: expect.stringContaining("选择器发生变化"),
  });
  expect(reads.some(({ name }) => name === "click" || name === "launch_app")).toBe(false);
});

test("a requested side is applied only to a verified horizontal pair", async () => {
  const calls = flow();
  expect((await launchDailyChrome(signal(), lead, "right")).message).toContain("登录状态未确认");
  expect(calls.find(({ name }) => name === "click")?.args.element_token).toBe("s00000002:21");
  const verticallyArranged = arrange((name) =>
    name === "list_windows" ? { windows: [picker] } : selector(1, ["Alex", "Work"], true),
  );
  await expect(launchDailyChrome(signal(), lead, "right")).resolves.toMatchObject({
    status: "unconfirmed",
    picker: {
      candidates: [
        { label: "第 1 项 · Alex（账号 a•••@e•••）" },
        { label: "第 2 项 · Work（账号 w•••@m•••）" },
      ],
    },
  });
  expect(verticallyArranged.map(({ name }) => name)).not.toContain("click");
});

test.each([1, 2, 3, 4])(
  "selects from %i observed cards using the fresh numbered control",
  async (count) => {
    const pickerState = (revision: number) =>
      selector(
        revision,
        ["Alex", "Work", "Study", "Other"].slice(0, count),
        count <= 2 ? true : "grid",
      );
    flow({ pickerState });
    const first = await launchDailyChrome(signal(), lead);
    if (first.status !== "unconfirmed" || first.recovery?.kind !== "picker")
      throw new Error("Missing selector receipt");
    expect(first.picker?.candidates.map(({ index, side }) => ({ index, side }))).toEqual(
      Array.from({ length: count }, (_, i) => ({ index: i + 1, side: undefined })),
    );
    const calls = flow({ pickerState });
    await expect(launchDailyChrome(signal(), lead, count, first.recovery)).resolves.toMatchObject({
      status: "confirmed",
    });
    expect(
      calls.filter(({ name }) => name === "click").map(({ args }) => args.element_token),
    ).toEqual([`s00000002:${count * 10 + 1}`]);
  },
);

test("numbered choices never click an unobserved, changed, or incomplete picker", async () => {
  const pickerState = (revision: number) => selector(revision, ["Alex", "Work", "Study"], true);
  const unobserved = flow({ pickerState });
  await expect(launchDailyChrome(signal(), lead, 2)).resolves.toMatchObject({
    status: "unconfirmed",
  });
  expect(unobserved.some(({ name }) => ["click", "launch_app"].includes(name))).toBe(false);

  flow({ pickerState });
  const first = await launchDailyChrome(signal(), lead);
  if (first.status !== "unconfirmed" || first.recovery?.kind !== "picker")
    throw new Error("Missing selector receipt");

  for (const fresh of [
    () => selector(2, ["Alex", "Work", "Study"], "grid"),
    () => selector(2, ["Alex", "Study", "Work"], true),
    () => ({ ...pickerState(2), elements_complete: false }),
  ]) {
    const calls = flow({ pickerState, fresh });
    await expect(launchDailyChrome(signal(), lead, 2, first.recovery)).resolves.toMatchObject({
      status: "unconfirmed",
      message: expect.stringContaining("选择器发生变化"),
    });
    expect(calls.some(({ name }) => ["click", "launch_app"].includes(name))).toBe(false);
  }
});

test("a moved profile or cancelled permission never clicks a previous control", async () => {
  const calls = flow({ fresh: () => selector(2, ["Work", "Alex"]) });
  expect((await launchDailyChrome(signal(), lead, "right")).message).toContain("选择器发生变化");
  expect(calls.map(({ name }) => name)).not.toContain("click");
  const controller = new AbortController();
  const cancelledCalls = arrange((name) => {
    if (name === "list_windows") return { windows: [picker] };
    if (name === "get_window_state") {
      controller.abort(new Error("revoked"));
      return selector(1);
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  await expect(launchDailyChrome(controller.signal, lead, "right")).rejects.toThrow();
  expect(cancelledCalls.map(({ name }) => name)).not.toContain("click");
});

test("an ordinary browser does not click webpage controls resembling the selector", async () => {
  const imitation = selector(1);
  const calls = arrange((name) =>
    name === "list_windows"
      ? { windows: [picker] }
      : { ...imitation, elements: [omnibox, ...imitation.elements] },
  );
  expect((await launchDailyChrome(signal(), lead)).message).toContain("无法安全确认");
  expect(calls.map(({ name }) => name)).toEqual([
    "list_windows",
    "get_window_state",
    "end_session",
  ]);
});

test("a selector can be chosen while a previously open regular Chrome window stays untouched", async () => {
  const prior = { ...browser, window_id: 800 };
  let selected = false;
  let revision = 0;
  const calls = arrange((name, args) => {
    if (name === "list_windows") return { windows: [prior, selected ? browser : picker] };
    if (name === "get_window_state") {
      expect(args.window_id).not.toBe(prior.window_id);
      return selected ? regular : selector(++revision);
    }
    if (name === "click") {
      selected = true;
      return { status: "ok" };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  expect((await launchDailyChrome(signal(), lead, "left")).message).toContain(
    "已确认本机 Chrome 窗口打开",
  );
  expect(calls.find(({ name }) => name === "click")?.args).toMatchObject({
    window_id: picker.window_id,
    element_token: "s00000002:11",
  });
});

test.each([
  "refused-click",
  "uncommitted-click",
  "other-process",
  "two-new-windows",
  "verified-choice",
])("only confirms a uniquely verified result after selecting a profile (%s)", async (scenario) => {
  const unrelated = { ...browser, window_id: 800 };
  const otherProcess = { ...browser, pid: browser.pid + 1 };
  let listCalls = 0;
  let clicked = false;
  let revision = 0;
  const calls = arrange((name, args) => {
    if (name === "list_windows") {
      const newWindows =
        scenario === "other-process"
          ? [otherProcess]
          : scenario === "two-new-windows"
            ? [browser, { ...browser, window_id: 900 }]
            : [browser];
      return {
        windows: [...(++listCalls > 1 ? [unrelated] : []), ...(clicked ? newWindows : [picker])],
      };
    }
    if (name === "get_window_state") {
      expect(args.window_id).not.toBe(unrelated.window_id);
      return clicked ? regular : selector(++revision);
    }
    if (name === "click") {
      clicked = true;
      if (scenario === "uncommitted-click") return { status: "ok", committed: "not_committed" };
      return { status: scenario === "refused-click" ? "refused" : "ok" };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  const result = await launchDailyChrome(signal(), lead, "left");
  if (scenario === "verified-choice") {
    expect(result).toMatchObject({
      status: "confirmed",
      window: { pid: browser.pid, window_id: browser.window_id },
    });
  } else {
    expect(result).toMatchObject({ status: "unconfirmed" });
    expect(result).not.toHaveProperty("window");
  }
  expect(calls.filter(({ name }) => name === "click")).toHaveLength(1);
});

test("a generic selector with a tab list still reports both profiles", async () => {
  let selected = false;
  let revision = 0;
  const calls = arrange((name) => {
    if (name === "list_windows") return { windows: [selected ? browser : genericPicker] };
    if (name === "get_window_state") {
      if (selected) return regular;
      const state = flattenedSelector(++revision);
      return {
        ...state,
        elements: [
          { role: "TabList", in_web_content: false, element_index: 15 },
          ...state.elements,
        ],
      };
    }
    if (name === "click") {
      selected = true;
      return { status: "ok" };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  await expect(launchDailyChrome(signal(), lead)).resolves.toMatchObject({
    status: "unconfirmed",
    picker: {
      pid: genericPicker.pid,
      window_id: genericPicker.window_id,
      candidates: [
        expect.objectContaining({ side: "left" }),
        expect.objectContaining({ side: "right" }),
      ],
    },
  });
  expect(calls.map(({ name }) => name)).not.toContain("click");
});

test("a generic Chrome caption and native picker document expose only the two menu-paired profiles", async () => {
  let started = false;
  let selected = false;
  let revision = 0;
  const prior = { ...browser, window_id: 800 };
  const calls = arrange((name, args) => {
    if (name === "list_windows")
      return { windows: started ? [prior, selected ? browser : genericPicker] : [isolated] };
    if (name === "launch_app") {
      started = true;
      return { status: "ok" };
    }
    if (name === "get_window_state") {
      expect(args.window_id).not.toBe(prior.window_id);
      return selected ? regular : flattenedSelector(++revision);
    }
    if (name === "click") {
      selected = true;
      return { status: "ok" };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  expect((await launchDailyChrome(signal(), lead, "right")).message).toContain("登录状态未确认");
  expect(calls.find(({ name }) => name === "click")?.args).toMatchObject({
    window_id: genericPicker.window_id,
    element_token: "s00000002:7",
    ui_tree_revision: 2,
    delivery_mode: "background",
  });
});

test("a generic Chrome selector never clicks if a menu could belong to two cards", async () => {
  let reads = 0;
  const calls = arrange((name) => {
    if (name === "list_windows") return { windows: [genericPicker] };
    if (name === "get_window_state")
      return ++reads > 1 ? flattenedSelector(2, 245) : flattenedSelector(1);
    throw new Error(`Unexpected RPC: ${name}`);
  });
  expect((await launchDailyChrome(signal(), lead, "right")).message).toContain("选择器发生变化");
  expect(calls.map(({ name }) => name)).not.toContain("click");
});

test("a generic Chrome window with an omnibox doesn't expose lookalike page buttons", async () => {
  const lookalike = flattenedSelector(1);
  const calls = arrange((name) =>
    name === "list_windows"
      ? { windows: [genericPicker] }
      : {
          ...lookalike,
          elements: [
            omnibox,
            ...lookalike.elements.map((element) => ({ ...element, in_web_content: true })),
          ],
        },
  );
  await expect(launchDailyChrome(signal(), lead)).resolves.toMatchObject({
    status: "confirmed",
    message: expect.stringContaining("已有本机 Chrome 窗口"),
  });
  expect(calls.map(({ name }) => name)).not.toContain("click");
});

test.each([true, false])(
  "an ordinary window does not confirm a requested profile side (already open: %s)",
  async (alreadyOpen) => {
    let shown = alreadyOpen;
    const calls = arrange((name) => {
      if (name === "list_windows") return { windows: shown ? [browser] : [] };
      if (name === "launch_app") {
        shown = true;
        return { status: "ok" };
      }
      if (name === "get_window_state") return regular;
      throw new Error(`Unexpected RPC: ${name}`);
    });
    const result = await launchDailyChrome(signal(), lead, "right");
    expect(result).toMatchObject({
      status: "unconfirmed",
      message: expect.stringContaining("重新核验"),
      recovery: { kind: "picker" },
    });
    expect(calls.map(({ name }) => name)).not.toContain("click");
  },
);

test("the launch-only RPC mode rejects arbitrary paths, screenshots, coordinate clicks, and webpage methods", async () => {
  const calls = arrange(() => ({ status: "ok" }));
  const connections = createDailyChromeConnections();
  const daily = await connections.borrow(driver, "daily-launch", signal(), lead);
  const anchor = { pid: picker.pid, window_id: picker.window_id };
  try {
    for (const [name, args] of [
      ["launch_app", { path: trustedChrome, args: ["https://example.test"] }],
      ["launch_app", { path: "C:\\other\\chrome.exe" }],
      ["get_window_state", { ...anchor, ...dailyChromeSnapshot, include_screenshot: true }],
      ["click", { ...anchor, x: 15, y: 17, delivery_mode: "background" }],
      ["get_browser_state", { ...anchor, include_screenshot: false }],
      ["list_windows", { ...dailyChromeList, app: "Edge" }],
    ] as const)
      await expect(daily.call(name, args)).rejects.toThrow();
    expect(calls).toEqual([]);
  } finally {
    daily.release();
    connections.close();
  }
});

test("configured launch needs the new window to show the local marker and ignores other windows", async () => {
  const previous = { ...browser, window_id: 490 };
  const unrelated = { ...browser, window_id: 491 };
  let markedWindow: typeof browser | undefined;
  resolveDailyChromeProfile.mockResolvedValue({ id: "Profile 9", name: "Fixture", recent: false });
  const revalidateProfile = vi.fn(async () => {});
  openDailyChromeProfileWindow.mockImplementation(
    async (id, token, _signal, guard, dispatch, validate) => {
      expect(id).toBe("Profile 9");
      expect(validate).toBe(revalidateProfile);
      await validate();
      guard();
      dispatch();
      markedWindow = { ...browser, title: `CodexBun profile check ${token} - Google Chrome` };
      return true;
    },
  );
  const calls = arrange((name, args) => {
    if (name === "list_windows")
      return { windows: markedWindow ? [previous, unrelated, markedWindow] : [previous] };
    if (name === "get_window_state") {
      expect(args.window_id).toBe(browser.window_id);
      return { ...regular, window_title: markedWindow?.title };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  await expect(
    launchDailyChrome(
      signal(),
      lead,
      undefined,
      undefined,
      {
        mode: "fixed",
        profileId: "Profile 9",
      },
      revalidateProfile,
    ),
  ).resolves.toMatchObject({
    status: "confirmed",
    window: { pid: browser.pid, window_id: browser.window_id },
  });
  expect(calls.map(({ name }) => name)).not.toContain("launch_app");
  expect(openDailyChromeProfileWindow).toHaveBeenCalledOnce();
  expect(revalidateProfile).toHaveBeenCalledOnce();
});

test("missing configuration does not open Chrome or adopt an unrelated existing window", async () => {
  resolveDailyChromeProfile.mockResolvedValue(undefined);
  const calls = arrange((name) => {
    if (name === "list_windows") return { windows: [browser] };
    throw new Error(`Unexpected RPC: ${name}`);
  });
  await expect(
    launchDailyChrome(signal(), lead, undefined, undefined, { mode: "recent" }),
  ).resolves.toMatchObject({
    status: "unconfirmed",
    message: expect.stringContaining("没有找到设置中的本机 Chrome 资料"),
  });
  expect(openDailyChromeProfileWindow).not.toHaveBeenCalled();
  expect(calls.map(({ name }) => name)).toEqual(["list_windows", "end_session"]);
});
