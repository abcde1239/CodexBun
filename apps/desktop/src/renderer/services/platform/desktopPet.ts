import type { DesktopPetSettings, SetDesktopPetSettings } from "@shared/app/pets.ts";
import { getDesktopRpc, subscribeDesktopPetChanged } from "./electrobun";
import { displayReads } from "../displayReads";

const petRequestOptions = { maxRequestTime: 20_000 };

const settingsReads = displayReads<DesktopPetSettings>(60_000);
let observing = false;

export function getDesktopPetSettings(refresh = false) {
  if (!observing) {
    subscribeDesktopPetChanged(settingsReads.clear);
    observing = true;
  }
  return settingsReads.read(
    "pets",
    async () =>
      (await getDesktopRpc()).request.getDesktopPetSettings(
        refresh ? undefined : { reuseCatalog: true },
        petRequestOptions,
      ),
    refresh,
  );
}

export async function setDesktopPetSettings(settings: SetDesktopPetSettings) {
  return (await getDesktopRpc()).request.setDesktopPetSettings(settings, petRequestOptions);
}

export async function importDesktopPet() {
  return (await getDesktopRpc()).request.importDesktopPet(undefined, {
    maxRequestTime: 30 * 60_000,
  });
}

export async function getDesktopPetPreview(key: string) {
  return (await getDesktopRpc()).request.getDesktopPetPreview({ key }, petRequestOptions);
}

export async function toggleDesktopPet() {
  return (await getDesktopRpc()).request.toggleDesktopPet(undefined, petRequestOptions);
}
