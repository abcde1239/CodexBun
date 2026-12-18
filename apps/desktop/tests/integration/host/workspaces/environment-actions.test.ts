import { afterEach, expect, test } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { environmentStore } from "@host/platform/storage/environmentStore.ts";
import { runCommand } from "@host/platform/process/commandProcess.ts";
let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
test("persists project actions independently and refuses stale revisions", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-env-"));
  const store = environmentStore(root);
  const initial = await store.read("project-a");
  const saved = await store.save("project-a", {
    ...initial,
    actions: [{ id: "setup", name: "准备", command: "echo ready", shell: "cmd" }],
  });
  expect((await environmentStore(root).read("project-a")).actions).toEqual(saved.actions);
  expect((await store.read("project-b")).actions).toEqual([]);
  await expect(store.save("project-a", initial)).rejects.toThrow("变化");
  await expect(store.save("project-a", { ...saved, shell: "untrusted" as "cmd" })).rejects.toThrow(
    "无效",
  );
});
test("rejects missing and non-string action IDs without changing the saved revision", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-env-"));
  const store = environmentStore(root);
  const saved = await store.save("project-a", await store.read("project-a"));
  for (const id of [undefined, null, 1, ["setup"]]) {
    await expect(
      store.save("project-a", {
        ...saved,
        actions: [
          { id: id as unknown as string, name: "Setup", command: "echo ready", shell: "cmd" },
        ],
      }),
    ).rejects.toThrow("无效");
  }
  expect(await store.read("project-a")).toEqual(saved);
});
test("captures nonzero exits and cancels a live child instead of reporting success", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-operation-"));
  const controller = new AbortController();
  const failed = await runCommand(
    process.execPath,
    ["-e", "process.stdout.write('literal');process.exit(7)"],
    { cwd: root, signal: controller.signal },
  );
  expect(failed).toMatchObject({ output: "literal", exitCode: 7 });
  const waiting = runCommand(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    cwd: root,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100);
  const cancelled = await waiting;
  expect(controller.signal.aborted).toBe(true);
  expect(cancelled.exitCode).not.toBe(0);
});
