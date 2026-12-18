import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { latestVersion, stageRelease } from "@host/codex/runtime/cliUpdaterPackage.ts";

afterEach(() => vi.unstubAllGlobals());

test.skipIf(process.platform !== "win32")(
  "uses only the official latest stable package and matching exact platform alias",
  async () => {
    const version = "0.175.0";
    const valid = {
      name: "@openai/codex",
      version,
      optionalDependencies: {
        [`@openai/codex-win32-${process.arch}`]: `npm:@openai/codex@${version}-win32-${process.arch}`,
      },
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(valid))
      .mockResolvedValueOnce(Response.json({ ...valid, version: version + "-alpha.1" }))
      .mockResolvedValueOnce(Response.json({ ...valid, optionalDependencies: {} }));
    vi.stubGlobal("fetch", fetch);
    expect(await latestVersion()).toBe(version);
    await expect(latestVersion()).rejects.toThrow("稳定版本");
    await expect(latestVersion()).rejects.toThrow("稳定版本");
    expect(fetch).toHaveBeenCalledWith(
      "https://registry.npmjs.org/@openai%2fcodex/latest",
      expect.objectContaining({ redirect: "error" }),
    );
  },
);

test.skipIf(process.platform !== "win32")(
  "rejects foreign tarball origins and a mismatched archive digest before extraction",
  async () => {
    const version = "0.175.0";
    const platformVersion = `${version}-win32-${process.arch}`;
    const tarball = `https://registry.npmjs.org/@openai/codex/-/codex-${platformVersion}.tgz`;
    const manifest = {
      name: "@openai/codex",
      version: platformVersion,
      dist: { tarball, integrity: "sha512-" + Buffer.alloc(64).toString("base64") },
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...manifest,
          dist: { ...manifest.dist, tarball: "https://example.invalid/pkg" },
        }),
      )
      .mockResolvedValueOnce(Response.json(manifest))
      .mockResolvedValueOnce(new Response("modified"));
    vi.stubGlobal("fetch", fetch);
    const stage = await mkdtemp(join(tmpdir(), "codexbun-registry-"));
    try {
      await expect(stageRelease(version, stage, stage)).rejects.toThrow("地址");
      expect(fetch).toHaveBeenCalledTimes(1);
      await expect(stageRelease(version, stage, stage)).rejects.toThrow("SHA-512 校验失败");
      expect(fetch).toHaveBeenLastCalledWith(
        tarball,
        expect.objectContaining({ redirect: "error" }),
      );
      await expect(stat(join(stage, "package"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  },
);
