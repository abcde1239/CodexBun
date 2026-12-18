import { readFile } from "node:fs/promises";
import type { PetEntry } from "../../../shared/app/pets.ts";
import { spriteMime } from "./sprite.ts";
import bunManifest from "../../../../../../asset/pets/bun/pet.json" with { type: "json" };

export const bunPet: PetEntry = {
  key: "builtin:bun",
  name: bunManifest.displayName,
  description: bunManifest.description,
};

export async function loadBunPet() {
  const root = import.meta.url.endsWith("/iconPet.ts")
    ? "../../../../../../asset/pets/"
    : "../pets/";
  const sprite = new URL(
    root + bunManifest.id + "/" + bunManifest.spritesheetPath,
    import.meta.url,
  );
  const bytes = await readFile(sprite);
  const mime = spriteMime(bytes, 1);
  if (!mime) throw new Error("CodexBun 宠物图集无效");
  return "data:" + mime + ";base64," + bytes.toString("base64");
}
