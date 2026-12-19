import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { expect, test, vi } from "vite-plus/test";
import { chatBridge, type MobileChatBridge } from "@host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "@host/app/mobile/listenChatBridge.ts";
import { createDiagnostics } from "@host/app/observability/diagnostics.ts";
import { verifyExport } from "@host/app/observability/verifyExport.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createWorkspaceNavigation } from "@host/workspace/lanes/workspaceNavigation.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createMainChatExecution } from "@host/workspace/turns/mainChatExecution.ts";
import { createTurnCommands } from "@host/workspace/turns/turnCommands.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const threadId = "12345678-1234-1234-1234-123456789abc";

// Drive the same business path with and without capture. No real provider, phone or listener.
test.each(["off", "exporting"])(
  "preserves the owned decision, FIFO and fresh mobile send with diagnostics %s",
  async (mode) => {
    const root = await realpath(
      await mkdtemp(
        join(process.env.CODEXBUN_DIAGNOSTICS_TEST_OUTPUT ?? tmpdir(), "diagnostics-lane-"),
      ),
    );
    const workspacePath = join(root, "project");
    await mkdir(workspacePath);
    vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
    const gate = Promise.withResolvers<void>();
    const service = createDiagnostics({
      yieldTurn: () => gate.promise,
    });
    if (mode !== "off") service.setEnabled(true);
    const messages: DesktopConversationEvent[] = [];
    let mobile: MobileChatBridge | undefined;
    const store = createThreadStore(join(root, "registry"));
    const lane = createWorkspaceRuntime(
      async () => [workspacePath],
      { onEvent() {}, readExecutionObserver: service.readExecutionObserver },
      (message) => {
        messages.push(message);
        mobile?.observe(message);
      },
      store,
    );
    const commands = createTurnCommands(lane, createMainChatExecution(lane));
    const starts: unknown[] = [];
    let server!: Parameters<typeof openAppServer>[0];
    vi.mocked(openAppServer).mockImplementation(async (options) => {
      server = options;
      return {
        async request(method, params) {
          if (method === "thread/start" || method === "thread/resume")
            return readOnlyReceipt(threadId, workspacePath);
          if (method !== "turn/start") throw new Error(`unexpected ${method}`);
          if (!("input" in params)) throw new Error("turn missing input");
          starts.push(params.input);
          return { turn: { id: `turn-${starts.length}` } };
        },
        async close() {},
      };
    });
    const ready = async (id: string) =>
      vi.waitFor(() => expect(lane.state.active?.turnId).toBe(id), { interval: 5 });
    const complete = (id: string) =>
      server.onNotification({
        method: "turn/completed",
        params: { threadId, turn: { id, status: "completed" } },
      });
    const idle = () => vi.waitFor(() => expect(lane.state.active).toBeUndefined(), { interval: 5 });
    const owner = {};
    try {
      const nav = createWorkspaceNavigation(lane);
      await nav.selectWorkspace();
      await nav.getConversationHistory({ workspacePath });
      const first = { workspacePath, requestId: "first" };
      commands.submitMessage({ ...first, text: "first" });
      await ready("turn-1");
      const concurrent =
        mode === "exporting"
          ? service.export(owner, join(root, "concurrent.zip"), { includeDetails: true })
          : undefined;
      const scope = { ...first, threadId, turnId: "turn-1" };
      const item = {
        type: "fileChange",
        id: "private-item",
        changes: [{ path: "private.txt", kind: { type: "add" }, diff: "private content\n" }],
      };
      const ref = { threadId, turnId: scope.turnId };
      server.onNotification({
        method: "item/started",
        params: { ...ref, item: { ...item, status: "inProgress" } },
      });
      const reply = vi.fn();
      server.onFileApproval?.(
        {
          method: "item/fileChange/requestApproval",
          id: "offer",
          params: { ...ref, itemId: item.id },
        },
        reply,
      );
      const offer = messages.at(-1)?.event;
      if (offer?.type !== "fileApprovalRequested")
        throw new Error(`Expected approval, got ${offer?.type}`);
      const answer = {
        ...scope,
        itemId: item.id,
        approvalKey: offer.approvalKey,
        decision: "decline" as const,
      };
      expect(() => commands.decideFileApproval({ ...answer, approvalKey: "wrong" })).toThrow();
      expect(commands.decideFileApproval(answer)).toEqual({ answered: true });
      expect(reply.mock.calls).toEqual([["decline"]]);
      server.onNotification({
        method: "item/completed",
        params: { ...ref, item: { ...item, status: "declined" } },
      });
      for (let i = 0; i < 32; i++) {
        const command = {
          type: "commandExecution",
          id: `private-command-${i}`,
          cwd: workspacePath,
          command: "synthetic placeholder, never executed",
        };
        server.onNotification({
          method: "item/started",
          params: { ...ref, item: { ...command, status: "inProgress" } },
        });
        const done = {
          method: "item/completed",
          params: { ...ref, item: { ...command, status: "completed", exitCode: i % 4 ? 0 : 1 } },
        };
        server.onNotification(done);
        server.onNotification(done);
      }
      for (const queuedRequestId of ["second", "third", "cancel"])
        commands.queueMessage({ ...scope, queuedRequestId, text: queuedRequestId });
      commands.editQueuedMessage({ ...scope, queuedRequestId: "third", action: "up" });
      complete("turn-1");
      await ready("turn-2");
      expect(commands.cancelQueuedMessage({ ...scope, queuedRequestId: "cancel" })).toEqual({
        cancelled: true,
      });
      complete("turn-2");
      await ready("turn-3");
      complete("turn-3");
      await idle();
      const threads = [{ id: threadId, title: "current" }];
      mobile = chatBridge(
        { getProjectThreads: async () => ({ threads }), submitMessage: commands.submitMessage },
        store,
        vi.fn(),
      );
      const [project] = (await mobile.dispatch({ action: "projects" })) as { id: string }[];
      const [route] = (await mobile.dispatch({ action: "threads", route: project.id })) as {
        id: string;
      }[];
      const auth = "f".repeat(64);
      let fetch!: (request: Request) => Promise<Response>;
      vi.stubGlobal("Bun", {
        serve(options: { fetch: typeof fetch }) {
          fetch = options.fetch;
        },
      });
      listenChatBridge(auth, mobile, undefined, undefined, service.readExecutionObserver);
      const post = () =>
        fetch(
          new Request("http://localhost/chat", {
            method: "POST",
            headers: { authorization: `Bearer ${auth}` },
            body: JSON.stringify({
              action: "send",
              op: "private-operation",
              route: route.id,
              text: "from mobile",
            }),
          }),
        );
      expect((await post()).status).toBe(200);
      expect((await post()).headers.get("x-codexbun-replayed")).toBe("1");
      await ready("turn-4");
      complete("turn-4");
      await idle();
      expect(starts).toEqual(
        ["first", "third", "second", "from mobile"].map((text) => [
          { type: "text", text, text_elements: [] },
        ]),
      );
      expect(messages.filter(({ event }) => event.type === "completed")).toHaveLength(4);
      gate.resolve();
      if (!concurrent) return;
      expect(await concurrent).toEqual({ status: "exported" });
      const path = join(root, "diagnostics.zip");
      expect(await service.export(owner, path, { includeDetails: true })).toEqual({
        status: "exported",
      });
      const zip = unzipSync(await readFile(path));
      const text = (file: string) => new TextDecoder().decode(zip[file]);
      const rows = (file: string) =>
        text(file)
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      expect(text("spans.jsonl")).not.toContain("private");
      const spans = rows("spans.jsonl");
      const metrics = rows("metrics.jsonl");
      const metric = (name: string) => metrics.find((row) => row.metric === name);
      expect(metric("approvals").outcomes.denied).toBe(1);
      expect(metric("tool_success_rate")).toMatchObject({ numerator: 24, denominator: 32 });
      expect(metric("unstarted_tool_outcomes").outcomes.denied).toBe(1);
      expect(metric("queue_wait_ms")).toMatchObject({ count: 2, cancelled: 1 });
      expect(JSON.parse(text("manifest.json")).loss.pendingQueue).toBe(0);
      const queued = spans.filter((row) => row.kind === "queued");
      const dispatched = spans.filter((row) => row.kind === "dispatched");
      expect(dispatched.map((row) => row.queue)).toEqual([queued[1].queue, queued[0].queue]);
      expect(queued[3]).toMatchObject({ queue: queued[2].queue, outcome: "cancelled" });
      for (const row of [...queued, ...dispatched]) expect(row.parent).toBe(spans[0].trace);
      const submitted = spans.find((row) => row.origin === "mobile" && row.kind === "submitted");
      expect(submitted.trace).toBeTruthy();
      expect(spans.filter((row) => row.kind === "delivery")).toMatchObject([
        { trace: submitted.trace, outcome: "success" },
      ]);
      expect(metric("turn_fault_rate")).toMatchObject({
        accepted: 4,
        unresolved: 0,
        denominator: 4,
      });
      const extracted = join(root, "extracted");
      await mkdir(extracted);
      for (const [name, bytes] of Object.entries(zip))
        await writeFile(join(extracted, name), bytes);
      const verified = await verifyExport(extracted);
      expect(verified).toMatchObject({
        complete: true,
        toolSuccess: { numerator: 24, denominator: 32 },
      });
      if (!verified.complete) throw new Error("Expected a complete host export");
      expect(verified.templates.map(({ decisions }) => decisions.length)).toEqual([32, 0, 0, 0]);
    } finally {
      gate.resolve();
      await service.drainExport(owner);
      mobile?.close();
      await lane.close();
      vi.resetAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
