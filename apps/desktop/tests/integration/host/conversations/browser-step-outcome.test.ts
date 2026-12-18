import { expect, test } from "vite-plus/test";
import { readToolDetail } from "@host/codex/events/toolDetails.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { projectObservationResult } from "@host/platform/observationResult.ts";
import { ComputerObservation } from "@host/platform/toolContract.ts";

const redirected = {
  tab_id: "tab",
  redirected: true,
  verdict: { status: "unverified" },
  do_not_replay: true,
};

function readOutcome(receipt: object) {
  const observation = new ComputerObservation(
    JSON.stringify({ session: "browser-task", ...receipt }),
  );
  const { result } = projectObservationResult(observation, false);
  const item = {
    id: "browser",
    type: "dynamicToolCall",
    namespace: null,
    tool: "browser_exec",
    status: "completed",
    ...result,
  };
  const live = readToolDetail("item/completed", { item }, "thread", "turn");
  const [restored] = readHistory("thread", [{ id: "turn", status: "completed", items: [item] }]);
  expect(live?.status).toBe("completed");
  expect(restored.events).toEqual([live]);
  return live?.computerOutcome;
}

test.each(["goto_url", "new_tab"])(
  "preserves the unverified verdict of redirected %s",
  (action) => {
    expect(readOutcome({ success: true, results: [{ action, value: redirected }] })).toBe(
      "unverified",
    );
  },
);

test("a skipped follow-up does not hide the uncertain effect of an earlier navigation", () => {
  expect(
    readOutcome({
      success: false,
      results: [{ action: "goto_url", value: redirected }],
      skipped_action: "goto_url",
    }),
  ).toBe("unverified");
});

test("a timed-out wait that skips the rest of a batch fails even without an error string", () => {
  expect(
    readOutcome({
      success: false,
      results: [{ action: "wait_for_element", value: { status: "timeout" } }],
      skipped_action: "page_info",
      skipped_actions: ["page_info", "extract"],
    }),
  ).toBe("browserFailed");
});

test("a batch skipped before its first action is not a successful operation", () => {
  expect(readOutcome({ success: false, results: [], skipped_action: "goto_url" })).toBe(
    "browserFailed",
  );
});

test("ordinary navigation and receipt-like page data do not imply an unverified action", () => {
  expect(
    readOutcome({
      success: true,
      results: [
        { action: "goto_url", value: { tab_id: "tab", url: "https://fixture.example/" } },
        { action: "page_info", value: redirected },
        { action: "extract", value: redirected },
        { action: "js", value: redirected },
      ],
    }),
  ).toBeUndefined();
});
