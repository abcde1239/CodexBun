import type { PetCard } from "./activityFeed.ts";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PetActivity, PetEntry, PetScale } from "../../../shared/app/pets.ts";
import { maxPetSpriteBytes, spriteMime } from "./sprite.ts";
import { bunPet } from "./iconPet.ts";
import { launchPetWindow } from "./windowProcess.ts";

type Position = { x: number; y: number };

async function spritePayload(dataUrl: string) {
  const separator = dataUrl.indexOf(",");
  const prefix = dataUrl.slice(0, separator);
  if (
    (prefix !== "data:image/png;base64" && prefix !== "data:image/webp;base64") ||
    dataUrl.length - separator - 1 > Math.ceil(maxPetSpriteBytes / 3) * 4
  )
    throw new Error("Invalid desktop pet sprite");
  const encoded = dataUrl.slice(separator + 1);
  const bytes = Buffer.from(encoded, "base64");
  const mime = spriteMime(bytes);
  if (!mime || prefix !== `data:${mime};base64` || bytes.length > maxPetSpriteBytes)
    throw new Error("Invalid desktop pet sprite");
  if (mime === "image/webp" && typeof Bun !== "undefined" && typeof Bun.Image === "function") {
    // The bundled Bun decoder keeps WebP support independent of Windows image extensions.
    const png = await new Bun.Image(bytes).png().bytes();
    return Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64");
  }
  return bytes.toString("base64");
}

export function createPetWindow({
  onHide,
  userData,
  onOpen,
  onActivate,
  onSettings,
  onMute,
}: {
  onHide: () => void;
  userData?: string;
  onOpen?: (key: string) => void;
  onActivate?: () => void;
  onSettings?: () => void;
  onMute?: (key: string) => void;
}) {
  const file = userData && join(userData, "desktop-pet-position.json");
  let native: ReturnType<typeof launchPetWindow> | undefined;
  let position: Position | undefined;
  let readPosition = false;
  let visible = false;
  let closed = false;
  let dismissals = 0;
  let currentActivity: PetActivity = "idle";
  let operations = Promise.resolve();
  let retirement = Promise.resolve();
  let writes = Promise.resolve();

  function serialize(action: () => Promise<void>) {
    const result = operations.then(action);
    operations = result.catch(() => {});
    return result;
  }

  async function restorePosition() {
    if (readPosition) return;
    if (file) {
      try {
        const saved = JSON.parse(await readFile(file, "utf8"));
        if (
          Number.isInteger(saved?.x) &&
          Number.isInteger(saved?.y) &&
          Math.abs(saved.x) <= 0x7fffffff &&
          Math.abs(saved.y) <= 0x7fffffff
        )
          position = { x: saved.x, y: saved.y };
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT")
          console.warn("Could not read desktop pet position", error);
      }
    }
    readPosition = true;
  }

  function remember(x: number, y: number) {
    position = { x, y };
    if (!file || !userData) return;
    writes = writes
      .then(async () => {
        const temporary = file + "." + randomUUID() + ".tmp";
        try {
          await mkdir(userData, { recursive: true });
          await writeFile(temporary, JSON.stringify({ x, y }), { flag: "wx" });
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true });
        }
      })
      .catch((error: unknown) => console.warn("Could not save desktop pet position", error));
  }

  function dismissed(window?: ReturnType<typeof launchPetWindow>) {
    dismissals++;
    visible = false;
    if (window) {
      void retire(window).catch((error: unknown) =>
        console.warn("Could not close desktop pet", error),
      );
    }
    if (!closed) onHide();
  }

  function retire(window = native) {
    if (window && native === window) {
      native = undefined;
      retirement = window.close();
    }
    return retirement;
  }

  return {
    show(entry: PetEntry, dataUrl: string, scale: PetScale = 100) {
      return serialize(async () => {
        if (closed) throw new Error("Desktop pet window is closed");
        const sprite = await spritePayload(dataUrl);
        await restorePosition();
        await retirement;
        if (closed) throw new Error("Desktop pet window is closed");
        const window = (native ??= launchPetWindow({
          onActivate: () => {
            if (visible && !closed && native === window) onActivate?.();
          },
          onSettings: () => {
            if (visible && !closed && native === window) onSettings?.();
          },
          onMute: (key) => {
            if (visible && !closed && native === window) onMute?.(key);
          },
          onHide: () => {
            if (native === window) dismissed(window);
          },
          onOpen: (key) => {
            if (visible && !closed && native === window) onOpen?.(key);
          },
          onPosition: remember,
          onExit: () => {
            if (native !== window) return;
            native = undefined;
            if (visible) dismissed();
          },
        }));
        const coordinates = position ? `${position.x} ${position.y}` : "default";
        const name = Buffer.from(entry.name, "utf8").toString("base64");
        const shownActivity = currentActivity;
        const beforeDismissal = dismissals;
        await window.request(
          `show ${shownActivity} ${coordinates} ${name} ${sprite}${entry.key === bunPet.key ? " mirror" : ""}${scale === 100 ? "" : " " + scale}`,
        );
        if (closed) throw new Error("Desktop pet window closed during show");
        if (dismissals !== beforeDismissal) return;
        if (native !== window) throw new Error("Desktop pet window closed during show");
        visible = true;
        if (currentActivity !== shownActivity) window.activity(currentActivity);
      });
    },
    resize(scale: PetScale) {
      return serialize(async () => {
        if (visible) await native?.request("resize " + scale);
      });
    },
    hide() {
      return serialize(async () => {
        visible = false;
        const window = native;
        try {
          await window?.request("hide");
        } finally {
          await retire(window);
          await writes;
        }
      });
    },
    cards(cards: PetCard[]) {
      if (visible && !closed) native?.cards(cards);
    },
    activity(state: PetActivity) {
      currentActivity = state;
      if (visible && !closed) native?.activity(state);
    },
    close() {
      closed = true;
      return serialize(async () => {
        visible = false;
        await retire();
        await writes;
      });
    },
  };
}
