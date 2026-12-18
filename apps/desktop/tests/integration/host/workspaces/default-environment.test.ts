import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { environmentStore } from "@host/platform/storage/environmentStore";
import { createProjectTools } from "@host/workspace/projects/projectTools";
import { prepareProjectTerminal } from "@host/tools/terminal/project";
import { startWindowsPty } from "@host/tools/terminal/windows";
import { launchProjectEditor } from "@host/platform/process/commandProcess";

const { openPath } = vi.hoisted(() => ({ openPath: vi.fn<(path: string) => boolean>() }));
vi.mock("electrobun/main", () => ({ Utils: { openPath } }));

let home: string;
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  homedir: () => home,
}));
vi.mock("@host/tools/terminal/windows", () => ({ startWindowsPty: vi.fn() }));
vi.mock("@host/platform/process/commandProcess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/platform/process/commandProcess")>()),
  launchProjectEditor: vi.fn(),
}));
let base: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "codexbun-tool-defaults-"));
  base = join(home, ".codexbun", "environments");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await rm(home, { recursive: true, force: true });
});

test("persists defaults across independent stores, rejects competing and stale writes, and isolates explicit projects", async () => {
  const first = environmentStore(base),
    second = environmentStore(base);
  const initial = await first.readDefaults();
  expect(initial).toEqual({ revision: "empty", shell: "powershell", editor: "code" });
  const inherited = await second.read("a");
  const writes = await Promise.allSettled([
    first.saveDefaults({ ...initial, shell: "bash" }),
    second.saveDefaults({ ...initial, shell: "cmd" }),
  ]);
  expect(writes.filter((write) => write.status === "fulfilled")).toHaveLength(1);
  const saved = await second.readDefaults();
  expect(saved.revision).not.toBe(initial.revision);
  expect(await first.read("b")).toMatchObject({ shell: saved.shell, actions: [] });
  await expect(second.saveDefaults(initial)).rejects.toThrow("变化");
  await expect(second.save("a", inherited)).rejects.toThrow("变化");
  const project = await second.save("a", { ...(await second.read("a")), editor: "notepad" });
  await first.saveDefaults({ ...saved, shell: "wsl" });
  expect(await first.read("a")).toEqual(project);
  expect(await first.read("b")).toMatchObject({ shell: "wsl", editor: "code" });
});

test("legacy project files remain explicit even when defaults are unreadable", async () => {
  await mkdir(base, { recursive: true });
  const file = join(base, createHash("sha256").update("legacy").digest("hex") + ".json");
  const original = {
    revision: "old",
    editor: "code",
    shell: "powershell",
    actions: [{ id: "a", name: "hello", shell: "cmd", command: "echo hello" }],
  };
  await writeFile(file, JSON.stringify(original));
  await writeFile(join(base, "defaults.json"), "{broken");
  const store = environmentStore(base);
  expect(await store.read("legacy")).toEqual(original);
  await expect(store.read("other")).rejects.toThrow("读取");
  await expect(
    store.saveDefaults({ revision: "empty", shell: "cmd", editor: "code" }),
  ).rejects.toThrow("读取");
  expect(await readFile(join(base, "defaults.json"), "utf8")).toBe("{broken");
  await expect(
    store.saveDefaults({ revision: "empty", shell: "unknown" as "bash", editor: "code" }),
  ).rejects.toThrow("无效");
});

test.skipIf(process.platform !== "win32")(
  "file opening and new project terminals use persisted defaults then the project's override",
  async () => {
    const root = join(home, "project"),
      bin = join(home, "tools");
    await mkdir(root);
    await mkdir(bin);
    await writeFile(join(root, "example.txt"), "example");
    await writeFile(join(root, "script.cmd"), "echo example");
    for (const shell of ["cmd", "bash"]) await writeFile(join(bin, shell + ".exe"), "");
    vi.stubEnv("PATH", bin);
    const store = environmentStore(base);
    const defaults = await store.saveDefaults({
      ...(await store.readDefaults()),
      shell: "cmd",
      editor: "system",
    });
    openPath.mockReturnValue(true);
    const owner = { name: "fixture", path: root };
    const tools = createProjectTools({
      selectedProject: () => owner,
      isCurrent: () => true,
      isSelected: () => true,
      writeBlocked: () => false,
      reserveNavigation: () => () => {},
      savedStore: () => {
        throw Error("unexpected registry access");
      },
      readWorktreeActivity: () => ({ currentWorkspacePaths: [], activeWorkspacePaths: [] }),
      assertProjectRoot() {},
      assertSourceDirectory() {},
    });
    const size = { cols: 80, rows: 24 },
      output = { data: vi.fn(), end: vi.fn() };
    async function openBoth() {
      await tools.handlers.openProjectFileInEditor({
        workspacePath: root,
        relativePath: "example.txt",
      });
      (await prepareProjectTerminal(root))(size, output);
    }
    try {
      await openBoth();
      expect(openPath).toHaveBeenCalledExactlyOnceWith(join(root, "example.txt"));
      expect(launchProjectEditor).not.toHaveBeenCalled();
      await expect(
        tools.handlers.openProjectFileInEditor({ workspacePath: root, relativePath: "script.cmd" }),
      ).rejects.toThrow("仅支持常见文本文件");
      expect(openPath).toHaveBeenCalledTimes(1);
      openPath.mockReturnValueOnce(false);
      await expect(openBoth()).rejects.toThrow("Windows 的默认应用设置");
      expect(startWindowsPty).toHaveBeenLastCalledWith(
        await realpath(join(bin, "cmd.exe")),
        root,
        size,
        output,
        ["/d"],
      );
      await store.saveDefaults({ ...defaults, editor: "notepad" });
      await openBoth();
      expect(launchProjectEditor).toHaveBeenLastCalledWith(
        root,
        join(root, "example.txt"),
        "notepad",
        expect.any(Function),
      );
      expect(openPath).toHaveBeenCalledTimes(2);
      await store.save(root, { ...(await store.read(root)), editor: "code", shell: "bash" });
      await openBoth();
      expect(launchProjectEditor).toHaveBeenLastCalledWith(
        root,
        join(root, "example.txt"),
        "code",
        expect.any(Function),
      );
      expect(startWindowsPty).toHaveBeenLastCalledWith(
        await realpath(join(bin, "bash.exe")),
        root,
        size,
        output,
        ["--noprofile", "--norc"],
      );
    } finally {
      await tools.close();
    }
  },
);
