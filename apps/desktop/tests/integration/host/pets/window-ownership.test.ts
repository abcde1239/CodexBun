import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { attachDesktopPets } from "@host/app/pets/desktopPets.ts";

const native = vi.hoisted(() => ({
  show: vi.fn(),
  hide: vi.fn(),
  activity: vi.fn(),
  cards: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@host/app/pets/window.ts", () => ({ createPetWindow: () => native }));
vi.mock("@host/app/pets/catalog.ts", () => ({
  createPetCatalog: () => ({
    list: async () => [{ key: "pet", name: "Pet" }],
    load: async () => "sprite",
  }),
}));

test("workbenches share one overlay, aggregate live activity, and release it at last close", async () => {
  const root = await mkdtemp(join(tmpdir(), "codexbun-pet-owners-"));
  const firstChanged = vi.fn();
  const secondChanged = vi.fn();
  const first = attachDesktopPets(root, firstChanged);
  const second = attachDesktopPets(root, secondChanged);
  try {
    await second.controller.toggle();
    expect((await first.controller.settings()).enabled).toBe(true);
    expect(native.show).toHaveBeenCalledTimes(1);
    for (const notify of [firstChanged, secondChanged])
      expect(notify).toHaveBeenCalledWith({ selectedKey: "pet", enabled: true, scale: 100 });

    const ref = { workspacePath: "project", requestId: "test-request" };
    const ids = { threadId: "thread", turnId: "turn" };
    first.observe({ ...ref, event: { ...ids, type: "turn" } });
    second.observe({ ...ref, event: { ...ids, type: "turn" } });
    second.observe({
      ...ref,
      event: {
        ...ids,
        type: "planQuestionRequested",
        itemId: "item",
        questionKey: "question",
        questions: [],
      },
    });
    expect(native.activity).toHaveBeenLastCalledWith("review");
    await second.close();
    expect(native.close).not.toHaveBeenCalled();
    expect(native.activity).toHaveBeenLastCalledWith("working");
    first.observe({ ...ref, event: { ...ids, type: "completed" } });
    expect(native.activity).toHaveBeenLastCalledWith("idle");
    await first.close();
    expect(native.close).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(root, "desktop-pet.json"), "utf8"))).toMatchObject({
      enabled: true,
    });
  } finally {
    await Promise.all([first.close(), second.close()]);
    await rm(root, { recursive: true, force: true });
  }
});
