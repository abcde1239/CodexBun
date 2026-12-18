import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  acquireFreshChromeLease,
  createFreshChromeProfile,
  reapFreshChromeProfiles,
} from "@host/platform/windows/browser/chromeSurfaceProfile.ts";

const key = (id: number) => id.toString(16).padStart(64, "0");
const expired = () => Date.now() + 48 * 60 * 60 * 1000;

async function fixture() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "codexbun-profile-reap-")));
  const root = join(parent, "ChromeAutomationSessions");
  await mkdir(root);
  return {
    parent,
    root,
    close: () => rm(parent, { recursive: true, force: true }),
    contents: async () => new Set(await readdir(root)),
    add: async (id: number) => (await createFreshChromeProfile(root, key(id))).profile,
  };
}

test("reaps only expired marked profiles with no owner lease or Chrome process", async () => {
  const f = await fixture();
  const orphan = await f.add(1);
  const liveOwner = await f.add(2);
  const liveBrowser = await f.add(3);
  const lockfile = await f.add(4);
  const unmarked = `fresh-${key(5)}-fakeAB`;
  const legacy = `${key(6)}-oldAbC`;
  const saved = join(f.parent, "ChromeAutomation");
  const regular = join(f.parent, "Google", "Chrome", "User Data");
  await mkdir(saved);
  await mkdir(regular, { recursive: true });
  await writeFile(join(saved, "Saved fixture"), "saved");
  await writeFile(join(regular, "Daily fixture"), "daily");
  await mkdir(join(f.root, unmarked));
  await mkdir(join(f.root, legacy));
  await writeFile(join(lockfile, "lockfile"), "reserved");
  const release = await acquireFreshChromeLease(f.root, key(2));
  try {
    const scan = vi.fn(async () => new Set([basename(liveBrowser)]));
    await reapFreshChromeProfiles(f.root, scan);
    expect(scan).not.toHaveBeenCalled();
    expect(await f.contents()).toContain(basename(orphan));
    await reapFreshChromeProfiles(f.root, scan, expired());
    expect(scan).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([basename(orphan), basename(liveBrowser), basename(lockfile)]),
    );
    expect(await f.contents()).not.toContain(basename(orphan));
    for (const name of [liveOwner, liveBrowser, lockfile, unmarked, legacy].map((x) => basename(x)))
      expect(await f.contents()).toContain(name);
    expect(await readFile(join(saved, "Saved fixture"), "utf8")).toBe("saved");
    expect(await readFile(join(regular, "Daily fixture"), "utf8")).toBe("daily");
  } finally {
    await release();
    await f.close();
  }
});

test("keeps redirected profiles and preserves data when Windows cannot establish liveness", async () => {
  const f = await fixture();
  const unknown = await f.add(1);
  const nested = await f.add(2);
  const saved = join(f.parent, "ChromeAutomation");
  try {
    await mkdir(saved);
    await writeFile(join(saved, "Saved fixture"), "saved");
    const linked = `fresh-${key(3)}-fakeAB`;
    await symlink(saved, join(f.root, linked), process.platform === "win32" ? "junction" : "dir");
    await symlink(
      saved,
      join(nested, "Default"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const scan = vi.fn(async () => {
      throw new Error("Windows process query unavailable");
    });
    await reapFreshChromeProfiles(f.root, scan, expired());
    expect(await f.contents()).toEqual(new Set([basename(unknown), basename(nested), linked]));
    await reapFreshChromeProfiles(f.root, async () => new Set(), expired());
    expect(await f.contents()).toEqual(new Set([basename(nested), linked]));
    expect(await readFile(join(saved, "Saved fixture"), "utf8")).toBe("saved");
  } finally {
    await f.close();
  }
});
