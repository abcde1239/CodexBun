// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createAgentThemeTool } from "@host/tools/themes/agentThemeTool";
import { wallpaperThemes } from "@host/tools/themes/wallpaperThemes";
import { createDesktopManagementTools } from "@host/workspace/resources/desktopManagementTools";
import { createThreadStore } from "@host/workspace/threads/store/threadStore";

test("theme dispatch is recorded for saving, not inspection or cancelled sampling", async () => {
  const root = await mkdtemp(join(tmpdir(), "codexbun-agent-theme-evidence-"));
  const colors = ["#443355", "#2244cc"];
  const pendingColors = Promise.withResolvers<string[]>();
  const sample = vi.fn().mockResolvedValueOnce(colors).mockReturnValueOnce(pendingColors.promise);
  const markDispatched = vi.fn();
  const apply = vi.fn(async () => {
    expect(markDispatched).toHaveBeenCalled();
    return true;
  });
  const tool = createAgentThemeTool(root, sample, apply);
  const store = wallpaperThemes(root);
  const request = {
    name: "theme_create",
    threadId: "parent",
    turnId: "turn",
    callId: "call",
    themeImages: ["attachment"],
    markDispatched,
  };
  const active = new AbortController().signal;
  try {
    await expect(
      tool({ ...request, arguments: { action: "inspect", imageIndex: 1 } }, active),
    ).resolves.toMatchObject({ imagePalette: colors, current: null });
    expect(markDispatched).not.toHaveBeenCalled();

    const abort = new AbortController();
    const cancelled = tool({ ...request, arguments: { action: "create" } }, abort.signal);
    const rejected = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(sample).toHaveBeenCalledTimes(2);
    abort.abort();
    pendingColors.resolve(colors);
    await rejected;
    expect(markDispatched).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
    expect(apply).not.toHaveBeenCalled();

    sample.mockResolvedValueOnce(colors);
    await expect(
      tool({ ...request, arguments: { action: "create", name: "暮色" } }, active),
    ).resolves.toMatchObject({ saved: true, applied: true });
    expect(markDispatched).toHaveBeenCalled();
    expect(await store.list()).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preserves a saved theme without applying it if the tool is disabled during save", async () => {
  const root = await mkdtemp(join(tmpdir(), "codexbun-agent-theme-revocation-"));
  const themesRoot = join(root, "themes");
  const apply = vi.fn(async () => true);
  let enabled = true;
  const tools = createDesktopManagementTools({
    store: createThreadStore(join(root, "threads")),
    themeTool: createAgentThemeTool(themesRoot, async () => ["#443355"], apply),
    toolEnabled: () => enabled,
    readThreads: vi.fn(),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const markDispatched = vi.fn(() => {
    // The real store starts saving synchronously, then yields before it commits.
    queueMicrotask(() => {
      enabled = false;
    });
  });
  try {
    await expect(
      tools.call(
        {
          name: "theme_create",
          threadId: "parent",
          turnId: "turn",
          callId: "call",
          themeImages: ["attachment"],
          arguments: { action: "create", name: "暮色" },
          markDispatched,
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({
      saved: true,
      applied: false,
      name: "暮色",
      message: "The theme was saved, but application was not confirmed. Do not repeat the save.",
    });
    expect(markDispatched).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    expect(await wallpaperThemes(themesRoot).list()).toMatchObject([{ name: "暮色" }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
