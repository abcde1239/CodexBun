// @vitest-environment jsdom
import type { ReactNode } from "react";
import { expect, test, vi } from "vite-plus/test";
import { isProgress, type Progress } from "@codexbun/mobile-protocol/chats";
import { TranscriptRows, type MobileTranscriptLine } from "../../native/TranscriptRows";

const desktop = await vi.hoisted(async () => ({
  react: await vi.importActual<typeof import("react")>(
    "../../../desktop/node_modules/react/index.js",
  ),
  dom: await vi.importActual<{
    createRoot: (host: HTMLElement) => { render: (node: ReactNode) => void; unmount: () => void };
  }>("../../../desktop/node_modules/react-dom/client.js"),
}));
vi.mock("react", () => desktop.react);
vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FlatList: ({
    data,
    renderItem,
    keyExtractor,
  }: {
    data: MobileTranscriptLine[][];
    renderItem: (data: { item: MobileTranscriptLine[] }) => ReactNode;
    keyExtractor: (item: MobileTranscriptLine[]) => string;
  }) => (
    <>
      {data.map((item) => (
        <div key={keyExtractor(item)}>{renderItem({ item })}</div>
      ))}
    </>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: () => null }));
vi.mock("../../native/Controls", () => ({
  usePalette: () => ({}),
  Icon: () => null,
  IconButton: () => null,
  ControlPressable: (props: {
    accessibilityLabel?: string;
    accessibilityState?: { expanded?: boolean };
    children: ReactNode;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel}
      aria-expanded={props.accessibilityState?.expanded}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("../../native/MotionPreferences", () => ({
  MotionModal: () => null,
  useReducedMotion: () => true,
}));
vi.mock("../../native/LoadingSkeleton", () => ({ LoadingSkeleton: () => null }));
vi.mock("../../native/MessageAttachments", () => ({ MessageAttachments: () => null }));
vi.mock("../../native/ChatMessage", () => ({
  ChatMessage: ({ text }: { text: string }) => <p>{text}</p>,
}));

const { act } = desktop.react;

test("native disclosures keep check evidence on its original row across replay and patch eviction", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = desktop.dom.createRoot(host);
  const id = "a".repeat(24);
  const answer = "b".repeat(24);
  const command = {
    id,
    role: "command",
    text: "same command",
    command: "vp check",
    status: "completed",
    exitCode: 0,
    final: true,
    output: "unique command output",
    work: { answer, durationMs: 2000, fold: true },
  } as const;
  const checked = {
    ...command,
    check: {
      rowId: id,
      id: "lint",
      label: "项目 lint",
      outcome: "passed",
      freshness: "changedAfter",
      counts: { passed: 2, failed: 0, skipped: 1 },
      scope: ["src/main.ts"],
    },
  } as const;
  const reply = {
    id: answer,
    role: "assistant",
    text: "done",
    work: { answer, durationMs: 2000 },
  } as const;
  const unrelated = {
    ...command,
    work: undefined,
    id: "c".repeat(24),
    check: checked.check,
    command: "other command",
    status: "failed",
    exitCode: 1,
  } as const;
  const scrollProps = {} as Parameters<typeof TranscriptRows>[0]["scrollProps"];
  const render = (history: MobileTranscriptLine[], progress: Progress | null = null) =>
    act(() =>
      root.render(
        <TranscriptRows
          history={history}
          progress={progress}
          header={<></>}
          footer={<></>}
          scrollProps={scrollProps}
        />,
      ),
    );
  const button = (name: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (row) => (row.getAttribute("aria-label") ?? row.textContent) === name,
    )!;
  try {
    render([checked, reply, unrelated]);
    expect(button("用时 2s").getAttribute("aria-expanded")).toBe("false");
    expect(button("vp check")).toBeUndefined();
    act(() => button("用时 2s").click());
    expect(button("用时 2s").getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).not.toContain("项目 lint");
    act(() => button("vp check").click());
    act(() => button("other command").click());
    expect(host.textContent?.match(/项目检查：项目 lint · 通过/g)).toHaveLength(1);
    expect(host.textContent).toContain("检查后有改动");
    expect(host.textContent).toContain("通过 2 · 失败 0 · 跳过 1");
    expect(host.textContent).toContain("声明范围：src/main.ts");

    const older: MobileTranscriptLine = {
      id: "d".repeat(24),
      role: "assistant",
      text: "earlier page",
    };
    render([older, checked, reply, unrelated], {
      status: "completed",
      reply: "",
      timeline: [command],
    });
    expect(button("vp check").getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("检查后有改动");
    expect(host.textContent).toContain("earlier page");
    // Other commands still show their original output, never the attached check on the wrong row.
    expect(host.textContent?.match(/项目检查：项目 lint · 通过/g)).toHaveLength(1);

    const beforePatch = { ...checked, check: { ...checked.check, freshness: "unknown" as const } };
    const nextId = "f".repeat(24);
    const nextCheck = {
      ...beforePatch,
      id: nextId,
      work: undefined,
      command: "next lint command",
      check: { ...beforePatch.check, rowId: nextId },
    };
    const history: MobileTranscriptLine[] = [
      older,
      beforePatch,
      reply,
      unrelated,
      { id: "next-answer", role: "assistant", text: "next turn" },
      nextCheck,
      { id: "next-reply", role: "assistant", text: "next reply" },
    ];
    render(history);
    act(() => button(nextCheck.command).click());
    expect(host.textContent).not.toContain("检查后有改动");
    render(history, {
      status: "completed",
      reply: "",
      timeline: [
        {
          id: "e".repeat(24),
          role: "activity",
          kind: "file",
          status: "completed",
          text: "变更 1 个文件",
          checkChanges: [id],
        },
      ],
    });
    expect(host.textContent).toContain("检查后有改动");

    const afterEviction: Progress = {
      status: "completed",
      reply: "",
      timeline: Array.from({ length: 24 }, (_, i) => ({
        id: (i + 1).toString(16).padStart(24, "0"),
        role: "activity",
        kind: "tool",
        status: "completed",
        text: `newer activity ${i + 1}`,
      })),
    };
    // A new history read can still report unknown for the original check.
    render(
      history.map((row) => ({ ...row })),
      afterEviction,
    );
    expect(host.textContent?.match(/检查后有改动/g)).toHaveLength(1);
    expect(host.textContent?.match(/当前适用性未知/g)).toHaveLength(1);

    // The same opaque anchor and check ID must not carry evidence to a different command snapshot.
    render(history, {
      ...afterEviction,
      timeline: [{ ...beforePatch, output: "conflicting replay output" }],
    });
    expect(host.textContent).toContain("conflicting replay output");
    expect(host.textContent).not.toContain("检查后有改动");
    render(history, afterEviction);
    expect(host.textContent).not.toContain("检查后有改动");

    render([older, checked, reply, unrelated], {
      status: "completed",
      reply: "",
      timeline: [{ ...command, status: "failed", exitCode: 1 }],
    });
    expect(host.textContent).not.toContain("项目 lint");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test.each(["history", "timeline", "commands", "replay"])(
  "native disclosures downgrade a legacy zero-pass report from %s without losing the command",
  (source) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = desktop.dom.createRoot(host);
    const id = "a".repeat(24);
    const command = {
      id,
      command: "legacy project check",
      status: "completed",
      exitCode: 0,
      final: true,
      output: "raw stdout-v1 report",
      check: {
        rowId: id,
        id: "legacy",
        label: "旧版报告",
        outcome: "passed",
        freshness: "unknown",
        counts: { passed: 0, failed: 0, skipped: 3 },
        scope: ["src/main.ts"],
      },
    } as const;
    const row = { ...command, role: "command", text: command.command } as const;
    const reply = { id: "reply", role: "assistant", text: "turn reply" } as const;
    const progress: Progress | null =
      source === "history"
        ? null
        : {
            status: "completed",
            reply: reply.text,
            ...(source === "commands" ? { commands: [command] } : { timeline: [row, reply] }),
          };
    const history =
      source === "history"
        ? [row, reply]
        : source === "replay"
          ? [{ ...row, check: { ...row.check, counts: { ...row.check.counts, passed: 2 } } }]
          : [];
    try {
      if (progress) expect(isProgress(progress)).toBe(true);
      act(() =>
        root.render(
          <TranscriptRows
            history={history}
            progress={progress}
            header={<></>}
            footer={<></>}
            scrollProps={{} as Parameters<typeof TranscriptRows>[0]["scrollProps"]}
          />,
        ),
      );
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => (item.getAttribute("aria-label") ?? item.textContent) === command.command,
      );
      act(() => button!.click());
      expect(host.textContent).toContain(reply.text);
      expect(host.textContent).toContain(command.output);
      expect(host.textContent).toContain("已完成 · 退出码 0");
      expect(host.textContent).toContain("项目检查：旧版报告 · 结果未知");
      expect(host.textContent).not.toContain("项目检查：旧版报告 · 通过");
      expect(host.textContent).not.toContain("通过 0 · 失败 0 · 跳过 3");
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
