import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { bunPet, loadBunPet } from "@host/app/pets/iconPet.ts";
import { createPetWindow } from "@host/app/pets/window.ts";
import { launchPetWindow } from "@host/app/pets/windowProcess.ts";

vi.mock("@host/app/pets/windowProcess.ts", () => ({ launchPetWindow: vi.fn() }));

const entry = { key: "custom:test", name: "Test Pet" };
const sprite = await loadBunPet();
const launch = vi.mocked(launchPetWindow);

function backend() {
  const native = {
    request: vi.fn<(command: string) => Promise<void>>().mockResolvedValue(undefined),
    activity: vi.fn(),
    cards: vi.fn(),
    close: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  launch.mockReturnValueOnce(native);
  return native;
}

beforeEach(() => {
  launch.mockReset();
});

test("show waits for a native frame, then publishes activity that arrived during painting", async () => {
  const native = backend();
  const painted = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  native.request.mockImplementationOnce(() => {
    requested.resolve();
    return painted.promise;
  });
  const onHide = vi.fn();
  const pet = createPetWindow({ onHide });
  const shown = vi.fn();
  const show = pet.show(entry, sprite).then(shown);
  await requested.promise;
  expect(shown).not.toHaveBeenCalled();
  expect(native.request.mock.calls[0][0]).toMatch(/^show idle default /);
  pet.activity("review");
  expect(native.activity).not.toHaveBeenCalled();
  painted.resolve();
  await show;
  expect(native.activity).toHaveBeenLastCalledWith("review");
  await pet.hide();
  await pet.close();
  expect(native.request).toHaveBeenLastCalledWith("hide");
  expect(native.close).toHaveBeenCalledOnce();
  expect(onHide).not.toHaveBeenCalled();
});

test("rejects an invalid asset before launch and can reopen after decode failure and process exit", async () => {
  const first = backend();
  const next = backend();
  const onHide = vi.fn();
  const pet = createPetWindow({ onHide });
  await expect(pet.show(entry, "data:image/png;base64,not-an-atlas")).rejects.toThrow("sprite");
  expect(launch).not.toHaveBeenCalled();
  first.request.mockRejectedValueOnce(new Error("decode failed"));
  await expect(pet.show(entry, sprite)).rejects.toThrow("decode failed");
  await pet.show(entry, sprite);
  expect(launch).toHaveBeenCalledOnce();
  launch.mock.calls[0][0].onExit();
  expect(onHide).toHaveBeenCalledOnce();
  await pet.show(entry, sprite);
  expect(next.request).toHaveBeenCalledOnce();
  expect(launch).toHaveBeenCalledTimes(2);
  launch.mock.calls[1][0].onHide();
  expect(onHide).toHaveBeenCalledTimes(2);
  await pet.close();
});

test("switches pets in place and waits for the hidden helper to exit before relaunching", async () => {
  const first = backend();
  const next = backend();
  const closing = Promise.withResolvers<void>();
  const closeStarted = Promise.withResolvers<void>();
  first.close.mockImplementationOnce(() => {
    closeStarted.resolve();
    return closing.promise;
  });
  const onHide = vi.fn();
  const onActivate = vi.fn();
  const onSettings = vi.fn();
  const onMute = vi.fn();
  const pet = createPetWindow({ onHide, onActivate, onSettings, onMute });
  await pet.show(bunPet, sprite);
  await pet.show({ key: "other", name: bunPet.name }, sprite);
  expect(first.request.mock.calls.map(([command]) => command.endsWith(" mirror"))).toEqual([
    true,
    false,
  ]);
  expect(first.request).toHaveBeenCalledTimes(2);
  expect(launch).toHaveBeenCalledOnce();

  const hidden = pet.hide();
  await closeStarted.promise;
  launch.mock.calls[0][0].onActivate?.();
  expect(onActivate).not.toHaveBeenCalled();
  launch.mock.calls[0][0].onExit();
  expect(onHide).not.toHaveBeenCalled();
  const reopened = pet.show(entry, sprite);
  expect(launch).toHaveBeenCalledOnce();
  closing.resolve();
  await Promise.all([hidden, reopened]);
  expect(launch).toHaveBeenCalledTimes(2);
  expect(next.request).toHaveBeenCalledOnce();
  launch.mock.calls[0][0].onActivate?.();
  launch.mock.calls[1][0].onActivate?.();
  expect(onActivate).toHaveBeenCalledOnce();
  launch.mock.calls[0][0].onSettings?.();
  launch.mock.calls[1][0].onSettings?.();
  launch.mock.calls[0][0].onMute?.("old");
  launch.mock.calls[1][0].onMute?.("current");
  expect(onSettings).toHaveBeenCalledOnce();
  expect(onMute).toHaveBeenCalledExactlyOnceWith("current");

  launch.mock.calls[1][0].onHide();
  expect(next.close).toHaveBeenCalledOnce();
  expect(onHide).toHaveBeenCalledOnce();
  launch.mock.calls[1][0].onExit();
  await pet.close();
  expect(onHide).toHaveBeenCalledOnce();
});

test("completes a drag position write before close and restores signed desktop coordinates", async () => {
  const native = backend();
  const reopened = backend();
  const userData = await mkdtemp(join(tmpdir(), "codexbun-pet-position-"));
  const pet = createPetWindow({ userData, onHide: vi.fn() });
  const restored = createPetWindow({ userData, onHide: vi.fn() });
  try {
    await pet.show(entry, sprite);
    expect(native.request.mock.calls[0][0]).toMatch(/^show idle default /);
    const events = launch.mock.calls[0][0];
    events.onPosition(-192, 480);
    events.onPosition(-135, 400);
    await pet.close();
    const stored = await readFile(join(userData, "desktop-pet-position.json"), "utf8");
    expect(stored).toBe('{"x":-135,"y":400}');
    await restored.show(entry, sprite);
    expect(reopened.request.mock.calls[0][0]).toMatch(/^show idle -135 400 /);
  } finally {
    await restored.close();
    await rm(userData, { recursive: true, force: true });
  }
});
