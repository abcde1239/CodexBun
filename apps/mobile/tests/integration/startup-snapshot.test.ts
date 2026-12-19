import { it, expect, vi } from "vite-plus/test";
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => disk.get(k),
  setItemAsync: async (k: string, v: string) => disk.set(k, v),
  deleteItemAsync: async (k: string) => disk.delete(k),
}));
import {
  saveSnapshot,
  loadSnapshot,
  forgetSnapshot,
  loadPermission,
  savePermission,
  effectivePermission,
  forgetPermission,
} from "../../src/infrastructure/storage/startupSnapshot.ts";
it("restores bounded encrypted-store metadata only for its binding and ignores late writes after forgetting", async () => {
  const a = { origin: "https://host.example", token: "A".repeat(43) },
    b = { ...a, token: "B".repeat(43) };
  const project = "12345678-1234-1234-1234-1234567890ab";
  disk.set("codexbun.binding.v1", JSON.stringify(a));
  await saveSnapshot(a, {
    project,
    models: Array.from({ length: 50 }, (_, i) => ({
      id: String(i),
      label: "模型".repeat(60),
      efforts: [],
    })),
  });
  expect((await loadSnapshot(a)).project).toBe(project);
  expect(new TextEncoder().encode(disk.get("codexbun.startup.v1")).length).toBeLessThanOrEqual(
    1900,
  );
  expect(await loadSnapshot(b)).toEqual({});
  disk.set("codexbun.binding.v1", JSON.stringify(b));
  await saveSnapshot(b, { project });
  await forgetSnapshot(a);
  await saveSnapshot(a, {});
  expect(await loadSnapshot(b)).toEqual({ project, threads: [], models: [] });
  await forgetSnapshot(b);
  expect(disk.has("codexbun.startup.v1")).toBe(false);
});

it("restores one permission selection per binding and enforces the live device grants", async () => {
  const a = { origin: "https://one.example", token: "A".repeat(43) };
  const b = { ...a, token: "B".repeat(43) };
  disk.set("codexbun.binding.v1", JSON.stringify(a));
  expect(await loadPermission(a)).toBe("follow");
  await savePermission(a, "full-access");
  const saved = await loadPermission(a);
  expect(saved).toBe("full-access");
  expect(effectivePermission(saved, "auto-review", { allowFull: true })).toBe("full-access");
  expect(effectivePermission(saved, "request-approval", { allowFull: false })).toBe("read-only");
  expect(await loadPermission(b)).toBe("follow");
  await savePermission(a, "follow");
  const follow = await loadPermission(a);
  expect(
    effectivePermission(follow, "request-approval", { allowFull: false, otherModes: true }),
  ).toBe("request-approval");
  expect(effectivePermission(follow, "full-access", { allowFull: false, otherModes: true })).toBe(
    "read-only",
  );
  expect(effectivePermission(follow, undefined, { allowFull: true, otherModes: true })).toBe(
    "read-only",
  );
  disk.set("codexbun.binding.v1", JSON.stringify(b));
  await savePermission(b, "auto-review");
  await expect(savePermission(a, "full-access")).rejects.toThrow();
  await forgetPermission(a);
  expect(await loadPermission(b)).toBe("auto-review");
  await forgetPermission(b);
  expect(await loadPermission(b)).toBe("follow");
});
