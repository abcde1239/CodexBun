type PickerEvent =
  | { type: "ready" | "showing" }
  | { type: "result"; paths: string[] }
  | { type: "failed"; showing: boolean };

type PickerWorker = Pick<Worker, "addEventListener" | "postMessage">;

type PickerOptions = {
  owner: () => number | null;
  fallback: () => Promise<string[]>;
  startWorker: () => PickerWorker;
  readyTimeoutMs?: number;
};

export function startWindowsFolderPickerWorker(workerSource: string): PickerWorker {
  const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  try {
    const worker = new Worker(url, { ref: false, name: "windows-folder-picker" });
    const revoke = () => URL.revokeObjectURL(url);
    worker.addEventListener("message", revoke, { once: true });
    worker.addEventListener("error", revoke, { once: true });
    worker.addEventListener("message", ({ data }: MessageEvent<{ type: string }>) => {
      if (data.type === "disposed") worker.terminate();
    });
    return {
      addEventListener: worker.addEventListener.bind(worker),
      postMessage(message: { type: string }) {
        if (message.type === "dispose") revoke();
        worker.postMessage(message);
      },
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

// A short early-click bound applies only before dispatch. Never show another dialog
// once a pick has been dispatched and its native state is unknown.
export function createWindowsFolderPicker({
  owner,
  fallback,
  startWorker,
  readyTimeoutMs = 350,
}: PickerOptions) {
  let worker: PickerWorker | undefined;
  let closed = false;
  let unavailable = false;
  let ready = false;
  let showing = false;
  let dispatched = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { resolve: (paths: string[]) => void; reject: (error: Error) => void } | undefined;
  let active: Promise<string[]> | undefined;

  function stop() {
    clearTimeout(timer);
    const current = worker;
    worker = undefined;
    try {
      current?.postMessage({ type: "dispose" });
    } catch {
      // The worker can already have stopped after a native initialization error.
    }
  }

  function fail(mayShow: boolean) {
    unavailable = true;
    const request = pending;
    pending = undefined;
    stop();
    if (!request) return;
    if (mayShow) request.reject(new Error("Windows folder picker failed"));
    else void Promise.resolve().then(pickFallback).then(request.resolve, request.reject);
  }

  function pickFallback() {
    if (closed) throw new Error("Window closed");
    return fallback();
  }

  function dispatch() {
    clearTimeout(timer);
    try {
      const handle = owner();
      if (!handle || !worker) return fail(false);
      worker.postMessage({ type: "pick", owner: handle });
      dispatched = true;
    } catch {
      fail(false);
    }
  }

  function warm() {
    if (worker || unavailable || closed) return;
    try {
      const current = startWorker();
      worker = current;
      current.addEventListener("message", (event: MessageEvent<PickerEvent>) => {
        if (worker !== current) return;
        const data = event.data;
        if (data.type === "ready") {
          ready = true;
          if (pending) dispatch();
        } else if (data.type === "failed") {
          fail(showing || data.showing);
        } else if (data.type === "showing") {
          showing = true;
        } else if (data.type === "result" && pending) {
          const request = pending;
          pending = undefined;
          showing = dispatched = false;
          request.resolve(data.paths);
        }
      });
      current.addEventListener("error", (event: Event) => {
        event.preventDefault();
        if (worker === current) fail(dispatched);
      });
    } catch {
      fail(false);
    }
  }

  return {
    warm,
    pick(): Promise<string[]> {
      if (closed) return Promise.reject(new Error("Window closed"));
      if (active) return active;
      warm();
      const result = unavailable
        ? Promise.resolve().then(pickFallback)
        : new Promise<string[]>((resolve, reject) => {
            pending = { resolve, reject };
            if (ready) dispatch();
            else timer = setTimeout(() => fail(false), readyTimeoutMs);
          });
      active = result.finally(() => {
        active = undefined;
      });
      return active;
    },
    close() {
      closed = true;
      const request = pending;
      pending = undefined;
      stop();
      request?.reject(new Error("Window closed"));
    },
  };
}
