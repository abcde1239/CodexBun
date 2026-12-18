import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  listDailyChromeProfiles,
  openDailyChromeProfileWindow,
} from "@host/platform/windows/browser/dailyChromeProfiles.ts";
import { prepareDailyLaunch } from "@host/tools/browser/userProfile/launchPlan.ts";

const { findSystemChrome, spawn } = vi.hoisted(() => ({
  findSystemChrome: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("@host/platform/windows/browser/cuaChromeInstall.ts", async (original) => ({
  ...(await original<typeof import("@host/platform/windows/browser/cuaChromeInstall.ts")>()),
  findSystemChrome,
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "codexbun-chrome-profiles-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("lists only existing ordinary Chrome profiles and exposes no account metadata", async () => {
  await fixture(async (root) => {
    await Promise.all(
      ["Default", "Profile 2", "Profile 3", "Profile 4", "Guest Profile"].map((id) =>
        mkdir(join(root, id)),
      ),
    );
    await writeFile(
      join(root, "Local State"),
      JSON.stringify({
        os_crypt: { encrypted_key: "not exposed" },
        profile: {
          last_used: "Profile 2",
          info_cache: {
            Default: { name: "Personal", user_name: "personal@example.test" },
            "Profile 2": { name: "work@example.test", gaia_id: "not exposed" },
            "Profile 3": { name: "Temporary", is_ephemeral: true },
            "Profile 4": { name: "Omitted", is_omitted: true },
            "Profile 5": { name: "Missing directory" },
            "Guest Profile": { name: "Guest" },
            "../Default": { name: "Not a Chrome profile ID" },
          },
        },
      }),
    );
    await expect(listDailyChromeProfiles(root)).resolves.toEqual([
      { id: "Profile 2", name: "Profile 2", recent: true },
      { id: "Default", name: "Personal", recent: false },
    ]);
  });
});

test.skipIf(process.platform !== "win32")(
  "a change to Chrome’s last-used profile during the installation probe prevents native dispatch",
  async () => {
    await fixture(async (localAppData) => {
      const root = join(localAppData, "Google", "Chrome", "User Data");
      await Promise.all(
        ["Default", "Profile 2"].map((id) => mkdir(join(root, id), { recursive: true })),
      );
      const setRecent = (id: string) =>
        writeFile(
          join(root, "Local State"),
          JSON.stringify({
            profile: {
              last_used: id,
              info_cache: { Default: { name: "Personal" }, "Profile 2": { name: "Work" } },
            },
          }),
        );
      await setRecent("Profile 2");
      vi.stubEnv("LOCALAPPDATA", localAppData);
      try {
        const signal = new AbortController().signal;
        const plan = await prepareDailyLaunch(async () => "last-used", false, signal);
        expect(plan.profile?.id).toBe("Profile 2");
        findSystemChrome.mockImplementationOnce(async () => {
          await setRecent("Default");
          return join(localAppData, "chrome.exe");
        });
        const onDispatch = vi.fn();
        await expect(
          openDailyChromeProfileWindow(
            plan.profile!.id,
            "dcb44e8f-deaf-49c3-b9e0-ba888ac79ca3",
            signal,
            () => {},
            onDispatch,
            plan.revalidate,
          ),
        ).rejects.toMatchObject({ code: "daily_chrome_profile_changed" });
        expect(spawn).not.toHaveBeenCalled();
        expect(onDispatch).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });
  },
);

test("a missing most-recent profile does not nominate a fallback profile", async () => {
  await fixture(async (root) => {
    await mkdir(join(root, "Default"));
    await writeFile(
      join(root, "Local State"),
      JSON.stringify({
        profile: { last_used: "Profile 3", info_cache: { Default: { name: "Local" } } },
      }),
    );
    await expect(listDailyChromeProfiles(root)).resolves.toEqual([
      { id: "Default", name: "Local", recent: false },
    ]);
  });
});
