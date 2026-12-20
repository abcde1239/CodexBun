// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { lanPairingKind, readBinding } from "@codexbun/mobile-protocol/pairing";
import App from "../../src/app/App";
import { pairingMessages } from "../../src/features/pairing/pairing";
import { readPendingPairing, type PendingPairing } from "../../src/features/pairing/pendingPairing";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
const { act } = desktop.react;
const fixture = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  write: vi.fn(async (key: string, value: string) => {
    fixture.disk.set(key, value);
  }),
  remove: vi.fn(async (key: string) => fixture.disk.delete(key)),
  disableNotifications: vi.fn(async (_owner: { origin: string; token: string }) => {}),
  lanAvailable: vi.fn<() => boolean>(),
  lanFetch: vi.fn<(url: string, options: RequestInit, pin: string) => Promise<Response>>(),
  lanSocket: vi.fn(),
  scan: undefined as ((result: { data: string }) => void) | undefined,
}));
vi.mock("../../src/platform/lan/lanClient", () => ({
  lanAvailable: fixture.lanAvailable,
  lanFetch: fixture.lanFetch,
  lanSocket: fixture.lanSocket,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => fixture.disk.get(key) ?? null,
  setItemAsync: fixture.write,
  deleteItemAsync: fixture.remove,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  Alert: {},
  Appearance: { setColorScheme() {} },
  Linking: {},
  Image: () => null,
  StatusBar: () => null,
  StyleSheet: { create: (s: unknown) => s },
  View: ({ children }: { children: ReactNode }) => children,
  ScrollView: ({ children }: { children: ReactNode }) => children,
  Text: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("expo-camera", () => ({
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: typeof fixture.scan }) => {
    fixture.scan = onBarcodeScanned;
    return null;
  },
  useCameraPermissions: () => [{ granted: true }],
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaProvider: "div", SafeAreaView: "div" }));
vi.mock("../../src/shared/ui/MotionPreferences", () => ({
  MotionPreferences: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  Action: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
  Header: () => null,
  SettingSwitch: () => null,
  usePalette: () => ({}),
}));
vi.mock("../../src/features/settings/SettingsCenter", () => ({
  SettingsCenter: ({
    device,
    deviceSummary,
    navigate,
    page,
  }: {
    device: ReactNode;
    deviceSummary?: string;
    navigate: (page: "device") => void;
    page: string;
  }) =>
    page === "overview" ? (
      <>
        <span data-device-summary>{deviceSummary}</span>
        <button onClick={() => navigate("device")}>Open device</button>
      </>
    ) : (
      device
    ),
}));
vi.mock("../../src/shared/ui/LoadingSkeleton", () => ({ LoadingSkeleton: () => null }));
vi.mock("../../src/features/projects/Projects", () => ({
  Projects: ({ connected, settings }: { connected: boolean; settings: () => void }) => (
    <>
      <span data-connected={connected}>Bound projects</span>
      <button onClick={settings}>Open settings</button>
    </>
  ),
}));
vi.mock("../../src/platform/notifications/systemNotifications", async () => {
  const { notificationMessagesFor } =
    await import("../../src/platform/notifications/notifications");
  return {
    bindingSlot: "codexbun.binding.v1",
    disableNotifications: fixture.disableNotifications,
    supported: false,
    backgroundNotificationAvailability: async () => "unsupported",
    notificationsEnabled: async () => false,
    notificationsMessages: notificationMessagesFor(false),
  };
});

const slot = "codexbun.binding.v1";
const origin = "https://desktop.example";
const invite = "I".repeat(43);
const ticket = "T".repeat(43);
const recovery = "R".repeat(43);
const token = "B".repeat(43);
const short = "123456";
const binding = { origin, token };
const saved = () => fixture.disk.get(slot) ?? null;
const pending = (until = Date.now() + 60000): PendingPairing => ({
  kind: "pending",
  origin,
  ticket,
  recovery,
  short,
  until,
});
const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);
const refusal = () => json({}, { status: 403, headers: { "x-codexbun-instance": "relay-a" } });
const hostStatus = () => json({ host: "Office" });
const pickup = () => json({ status: "bound", token, host: "Office" });
const fetchRelay = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
let root: ReturnType<typeof desktop.dom.createRoot> | undefined;
let container: HTMLElement;
async function launch() {
  root = desktop.dom.createRoot(container);
  await act(async () => root?.render(<App />));
}
async function stop() {
  await act(async () => root?.unmount());
  root = undefined;
}
async function press(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === label,
  );
  expect(button).toBeDefined();
  await act(async () => button?.click());
}
async function claim() {
  await press(pairingMessages.scanToConnect);
  await act(async () =>
    fixture.scan?.({ data: JSON.stringify({ kind: "codexbun-pair-v1", origin, invite }) }),
  );
  await press(pairingMessages.requestBinding);
}
beforeEach(() => {
  fixture.disk.clear();
  fixture.lanAvailable.mockReset().mockReturnValue(false);
  fixture.lanFetch.mockReset();
  fixture.lanSocket.mockReset();
  fetchRelay.mockReset();
  fixture.write.mockClear();
  fixture.remove.mockClear();
  fixture.disableNotifications.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchRelay);
  vi.stubGlobal("require", () => 0);
});
afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  container.remove();
});

test("persists the recovery proof before pickup and resumes the same ticket after a process interruption", async () => {
  let releaseHost: (response: Response) => void = () => {};
  const pausedHost = new Promise<Response>((resolve) => {
    releaseHost = resolve;
  });
  fetchRelay.mockImplementation(async (url, options) => {
    if (url.endsWith("/claim")) {
      expect(options.body).toBe(JSON.stringify({ invite, recoverPickup: true }));
      return json({ ticket, short, recovery });
    }
    if (url.endsWith("/poll")) {
      expect(new Headers(options.headers).get("authorization")).toBe(`Bearer ${ticket}`);
      expect(new Headers(options.headers).get("x-codexbun-pickup")).toBe(recovery);
      expect(readPendingPairing(saved())).toMatchObject({ origin, ticket, recovery, short });
      expect(readBinding(saved())).toBeNull();
      return pickup();
    }
    expect(url).toBe(`${origin}/v1/host`);
    expect(new Headers(options.headers).get("authorization")).toBe(`Bearer ${token}`);
    return fetchRelay.mock.calls.filter(([target]) => target.endsWith("/host")).length === 1
      ? pausedHost
      : hostStatus();
  });
  await launch();
  await claim();
  expect(fetchRelay.mock.calls.map(([url]) => url)).toEqual([
    `${origin}/v1/claim`,
    `${origin}/v1/poll`,
    `${origin}/v1/host`,
  ]);
  await stop();
  await act(async () => releaseHost(hostStatus()));
  expect(readBinding(saved())).toBeNull();
  await launch();
  expect(readBinding(saved())).toEqual(binding);
  expect(readPendingPairing(saved())).toBeNull();
  expect(container.textContent).toContain("Bound projects");
  expect(fetchRelay.mock.calls.filter(([url]) => url.endsWith("/claim"))).toHaveLength(1);
  expect(fetchRelay.mock.calls.filter(([url]) => url.endsWith("/poll"))).toHaveLength(2);
});

test("discards an expired proof without contacting the relay", async () => {
  fixture.disk.set(slot, JSON.stringify(pending(Date.now() - 1)));
  await launch();
  expect(fetchRelay).not.toHaveBeenCalled();
  expect(saved()).toBeNull();
  expect(container.textContent).toContain(pairingMessages.invitationExpired);
});

test("discards a revoked proof and does not restore it on the next launch", async () => {
  fixture.disk.set(slot, JSON.stringify(pending()));
  fetchRelay.mockImplementation(async () => refusal());
  await launch();
  expect(fetchRelay.mock.calls.map(([url]) => url)).toEqual([`${origin}/v1/poll`]);
  expect(saved()).toBeNull();
  await stop();
  await launch();
  expect(fetchRelay).toHaveBeenCalledOnce();
});

test("exiting clears the proof even when a pickup is already in flight", async () => {
  fixture.disk.set(slot, JSON.stringify(pending()));
  let releasePoll: (response: Response) => void = () => {};
  fetchRelay.mockImplementation(
    () =>
      new Promise((resolve) => {
        releasePoll = resolve;
      }),
  );
  await launch();
  await press(pairingMessages.exitPairing);
  await act(async () => releasePoll(pickup()));
  expect(fetchRelay.mock.calls.map(([url]) => url)).toEqual([`${origin}/v1/poll`]);
  expect(saved()).toBeNull();
});

test("does not start a recoverable pickup if the proof could not be saved", async () => {
  fixture.write.mockRejectedValueOnce(new Error("SecureStore unavailable"));
  fetchRelay.mockResolvedValueOnce(json({ ticket, short, recovery }));
  await launch();
  await claim();
  expect(fetchRelay.mock.calls.map(([url]) => url)).toEqual([`${origin}/v1/claim`]);
  expect(saved()).toBeNull();
  expect(container.textContent).toContain(pairingMessages.actionFailed);
});

test("a legacy service can still complete a single-use pickup", async () => {
  fetchRelay.mockImplementation(async (url, options) => {
    if (url.endsWith("/claim")) return json({ ticket, short });
    if (url.endsWith("/poll")) {
      expect(new Headers(options.headers).get("x-codexbun-pickup")).toBeNull();
      expect(saved()).toBeNull();
      return pickup();
    }
    return hostStatus();
  });
  await launch();
  await claim();
  expect(readBinding(saved())).toEqual(binding);
  expect(fetchRelay.mock.calls.filter(([url]) => url.endsWith("/poll"))).toHaveLength(1);
});

test("private HTTPS stays usable while realtime recovers and only confirmed revocation removes the binding", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.9);
  const privateBinding = { origin: "https://192.168.20.8:8443", token };
  fixture.disk.set(slot, JSON.stringify(privateBinding));
  const sockets: Socket[] = [];
  class Socket {
    constructor(
      readonly url: string,
      _: null,
      readonly options: { headers: Record<string, string> },
    ) {
      sockets.push(this);
    }
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    onclose?: () => void;
    close = vi.fn();
  }
  vi.stubGlobal("WebSocket", Socket);
  let response = () => json({ host: "Office", hostStream: true });
  fetchRelay.mockImplementation(async (url, options) => {
    expect(url).toBe(privateBinding.origin + "/v1/host");
    const headers = new Headers(options.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(headers.get("origin")).toBeNull();
    return response();
  });
  const connected = () =>
    container.querySelector("[data-connected]")?.getAttribute("data-connected");
  const recovering = "实时连接恢复中";
  const expectStatus = (status: string) => {
    expect(container.textContent).toContain(status);
    expect(container.textContent).not.toContain(
      status === recovering ? pairingMessages.connected : recovering,
    );
  };
  const elapsed = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  try {
    await launch();
    expect(sockets[0]).toMatchObject({
      url: "wss://192.168.20.8:8443/v1/host/live",
      options: { headers: { Origin: privateBinding.origin, Authorization: `Bearer ${token}` } },
    });
    expect(connected()).toBe("true");
    await press("Open settings");
    expect(container.querySelector("[data-device-summary]")?.textContent).toBe(
      pairingMessages.desktopStatus("Office", recovering),
    );
    await press("Open device");
    expectStatus(recovering);
    await act(async () => {
      sockets[0].onerror?.();
      sockets[0].onclose?.();
    });
    expect(connected()).toBe("true");
    expectStatus(recovering);
    await elapsed(1000);
    expect(fetchRelay).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
    expect(connected()).toBe("true");
    expectStatus(recovering);
    await act(async () => sockets[1].onmessage?.({ data: JSON.stringify({ host: "" }) }));
    expectStatus(recovering);
    await elapsed(2000);
    expect(sockets).toHaveLength(3);
    expectStatus(recovering);
    await act(async () => sockets[2].onmessage?.({ data: JSON.stringify({ host: "Office" }) }));
    expectStatus(pairingMessages.connected);
    await elapsed(10000);
    expect(sockets).toHaveLength(3);
    expectStatus(pairingMessages.connected);

    await act(async () => sockets[2].onclose?.());
    expect(connected()).toBe("true");
    expectStatus(recovering);
    await elapsed(1000);
    expect(sockets).toHaveLength(4);
    expect(connected()).toBe("true");
    expectStatus(recovering);
    await act(async () => sockets[3].onerror?.());
    await elapsed(2000);
    expect(sockets).toHaveLength(5);
    expect(connected()).toBe("true");
    expectStatus(recovering);

    await act(async () => sockets[4].onmessage?.({ data: JSON.stringify({ host: "Office" }) }));
    expectStatus(pairingMessages.connected);
    await act(async () => sockets[4].onclose?.());
    await elapsed(1000);
    expect(sockets).toHaveLength(6);
    expectStatus(recovering);

    // An older relay can drop hostStream. Its former socket is no longer a presence source.
    response = hostStatus;
    await elapsed(10000);
    expect(sockets[5].close).toHaveBeenCalledOnce();
    await act(async () => sockets[5].onclose?.());
    expect(connected()).toBe("true");
    expectStatus(pairingMessages.connected);
    response = () => json({}, { status: 403 });
    await elapsed(10000);
    expect(connected()).toBe("false");
    expectStatus(pairingMessages.waitingForDesktop);
    expect(readBinding(saved())).toEqual(privateBinding);

    // Confirm revocation twice against a single instance. A failed SecureStore delete is retryable.
    response = refusal;
    await elapsed(1000);
    expect(readBinding(saved())).toEqual(privateBinding);
    response = () => json({}, { status: 403, headers: { "x-codexbun-instance": "relay-b" } });
    await elapsed(1000);
    expect(readBinding(saved())).toEqual(privateBinding);
    fixture.remove.mockRejectedValueOnce(new Error("SecureStore temporarily inaccessible"));
    await elapsed(1000);
    expect(readBinding(saved())).toEqual(privateBinding);
    expect(fixture.disableNotifications).not.toHaveBeenCalled();
    await elapsed(2000);
    expect(saved()).toBeNull();
    expect(fixture.disableNotifications).toHaveBeenCalledExactlyOnceWith(privateBinding);
    expect(connected()).toBeUndefined();
  } finally {
    await stop();
    vi.useRealTimers();
  }
});

const lanOrigin = "https://192.168.65.8:443";
const lanPin = "a1".repeat(32);
const lanBinding = { origin: lanOrigin, lanPin, token };
const lanProof = () => ({ ...pending(), origin: lanOrigin, lanPin });
const scanLan = async (pin: string = lanPin) =>
  act(async () =>
    fixture.scan?.({
      data: JSON.stringify({ kind: lanPairingKind, origin: lanOrigin, invite, lanPin: pin }),
    }),
  );

test("pins the claim, resets nothing on interrupted pickup, then pins the resumed binding and presence", async () => {
  fixture.lanAvailable.mockReturnValue(true);
  let releaseHost: (response: Response) => void = () => {};
  const pausedHost = new Promise<Response>((resolve) => {
    releaseHost = resolve;
  });
  const socket = {
    close: vi.fn(),
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
  };
  fixture.lanSocket.mockReturnValue(socket);
  const genericSocket = vi.fn();
  vi.stubGlobal("WebSocket", genericSocket);
  let firstHost = true;
  fixture.lanFetch.mockImplementation(async (url, options, pin) => {
    expect(pin).toBe(lanPin);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.redirect).toBe("error");
    const headers = new Headers(options.headers);
    if (url === `${lanOrigin}/v1/claim`) {
      expect(options.body).toBe(JSON.stringify({ invite, recoverPickup: true }));
      expect(headers.has("authorization")).toBe(false);
      return json({ ticket, short, recovery });
    }
    if (url === `${lanOrigin}/v1/poll`) {
      expect(headers.get("authorization")).toBe(`Bearer ${ticket}`);
      expect(headers.get("x-codexbun-pickup")).toBe(recovery);
      expect(readPendingPairing(saved())).toMatchObject({
        origin: lanOrigin,
        lanPin,
        ticket,
        recovery,
      });
      return pickup();
    }
    expect(url).toBe(`${lanOrigin}/v1/host`);
    expect(headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(headers.has("x-codexbun-pickup")).toBe(false);
    if (firstHost) {
      firstHost = false;
      return pausedHost;
    }
    return json({ host: "Office", hostStream: true });
  });
  await launch();
  await press(pairingMessages.scanToConnect);
  await scanLan(lanPin.toUpperCase());
  expect(container.textContent).toContain(pairingMessages.invalidPairingCode);
  expect(fixture.lanFetch).not.toHaveBeenCalled();
  await scanLan();
  await press(pairingMessages.requestBinding);
  expect(readPendingPairing(saved())?.lanPin).toBe(lanPin);
  await stop();
  await act(async () => releaseHost(hostStatus()));
  expect(readBinding(saved())).toBeNull();
  await launch();
  expect(readBinding(saved())).toEqual(lanBinding);
  expect(fixture.lanFetch.mock.calls.map(([url]) => url.replace(lanOrigin, ""))).toEqual([
    "/v1/claim",
    "/v1/poll",
    "/v1/host",
    "/v1/poll",
    "/v1/host",
    "/v1/host",
  ]);
  expect(fetchRelay).not.toHaveBeenCalled();
  expect(genericSocket).not.toHaveBeenCalled();
  expect(fixture.lanSocket).toHaveBeenCalledExactlyOnceWith(
    "wss://192.168.65.8:443/v1/host/live",
    expect.objectContaining({ Origin: lanOrigin, Authorization: `Bearer ${token}` }),
    lanPin,
  );
  await act(async () => socket.onmessage?.({ data: JSON.stringify({ host: "Office" }) }));
  await press("Open settings");
  expect(container.querySelector("[data-device-summary]")?.textContent).toBe(
    pairingMessages.desktopStatus("Office", pairingMessages.connected),
  );
});

test("a client without the LAN module shows an upgrade hint and never dispatches the pin or credentials", async () => {
  await launch();
  await press(pairingMessages.scanToConnect);
  await scanLan();
  expect(container.textContent).toContain(pairingMessages.lanUpgradeRequired);
  expect(container.textContent).not.toContain(pairingMessages.requestBinding);
  expect(saved()).toBeNull();
  await stop();

  const proof = lanProof();
  fixture.disk.set(slot, JSON.stringify(proof));
  await launch();
  expect(container.textContent).toContain(pairingMessages.lanUpgradeRequired);
  expect(readPendingPairing(saved())).toEqual(proof);
  await stop();

  fixture.disk.set(slot, JSON.stringify(lanBinding));
  await launch();
  expect(container.textContent).toContain(pairingMessages.lanUpgradeRequired);
  expect(readBinding(saved())).toEqual(lanBinding);
  expect(fetchRelay).not.toHaveBeenCalled();
  expect(fixture.lanFetch).not.toHaveBeenCalled();
  expect(fixture.lanSocket).not.toHaveBeenCalled();
});

test("a confirmed refusal cannot remove a replacement pinned binding at the same origin", async () => {
  vi.useFakeTimers();
  try {
    const replacement = { ...lanBinding, lanPin: "b1".repeat(32) };
    fixture.lanAvailable.mockReturnValue(true);
    fixture.lanFetch.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(refusal());
    fixture.disk.set(slot, JSON.stringify(lanBinding));
    await launch();
    fixture.disk.set(slot, JSON.stringify(replacement));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(fixture.lanFetch.mock.calls.map(([, , pin]) => pin)).toEqual([lanPin, lanPin]);
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(readBinding(saved())).toEqual(replacement);
    await stop();
    fixture.lanFetch.mockResolvedValueOnce(hostStatus());
    await launch();
    expect(fixture.lanFetch).toHaveBeenLastCalledWith(
      `${lanOrigin}/v1/host`,
      expect.objectContaining({ redirect: "error" }),
      replacement.lanPin,
    );
    expect(fetchRelay).not.toHaveBeenCalled();
  } finally {
    await stop();
    vi.useRealTimers();
  }
});
