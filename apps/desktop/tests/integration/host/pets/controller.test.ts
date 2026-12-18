import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createPetController } from "@host/app/pets/controller.ts";
import { createPetActivity } from "@host/app/pets/conversationActivity.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";

const directories: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "codexbun-pet-controller-"));
  directories.push(dir);
  const file = join(dir, "preferences.json");
  const entries = ["a", "b"].map((key) => ({ key, name: key }));
  const catalog = {
    importFile: vi.fn(),
    list: vi.fn(async () => entries),
    load: vi.fn(async (key: string) => key),
  };
  const overlay = {
    resize: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
    close: vi.fn(),
    activity: vi.fn(),
  };
  const open = () => createPetController(file, catalog, overlay);
  return { open, file, catalog, overlay };
}

test.each([true, false])(
  "restores the saved Bun selection while preserving enabled=%s",
  async (enabled) => {
    const { file, catalog, overlay, open } = await fixture();
    const entry = { key: "builtin:bun", name: "Bun" };
    catalog.list.mockResolvedValue([entry]);
    await writeFile(file, JSON.stringify({ selectedKey: "builtin:bun", enabled }));
    const controller = open();
    await controller.restore();
    expect(await controller.settings({ reuseCatalog: true })).toMatchObject({
      selectedKey: entry.key,
      enabled,
    });
    expect(catalog.list).toHaveBeenCalledOnce();
    await controller.settings();
    expect(catalog.list).toHaveBeenCalledTimes(2);
    expect(overlay.show).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ selectedKey: entry.key, enabled });
    await controller.close();
  },
);

test("manual visibility is applied immediately and persists across restarts", async () => {
  const { open, file, overlay } = await fixture();
  const saved = { selectedKey: "b", scale: 150, enabled: false };
  await writeFile(file, JSON.stringify(saved));
  const pet = open();
  await pet.restore();
  expect(overlay.show).not.toHaveBeenCalled();
  await pet.toggle();
  expect(overlay.show).toHaveBeenCalledExactlyOnceWith({ key: "b", name: "b" }, "b", 150);
  await pet.close();
  const next = open();
  await next.restore();
  expect(overlay.show).toHaveBeenCalledTimes(2);
  await next.toggle();
  expect(overlay.hide).toHaveBeenCalledOnce();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(saved);
  await next.close();
});

test("only loads a sprite on activation, serializes switches, and restores the final choice", async () => {
  const { open, catalog, overlay } = await fixture();
  const session = open();
  await session.restore();
  expect(catalog.list).not.toHaveBeenCalled();
  expect(await session.settings()).toMatchObject({ enabled: false, selectedKey: "a" });
  expect(catalog.load).not.toHaveBeenCalled();
  session.activity("review");
  await Promise.all([session.toggle(), session.set({ enabled: true, selectedKey: "b" })]);
  expect(overlay.activity).toHaveBeenLastCalledWith("review");
  await session.close();
  const next = open();
  await next.restore();
  expect(overlay.show).toHaveBeenLastCalledWith({ key: "b", name: "b" }, "b", 100);
  await next.dismissed();
  await next.close();
  overlay.show.mockClear();
  await open().restore();
  expect(overlay.show).not.toHaveBeenCalled();
});

test("resizes a visible pet in place, preserves scale on restart and restores a retired selection to Bun", async () => {
  const { file, catalog, overlay, open } = await fixture();
  const bun = { key: "builtin:bun", name: "Bun" };
  catalog.list.mockResolvedValue([bun]);
  await writeFile(file, JSON.stringify({ selectedKey: "builtin:dewey", enabled: true }));
  const session = open();
  await session.restore();
  expect(overlay.show).toHaveBeenCalledExactlyOnceWith(bun, bun.key, 100);
  await session.set({ selectedKey: bun.key, enabled: true, scale: 150 });
  expect(overlay.resize).toHaveBeenCalledExactlyOnceWith(150);
  expect(catalog.load).toHaveBeenCalledTimes(1);
  await session.close();
  const next = open();
  await next.restore();
  expect(overlay.show).toHaveBeenLastCalledWith(bun, bun.key, 150);
  await next.close();
});

test("invalid keys and broken images keep the previously enabled pet", async () => {
  const { open, catalog, file } = await fixture();
  const session = open();
  await session.toggle();
  await expect(session.set({ enabled: true, selectedKey: "../private" })).rejects.toThrow();
  catalog.load.mockRejectedValueOnce(new Error("invalid sprite"));
  await expect(session.set({ enabled: true, selectedKey: "b" })).rejects.toThrow("invalid sprite");
  expect(await session.settings()).toMatchObject({ selectedKey: "a", enabled: true });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    selectedKey: "a",
    enabled: true,
    scale: 100,
  });
});

test("background turns and simultaneous approvals retain priority until individually settled", () => {
  vi.useFakeTimers();
  const update = vi.fn();
  const activity = createPetActivity(update);
  function send(requestId: string, event: DesktopConversationEvent["event"]) {
    activity.observe({ workspacePath: "project", requestId, event });
  }
  const ids = { threadId: "t", turnId: "turn", itemId: "i" };
  send("1", { ...ids, type: "turn" });
  send("2", { ...ids, type: "turn" });
  send("2", { ...ids, type: "planQuestionRequested", questionKey: "a", questions: [] });
  send("2", { ...ids, type: "fileApprovalRequested", approvalKey: "a", changes: [], reason: null });
  send("2", { ...ids, type: "planQuestionClosed", questionKey: "a" });
  send("1", { ...ids, type: "completed" });
  expect(update).toHaveBeenLastCalledWith("review");
  send("2", { ...ids, type: "fileApprovalClosed", approvalKey: "a" });
  expect(update).toHaveBeenLastCalledWith("working");
  send("2", { type: "error", message: "connection lost" });
  expect(update).toHaveBeenLastCalledWith("failed");
  vi.runAllTimers();
  expect(update).toHaveBeenLastCalledWith("idle");
  activity.close();
});
