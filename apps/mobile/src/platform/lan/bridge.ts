import { requireOptionalNativeModule } from "expo";

type LanEvent = { id: number } & (
  | { type: "response"; status: number; headers: [string, string][]; body: string }
  | { type: "open" }
  | { type: "message"; text: string }
  | { type: "close"; code: number }
  | { type: "error" }
);
type NativeLan = {
  startRequest(
    id: number,
    url: string,
    pin: string,
    method: string,
    headers: Record<string, string>,
    body: string | null,
  ): boolean;
  startSocket(id: number, url: string, pin: string, headers: Record<string, string>): boolean;
  cancelRequest(id: number): void;
  sendText(id: number, text: string): boolean;
  closeSocket(id: number, code: number): void;
  addListener(event: "lanEvent", listener: (event: LanEvent) => void): { remove(): void };
};

const native = requireOptionalNativeModule<NativeLan>("CodexBunLan");
const failed = () => new TypeError("LAN transport failed");
const aborted = () => Object.assign(new Error("LAN request aborted"), { name: "AbortError" });
const operations = new Map<number, (event: LanEvent) => void>();
let subscription: ReturnType<NativeLan["addListener"]> | undefined;
let sequence = 0;

export function lanAvailable(): boolean {
  return !!native;
}

function checkedNative(url: string, pin: string, scheme: "https" | "wss"): NativeLan {
  const target = /^(https|wss):\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})(?=[/?]|$)/.exec(url);
  if (
    !native ||
    !target ||
    target[1] !== scheme ||
    /[\s\\#]/.test(url) ||
    Number(target[3]) > 65535 ||
    pin.length !== 64 ||
    !/^[a-f0-9]+$/.test(pin)
  )
    throw failed();
  const ip = target[2].split(".").map(Number);
  if (
    ip.join(".") !== target[2] ||
    ip.some((n) => n > 255) ||
    !(
      ip[0] === 10 ||
      (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
      (ip[0] === 192 && ip[1] === 168)
    )
  )
    throw failed();
  return native;
}

function watch(module: NativeLan, handle: (event: LanEvent) => void): number {
  subscription ??= module.addListener("lanEvent", (event) => operations.get(event.id)?.(event));
  do {
    sequence = sequence === 0x7fffffff ? 1 : sequence + 1;
  } while (operations.has(sequence));
  operations.set(sequence, handle);
  return sequence;
}

function unwatch(id: number) {
  if (!operations.delete(id) || operations.size) return;
  const old = subscription;
  subscription = undefined;
  try {
    old?.remove();
  } catch {
    /* Native teardown must not block settlement. */
  }
}

export async function lanFetch(url: string, init: RequestInit, pin: string): Promise<Response> {
  const { signal, body, method = "GET" } = init;
  if (signal?.aborted) throw aborted();
  const module = checkedNative(url, pin, "https");
  // Current mobile endpoints send JSON text, not streams or binary uploads.
  if (body != null && typeof body !== "string") throw failed();
  let headers: Record<string, string>;
  try {
    headers = Object.fromEntries(new Headers(init.headers).entries());
  } catch {
    throw failed();
  }
  return new Promise((resolve, reject) => {
    let id: number | undefined;
    function finish() {
      if (id === undefined) return undefined;
      const active = id;
      id = undefined;
      signal?.removeEventListener("abort", abort);
      unwatch(active);
      return active;
    }
    function abort() {
      const active = finish();
      if (active === undefined) return;
      try {
        module.cancelRequest(active);
      } catch {
        /* Already torn down. */
      }
      reject(aborted());
    }
    try {
      id = watch(module, (event) => {
        if (event.type !== "response" && event.type !== "error") return;
        finish();
        try {
          if (event.type === "error") throw failed();
          const { status, headers, body } = event;
          if (status >= 300 && status < 400 && status !== 304) throw failed();
          resolve(
            new Response([204, 205, 304].includes(status) ? null : body, { status, headers }),
          );
        } catch {
          reject(failed());
        }
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();
      if (!module.startRequest(id, url, pin, method.toUpperCase(), headers, body ?? null)) {
        throw failed();
      }
    } catch {
      const active = finish();
      if (active !== undefined) {
        try {
          module.cancelRequest(active);
        } catch {
          /* Already torn down. */
        }
      }
      reject(failed());
    }
  });
}

type SocketEvent = {
  type: string;
  target: LanSocket;
  data?: string;
  code?: number;
  wasClean?: boolean;
  reason?: string;
};
type Listener = ((event: SocketEvent) => void) | { handleEvent(event: SocketEvent): void };

// Expo's DOM types describe WebSocket, but the LAN adapter intentionally only transports text.
class LanSocket {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly extensions = "";
  readonly protocol = "";
  binaryType = "blob";
  onopen: Listener | null = null;
  onmessage: Listener | null = null;
  onerror: Listener | null = null;
  onclose: Listener | null = null;
  #state = this.CONNECTING;
  #id?: number;
  #listeners = new Map<string, Map<Listener, boolean>>();

  get readyState() {
    return this.#state;
  }
  // The native transport does not expose OkHttp's pending byte count.
  get bufferedAmount() {
    return 0;
  }

  constructor(
    readonly url: string,
    private readonly module: NativeLan,
    headers: Record<string, string>,
    pin: string,
  ) {
    try {
      this.#id = watch(module, (event) => {
        if (event.type === "open" && this.#state === this.CONNECTING) {
          this.#state = this.OPEN;
          this.#emit("open", this.onopen);
        } else if (event.type === "message" && this.#state === this.OPEN) {
          this.#emit("message", this.onmessage, { data: event.text });
        } else if (event.type === "error") {
          this.#terminate(1006, true);
        } else if (event.type === "close") {
          this.#terminate(event.code);
        }
      });
      if (!module.startSocket(this.#id, url, pin, headers)) throw failed();
    } catch {
      if (this.#id !== undefined) {
        unwatch(this.#id);
        try {
          module.closeSocket(this.#id, 1000);
        } catch {
          /* Already torn down. */
        }
        this.#id = undefined;
      }
      throw failed();
    }
  }

  addEventListener(
    type: string,
    listener: Listener | null,
    options?: boolean | { once?: boolean },
  ) {
    if (!listener) return;
    let current = this.#listeners.get(type);
    if (!current) this.#listeners.set(type, (current = new Map()));
    if (!current.has(listener))
      current.set(listener, typeof options === "object" && !!options.once);
  }

  removeEventListener(type: string, listener: Listener | null) {
    if (listener) this.#listeners.get(type)?.delete(listener);
  }

  send(text: string) {
    if (this.#state === this.CONNECTING) throw new Error("LAN socket is connecting");
    if (this.#state !== this.OPEN || this.#id === undefined) return;
    if (typeof text !== "string") throw failed();
    try {
      if (this.module.sendText(this.#id, text)) return;
    } catch {
      /* Isolate native errors from callers. */
    }
    this.close();
    throw failed();
  }

  close(code = 1000, reason = "") {
    if (code !== 1000 && (!Number.isInteger(code) || code < 3000 || code > 4999)) throw failed();
    // Do not transmit or surface application-provided close reasons.
    if (reason) throw failed();
    if (this.#id === undefined || this.#state >= this.CLOSING) return;
    this.#state = this.CLOSING;
    try {
      this.module.closeSocket(this.#id, code);
    } catch {
      this.#terminate(1006, true);
    }
  }

  #terminate(code: number, error = false) {
    if (this.#id === undefined) return;
    unwatch(this.#id);
    this.#id = undefined;
    this.#state = this.CLOSED;
    if (error) this.#emit("error", this.onerror);
    this.#emit("close", this.onclose, { code, reason: "", wasClean: code !== 1006 });
    this.#listeners.clear();
  }

  #emit(type: string, property: Listener | null, fields?: Partial<SocketEvent>) {
    const event = { type, target: this, ...fields };
    const listeners = this.#listeners.get(type);
    const snapshot = [...(listeners ?? [])];
    const notify = (listener: Listener) => {
      try {
        if (typeof listener === "function") listener.call(this, event);
        else listener.handleEvent(event);
      } catch {
        /* An observer must not prevent close or other listeners. */
      }
    };
    if (property) notify(property);
    for (const [listener, once] of snapshot) {
      if (!listeners?.has(listener)) continue;
      if (once) listeners.delete(listener);
      notify(listener);
    }
  }
}

export function lanSocket(url: string, headers: Record<string, string>, pin: string): WebSocket {
  return new LanSocket(url, checkedNative(url, pin, "wss"), headers, pin) as unknown as WebSocket;
}
