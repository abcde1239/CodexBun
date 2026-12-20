// @vitest-environment jsdom
/// <reference types="vite-plus/client" />
import { afterEach, expect, it, vi } from "vite-plus/test";
import html from "../../index.html?raw";

const hidden = vi.fn(() => false);
const online = vi.fn(() => true);
const pending = Promise.withResolvers<Response>();
const fetchStatus = vi.fn((_url: string, _init: RequestInit) => pending.promise);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("cancels requests while hidden and resumes only when visible and online", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  vi.spyOn(document, "hidden", "get").mockImplementation(hidden);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(online);
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("fetch", fetchStatus);
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB");
  await import("../../web/main");
  expect(document.documentElement.lang).toBe("en-US");
  expect(document.querySelector("h1")?.textContent).toBe("Turn status");
  expect((await import("@codexbun/presentation/locale")).locale).toBe("zh-CN");

  document.querySelector("input")!.value = "fixture-credential";
  document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(fetchStatus).toHaveBeenCalledOnce();
  const signal = fetchStatus.mock.calls[0][1].signal;

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(signal?.aborted).toBe(true);
  // A transport can still deliver a response after cancellation. It no longer owns the page.
  pending.resolve(Response.json({}, { status: 403 }));
  await pending.promise;
  expect(document.querySelector("form")!.hidden).toBe(true);
  online.mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  online.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  expect(fetchStatus).toHaveBeenCalledOnce();

  fetchStatus.mockResolvedValueOnce(Response.json({ snapshot: null }));
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchStatus).toHaveBeenCalledTimes(2);
  await vi.waitFor(() =>
    expect(document.querySelector("article")!.hasAttribute("aria-busy")).toBe(false),
  );
  document.getElementById("leave")!.click();
});
