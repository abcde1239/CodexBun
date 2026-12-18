import { parkedHistoryBytes } from "@renderer/features/threads/state/parkedHistory";
import { expect, test } from "vite-plus/test";
import {
  MAX_KEEP_ALIVE_ROUTES,
  trimKeepAliveRoutes,
  trimParkedHistory,
  type ChatRoute,
} from "@renderer/features/home/components/Home";

const route = (id: number): ChatRoute => ({
  id,
  path: `project-${id}`,
  threadId: `thread-${id}`,
  keepAlive: true,
  lastUsed: id,
  retained: false,
});

test("evicts the oldest idle route while preserving active and busy routes", () => {
  const routes = Array.from({ length: MAX_KEEP_ALIVE_ROUTES + 1 }, (_, index) => route(index + 1));
  expect(trimKeepAliveRoutes(routes, routes.at(-1)!.id)).toEqual(routes.slice(1));

  const protectedRoutes = routes.map((entry, index) =>
    index === 1 ? { ...entry, retained: true } : entry,
  );
  expect(trimKeepAliveRoutes(protectedRoutes, protectedRoutes[0]!.id)).toEqual([
    ...protectedRoutes.slice(0, 2),
    ...protectedRoutes.slice(3),
  ]);
});

test("budgets idle history by recency without evicting active, busy or provisional editors", () => {
  const mib = 1024 * 1024;
  const sized = (id: number, mb: number) => ({ ...route(id), parkedBytes: mb * mib });
  const entries = [
    sized(1, 3),
    sized(2, 18),
    sized(3, 16),
    sized(4, 30),
    { ...sized(5, 40), retained: true },
    { ...sized(6, 40), pendingText: "draft" },
    sized(7, 40),
  ];
  const kept = trimParkedHistory(entries, 7);
  expect(kept.map((row) => row.id)).toEqual([1, 3, 5, 6, 7]);
  expect(trimParkedHistory(kept, 7)).toBe(kept);
  expect(entries).toHaveLength(7);
});

test("accounts for prompt images, follow-ups, tool output and generated content without serializing", () => {
  const bytes = parkedHistoryBytes([
    {
      requestId: "one",
      prompt: "a",
      status: "completed",
      approvals: [],
      closedApprovalKeys: [],
      imageAttachments: [{ name: "img", index: 0, url: "x".repeat(1000) }],
      followUps: [
        {
          id: "f",
          prompt: "b",
          imageCount: 1,
          imageAttachments: [{ name: "img", index: 0, url: "abc" }],
        },
      ],
      items: [
        {
          kind: "command",
          itemId: "c",
          command: "ls",
          cwd: ".",
          status: "completed",
          output: "z".repeat(5000),
          exitCode: 0,
          final: true,
        },
        {
          kind: "generatedArtifact",
          itemId: "i",
          final: true,
          artifact: {
            type: "generatedArtifact",
            threadId: "t",
            turnId: "1",
            itemId: "i",
            filename: "image.png",
            width: 1,
            height: 1,
            base64: "abcd",
          },
        },
      ],
    },
  ]);
  expect(bytes).toBe(2 * (1 + 1000 + 1 + 3 + 2 + 5000 + 4));
});
