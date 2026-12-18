// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { readBinding } from "@codexbun/mobile-protocol/pairing";
import App from "../../native/App";
import { pairingMessages } from "../../native/messages/pairing";
import { readPendingPairing, type PendingPairing } from "../../native/pendingPairing";

type Root = { render: (node: ReactNode) => void; unmount: () => void };
const desktop = await vi.hoisted(async () => ({
  react: await vi.importActual<typeof import("react")>(
    "../../../desktop/node_modules/react/index.js",
  ),
  dom: await vi.importActual<{ createRoot: (host: HTMLElement) => Root }>(
    "../../../desktop/node_modules/react-dom/client.js",
  ),
}));
vi.mock("react", () => desktop.react);
const { act } = desktop.react;
const fixture = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  write: vi.fn(async (key: string, value: string) => {
    fixture.disk.set(key, value);
  }),
  scan: undefined as ((result: { data: string }) => void) | undefined,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => fixture.disk.get(key) ?? null,
  setItemAsync: fixture.write,
  deleteItemAsync: async (key: string) => fixture.disk.delete(key),
}));
vi.mock("react-native", () => ({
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
vi.mock("../../native/MotionPreferences", () => ({
  MotionPreferences: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../native/Controls", () => ({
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
vi.mock("../../native/SettingsCenter", () => ({
  SettingsCenter: ({ device }: { device: ReactNode }) => device,
}));
vi.mock("../../native/LoadingSkeleton", () => ({ LoadingSkeleton: () => null }));
vi.mock("../../native/Projects", () => ({ Projects: () => <span>Bound projects</span> }));
vi.mock("../../native/systemNotifications", () => ({
  bindingSlot: "codexbun.binding.v1",
  supported: false,
  backgroundNotificationAvailability: async () => false,
  notificationsEnabled: async () => false,
}));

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
let root: Root | undefined;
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
  fetchRelay.mockReset();
  fixture.write.mockClear();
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
