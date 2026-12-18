import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { computerStorage, createComputerStorage } from "@host/platform/storage/computerStorage.ts";

const label = { application: null, purpose: "Test capability" };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
let root: string;
let now: number;
let service: ReturnType<typeof createComputerStorage>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-computer-files-"));
  now = Date.now();
  service = createComputerStorage({ userData: root, now: () => now });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function component(capability: string, bytes = Buffer.alloc(640 * 1024, capability.charCodeAt(0))) {
  return {
    ...label,
    capability,
    compatibility: "1+",
    version: "1",
    runtime: "fixture",
    bytes: bytes.length,
    sha256: hash(bytes),
    prepare: vi.fn(async () => bytes),
  };
}

async function inventory() {
  const reply = await service.manage({ action: "inventory" });
  if (reply.action !== "inventory") throw new Error("Wrong inventory reply.");
  return reply.inventory;
}

async function preview(keys: string[]) {
  const reply = await service.manage({ action: "preview", keys });
  if (reply.action !== "preview") throw new Error("Wrong preview reply.");
  return reply;
}

const confirm = (version: string, keys: string[]) =>
  service.manage({ action: "confirm", version, keys });
const exposed = (key: string) => join(root, "computer-storage", key);
const use = async () => true;

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  return { pending, release };
}

test("reads real inventory without writes and counts a shared read-only driver once", async () => {
  const key = hash(Buffer.from("driver"));
  service = createComputerStorage({
    userData: root,
    drivers: async () => ({
      entries: [
        {
          key,
          kind: "driver",
          application: null,
          purpose: "cua-driver",
          bytes: 42,
          lastUsedAt: null,
          protection: "readOnly",
        },
      ],
      partial: false,
    }),
  });
  expect(await inventory()).toMatchObject({
    status: "ready",
    totalBytes: 42,
    reclaimableBytes: 0,
    componentBytes: 0,
  });
  expect((await preview([key])).entries).toEqual([]);
  expect(await readdir(root)).toEqual([]);
});

test("holds one shared component during concurrent use and revalidates activity before confirmation", async () => {
  const definition = component("A");
  await Promise.all([
    service.withComponent(definition, use),
    service.withComponent(definition, use),
  ]);
  expect(definition.prepare).toHaveBeenCalledTimes(1);
  const first = await inventory();
  expect(first.entries).toHaveLength(1);
  const [row] = first.entries;
  const approved = await preview([row.key]);
  const entering = gate();
  const leaving = gate();
  const active = service.withComponent(definition, async () => {
    entering.release();
    await leaving.pending;
  });
  try {
    await entering.pending;
    expect((await inventory()).entries[0].protection).toBe("active");
    expect(await confirm(approved.version, [row.key])).toMatchObject({
      deletedBytes: 0,
      skipped: [{ key: row.key, reason: "active" }],
    });
  } finally {
    leaving.release();
    await active;
  }
  expect((await inventory()).reclaimableBytes).toBe(definition.bytes);
});

test("keeps modified and replaced files, reports exact released bytes, and consumes the preview", async () => {
  const letters = ["A", "B", "C"];
  for (const letter of letters) {
    await service.withComponent(
      { ...component(letter, Buffer.from(letter.repeat(4))), purpose: letter },
      use,
    );
  }
  const { entries } = await inventory();
  const keys = letters.map((letter) => {
    const entry = entries.find(({ purpose }) => purpose === letter);
    if (!entry) throw new Error(`Missing component ${letter}`);
    return entry.key;
  });
  const snapshot = await preview(keys);
  await writeFile(exposed(keys[0]), "user revised");
  const original = exposed(keys[1]);
  await rename(original, original + ".old");
  // The same content at a new identity is still a replacement.
  await writeFile(original, await readFile(original + ".old"));
  const [done, replay] = await Promise.all([
    confirm(snapshot.version, keys),
    confirm(snapshot.version, keys),
  ]);
  expect(done).toMatchObject({
    status: "completed",
    deletedCount: 1,
    deletedBytes: 4,
    skipped: [
      { key: keys[0], reason: "modified" },
      { key: keys[1], reason: "modified" },
    ],
    failed: [],
  });
  expect(replay).toMatchObject({ status: "stale", deletedCount: 0 });
  expect(await readFile(exposed(keys[0]), "utf8")).toBe("user revised");
  expect(await readFile(original, "utf8")).toBe("BBBB");
});

test("fails closed on linked or unknown files and a corrupt inventory", async () => {
  await service.withComponent(component("A", Buffer.from("AAAA")), use);
  const [{ key }] = (await inventory()).entries;
  const snapshot = await preview([key]);
  await link(exposed(key), join(root, "outside"));
  await writeFile(exposed("mystery"), "unknown");
  expect(await confirm(snapshot.version, [key])).toMatchObject({
    deletedCount: 0,
    skipped: [{ key, reason: "unknown" }],
  });
  expect(await inventory()).toMatchObject({ status: "partial", reclaimableBytes: 0 });
  expect(await readFile(join(root, "outside"), "utf8")).toBe("AAAA");
  expect(await readFile(exposed("mystery"), "utf8")).toBe("unknown");
  await writeFile(exposed("state.json"), "partial json");
  expect(await inventory()).toMatchObject({ status: "unavailable", reclaimableBytes: 0 });
});

test("cleans managed task writes on failure and leaves changed or unclaimed files intact", async () => {
  const shared = computerStorage({ userData: root });
  expect(computerStorage({ userData: root })).toBe(shared);
  service = shared;
  const task = await service.beginTemporary(label);
  await expect(
    task.write("failed.bin", "1", async (file) => {
      await file.writeFile("part written");
      throw new Error("cancelled");
    }),
  ).rejects.toThrow("cancelled");
  await task.write("edited.bin", "1", (file) => file.writeFile("original"));
  await writeFile(join(task.directory, "edited.bin"), "external change");
  await writeFile(join(task.directory, "unclaimed.bin"), "outside writer");
  expect((await inventory()).entries.map((entry) => entry.protection)).toEqual([
    "active",
    "active",
  ]);
  await service.maintain();
  expect(await readdir(task.directory)).toHaveLength(3);
  await task.finish();
  expect((await readdir(task.directory)).sort()).toEqual(["edited.bin", "unclaimed.bin"]);
  expect(await inventory()).toMatchObject({ status: "partial", reclaimableBytes: 0 });
});

test("reclaims verified crash leftovers but not a replaced or foreign directory", async () => {
  const task = await service.beginTemporary(label);
  await task.write("leftover.bin", "1", (file) => file.writeFile("owned"));
  service = createComputerStorage({ userData: root, now: () => now });
  expect((await inventory()).reclaimableBytes).toBe(5);
  await service.maintain();
  expect(await readdir(exposed(""))).toEqual(["state.json"]);
  const second = await service.beginTemporary(label);
  await second.write("leftover.bin", "1", (file) => file.writeFile("owned"));
  await rename(second.directory, second.directory + ".moved");
  await mkdir(second.directory);
  service = createComputerStorage({ userData: root, now: () => now });
  await service.maintain();
  expect(await readdir(second.directory)).toEqual([]);
  expect(await readFile(join(second.directory + ".moved", "leftover.bin"), "utf8")).toBe("owned");
});

test("persists policy, evicts the least recent component, and pauses oversized prewarming", async () => {
  await service.manage({ action: "savePolicy", policy: { budgetMiB: 2, unusedDays: 2 } });
  const a = component("A"),
    b = component("B"),
    c = component("C"),
    d = component("D");
  await service.withComponent(a, use);
  ++now;
  await service.withComponent(b, use);
  ++now;
  await service.withComponent(c, use);
  ++now;
  await service.withComponent(a, use, true); // prewarm does not advance actual use
  const oversized = component("E", Buffer.alloc(3 * 1024 * 1024));
  await service.withComponent(oversized, use, true);
  expect(oversized.prepare).not.toHaveBeenCalled();
  expect((await inventory()).entries).toHaveLength(3);
  await service.withComponent(d, use);
  expect((await inventory()).entries).toHaveLength(3);
  await service.withComponent(a, use);
  expect(a.prepare).toHaveBeenCalledTimes(2);
  now += 3 * 86400000;
  service = createComputerStorage({ userData: root, now: () => now });
  await service.maintain();
  expect(await inventory()).toMatchObject({
    policy: { budgetMiB: 2, unusedDays: 2 },
    componentBytes: 0,
  });
});

test("keeps deliberately retained diagnostics out of batch and rejects expired confirmation", async () => {
  const key = await service.retainDiagnostic(
    label,
    Buffer.from("report"),
    "Requested for troubleshooting",
  );
  const cached = component("A");
  await service.withComponent(cached, use);
  const { entries, reclaimableBytes } = await inventory();
  expect(reclaimableBytes).toBe(cached.bytes);
  await expect(preview(entries.map((entry) => entry.key))).rejects.toThrow("逐项清理");
  const pending = await preview([key]);
  now += 6 * 60_000;
  expect(await confirm(pending.version, [key])).toMatchObject({ status: "stale", deletedCount: 0 });
  const fresh = await preview([key]);
  expect(await confirm(fresh.version, [key])).toMatchObject({
    status: "completed",
    deletedBytes: 6,
  });
});

test("reserves component capacity without evicting an active dependency", async () => {
  await service.manage({ action: "savePolicy", policy: { budgetMiB: 1, unusedDays: 30 } });
  const first = component("A");
  const next = component("B");
  const entering = gate();
  const leaving = gate();
  const active = service.withComponent(first, async () => {
    entering.release();
    await leaving.pending;
  });
  try {
    await entering.pending;
    await service.withComponent(next, use, true);
    expect(next.prepare).not.toHaveBeenCalled();
    await expect(service.withComponent(next, use)).resolves.toBe(true);
    expect(await inventory()).toMatchObject({
      componentBytes: first.bytes,
      entries: [{ protection: "active" }],
    });
  } finally {
    leaving.release();
    await active;
  }
  await service.withComponent(next, use);
  expect(await inventory()).toMatchObject({
    componentBytes: next.bytes,
    entries: [{ protection: null }],
  });
});
