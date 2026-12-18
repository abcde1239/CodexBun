import { it, expect, vi } from "vite-plus/test";
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => disk.get(k),
  setItemAsync: async (k: string, v: string) => disk.set(k, v),
  deleteItemAsync: async (k: string) => disk.delete(k),
}));

it("preserves a newer turn receipt during late completion and isolates concurrent threads", async () => {
  const { messageReceipt } = await import("../../native/creationIntent.ts");
  const a = messageReceipt("a"),
    b = messageReceipt("b");
  await Promise.all([a.save("first"), b.save("other")]);
  await expect(a.save("next")).rejects.toThrow();
  await a.confirm("first");
  await Promise.all([a.save("next"), a.confirm("first")]);
  expect(await a.read()).toBe("next");
  expect(await b.read()).toBe("other");
});

it("recovers the same encrypted intent after a reload and isolates names and bindings", async () => {
  let { creationIntent } = await import("../../native/creationIntent.ts");
  const binding = { origin: "https://device.test", token: "binding-a" };
  const first = await creationIntent(binding, "project", "name").prepare();
  vi.resetModules();
  ({ creationIntent } = await import("../../native/creationIntent.ts"));
  const intent = creationIntent(binding, "project", "name");
  expect(await intent.prepare()).toBe(first);
  expect(
    await creationIntent({ ...binding, token: "binding-b" }, "project", "name").prepare(),
  ).not.toBe(first);
  expect(await creationIntent(binding, "project", "new name").prepare()).not.toBe(first);
  await intent.confirm(first);
  const second = await intent.prepare();
  expect(second).not.toBe(first);
  await intent.confirm(first);
  expect(await intent.prepare()).toBe(second);
});
