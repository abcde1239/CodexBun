import { expect, test, vi } from "vite-plus/test";
import { displayReads } from "@renderer/services/displayReads";
import type { ManagedCatalog } from "@shared/resources/resourceManagement";
import { desktopPluginId } from "@shared/computer/computerUse";
import {
  listManagedResources,
  peekManagedResources,
} from "@renderer/services/composer/managedResources";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { publishProvider } from "@renderer/services/composer/providerEvents";
import { getPlanModeAvailability } from "@renderer/services/conversations/planMode";

const { list, plan } = vi.hoisted(() => ({ list: vi.fn(), plan: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({
    request: { listManagedResources: list, getPlanModeAvailability: plan },
  }),
}));

test("reclaims expired displays while preserving refreshed and stale entries until discard", async () => {
  vi.useFakeTimers();
  const reads = displayReads<string>(100, undefined, 50);
  try {
    await reads.read("a", async () => "old");
    await reads.read("b", async () => "other");
    vi.advanceTimersByTime(110);
    expect(reads.peek("a")?.stale).toBe(true);
    await reads.read("a", async () => "new");
    vi.advanceTimersByTime(40);
    expect(reads.peek("b")).toBeUndefined();
    expect(reads.peek("a")?.value).toBe("new");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(110);
    expect(vi.getTimerCount()).toBe(0);
    await reads.read("c", async () => "c");
    reads.clear();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("manager revisits share complete catalogs in their project or user scope and re-read after changes", async () => {
  const slow = Promise.withResolvers<ManagedCatalog>();
  const complete = { entries: [], partial: false };
  list.mockResolvedValue(complete).mockReturnValueOnce(slow.promise);
  const first = listManagedResources("skills", "A");
  const revisit = listManagedResources("skills", "A");
  await listManagedResources("skills", "B");
  expect(list.mock.calls.map(([args]) => args)).toEqual([
    { group: "skills", workspacePath: "A" },
    { group: "skills", workspacePath: "B" },
  ]);
  slow.resolve(complete);
  await Promise.all([first, revisit]);
  await listManagedResources("skills", "A");
  await listManagedResources("tools", "A");
  await listManagedResources("tools", "B");
  expect(list).toHaveBeenCalledTimes(3);
  publishResourceChange();
  const clock = vi.spyOn(performance, "now").mockReturnValue(200);
  try {
    list.mockResolvedValueOnce({ entries: [], partial: true });
    await listManagedResources("skills", "A");
    expect((await listManagedResources("skills", "A")).partial).toBe(true);
    expect(list).toHaveBeenCalledTimes(4);
    clock.mockReturnValue(10_201);
    await listManagedResources("skills", "A");
    await listManagedResources("skills", "A", true);
    expect(list).toHaveBeenCalledTimes(6);
    expect(list.mock.lastCall?.[0]).toEqual({ group: "skills", workspacePath: "A", refresh: true });
  } finally {
    clock.mockRestore();
  }
});

test("a superseded response cannot repopulate a globally invalidated catalog", async () => {
  const old = Promise.withResolvers<ManagedCatalog>();
  const newer = Promise.withResolvers<ManagedCatalog>();
  const latest = { entries: [], partial: false };
  list.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
  publishResourceChange();
  const obsolete = listManagedResources("skills", "generation-fixture");
  publishResourceChange();
  const current = listManagedResources("skills", "generation-fixture");
  expect(listManagedResources("skills", "generation-fixture")).toBe(current);
  newer.resolve(latest);
  await current;
  old.resolve({ entries: [], partial: true });
  await obsolete;
  expect(peekManagedResources("skills", "generation-fixture")?.value).toEqual(latest);
});

test.each(["market", "plugins"] as const)(
  "the %s catalog excludes retired GUI plugins",
  async (group) => {
    const entries = [
      {
        key: "desktop",
        source: desktopPluginId,
        title: "Windows 桌面操作",
        description: "",
        state: "disabled",
        installed: true,
      },
      {
        key: "other",
        source: "windows-desktop@other",
        title: "Other",
        description: "",
        state: "available",
      },
    ];
    list.mockResolvedValueOnce({ entries, partial: true });
    const catalog = await listManagedResources(group, undefined, true);
    expect(catalog.partial).toBe(true);
    expect(catalog.entries).toEqual([]);
  },
);

test("plan menu and mentions share discovery and recheck after the provider resource broadcast", async () => {
  plan.mockResolvedValue({ available: true });
  await Promise.all([getPlanModeAvailability("A"), getPlanModeAvailability("A")]);
  await getPlanModeAvailability("A");
  expect(plan).toHaveBeenCalledOnce();
  // The host broadcasts resource invalidation before provider metadata.
  publishResourceChange();
  publishProvider({ switched: true, settings: { profiles: [], activeId: null } });
  plan.mockResolvedValueOnce({ available: false });
  await expect(getPlanModeAvailability("A")).resolves.toBe(false);
  await expect(getPlanModeAvailability("A")).resolves.toBe(true);
  expect(plan).toHaveBeenCalledTimes(3);
});
