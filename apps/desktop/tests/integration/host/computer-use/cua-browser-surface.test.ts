import { expect, test, vi } from "vite-plus/test";
import { createCuaBrowserSurface } from "@host/platform/windows/cua/cuaBrowserSurface.ts";

const origin = "http://fixture.test";
const binding = { targetId: "browser-1", tabId: "tab-1", origin };
const state = (fields: Record<string, unknown> = {}) => ({
  ...binding,
  label:
    "  Selected article  https://fixture.test/private?token=one  \u202e someone@example.test /profile/me",
  ignored: "Private page data",
  ...fields,
});

function fixture() {
  const controller = new AbortController();
  const readTab = vi.fn(async (_authorize: () => void) => state());
  const check = vi.fn();
  const lost = vi.fn();
  const guard = vi.fn();
  const surface = createCuaBrowserSurface(readTab, binding, controller.signal, check, lost);
  return { surface, readTab, controller, check, lost, guard };
}

test("reads only the chosen Chrome tab metadata, after authorization, with no input or capture path", async () => {
  const { surface, readTab, check, guard } = fixture();
  const offered = await surface.list();
  expect(offered).toHaveLength(1);
  expect(offered[0]).toMatchObject({ label: expect.stringContaining(origin) });
  expect(surface.readonlyPage).toBe(true);
  expect("capture" in surface).toBe(false);
  expect("act" in surface).toBe(false);
  await expect(surface.open(binding.tabId)).rejects.toThrow();
  expect(readTab).not.toHaveBeenCalled();
  expect(await surface.targetScope?.(offered[0].id)).toEqual({
    id: "chrome:" + origin,
    label: origin,
  });
  await surface.open(offered[0].id, guard);
  expect(await surface.currentOrigin?.()).toBe(origin);
  expect(readTab).not.toHaveBeenCalled();
  const beforeRead = guard.mock.calls.length;
  readTab.mockImplementationOnce(async (authorize) => {
    const beforeDispatch = guard.mock.calls.length;
    expect(beforeDispatch).toBeGreaterThan(beforeRead);
    authorize();
    expect(guard).toHaveBeenCalledTimes(beforeDispatch + 1);
    return state();
  });
  await expect(surface.read(origin, guard)).resolves.toEqual({
    text: `来源：${origin}\n标题：Selected article`,
    controls: [],
  });
  expect(guard.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(await surface.currentOrigin?.()).toBe(origin);
  expect(readTab).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
  check.mockImplementation(() => {
    throw new Error("Cancelled connection");
  });
  await expect(surface.currentOrigin?.()).rejects.toThrow("Cancelled connection");
  expect(readTab).toHaveBeenCalledTimes(1);
  await surface.close();
  await expect(surface.read(origin)).rejects.toThrow();
});

test.each([
  state({ targetId: "replaced-browser" }),
  state({ tabId: "replaced-tab" }),
  state({ origin: "http://different.test" }),
  state({ origin: undefined }),
])("revokes the share and discards mismatched metadata ($tabId, $origin)", async (foreign) => {
  const { surface, readTab, lost } = fixture();
  await surface.open((await surface.list())[0].id);
  readTab.mockResolvedValueOnce(foreign);
  await expect(surface.read(origin)).rejects.toThrow();
  expect(lost).toHaveBeenCalledTimes(1);
  await expect(surface.list()).rejects.toThrow();
  expect(readTab).toHaveBeenCalledTimes(1);
});

test("discards in-flight content when authority is revoked", async () => {
  const { surface, readTab, check, lost, guard } = fixture();
  await surface.open((await surface.list())[0].id, guard);
  const response = Promise.withResolvers<ReturnType<typeof state>>();
  const started = Promise.withResolvers<void>();
  readTab.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const pending = surface.read(origin, guard);
  await Promise.race([started.promise, pending]);
  expect(readTab).toHaveBeenCalledOnce();
  check.mockImplementation(() => {
    throw new Error("Disconnected while reading");
  });
  response.resolve(state());
  await expect(pending).rejects.toThrow("Disconnected while reading");
  expect(lost).not.toHaveBeenCalled();
});

test("keeps reads scoped to the selected origin and caps the title", async () => {
  const { surface, readTab } = fixture();
  await surface.open((await surface.list())[0].id);
  await expect(surface.read()).rejects.toThrow();
  await expect(surface.read("http://different.test")).rejects.toThrow();
  expect(readTab).not.toHaveBeenCalled();
  readTab.mockResolvedValueOnce(state({ label: "Long title ".repeat(40) }));
  const output = await surface.read(origin);
  expect(output.text.split("标题：")[1]).toHaveLength(160);
});
