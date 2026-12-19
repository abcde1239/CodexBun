import { it, expect, vi } from "vite-plus/test";
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => disk.get(k),
  setItemAsync: async (k: string, v: string) => disk.set(k, v),
  deleteItemAsync: async (k: string) => disk.delete(k),
}));

it("preserves a newer turn receipt during late completion and isolates concurrent threads", async () => {
  const { messageReceipt } = await import("../../src/infrastructure/storage/creationIntent.ts");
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
  let { creationIntent } = await import("../../src/infrastructure/storage/creationIntent.ts");
  const binding = { origin: "https://device.test", token: "binding-a" };
  const first = await creationIntent(binding, "project", "name").prepare();
  vi.resetModules();
  ({ creationIntent } = await import("../../src/infrastructure/storage/creationIntent.ts"));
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

it("does not adopt another pin's creation or send receipt at the same origin and thread", async () => {
  const { creationIntent, messageReceipt } =
    await import("../../src/infrastructure/storage/creationIntent.ts");
  const plain = { origin: "https://192.168.5.7:8443", token: "C".repeat(43) };
  const first = { ...plain, lanPin: "ee".repeat(32) };
  const second = { ...plain, lanPin: "ff".repeat(32) };
  const opA = "left".repeat(4);
  const opB = "right".repeat(4);
  await messageReceipt("shared-thread", first).save(opA);
  await messageReceipt("shared-thread", plain).save(opB);
  expect(await messageReceipt("shared-thread", second).read()).toBeUndefined();
  expect(await messageReceipt("shared-thread", first).read()).toBe(opA);
  expect(await messageReceipt("shared-thread", plain).read()).toBe(opB);
  const intentA = await creationIntent(first, "p", "name").prepare();
  expect(await creationIntent(second, "p", "name").prepare()).not.toBe(intentA);
  expect(await creationIntent(first, "p", "name").prepare()).toBe(intentA);
});
