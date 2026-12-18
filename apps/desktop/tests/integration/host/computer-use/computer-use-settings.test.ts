import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createComputerUseSettings } from "@host/tools/computer/settings.ts";

const profiles = [
  { id: "Profile 2", name: "Work", recent: false },
  { id: "Default", name: "Personal", recent: true },
];

test("ordinary Chrome preferences persist across windows and enumerate live profiles without saving their details", async () => {
  const path = await mkdtemp(join(tmpdir(), "codexbun-computer-settings-"));
  try {
    const list = vi.fn(async () => profiles);
    const settings = createComputerUseSettings(path, list);
    expect(await settings.get()).toEqual({ chromeProfile: "", chromeProfiles: profiles });
    await settings.set({ chromeProfile: "Profile 2" });
    const fresh = createComputerUseSettings(path, list);
    expect(await fresh.readChromeProfile()).toBe("Profile 2");
    expect(JSON.parse(await readFile(join(path, "computer-use-settings.json"), "utf8"))).toEqual({
      chromeProfile: "Profile 2",
    });
    list.mockResolvedValue([profiles[1]!]);
    expect(await fresh.get()).toEqual({
      chromeProfile: "Profile 2",
      chromeProfiles: [profiles[1]],
    });
    expect(await fresh.set({ chromeProfile: "last-used" })).toMatchObject({
      chromeProfile: "last-used",
    });
    expect(await settings.set({ chromeProfile: "" })).toMatchObject({ chromeProfile: "" });
    expect(await fresh.readChromeProfile()).toBe("");
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("malformed or missing profile selections do not replace a valid preference", async () => {
  const path = await mkdtemp(join(tmpdir(), "codexbun-computer-settings-"));
  try {
    const settings = createComputerUseSettings(path, async () => [profiles[0]!]);
    await settings.set({ chromeProfile: "Profile 2" });
    for (const value of [
      null,
      {},
      { chromeProfile: "../Default" },
      { chromeProfile: 1 },
      { chromeProfile: "Default" },
      { chromeProfile: "last-used" },
      { chromeProfile: "Profile 2", chromeProfiles: [] },
    ]) {
      await expect(settings.set(value)).rejects.toThrow();
    }
    expect(await settings.readChromeProfile()).toBe("Profile 2");
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
