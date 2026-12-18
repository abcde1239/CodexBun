import {
  mkdir,
  mkdtemp,
  opendir,
  realpath,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import type { PetEntry } from "@shared/app/pets.ts";
import {
  isPetPathPart,
  petDirectory,
  readPetBytes,
  relativeSpriteParts,
  withPetFile,
} from "./files.ts";
import { maxPetSpriteBytes, spriteMime, type SpriteVersion } from "./sprite.ts";
import { bunPet, loadBunPet } from "./iconPet.ts";

const MAX_MANIFEST_BYTES = 16 * 1024;
const locations = [
  { folder: "pets", manifest: "pet.json" },
  { folder: "avatars", manifest: "avatar.json" },
] as const;

type CustomPet = {
  entry: PetEntry;
  folder: string;
  spritesheetPath: string | undefined;
  version: SpriteVersion;
};
type SpriteValidation = {
  path: string;
  revision: string;
  version: SpriteVersion;
  mime: ReturnType<typeof spriteMime>;
};

function manifestField(value: unknown, limit: number, nullable = false) {
  if (value === undefined || (nullable && value === null)) return;
  if (typeof value !== "string" || value.length > limit || (!nullable && !value.trim()))
    throw new Error("Invalid pet manifest");
  return value.trim() || undefined;
}

async function readCustomPet(
  folder: string,
  manifestName: string,
  id: string,
): Promise<CustomPet | undefined> {
  try {
    const manifest = await withPetFile(join(folder, manifestName), async (file, size) => {
      if (size > MAX_MANIFEST_BYTES) throw new Error("Pet manifest is too large");
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(await readPetBytes(file, size)),
      );
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid pet manifest");
      return value as Record<string, unknown>;
    });
    const manifestId = manifestField(manifest.id, 256);
    const name = manifestField(manifest.displayName, 256) ?? manifestId ?? id;
    const description = manifestField(manifest.description, 2048, true);
    const version = manifest.spriteVersionNumber === undefined ? 1 : manifest.spriteVersionNumber;
    if (version !== 1 && version !== 2) return;
    const spritesheetPath = manifestField(manifest.spritesheetPath, 512);
    const entry: PetEntry = { key: "custom:" + id, name, ...(description ? { description } : {}) };
    return { entry, folder, spritesheetPath, version };
  } catch {
    // A broken or concurrently removed pet does not hide the rest of the catalog.
  }
}

async function withCustomSprite<T>(
  pet: CustomPet,
  inspect: (file: FileHandle, size: number, revision: string, path: string) => Promise<T>,
) {
  try {
    const read = (path: string) =>
      withPetFile(path, async (file, size, revision) => {
        if (size <= maxPetSpriteBytes) return inspect(file, size, revision, path);
      });
    if (pet.spritesheetPath) {
      const parts = relativeSpriteParts(pet.spritesheetPath);
      const directory = await petDirectory(pet.folder, parts.slice(0, -1));
      return await read(join(directory, parts.at(-1)!));
    }
    try {
      return await read(join(pet.folder, "spritesheet.webp"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return await read(join(pet.folder, "spritesheet.png"));
    }
  } catch {
    // Missing, unsafe or unreadable images are unavailable.
  }
}

export function createPetCatalog(userData: string) {
  let listing: Promise<PetEntry[]> | undefined;
  let validatedSprites = new Map<string, SpriteValidation>();
  async function localRoot() {
    try {
      return await realpath(userData);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async function list() {
    const pets = [bunPet];
    const root = await localRoot();
    if (!root) {
      validatedSprites.clear();
      return pets;
    }
    const next = new Map<string, SpriteValidation>();
    const custom = new Map<string, PetEntry>();
    for (const location of locations) {
      try {
        const directory = await opendir(await petDirectory(root, [location.folder]));
        for await (const entry of directory) {
          if (!entry.isDirectory() || !isPetPathPart(entry.name) || custom.has(entry.name))
            continue;
          const folder = await petDirectory(root, [location.folder, entry.name]).catch(
            () => undefined,
          );
          const pet = folder && (await readCustomPet(folder, location.manifest, entry.name));
          if (!pet) continue;
          const validation = await withCustomSprite(pet, async (file, size, revision, path) => {
            const cached = validatedSprites.get(path);
            if (cached?.revision === revision && cached.version === pet.version) return cached;
            const mime = spriteMime(await readPetBytes(file, size), pet.version);
            return { path, revision, version: pet.version, mime };
          });
          if (!validation) continue;
          next.set(validation.path, validation);
          if (validation.mime) custom.set(entry.name, pet.entry);
        }
      } catch {
        // The legacy and current homes are independent.
      }
    }
    validatedSprites = next;
    return [
      ...pets,
      ...[...custom.values()].sort(
        (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
      ),
    ];
  }

  return {
    async importFile(path: string): Promise<string> {
      const resolved = await realpath(path);
      const extension = extname(resolved).toLowerCase();
      let name = basename(resolved, extname(resolved)).slice(0, 256);
      let description: string | undefined;
      let version: SpriteVersion | undefined;
      let bytes: Buffer | undefined;
      if (extension === ".json") {
        const folder = dirname(resolved);
        const pet = await readCustomPet(folder, basename(resolved), basename(folder));
        if (pet) {
          name = pet.entry.name;
          description = pet.entry.description;
          version = pet.version;
          bytes = await withCustomSprite(pet, (file, size) => readPetBytes(file, size));
        }
      } else if (extension === ".png" || extension === ".webp") {
        bytes = await withPetFile(resolved, (file, size) =>
          size <= maxPetSpriteBytes ? readPetBytes(file, size) : Promise.resolve(undefined),
        );
      }
      const mime = bytes && spriteMime(bytes, version);
      if (!bytes || !mime) throw new Error("无效的宠物图集");
      // Decode once on import so a damaged frame stream cannot become the saved selection.
      if (typeof Bun !== "undefined" && typeof Bun.Image === "function")
        await new Bun.Image(bytes).resize(1, 1).png().bytes();
      version ??= spriteMime(bytes, 1) ? 1 : 2;
      const sprite = mime === "image/png" ? "spritesheet.png" : "spritesheet.webp";
      const manifest = JSON.stringify({
        displayName: name.trim() || "宠物",
        description,
        spriteVersionNumber: version,
        spritesheetPath: sprite,
      });
      const id = createHash("sha256").update(manifest).update(bytes).digest("hex");
      await mkdir(userData, { recursive: true });
      const root = await realpath(userData);
      await mkdir(join(root, "pets"), { recursive: true });
      const pets = await petDirectory(root, ["pets"]);
      const staging = await mkdtemp(join(root, ".pet-import-"));
      try {
        await writeFile(join(staging, sprite), bytes);
        await writeFile(join(staging, "pet.json"), manifest);
        try {
          await rename(staging, join(pets, id));
        } catch (error) {
          // Repeated imports of identical content share an installed package.
          if (!(await petDirectory(pets, [id]).catch(() => undefined))) throw error;
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
      return "custom:" + id;
    },
    list(): Promise<PetEntry[]> {
      return (listing ??= list().finally(() => {
        listing = undefined;
      }));
    },
    async load(key: string): Promise<string> {
      if (key === bunPet.key) return loadBunPet();
      if (typeof key === "string" && key.startsWith("custom:")) {
        const id = key.slice("custom:".length);
        const root = isPetPathPart(id) ? await localRoot() : undefined;
        if (root) {
          for (const location of locations) {
            const folder = await petDirectory(root, [location.folder, id]).catch(() => undefined);
            const pet = folder && (await readCustomPet(folder, location.manifest, id));
            if (!pet) continue;
            const sprite = await withCustomSprite(pet, async (file, size) => {
              const bytes = await readPetBytes(file, size);
              const mime = spriteMime(bytes, pet.version);
              if (mime) return "data:" + mime + ";base64," + bytes.toString("base64");
            });
            if (sprite) return sprite;
          }
        }
      }
      throw new Error("Pet image is unavailable.");
    },
  };
}
