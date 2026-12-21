import { it, expect } from "vite-plus/test";
import { activityRows } from "../../src/features/activity/activityRows";
it("accepts older hosts, deduplicates previews and puts actionable work before running and recent rows", () => {
  const p = { id: "p", name: "Project", threads: [] };
  expect(activityRows([p])).toEqual([]);
  const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const row = { id, name: "Task", at: 1 };
  expect(
    activityRows([
      {
        ...p,
        activities: [
          { ...row, at: 3, status: "question" },
          { ...row, status: "running" },
          { ...row, id: id.replaceAll("a", "b"), at: 8, status: "completed" },
          { ...row, id: id.replaceAll("a", "c"), status: "running" },
          { ...row, id: "invalid", status: "approval" },
        ],
      },
    ]).map((r) => r.status),
  ).toEqual(["question", "running", "completed"]);
});
