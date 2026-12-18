import { realpathSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { mobileCreation } from "@host/app/mobile/creation.ts";
import type { ThreadStore } from "@host/workspace/threads/store/threadStore.ts";

const engine = vi.hoisted(() => ({ request: vi.fn(), close: vi.fn() }));
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: async () => engine }));

it.runIf(process.platform === "win32")(
  "registers Computer schemas before a phone-created chat is named and later resumed",
  async () => {
    const cwd = realpathSync.native(process.cwd());
    const id = "00000000-1111-2222-3333-444444444444";
    const store = {
      projectThreads: () => ({ threads: [] }),
      registerMobileThread: vi.fn(),
    };
    engine.request.mockResolvedValueOnce({
      thread: { id, cwd },
      cwd,
      sandbox: { type: "readOnly", networkAccess: false },
      approvalPolicy: "never",
      approvalsReviewer: "user",
      activePermissionProfile: null,
      runtimeWorkspaceRoots: [cwd],
    });
    const create = mobileCreation(
      cwd,
      store as unknown as ThreadStore,
      undefined,
      new AbortController().signal,
    );
    await expect(create.thread(cwd, "Phone")).resolves.toBe(id);
    expect(engine.request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start",
      "thread/name/set",
    ]);
    expect(engine.request.mock.calls[0][1]).toMatchObject({
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: expect.arrayContaining(
        ["computer_use", "browser_exec", "clarify"].map((name) =>
          expect.objectContaining({
            type: "function",
            name,
            inputSchema: expect.objectContaining({ type: "object" }),
          }),
        ),
      ),
    });
    expect(store.registerMobileThread).toHaveBeenCalledWith(cwd, id, "Phone");
    expect(engine.close).toHaveBeenCalledOnce();
  },
);
