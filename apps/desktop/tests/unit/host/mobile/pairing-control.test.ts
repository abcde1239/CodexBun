import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMobilePairingControl } from "@host/app/mobile/pairingControl.ts";

import { managedPairingModes } from "@host/app/mobile/managedPairingModes.ts";
import { mobileServiceEnvironment } from "@host/app/mobile/managedService.ts";
import { localPrivateLanAddresses } from "@host/app/mobile/lanAddress.ts";

const admin = "http://127.0.0.1:8792";
const key = "a".repeat(64);
const oldState = { available: true, bound: false, enabled: false, persistent: false };
const control = () => createMobilePairingControl({ CODEXBUN_MOBILE_BRIDGE_KEY: key });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("authenticated admin state carries the actual phone target and WebSocket probe outcome", async () => {
  const state = {
    ...oldState,
    localOrigin: "http://127.0.0.1:65535",
    origin: "https://host.example.test",
    tunnel: { status: "websocketUnavailable", checkedAt: 100 },
  };
  const fetch = vi.fn(async () => Response.json(state));
  vi.stubGlobal("fetch", fetch);
  await expect(control().state(true)).resolves.toEqual(state);
  expect(fetch).toHaveBeenCalledWith(
    `${admin}/v1/admin/state`,
    expect.objectContaining({
      headers: { authorization: `Bearer ${key}`, "x-codexbun-check-tunnel": "1" },
      redirect: "error",
    }),
  );
});

test.each([
  undefined,
  null,
  8792,
  "http://127.0.0.1",
  "http://127.0.0.1:0",
  "http://127.0.0.1:65536",
  "http://127.0.0.1:0080",
  "http://127.0.0.1:80\n",
  "https://127.0.0.1:80",
  "http://localhost:80",
  "http://127.0.0.2:80",
  "http://[::1]:80",
  "http://127.0.0.1:80/",
  "http://127.0.0.1:80/a",
  "http://127.0.0.1:80?x",
  "http://127.0.0.1:80#x",
  "http://u@127.0.0.1:80",
  "https://attacker.invalid",
])("falls back to old admin state without inventing a target (%j)", async (localOrigin) => {
  vi.stubGlobal("fetch", async () => Response.json({ ...oldState, localOrigin }));
  await expect(control().state()).resolves.toEqual(oldState);
});

test("applies the same target validation to origin, permission and persistence responses", async () => {
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ ...oldState, localOrigin: "http://127.0.0.1:80" }),
    )
    .mockImplementationOnce(async () =>
      Response.json({ ...oldState, localOrigin: "http://127.0.0.1:80/" }),
    )
    .mockImplementationOnce(async () => Response.json(oldState));
  vi.stubGlobal("fetch", fetch);
  const pairing = control();
  const origin = "https://host.example.test:8443";
  await expect(pairing.setOrigin(origin)).resolves.toEqual({
    ...oldState,
    localOrigin: "http://127.0.0.1:80",
  });
  await expect(
    pairing.setPermission({ bindingId: "id", permission: "readProjects", enabled: false }),
  ).resolves.toEqual(oldState);
  await expect(pairing.setPersistent(true)).resolves.toEqual(oldState);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    `${admin}/v1/admin/origin`,
    expect.objectContaining({ body: JSON.stringify({ origin }) }),
  );
});

const address = "192.168.42.7";
const fixedState = { ...oldState, origin: "https://fixed.example.test", persistent: true };
const lanState = { ...oldState, origin: `https://${address}:49152`, lan: true, instanceId: "lan" };
const startLan = { action: "start", address } as const;

function setup(missingCloudflared = false) {
  const env = {
    CODEXBUN_MOBILE_BRIDGE_KEY: key,
    MOBILE_PUBLIC_ORIGIN: fixedState.origin,
    MOBILE_PAIR_PORT: "8790",
    MOBILE_QUICK_TUNNEL: missingCloudflared ? "session" : "0",
    Mobile_Lan_Address: "10.0.0.2",
  };
  const addresses = vi.fn(() => [address]);
  const children: {
    exit(): void;
    ready: () => Promise<boolean>;
    close: () => Promise<"confirmed" | "unconfirmed">;
  }[] = [];
  const startService = vi.fn((childEnv: NodeJS.ProcessEnv) => {
    let exit!: () => void;
    const closed = new Promise<null>((resolve) => {
      exit = () => resolve(null);
    });
    const child = {
      exit,
      ready: vi.fn(async () => true),
      close: vi.fn(async (): Promise<"confirmed" | "unconfirmed"> => {
        exit();
        return "confirmed";
      }),
    };
    children.push(child);
    return {
      ...child,
      status: () => (missingCloudflared ? "startup failed" : undefined),
      retryInfo: () => ({ retryAt: undefined, missing: missingCloudflared }),
      lanExit: childEnv.MOBILE_LAN_ADDRESS ? closed : undefined,
      stopped: closed.then(() => undefined),
    };
  });
  const modes = managedPairingModes(env, "fake-entry", { addresses, startService });
  const pairing = createMobilePairingControl(env, modes.status, modes);
  modes.start();
  const fetch = vi.fn(async () => Response.json(modes.lanAddress() ? lanState : fixedState));
  vi.stubGlobal("fetch", fetch);
  return { modes, startService, addresses, pairing, children, fetch };
}

test("reports missing cloudflared without offering controls for an environment-managed tunnel", async () => {
  const { pairing, fetch } = setup(true);
  const state = await pairing.state();
  expect(state.startupFailure).toBe("cloudflaredUnavailable");
  expect(state.quickTunnel).toBeUndefined();
  expect(state.detail).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

test("filters NICs through protocol rules and strips inherited LAN from the managed environment", () => {
  vi.stubEnv("MOBILE_LAN_ADDRESS", address);
  expect(
    Object.keys(mobileServiceEnvironment(key)).some((name) => /^MOBILE_LAN_ADDRESS$/i.test(name)),
  ).toBe(false);
  const addresses = [
    "127.0.0.1",
    "169.254.1.2",
    "172.31.1.1",
    "172.32.1.1",
    address,
    address,
    "192.168.1.03",
    "fe80::1",
    "10.0.0.1",
  ];
  expect(
    localPrivateLanAddresses(() => ({
      fixture: addresses.map((address) => ({
        address,
        internal: address === "10.0.0.1",
        netmask: "",
        family: "IPv4",
        mac: "",
        cidr: null,
      })),
    })),
  ).toEqual(["172.31.1.1", address]);
});

test("switches only on explicit local selection and restores fixed configuration after confirmed stop", async () => {
  const { modes, startService, pairing, children, fetch } = setup();
  const initial = startService.mock.calls[0][0];
  expect(initial).not.toHaveProperty("Mobile_Lan_Address");
  await expect(pairing.state()).resolves.toMatchObject({
    ...fixedState,
    lanControl: { active: false, addresses: [address] },
  });
  await expect(pairing.changeLan({ action: "start", address: "192.168.42.8" })).rejects.toThrow();
  expect(children).toHaveLength(1);
  await pairing.changeLan(startLan);
  expect(children[0].close).toHaveBeenCalledOnce();
  expect(startService.mock.calls[1][0]).toEqual({
    CODEXBUN_MOBILE_BRIDGE_KEY: key,
    MOBILE_LAN_ADDRESS: address,
    MOBILE_PAIR_PORT: "0",
  });
  await expect(pairing.state(true)).resolves.toMatchObject({
    ...lanState,
    lanControl: { active: true },
  });
  const authenticatedLanGet = expect.objectContaining({
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
  });
  expect(fetch).toHaveBeenNthCalledWith(2, `${admin}/v1/admin/state`, authenticatedLanGet);
  expect(fetch).toHaveBeenNthCalledWith(3, `${admin}/v1/admin/state`, authenticatedLanGet);
  await expect(pairing.setPersistent(true)).rejects.toThrow();
  await expect(pairing.setOrigin("https://another.example.test")).rejects.toThrow();
  await expect(pairing.changeQuickTunnel("start")).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
  await pairing.changeLan({ action: "stop" });
  expect(startService.mock.calls[2][0]).toEqual(initial);
  await expect(pairing.state()).resolves.not.toHaveProperty("lan");
  await pairing.changeQuickTunnel("start");
  await expect(pairing.changeLan(startLan)).rejects.toThrow();
  expect(modes.info()?.active).toBe(true);
  await modes.close();
});

test.each([
  fixedState,
  { ...lanState, origin: "https://192.168.42.8:49152" },
  { ...lanState, persistent: true },
  { ...lanState, localOrigin: "http://127.0.0.1:8790" },
  { ...lanState, tunnel: { status: "reachable", checkedAt: 1 } },
])(
  "rolls back when authenticated readiness does not match the requested private endpoint (%j)",
  async (state) => {
    const { pairing, startService, children, fetch, modes } = setup();
    fetch.mockResolvedValueOnce(Response.json(state));
    await expect(pairing.changeLan(startLan)).rejects.toThrow();
    expect(children[1].close).toHaveBeenCalledOnce();
    expect(startService.mock.calls[2][0]).toEqual(startService.mock.calls[0][0]);
    await expect(pairing.state()).resolves.toMatchObject({
      ...fixedState,
      lanControl: { active: false },
    });
    await modes.close();
  },
);

test("drops stale LAN state on child exit and automatically restores fixed without restarting LAN", async () => {
  const { modes, children, startService, fetch, pairing } = setup();
  await pairing.changeLan(startLan);
  let finish!: (res: Response) => void;
  fetch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const stale = pairing.state();
  children[1].exit();
  await Promise.resolve();
  expect(startService.mock.calls[2][0]).toEqual(startService.mock.calls[0][0]);
  finish(Response.json(lanState));
  await expect(stale).resolves.toMatchObject({ available: false, lanControl: { active: false } });
  await expect(pairing.state()).resolves.toMatchObject({
    ...fixedState,
    lanControl: { active: false },
  });
  await pairing.changeLan(startLan);
  await modes.close();
  expect(startService).toHaveBeenCalledTimes(4);
});

test("checks that the NIC is still assigned after fixed child drainage", async () => {
  const { modes, pairing, addresses, startService, fetch } = setup();
  addresses.mockReturnValueOnce([address]).mockReturnValueOnce([]);
  await expect(pairing.changeLan(startLan)).rejects.toThrow("网卡地址已变更");
  expect(fetch).not.toHaveBeenCalled();
  expect(startService.mock.calls[1][0]).toEqual(startService.mock.calls[0][0]);
  await modes.close();
});

test("does not start fixed or issue QR while failed LAN is still unconfirmed, then restores on actual close", async () => {
  const { modes, pairing, startService, children, fetch } = setup();
  fetch.mockImplementationOnce(async () => {
    vi.mocked(children[1].close).mockResolvedValueOnce("unconfirmed");
    return Response.json(fixedState);
  });
  await expect(pairing.changeLan(startLan)).rejects.toThrow("未确认配对服务退出");
  expect(startService).toHaveBeenCalledTimes(2);
  await expect(pairing.state()).resolves.toMatchObject({
    available: false,
    lanControl: { active: true },
  });
  await expect(pairing.invite()).rejects.toThrow();
  children[1].exit();
  await Promise.resolve();
  await expect(pairing.state()).resolves.toMatchObject({
    ...fixedState,
    lanControl: { active: false },
  });
  await modes.close();
});
