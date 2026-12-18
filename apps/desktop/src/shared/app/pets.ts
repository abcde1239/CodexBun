export type PetEntry = {
  key: string;
  name: string;
  description?: string;
};

export const petScales = [75, 100, 125, 150, 200] as const;
export type PetScale = (typeof petScales)[number];
export function isPetScale(value: unknown): value is PetScale {
  return petScales.some((scale) => scale === value);
}

export type DesktopPetSettings = {
  pets: PetEntry[];
  scale?: PetScale;
  selectedKey: string | null;
  enabled: boolean;
};

export type SetDesktopPetSettings = { selectedKey: string; enabled: boolean; scale?: PetScale };
export type PetActivity = "idle" | "working" | "review" | "failed";
