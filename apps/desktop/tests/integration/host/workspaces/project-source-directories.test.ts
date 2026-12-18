import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-sources-")));
  const createDirectory = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return path;
  };
  const workspacePath = createDirectory("primary");
  const first = createDirectory("first");
  const second = createDirectory("second");
  const index = createDirectory("registry");
  const alias = join(root, "alias");
  symlinkSync(first, alias, "junction");
  writeFileSync(join(index, "last-workspace.json"), JSON.stringify({ path: workspacePath }));
  const fresh = () => createThreadStore(index);
  const store = fresh();
  const picker = vi.fn<() => Promise<string[]>>();
  const host = createConcurrentWindowWorkspace(picker, undefined, undefined, store);
  cleanups.push(async () => {
    try {
      await host.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
  return { workspacePath, first, second, alias, store, fresh, picker, host, root };
}

test("uses the native picker dependency for an enrolled project without writing registry metadata", async () => {
  const { host, workspacePath, first, alias, picker } = fixture();
  picker.mockResolvedValueOnce([]).mockResolvedValueOnce([alias]);
  await expect(host.pickProjectSourceDirectory({ workspacePath })).resolves.toBeNull();
  expect(() =>
    host.updateProjectSourceDirectories({ workspacePath, sourceDirectories: [first] }),
  ).toThrow(/选择器/u);
  await expect(host.pickProjectSourceDirectory({ workspacePath })).resolves.toBe(first);
  await expect(host.pickProjectSourceDirectory({ workspacePath: first })).rejects.toThrow();
  expect(picker).toHaveBeenCalledTimes(2);
  expect(host.getWorkspace()?.sourceDirectories).toBeUndefined();
});

test("saves name and sources in order, preserves project selection and rejects stale drafts", async () => {
  const { host, workspacePath, first, second, alias, store, fresh, picker } = fixture();
  const other = store.select(first);
  store.select(workspacePath);
  picker.mockResolvedValueOnce([alias]).mockResolvedValueOnce([second]);
  await host.pickProjectSourceDirectory({ workspacePath });
  await host.pickProjectSourceDirectory({ workspacePath });
  const request = {
    workspacePath,
    name: "Renamed",
    sourceDirectories: [second, alias],
    expected: { name: basename(workspacePath), sourceDirectories: [] },
  };
  const updated = host.updateProjectSourceDirectories(request);
  expect(updated).toEqual({
    path: workspacePath,
    name: "Renamed",
    sourceDirectories: [second, first],
  });
  expect(host.getWorkspace()).toEqual(updated);
  expect(fresh().lastWorkspace()).toBe(workspacePath);
  expect(fresh().projectCatalog().paths).toEqual([workspacePath, other]);
  expect(fresh().savedProjectSettings(workspacePath)).toMatchObject(updated);
  expect(() => host.updateProjectSourceDirectories({ ...request, name: "Stale" })).toThrow(
    /已更改/u,
  );
  expect(host.listSavedProjects().projects[0]).toEqual(updated);
  expect(
    host.updateProjectSourceDirectories({
      ...request,
      sourceDirectories: [first, second],
      expected: { name: "Renamed", sourceDirectories: [second, first] },
    }).sourceDirectories,
  ).toEqual([first, second]);
});

test("rejects unpicked, duplicate and missing directories without changing the saved list", async () => {
  const { host, workspacePath, first, second, alias, fresh, root, picker, store } = fixture();
  store.registerMobileProject(second);
  expect(() =>
    host.updateProjectSourceDirectories({ workspacePath, sourceDirectories: [first] }),
  ).toThrow(/选择器/u);
  picker.mockResolvedValueOnce([first]).mockResolvedValueOnce([second]);
  await host.pickProjectSourceDirectory({ workspacePath });
  expect(() =>
    host.updateProjectSourceDirectories({ workspacePath: second, sourceDirectories: [first] }),
  ).toThrow(/选择器/u);
  await host.pickProjectSourceDirectory({ workspacePath });
  host.updateProjectSourceDirectories({ workspacePath, sourceDirectories: [second] });
  for (const sourceDirectories of [[workspacePath], [first, alias], [join(root, "absent")]]) {
    expect(() =>
      host.updateProjectSourceDirectories({ workspacePath, sourceDirectories }),
    ).toThrow();
  }
  expect(fresh().savedProjectSettings(workspacePath)?.sourceDirectories).toEqual([second]);
  expect(fresh().resolveProjectSourceDirectory(workspacePath, second)).toBe(second);
  expect(() => fresh().resolveProjectSourceDirectory(workspacePath, first)).toThrow(/未登记/u);
  rmdirSync(first);
  expect(() =>
    host.updateProjectSourceDirectories({ workspacePath, sourceDirectories: [first] }),
  ).toThrow(/不存在/u);
  rmdirSync(second);
  expect(() => fresh().resolveProjectSourceDirectory(workspacePath, second)).toThrow(/无法访问/u);
});

test("removes the selected local registration and restores its saved threads if reopened", async () => {
  const { host, workspacePath, first, picker, fresh, store } = fixture();
  const file = join(workspacePath, "keep.txt");
  writeFileSync(file, "project data");
  store.registerMobileThread(workspacePath, "existing", "Existing");
  picker.mockResolvedValueOnce([first]);
  await host.pickProjectSourceDirectory({ workspacePath });
  host.updateProjectSourceDirectories({ workspacePath, sourceDirectories: [first] });
  await expect(host.removeSavedProject({ workspacePath })).resolves.toEqual({ workspace: null });
  expect(host.getWorkspace()).toBeNull();
  expect(fresh().lastWorkspace()).toBeNull();
  expect(fresh().projectCatalog()).toEqual({ registeredCount: 0, paths: [] });
  expect(() => fresh().resolveProjectSourceDirectory(workspacePath, first)).toThrow(/已移除/u);
  await expect(host.getProjectThreads({ workspacePath })).rejects.toThrow(/已移除/u);
  expect(realpathSync.native(workspacePath)).toBe(workspacePath);
  expect(readFileSync(file, "utf8")).toBe("project data");
  expect(realpathSync.native(first)).toBe(first);
  expect(fresh().list(workspacePath).threads[0]?.id).toBe("existing");
  picker.mockResolvedValueOnce([workspacePath]);
  await expect(host.selectWorkspace()).resolves.toMatchObject({
    path: workspacePath,
    sourceDirectories: [first],
  });
});
