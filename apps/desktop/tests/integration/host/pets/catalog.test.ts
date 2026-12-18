import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createPetCatalog } from "@host/app/pets/catalog.ts";
import { readPetBytes } from "@host/app/pets/files.ts";
import { maxPetSpriteBytes, spriteMime } from "@host/app/pets/sprite.ts";

vi.mock(import("@host/app/pets/files.ts"), async (original) => {
  const files = await original();
  return { ...files, readPetBytes: vi.fn(files.readPetBytes) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function testHome() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-pet-catalog-")));
  roots.push(root);
  return root;
}

function pngChunk(tag: string, data: Buffer) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(tag, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function png(width: number, height: number, extra: Buffer[] = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", ihdr),
    ...extra,
    pngChunk("IDAT", deflateSync(Buffer.alloc((1 + width * 4) * height))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// RIFF chunk fixtures exercise the container parser. Public artwork is covered separately.
function riffChunk(tag: string, data: Buffer) {
  const chunk = Buffer.alloc(8 + data.length + (data.length % 2));
  chunk.write(tag);
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  return chunk;
}

function webp(height: number, extra: Buffer[] = []) {
  const vp8l = Buffer.alloc(7);
  vp8l[0] = 47;
  vp8l.writeUInt32LE(1535 | ((height - 1) << 14), 1);
  const bytes = Buffer.concat([Buffer.from("RIFF0000WEBP"), ...extra, riffChunk("VP8L", vp8l)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

async function writePet(
  root: string,
  id: string,
  manifest: object,
  bytes: Buffer,
  filename = "spritesheet.webp",
  location: "pets" | "avatars" = "pets",
) {
  const directory = join(root, location, id);
  const path = join(directory, filename);
  await mkdir(dirname(path), { recursive: true });
  await Promise.all([
    writeFile(
      join(directory, location === "pets" ? "pet.json" : "avatar.json"),
      JSON.stringify(manifest),
    ),
    writeFile(path, bytes),
  ]);
  return path;
}

test("reads classic and Petdex v2 manifests, with stable folder keys and explicit path precedence", async () => {
  const home = await testHome();
  const classic = png(1536, 1872);
  const hatch = png(1536, 2288);
  await writePet(home, "default-png", { description: null }, classic, "spritesheet.png");
  await writePet(
    home,
    "nested",
    {
      id: "Published ID",
      displayName: "楪祈",
      description: "V2 pet",
      spriteVersionNumber: 2,
      spritesheetPath: "art\\atlas.png",
      kind: "person",
    },
    hatch,
    "art/atlas.png",
  );
  await writePet(
    home,
    "nested",
    { displayName: "Legacy duplicate" },
    classic,
    "spritesheet.png",
    "avatars",
  );
  await writePet(home, "legacy", { id: "Legacy ID" }, classic, "spritesheet.png", "avatars");
  await writePet(
    home,
    "disabled-fallback",
    { spritesheetPath: "missing.webp" },
    classic,
    "spritesheet.png",
  );
  await writePet(home, "wrong-version", { spriteVersionNumber: 1 }, hatch, "spritesheet.png");
  await writePet(home, "undeclared-v2", {}, hatch, "spritesheet.png");
  await writePet(home, "future-version", { spriteVersionNumber: 3 }, hatch, "spritesheet.png");
  await writePet(home, "string-version", { spriteVersionNumber: "2" }, hatch, "spritesheet.png");
  await writePet(home, "null-version", { spriteVersionNumber: null }, hatch, "spritesheet.png");
  await writePet(
    home,
    "unscaled-only",
    { spriteVersionNumber: 2 },
    png(768, 1144),
    "spritesheet.png",
  );

  const catalog = createPetCatalog(home);
  const listed = await catalog.list();
  expect(listed).toHaveLength(4);
  expect(listed[0]).toMatchObject({ key: "builtin:bun", name: "Bun" });
  const bunSheet = await readFile(
    new URL("../../../../../../asset/pets/bun/spritesheet.png", import.meta.url),
  );
  expect(await catalog.load("builtin:bun")).toBe(
    "data:image/png;base64," + bunSheet.toString("base64"),
  );
  await expect(catalog.load("builtin:codexbun-icon")).rejects.toThrow();
  expect(listed).toEqual(
    expect.arrayContaining([
      { key: "custom:default-png", name: "default-png" },
      { key: "custom:legacy", name: "Legacy ID" },
      { key: "custom:nested", name: "楪祈", description: "V2 pet" },
    ]),
  );
  expect(await catalog.load("custom:nested")).toBe(
    "data:image/png;base64," + hatch.toString("base64"),
  );
  await expect(catalog.load("custom:disabled-fallback")).rejects.toThrow(
    "Pet image is unavailable.",
  );
});

test("rejects escapes and directories redirected by a junction or symlink", async () => {
  const home = await testHome();
  const classic = png(1536, 1872);
  const sibling = await writePet(home, "valid", {}, classic, "spritesheet.png");
  await writePet(
    home,
    "traversal",
    { spritesheetPath: "../valid/spritesheet.png" },
    classic,
    "spritesheet.png",
  );
  await writePet(home, "absolute", { spritesheetPath: sibling }, classic, "spritesheet.png");
  await writePet(
    home,
    "linked-sprite",
    { spritesheetPath: "art/spritesheet.png" },
    classic,
    "spritesheet.png",
  );
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(dirname(sibling), join(home, "pets", "linked-sprite", "art"), linkType);
  await symlink(dirname(sibling), join(home, "pets", "linked-pet"), linkType);

  const catalog = createPetCatalog(home);
  expect((await catalog.list()).map(({ key }) => key)).toEqual(["builtin:bun", "custom:valid"]);
  for (const id of ["../valid", "traversal", "absolute", "linked-sprite", "linked-pet"]) {
    await expect(catalog.load("custom:" + id)).rejects.toThrow("Pet image is unavailable.");
  }
});

test("accepts the 20 MiB local sprite boundary and rejects a file one byte over before reading it", async () => {
  const home = await testHome();
  expect(maxPetSpriteBytes).toBe(20 * 1024 * 1024);
  const base = png(1536, 1872);
  const exact = png(1536, 1872, [
    pngChunk("vpAg", Buffer.alloc(maxPetSpriteBytes - base.length - 12)),
  ]);
  await writePet(home, "exact", {}, exact, "spritesheet.png");
  const over = await writePet(home, "over", {}, Buffer.alloc(0), "spritesheet.png");
  await truncate(over, maxPetSpriteBytes + 1);
  const catalog = createPetCatalog(home);
  expect((await catalog.list()).map(({ key }) => key)).toEqual(["builtin:bun", "custom:exact"]);
  expect(vi.mocked(readPetBytes).mock.calls.map(([, size]) => size)).toContain(maxPetSpriteBytes);
  expect(vi.mocked(readPetBytes).mock.calls.map(([, size]) => size)).not.toContain(
    maxPetSpriteBytes + 1,
  );
  const url = await catalog.load("custom:exact");
  expect(Buffer.from(url.slice(url.indexOf(",") + 1), "base64").equals(exact)).toBe(true);
  await expect(catalog.load("custom:over")).rejects.toThrow("Pet image is unavailable.");
});

test("lists beyond both old limits and only rereads changed or selected sprite payloads", async () => {
  const home = await testHome();
  const sprite = webp(1872);
  const manifest = { id: "Shared ID" };
  for (let index = 0; index < 520; index += 1) {
    await writePet(home, "pet-" + String(index).padStart(3, "0"), manifest, sprite);
  }
  const catalog = createPetCatalog(home);
  const first = catalog.list();
  expect(catalog.list()).toBe(first);
  const listed = await first;
  expect(listed).toHaveLength(521);
  expect(listed.at(-1)?.key).toBe("custom:pet-519");
  const spriteReads = () =>
    vi.mocked(readPetBytes).mock.calls.filter(([, size]) => size === sprite.length);
  expect(spriteReads()).toHaveLength(520);
  vi.mocked(readPetBytes).mockClear();

  expect(await catalog.list()).toEqual(listed);
  expect(spriteReads()).toHaveLength(0);
  const replaced = join(home, "pets", "pet-128", "spritesheet.webp");
  const replacement = replaced + ".tmp";
  await writeFile(replacement, webp(208));
  await rename(replacement, replaced);
  await expect(catalog.load("custom:pet-128")).rejects.toThrow("Pet image is unavailable.");
  expect(spriteReads()).toHaveLength(1);
  vi.mocked(readPetBytes).mockClear();

  await writePet(home, "new", manifest, sprite);
  const refreshed = await catalog.list();
  expect(refreshed).toHaveLength(listed.length);
  expect(refreshed.some(({ key }) => key === "custom:pet-128")).toBe(false);
  expect(refreshed.some(({ key }) => key === "custom:new")).toBe(true);
  expect(spriteReads()).toHaveLength(2);
  vi.mocked(readPetBytes).mockClear();
  expect(await catalog.load("custom:pet-519")).toBe(
    "data:image/webp;base64," + sprite.toString("base64"),
  );
  expect(spriteReads()).toHaveLength(1);
}, 20_000);

test("imports a manifest or a standalone atlas into private storage and deduplicates retries", async () => {
  const root = await testHome();
  const source = await testHome();
  const store = createPetCatalog(root);
  const bytes = png(1536, 2288);
  const atlas = await writePet(
    source,
    "pet",
    { displayName: "新桌宠", spriteVersionNumber: 2, spritesheetPath: "art/sheet.png" },
    bytes,
    "art/sheet.png",
  );
  const manifest = join(source, "pets", "pet", "pet.json");
  expect((await store.list()).map((p) => p.key)).toEqual(["builtin:bun"]);
  const key = await store.importFile(manifest);
  expect(await store.importFile(manifest)).toBe(key);
  const standalone = await store.importFile(atlas);
  await writeFile(atlas, "broken");
  await expect(store.importFile(atlas)).rejects.toThrow();
  const reopened = createPetCatalog(root);
  expect((await reopened.list()).map((p) => p.key).sort()).toEqual(
    ["builtin:bun", key, standalone].sort(),
  );
  for (const id of [key, standalone])
    expect(await reopened.load(id)).toBe("data:image/png;base64," + bytes.toString("base64"));
});

test("rejects animated or truncated containers and single-row official previews", () => {
  const animation = Buffer.alloc(10);
  animation[0] = 2;
  expect(spriteMime(png(1536, 1872, [pngChunk("acTL", Buffer.alloc(8))]))).toBeUndefined();
  expect(spriteMime(webp(1872, [riffChunk("VP8X", animation)]))).toBeUndefined();
  expect(spriteMime(webp(1872, [riffChunk("ANIM", Buffer.alloc(6))]))).toBeUndefined();
  expect(spriteMime(webp(1872).subarray(0, -1))).toBeUndefined();
  expect(spriteMime(webp(208))).toBeUndefined();
  expect(spriteMime(Buffer.from("<svg>"))).toBeUndefined();
});
