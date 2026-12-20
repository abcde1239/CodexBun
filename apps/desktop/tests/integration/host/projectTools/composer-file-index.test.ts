import { afterEach, expect, test, vi } from "vite-plus/test";
import { access, link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as projectFiles from "@host/platform/files/projectFiles.ts";
import { projectFileIndex } from "@host/tools/files/projectIndex.ts";
import * as projectIndexes from "@host/tools/files/projectIndex.ts";
import { createProjectTools, workspaceFor } from "@host/workspace/projects/projectTools.ts";

let root: string;
async function fixture() {
  root = await realpath(await mkdtemp(join(tmpdir(), "cb-composer-index-")));
  const cwd = join(root, "project");
  await mkdir(cwd);
  return { cwd, base: join(root, "index") };
}
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
});

test("ranks safe relative paths without reading contents or creating SQLite state", async () => {
  const { cwd, base } = await fixture();
  await Promise.all(
    ["nested", "Report.txt-dir", "node_modules", "a-fragment"].map((p) => mkdir(join(cwd, p))),
  );
  const prefixes = Array.from({ length: 14 }, (_, i) => `Report.txt.${String(i).padStart(2, "0")}`);
  await Promise.all(
    [
      ...prefixes,
      "nested/Report.txt",
      "Report.txt-dir/other.md",
      "a-fragment/other.md",
      "z-fragment.md",
      "node_modules/Report.txt",
      ".env",
    ].map((path) => writeFile(join(cwd, path), "body-only-marker")),
  );
  await link(join(cwd, ".env"), join(cwd, "Report.txt-hardlink"));

  const read = vi.spyOn(projectFiles, "readProjectFile");
  const index = projectFileIndex(base, new AbortController().signal);
  try {
    const result = await index.suggest(cwd, "REPORT.TXT");
    expect(result).toMatchObject({ total: 16, indexed: 18, excludedContents: 0 });
    expect(result.nextCursor).toBeUndefined();
    expect(result.matches).toEqual(
      ["nested/Report.txt", ...prefixes.slice(0, 11)].map((path) => ({ path })),
    );
    expect((await index.suggest(cwd, "Nested\\REPORT.TXT")).matches).toEqual([
      { path: "nested/Report.txt" },
    ]);
    expect((await index.suggest(cwd, "report.txt-dir")).matches).toEqual([
      { path: "Report.txt-dir/other.md" },
    ]);
    expect((await index.suggest(cwd, "fragment")).matches).toEqual([
      { path: "z-fragment.md" },
      { path: "a-fragment/other.md" },
    ]);
    expect((await index.suggest(cwd, "body-only-marker")).matches).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    await expect(access(base)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await index.close();
  }
});

test("shares one path scan across queries and windows, expires it, and clears it on last close", async () => {
  const { cwd, base } = await fixture();
  const walk = vi.spyOn(projectFiles, "walkProjectFiles");
  const time = vi.spyOn(Date, "now");
  const first = projectFileIndex(base, new AbortController().signal);
  const second = projectFileIndex(base, new AbortController().signal);
  try {
    time.mockReturnValue(1000);
    await writeFile(join(cwd, "one.txt"), "one");
    const [one, missing] = await Promise.all([
      first.suggest(cwd, "one"),
      second.suggest(cwd, "two"),
    ]);
    expect(one.matches).toEqual([{ path: "one.txt" }]);
    expect(missing.matches).toEqual([]);
    expect(walk).toHaveBeenCalledTimes(1);
    await writeFile(join(cwd, "two.txt"), "two");
    expect((await second.suggest(cwd, "two")).matches).toEqual([]);
    time.mockReturnValue(31_000);
    expect((await second.suggest(cwd, "two")).matches).toEqual([{ path: "two.txt" }]);
    expect(walk).toHaveBeenCalledTimes(2);
    await first.close();
    await expect(first.suggest(cwd, "two")).rejects.toMatchObject({ name: "AbortError" });
    await second.close();
    const reopened = projectFileIndex(base, new AbortController().signal);
    try {
      await reopened.suggest(cwd, "two");
      expect(walk).toHaveBeenCalledTimes(3);
    } finally {
      await reopened.close();
    }
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test.each([false, true])(
  "does not publish an invalidated path scan (owner closes: %s)",
  async (closes) => {
    const { cwd, base } = await fixture();
    const first = projectFileIndex(base, new AbortController().signal);
    const second = projectFileIndex(base, new AbortController().signal);
    const captured = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const actual = projectFiles.walkProjectFiles;
    const walk = vi.spyOn(projectFiles, "walkProjectFiles").mockImplementationOnce(async function* (
      ...args
    ) {
      yield* actual(...args);
      captured.resolve();
      await release.promise;
    });
    try {
      await writeFile(join(cwd, "old.txt"), "old");
      const original = first.suggest(cwd, ".txt").then(
        (value) => value.matches,
        (error: unknown) => error,
      );
      expect(await Promise.race([captured.promise, original])).toBeUndefined();
      await rm(join(cwd, "old.txt"));
      await writeFile(join(cwd, "new.txt"), "new");
      second.invalidate(cwd);
      const joined = second.suggest(cwd, ".txt");
      if (closes) void first.close();
      release.resolve();
      const matches = [{ path: "new.txt" }];
      if (closes) expect(await original).toMatchObject({ name: "AbortError" });
      else expect(await original).toEqual(matches);
      expect((await joined).matches).toEqual(matches);
      expect(walk).toHaveBeenCalledTimes(2);
    } finally {
      release.resolve();
      await Promise.all([first.close(), second.close()]);
    }
  },
);

test("skips empty or dot-slash queries without walking the project", async () => {
  const { cwd, base } = await fixture();
  const walk = vi.spyOn(projectFiles, "walkProjectFiles");
  const index = projectFileIndex(base, new AbortController().signal);
  try {
    for (const query of ["", "  \t\n", "./", " .\\ "]) {
      expect(await index.suggest(cwd, query)).toMatchObject({ matches: [], total: 0, indexed: 0 });
    }
    expect(walk).not.toHaveBeenCalled();
  } finally {
    await index.close();
  }
});

test("stops the walk at 20,000 paths and serves later queries from that partial snapshot", async () => {
  const { cwd, base } = await fixture();
  let visited = 0;
  let closed = false;
  const walk = vi.spyOn(projectFiles, "walkProjectFiles").mockImplementation(async function* () {
    try {
      for (let i = 0; i < 20_005; i++) {
        visited++;
        yield { path: `nested/file-${i}.txt`, revision: "fixture" };
      }
    } finally {
      closed = true;
    }
  });
  const index = projectFileIndex(base, new AbortController().signal);
  try {
    expect(await index.suggest(cwd, "./nested/file-19999.txt")).toMatchObject({
      matches: [{ path: "nested/file-19999.txt" }],
      indexed: 20_000,
      total: 1,
    });
    expect(await index.suggest(cwd, "file-20000.txt")).toMatchObject({
      matches: [],
      indexed: 20_000,
      total: 0,
    });
    expect(walk).toHaveBeenCalledTimes(1);
    expect(visited).toBe(20_000);
    expect(closed).toBe(true);
  } finally {
    await index.close();
  }
});

test("routes only composer RPC requests to the path-only index", async () => {
  const { cwd, base } = await fixture();
  await writeFile(join(cwd, "source.txt"), "source in the body");
  const actual = projectFileIndex;
  vi.spyOn(projectIndexes, "projectFileIndex").mockImplementation((_base, owner) =>
    actual(base, owner),
  );
  const owner = workspaceFor(cwd);
  const tools = createProjectTools({
    selectedProject: () => owner,
    isCurrent: () => true,
    isSelected: () => true,
    writeBlocked: () => false,
    reserveNavigation: () => () => {},
    savedStore: () => {
      throw new Error("Unexpected registry access");
    },
    readWorktreeActivity: () => ({ currentWorkspacePaths: [], activeWorkspacePaths: [] }),
    assertProjectRoot() {},
    assertSourceDirectory() {},
  });
  try {
    const request = { workspacePath: cwd, query: "source", contents: true };
    const composer = await tools.handlers.searchProjectIndex({
      ...request,
      composer: true,
      cursor: 200,
    });
    expect(composer.matches).toEqual([{ path: "source.txt" }]);
    await expect(access(base)).rejects.toMatchObject({ code: "ENOENT" });
    const normal = await tools.handlers.searchProjectIndex(request);
    expect(normal.matches).toEqual([
      { path: "source.txt", line: 1, preview: "source in the body" },
    ]);
  } finally {
    await tools.close();
  }
});

async function writePaths(cwd: string, paths: string[]) {
  for (const path of paths) {
    const parent = path.slice(0, path.lastIndexOf("/") + 1);
    if (parent) await mkdir(join(cwd, parent), { recursive: true });
    await writeFile(join(cwd, path), "fixture");
  }
}

test("ranks folder segments before directory substrings and matches abbreviated path segments", async () => {
  const { cwd, base } = await fixture();
  await writePaths(cwd, [
    "a-src/components/ButtonRaw.tsx",
    "a/mycomponents/Readme.txt",
    "nested/src/components/ButtonMenu.tsx",
    "src/components-extra/Help.txt",
    "src/components/Button.tsx",
    "src/legacy/wrapper/ButtonLegacy.tsx",
  ]);
  const index = projectFileIndex(base, new AbortController().signal);
  try {
    expect((await index.suggest(cwd, "src/components/button")).matches).toEqual([
      { path: "src/components/Button.tsx" },
      { path: "nested/src/components/ButtonMenu.tsx" },
      { path: "a-src/components/ButtonRaw.tsx" },
    ]);
    expect((await index.suggest(cwd, ".\\SR\\co\\BUT")).matches).toEqual([
      { path: "nested/src/components/ButtonMenu.tsx" },
      { path: "src/components/Button.tsx" },
    ]);
    expect((await index.suggest(cwd, "sr/co/")).matches).toEqual([
      { path: "nested/src/components/ButtonMenu.tsx" },
      { path: "src/components-extra/Help.txt" },
      { path: "src/components/Button.tsx" },
    ]);
    expect((await index.suggest(cwd, "components")).matches).toEqual([
      { path: "a-src/components/ButtonRaw.tsx" },
      { path: "nested/src/components/ButtonMenu.tsx" },
      { path: "src/components/Button.tsx" },
      { path: "src/components-extra/Help.txt" },
      { path: "a/mycomponents/Readme.txt" },
    ]);
  } finally {
    await index.close();
  }
});

test("uses a conservative basename-only fuzzy fallback without expanding the accessible paths", async () => {
  const { cwd, base } = await fixture();
  await writePaths(cwd, [
    "a/Buttons.tsx",
    "b/Button.tsx",
    "b/ButtonMenu.tsx",
    "button/Readme.md",
    "node_modules/ButtonIgnored.tsx",
    "otherButton.txt",
    "src/BlueTemperatureTerminalNetwork.ts",
  ]);
  const index = projectFileIndex(base, new AbortController().signal);
  try {
    const fuzzy = [
      { path: "a/Buttons.tsx" },
      { path: "b/Button.tsx" },
      { path: "b/ButtonMenu.tsx" },
    ];
    expect((await index.suggest(cwd, "bttn")).matches).toEqual(fuzzy);
    expect((await index.suggest(cwd, "BUTOTN")).matches).toEqual(fuzzy);
    for (const query of ["btn", "bttn.tsx", "btt2", "b/bttn"]) {
      expect((await index.suggest(cwd, query)).matches).toEqual([]);
    }
    await writePaths(cwd, ["literal/bttn-result.md"]);
    index.invalidate(cwd);
    expect((await index.suggest(cwd, "bttn")).matches).toEqual([
      { path: "literal/bttn-result.md" },
    ]);
  } finally {
    await index.close();
  }
});
test.each(["removed", "expired", "miss", "invalidated"])(
  "rechecks older large-project hits and rescans on %s",
  async (reason) => {
    const { cwd, base } = await fixture();
    const time = vi.spyOn(Date, "now").mockReturnValue(1000);
    const walk = vi.spyOn(projectFiles, "walkProjectFiles");

    const index = projectFileIndex(base, new AbortController().signal);
    try {
      await writeFile(join(cwd, "one.txt"), "one");
      walk.mockImplementationOnce(async function* () {
        for (let i = 0; i < 2000; i++) yield { path: `dir/${i}.ts`, revision: "" };
        yield { path: "one.txt", revision: "" };
      });
      await index.suggest(cwd, "one.txt");
      time.mockReturnValue(8000);
      expect((await index.suggest(cwd, "one.txt")).matches).toEqual([{ path: "one.txt" }]);
      expect(walk).toHaveBeenCalledTimes(1);
      if (reason === "removed") await rm(join(cwd, "one.txt"));
      if (reason === "expired") time.mockReturnValue(31_000);
      if (reason === "invalidated") index.invalidate(cwd);
      if (reason === "miss") await writeFile(join(cwd, "two.txt"), "two");
      const query = reason === "miss" ? "two.txt" : "one.txt";
      expect((await index.suggest(cwd, query)).matches).toEqual(
        reason === "removed" ? [] : [{ path: query }],
      );
      expect(walk).toHaveBeenCalledTimes(2);
    } finally {
      await index.close();
    }
  },
);

test("retires idle path snapshots at their original deadlines and clears timers on last close", async () => {
  const { cwd, base } = await fixture();
  const first = projectFileIndex(base, new AbortController().signal);
  const second = projectFileIndex(base, new AbortController().signal);
  const walk = vi
    .spyOn(projectFiles, "walkProjectFiles")
    .mockImplementation(async function* (path) {
      const count = path === cwd ? 1 : 1000;
      for (let i = 0; i < count; i++) yield { path: `file-${i}.ts`, revision: "" };
    });
  vi.useFakeTimers();
  try {
    await first.suggest(cwd, "file");
    await first.suggest(base, "file");
    await first.close();
    vi.advanceTimersByTime(4900);
    await second.suggest(cwd, "file");
    expect(walk).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(100);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(25000);
    expect(vi.getTimerCount()).toBe(0);
    await second.suggest(cwd, "file");
    expect(vi.getTimerCount()).toBe(1);
    second.invalidate(cwd);
    expect(vi.getTimerCount()).toBe(0);
    await second.suggest(cwd, "file");
    await second.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    await first.close();
    await second.close();
  }
});
