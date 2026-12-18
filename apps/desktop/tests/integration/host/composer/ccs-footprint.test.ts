import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { readCcsFootprint } from "@host/codex/runtime/ccsFootprint.ts";

test("default-location hints neither parse the database nor assert management", async () => {
  const home = await mkdtemp(join(tmpdir(), "ccs-footprint-"));
  const data = join(home, ".cc-switch");
  try {
    expect(await readCcsFootprint(home)).toBe("not-found");
    await mkdir(data);
    const db = join(data, "cc-switch.db");
    await mkdir(db);
    expect(await readCcsFootprint(home)).toBe("unknown");
    await rm(db, { recursive: true });
    await writeFile(db, "not even a SQLite header");
    expect(await readCcsFootprint(home)).toBe("found");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
