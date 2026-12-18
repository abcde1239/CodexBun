import { createPetFeed, type PetOwner } from "./activityFeed.ts";
import { join } from "node:path";
import { createPetCatalog } from "./catalog.ts";
import { createPetController } from "./controller.ts";
import { createPetActivity } from "./conversationActivity.ts";
import type { DesktopPetSettings, PetActivity } from "../../../shared/app/pets.ts";

type Notify = (
  state: Pick<DesktopPetSettings, "selectedKey" | "enabled" | "scale"> & {
    pets?: DesktopPetSettings["pets"];
  },
) => void;

function start(userData: string) {
  let native: ReturnType<typeof import("./window.ts").createPetWindow> | undefined;
  const feed = createPetFeed((cards) => {
    native?.cards(cards);
  });
  const listeners = new Set<Notify>();
  const activators = new Set<() => void>();
  const openSettings = new Set<() => void>();
  const controller = createPetController(
    join(userData, "desktop-pet.json"),
    createPetCatalog(userData),
    {
      async show(entry, sprite, scale) {
        const { createPetWindow } = await import("./window.ts");
        native ??= createPetWindow({
          userData,
          onActivate: () => [...activators].at(-1)?.(),
          onSettings: () => [...openSettings].at(-1)?.(),
          onMute: feed.muteCard,
          onOpen: feed.open,
          onHide: () => {
            void controller.dismissed().catch(report);
          },
        });
        await native.show(entry, sprite, scale);
        feed.setVisible(true);
      },
      async resize(scale) {
        await native?.resize(scale);
      },
      async hide() {
        feed.setVisible(false);
        await native?.hide();
      },
      activity(state) {
        // A closed native overlay must never interrupt delivery of a chat event.
        try {
          native?.activity(state);
        } catch (error) {
          report(error);
        }
      },
      async close() {
        feed.setVisible(false);
        feed.clear();
        await native?.close();
      },
    },
    (state) => {
      for (const notify of listeners) {
        try {
          notify(state);
        } catch (error) {
          report(error);
        }
      }
    },
  );
  return {
    controller,
    feed,
    owners: new Map<symbol, PetActivity>(),
    listeners,
    activators,
    openSettings,
  };
}

function report(error: unknown) {
  console.warn("Desktop pet:", error);
}

let session: ReturnType<typeof start> | undefined;
export function attachDesktopPets(
  userData: string,
  notify: Notify,
  routeOwner?: PetOwner & { activate?: () => void; settings?: () => void },
) {
  const owner = Symbol();
  const current = (session ??= start(userData));
  if (!current.owners.size) void current.controller.restore().catch(report);
  current.owners.set(owner, "idle");
  current.listeners.add(notify);
  if (routeOwner?.activate) current.activators.add(routeOwner.activate);
  if (routeOwner?.settings) current.openSettings.add(routeOwner.settings);
  function publish() {
    const states = new Set(current.owners.values());
    current.controller.activity(
      states.has("review")
        ? "review"
        : states.has("working")
          ? "working"
          : states.has("failed")
            ? "failed"
            : "idle",
    );
  }
  const events = createPetActivity((state) => {
    if (!current.owners.has(owner)) return;
    current.owners.set(owner, state);
    publish();
  });
  return {
    controller: current.controller,
    activeRoutes: current.feed.activeRoutes,
    setMuted: current.feed.setMuted,
    observe(message: Parameters<typeof events.observe>[0]) {
      events.observe(message);
      if (routeOwner && current.owners.has(owner)) {
        try {
          current.feed.observe(routeOwner, message);
        } catch (error) {
          report(error);
        }
      }
    },
    async close() {
      if (!current.owners.delete(owner)) return;
      current.listeners.delete(notify);
      if (routeOwner?.activate) current.activators.delete(routeOwner.activate);
      if (routeOwner?.settings) current.openSettings.delete(routeOwner.settings);
      events.close();
      if (routeOwner) current.feed.clear(routeOwner);
      if (current.owners.size) publish();
      else {
        session = undefined;
        await current.controller.close();
      }
    },
  };
}
