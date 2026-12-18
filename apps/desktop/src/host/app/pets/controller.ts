import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { isPetScale, type PetScale } from "../../../shared/app/pets.ts";
import type {
  DesktopPetSettings,
  PetActivity,
  PetEntry,
  SetDesktopPetSettings,
} from "../../../shared/app/pets.ts";

type Preference = Pick<DesktopPetSettings, "enabled" | "selectedKey" | "scale">;
type Catalog = {
  importFile(path: string): Promise<string>;
  list(): Promise<PetEntry[]>;
  load(key: string): Promise<string>;
};
type Overlay = {
  resize(scale: PetScale): void | Promise<void>;
  show(entry: PetEntry, dataUrl: string, scale: PetScale): void | Promise<void>;
  hide(): void | Promise<void>;
  activity(state: PetActivity): void;
  close(): void | Promise<void>;
};

export function createPetController(
  file: string,
  catalog: Catalog,
  overlay: Overlay,
  changed?: (state: Preference & { pets?: PetEntry[] }) => void,
) {
  let visible: PetEntry | null = null;
  let preference: Preference | undefined;
  let currentActivity: PetActivity = "idle";
  let listed: PetEntry[] | undefined;
  let listedAt = 0;
  let closed = false;
  let tail = Promise.resolve();
  function serialize<T>(action: () => Promise<T>) {
    const result = tail.then(action);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function read(): Promise<Preference> {
    if (!preference) {
      let saved;
      try {
        saved = JSON.parse(await readFile(file, "utf8"));
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT")
          throw error;
      }
      preference = {
        selectedKey: typeof saved?.selectedKey === "string" ? saved.selectedKey : null,
        enabled: saved?.enabled === true,
        scale: isPetScale(saved?.scale) ? saved.scale : 100,
      };
    }
    return preference;
  }
  async function write(next: Preference, pets?: PetEntry[]) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(next), { flag: "wx" });
      await rename(temporary, file);
      preference = next;
      changed?.(pets ? { ...next, pets } : next);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async function show(entry: PetEntry, scale: PetScale) {
    const sprite = await catalog.load(entry.key);
    if (closed) throw new Error("桌面窗口已关闭");
    await overlay.show(entry, sprite, scale);
    visible = entry;
    overlay.activity(currentActivity);
  }
  async function refresh() {
    listed = await catalog.list();
    listedAt = performance.now();
    return listed;
  }
  function snapshot(pets: PetEntry[], preferred: string | null): DesktopPetSettings {
    return {
      pets,
      selectedKey: pets.find((pet) => pet.key === preferred)?.key ?? pets[0]?.key ?? null,
      enabled: visible !== null,
      scale: preference?.scale ?? 100,
    };
  }
  async function change(pets: PetEntry[], change: SetDesktopPetSettings, catalogChanged = false) {
    if (closed) throw new Error("桌面窗口已关闭");
    const entry = pets.find((pet) => pet.key === change.selectedKey);
    if (!entry) throw new Error("找不到所选宠物，请刷新宠物列表。");
    const previous = visible;
    const previousScale = (await read()).scale ?? 100;
    const scale = change.scale ?? previousScale;
    try {
      if (change.enabled && visible?.key !== entry.key) await show(entry, scale);
      else if (change.enabled && previousScale !== scale) await overlay.resize(scale);
      if (!change.enabled && visible) {
        await overlay.hide();
        visible = null;
      }
      await write(
        { enabled: change.enabled, selectedKey: entry.key, scale },
        catalogChanged ? pets : undefined,
      );
    } catch (error) {
      // A window replacement or preference write can fail after the native view changed.
      if (!closed) {
        if (previous)
          await show(previous, previousScale).catch(() => {
            visible = null;
          });
        else {
          await overlay.hide();
          visible = null;
        }
      }
      throw error;
    }
    return snapshot(pets, entry.key);
  }
  return {
    restore: () =>
      serialize(async () => {
        const saved = await read();
        if (!saved.enabled || closed) return;
        const pets = await refresh();
        const entry = pets.find((pet) => pet.key === saved.selectedKey) ?? pets[0];
        if (entry) {
          await show(entry, saved.scale ?? 100);
          if (entry.key !== saved.selectedKey) await write({ ...saved, selectedKey: entry.key });
        }
      }),
    async preview(key: string) {
      if (closed || !listed?.some((entry) => entry.key === key))
        throw new Error("请先刷新宠物列表。");
      const sprite = await catalog.load(key);
      // Small pixel-art sheets are often smaller and sharper in the original encoding.
      if (sprite.length <= 128 * 1024) return sprite;
      const bytes = Buffer.from(sprite.slice(sprite.indexOf(",") + 1), "base64");
      // Both supported sheets use eight 192 x 208 cells per row.
      return new Bun.Image(bytes).resize(576).webp().dataurl();
    },
    settings: (options?: { reuseCatalog: true }) =>
      serialize(async () => {
        const pets =
          options?.reuseCatalog && listed && performance.now() - listedAt < 5_000
            ? listed
            : await refresh();
        if (visible && !pets.some((pet) => pet.key === visible?.key)) {
          await overlay.hide();
          visible = null;
          await write({ ...(await read()), selectedKey: pets[0]?.key ?? null, enabled: false });
        }
        return snapshot(pets, (await read()).selectedKey);
      }),
    importFile: (path: string) =>
      serialize(async () => {
        if (closed) throw new Error("桌面窗口已关闭");
        const key = await catalog.importFile(path);
        return change(await refresh(), { selectedKey: key, enabled: Boolean(visible) }, true);
      }),
    set: (next: SetDesktopPetSettings) =>
      serialize(async () => {
        if (
          !next ||
          typeof next.selectedKey !== "string" ||
          typeof next.enabled !== "boolean" ||
          (next.scale !== undefined && !isPetScale(next.scale))
        )
          throw new Error("无效的宠物设置");
        return change(listed ?? (await refresh()), next);
      }),
    toggle: () =>
      serialize(async () => {
        const pets = listed ?? (await refresh());
        const { selectedKey } = snapshot(pets, (await read()).selectedKey);
        if (!selectedKey) throw new Error("没有可用的桌面宠物。");
        return change(pets, { selectedKey, enabled: !visible });
      }),
    dismissed: () =>
      serialize(async () => {
        if (!visible || closed) return;
        const selectedKey = visible.key;
        await overlay.hide();
        visible = null;
        await write({ ...(await read()), selectedKey, enabled: false });
      }),
    activity(state: PetActivity) {
      if (currentActivity === state) return;
      currentActivity = state;
      if (visible && !closed) overlay.activity(state);
    },
    close() {
      closed = true;
      return serialize(async () => {
        visible = null;
        await overlay.close();
      });
    },
  };
}
