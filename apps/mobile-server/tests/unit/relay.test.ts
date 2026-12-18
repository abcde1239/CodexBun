import { describe, expect, it } from "vite-plus/test";
import { createRelay } from "../../src/relay.ts";
const s = {
  shareId: "1a000000-1000-4000-8000-000000000000",
  state: "running",
  revision: 1,
  updatedAt: 1,
  device: "PC",
  task: "demo",
};
describe("single-share relay", () => {
  it("retains latest state and separates liveness, revision, terminal and grant boundaries", () => {
    let time = 1000;
    const r = createRelay(() => time),
      send = (overrides = {}) => r.receive(JSON.stringify({ ...s, ...overrides }));
    expect(r.view()).toEqual({ snapshot: null, online: false, lastSeenAt: null });
    expect(send({ prompt: "private" })).toBe(false);
    expect(send({ state: "anything" })).toBe(false);
    expect(send()).toBe(true);
    time += 30001;
    expect(r.view().online).toBe(false);
    expect(send()).toBe(true);
    expect(r.view()).toMatchObject({ online: true, lastSeenAt: time, snapshot: { updatedAt: 1 } });
    expect(send({ state: "awaitingApproval" })).toBe(false);
    expect(send({ revision: 2, state: "completed" })).toBe(true);
    r.disconnect();
    time++;
    expect(send()).toBe(true);
    expect(r.view()).toMatchObject({
      online: false,
      lastSeenAt: time - 1,
      snapshot: { state: "completed", revision: 2 },
    });
    expect(send({ revision: 3 })).toBe(false);
    expect(send({ shareId: crypto.randomUUID() })).toBe(false);
  });
});
