export type ChromePageIdentity = {
  tab: string;
  contentHost?: string;
  document: { id: string; url: string } | null;
};

/** The driver does not serialize UIA runtime IDs; read only the selected tab and page. */
export async function readChromePageIdentity(windowId: number, signal: AbortSignal) {
  if (process.platform !== "win32" || typeof Bun === "undefined") return;
  signal.throwIfAborted();
  const { default: source } = await import("./chromePageIdentitySource.ts");
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  let worker: Worker | undefined;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(1_500)]);
  try {
    worker = new Worker(url, { ref: false, name: "windows-chrome-page-identity" });
    const probe = worker;
    const identity = await new Promise<ChromePageIdentity | undefined>((resolve) => {
      const stop = () => resolve(undefined);
      limit.addEventListener("abort", stop, { once: true });
      probe.addEventListener(
        "message",
        ({ data }: MessageEvent<ChromePageIdentity | undefined>) => {
          limit.removeEventListener("abort", stop);
          resolve(data);
        },
        { once: true },
      );
      probe.addEventListener(
        "error",
        (error) => {
          error.preventDefault();
          limit.removeEventListener("abort", stop);
          stop();
        },
        { once: true },
      );
      probe.postMessage({ windowId });
    });
    signal.throwIfAborted();
    return identity;
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
