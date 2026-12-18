import { afterEach, expect, test, vi } from "vite-plus/test";
import { createComposerModelCatalog } from "@renderer/features/composer/state/composerModelCatalog";

const listComposerModels = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/composer/composerModels", () => ({ listComposerModels }));

afterEach(() => {
  listComposerModels.mockReset();
});

test("preloads once without a project and only replaces the snapshot on manual refresh", async () => {
  const catalog = createComposerModelCatalog();
  const models = [
    { id: "gpt-test", label: "测试模型", efforts: [], defaultEffort: null, isDefault: true },
  ];
  listComposerModels.mockResolvedValueOnce(models);
  await Promise.all([catalog.preload(), catalog.preload("project-a")]);
  await catalog.preload("project-b");
  expect(catalog.getState().models).toEqual(models);
  expect(listComposerModels).toHaveBeenCalledExactlyOnceWith(undefined, true);

  listComposerModels.mockRejectedValueOnce(new Error("unavailable"));
  await catalog.refresh("project-b");
  expect(catalog.getState()).toMatchObject({ models, refreshFailed: true, status: "ready" });
  const latest = [{ ...models[0], id: "updated-model" }];
  listComposerModels.mockResolvedValueOnce(latest);
  await catalog.refresh("project-b");
  expect(catalog.getState()).toMatchObject({ models: latest, refreshFailed: false });
  expect(listComposerModels).toHaveBeenCalledTimes(3);
});

test("keeps a switched provider's snapshot when an older request settles", async () => {
  const catalog = createComposerModelCatalog();
  const otherWindow = createComposerModelCatalog();
  const old = Promise.withResolvers<[]>();
  const models = [
    { id: "new", label: "New model", efforts: [], defaultEffort: null, isDefault: true },
  ];
  listComposerModels.mockReturnValueOnce(old.promise).mockResolvedValueOnce(models);
  const pending = catalog.preload("project-a");
  catalog.sideOptions.set("project-a", { model: "old" });
  await catalog.changeProvider("project-b");
  old.resolve([]);
  await pending;
  expect(catalog.getState()).toMatchObject({ models, workspacePath: "project-b", status: "ready" });
  expect(catalog.sideOptions.size).toBe(0);
  expect(otherWindow.getState()).toMatchObject({ models: [], status: "idle" });
});
