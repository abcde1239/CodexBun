import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { revealUserConfig } from "@host/codex/resources/revealUserConfig";

test("reveals only an existing regular config.toml under the host-selected Codex home", async () => {
  const home = await mkdtemp(join(tmpdir(), "codexbun-reveal-"));
  const path = join(home, "config.toml");
  const reveal = vi.fn();
  try {
    await expect(revealUserConfig(reveal, "relative")).rejects.toThrow();
    expect(await revealUserConfig(reveal, home)).toBe(false);
    await mkdir(path);
    await expect(revealUserConfig(reveal, home)).rejects.toThrow();
    expect(reveal).not.toHaveBeenCalled();
    await rm(path, { recursive: true });
    await writeFile(path, "model_verbosity = 'low'");
    expect(await revealUserConfig(reveal, home)).toBe(true);
    expect(reveal.mock.calls).toEqual([[await realpath(path)]]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
