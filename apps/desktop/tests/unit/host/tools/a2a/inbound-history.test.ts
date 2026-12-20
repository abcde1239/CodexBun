import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { inboundHistory } from "@host/workspace/resources/inboundHistory.ts";
import type { InboundActivity } from "@shared/conversation/externalAgents.ts";

let directory: string;
const project = "D:/private/team-project";

function row(n: number, state: InboundActivity["state"] = "working"): InboundActivity {
  return { id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`, startedAt: n, state };
}

function historyFile() {
  const [name] = readdirSync(directory);
  expect(name).toMatch(/^inbound-history\.v1-[a-f0-9]{64}\.json$/);
  return join(directory, name);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "codex-inbound-history-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("persists only whitelisted metadata within the supplied project scope", () => {
  const history = inboundHistory(directory);
  const completed = { ...row(1, "completed"), finishedAt: 2 };
  const enriched = {
    ...completed,
    token: "secret-token",
    peerId: "private-peer",
    text: "private prompt",
    answer: "private answer",
    failure: "execution" as const,
    workspacePath: project,
  };
  history.save(project, [enriched]);
  const file = historyFile();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([completed]);
  const restarted = inboundHistory(directory);
  expect(restarted.read(project)).toEqual([completed]);
  expect(restarted.read("D:/private/other-project")).toEqual([]);
  restarted.save("D:/private/other-project", [row(2, "rejected")]);
  expect(restarted.read(project)).toEqual([completed]);
  expect(readdirSync(directory)).toHaveLength(2);
});

test("restores every live state as interrupted without changing terminal records", () => {
  const history = inboundHistory(directory);
  const live = [row(3, "canceling"), row(2, "working"), row(1, "approval")];
  const terminal = ["timeout", "failed", "rejected", "canceled", "completed"].map(
    (state, index) => ({
      ...row(8 - index, state as InboundActivity["state"]),
      finishedAt: 10,
    }),
  );
  history.save(project, [...live, ...terminal]);
  expect(inboundHistory(directory).read(project)).toEqual([
    ...terminal,
    ...live.map((entry) => ({ ...entry, state: "interrupted" })),
  ]);
  expect(JSON.parse(readFileSync(historyFile(), "utf8"))).toContainEqual(live[0]);
});

test("merges snapshots, keeps the newest 64 tasks, and does not regress a terminal task", () => {
  const history = inboundHistory(directory);
  history.save(
    project,
    Array.from({ length: 64 }, (_, i) => row(i + 1)),
  );
  const completed = { ...row(64, "completed"), finishedAt: 70 };
  history.save(project, [row(65), completed, row(1)]);
  history.save(project, [row(64), row(65), { ...row(64, "failed"), finishedAt: 69 }]);
  const expected = [
    { ...row(65), state: "interrupted" },
    completed,
    ...Array.from({ length: 62 }, (_, i) => ({ ...row(63 - i), state: "interrupted" })),
  ];
  expect(history.read(project)).toEqual(expected);
  const sameStart = { ...row(66, "rejected"), startedAt: 2 };
  history.save(project, [sameStart]);
  expect(history.read(project)).toEqual([...expected.slice(0, -1), sameStart]);
  expect(JSON.parse(readFileSync(historyFile(), "utf8"))).toHaveLength(64);
  expect(readdirSync(directory)).toHaveLength(1);
});

test("rejects invalid fields at both the write and read boundary", () => {
  const history = inboundHistory(directory);
  const maxDate = 8_640_000_000_000_000;
  const valid = { ...row(9, "failed"), startedAt: maxDate, finishedAt: maxDate };
  const mixed = [
    { ...row(1), id: "------------------------------------" },
    { ...row(2), state: "secret-state" },
    { ...row(3), startedAt: "secret-start" },
    { ...row(4), finishedAt: "secret-end" },
    { ...row(5), startedAt: -1 },
    { ...row(6), finishedAt: 5 },
    { ...row(7), startedAt: 2 ** 53 },
    { ...row(8), startedAt: maxDate + 1 },
    { ...row(10), finishedAt: maxDate + 1 },
    null,
    { ...valid, extra: "never return or retain this" },
  ];
  history.save(project, mixed as InboundActivity[]);
  const file = historyFile();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([valid]);
  writeFileSync(file, JSON.stringify(mixed));
  expect(history.read(project)).toEqual([valid]);
  history.save(project, [valid]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([valid]);
});

test("fails closed on malformed, oversized and unwritable storage", () => {
  const history = inboundHistory(directory);
  history.save(project, [row(1)]);
  const file = historyFile();
  writeFileSync(file, "not-json");
  expect(history.read(project)).toEqual([]);
  writeFileSync(file, JSON.stringify([row(1)]) + " ".repeat(64 * 1024));
  expect(history.read(project)).toEqual([]);
  history.save(project, [row(2, "canceled")]);
  expect(history.read(project)).toEqual([row(2, "canceled")]);
  rmSync(file);
  mkdirSync(file);
  writeFileSync(join(file, "marker"), "preserve");
  expect(() => history.save(project, [row(3)])).not.toThrow();
  expect(history.read(project)).toEqual([]);
  expect(readFileSync(join(file, "marker"), "utf8")).toBe("preserve");
  expect(readdirSync(directory)).toHaveLength(1);
});
