import { expect, test } from "vite-plus/test";
import { projectHookCatalog } from "@host/codex/resources/hookCatalog.ts";

test("projects hook metadata without exposing handler details", () => {
  expect(
    projectHookCatalog(
      {
        data: [
          {
            cwd: "D:/Example",
            hooks: [
              {
                eventName: "preToolUse",
                source: "plugin",
                pluginId: "windows-desktop",
                enabled: true,
                trustStatus: "trusted",
                handlerType: "command",
                command: "secret command that must not reach the renderer",
              },
            ],
            warnings: ["one warning"],
            errors: [],
          },
        ],
      },
      "D:/Example",
    ),
  ).toEqual({
    cwd: "D:/Example",
    hooks: [
      {
        event: "preToolUse",
        source: "plugin",
        plugin: "windows-desktop",
        enabled: true,
        trust: "trusted",
        handler: "command",
      },
    ],
    issues: 1,
  });
});

test("rejects a response containing more than the requested workspace", () => {
  expect(() =>
    projectHookCatalog(
      { data: [{ cwd: "D:/Example", hooks: [], warnings: [], errors: [] }, { hooks: [] }] },
      "D:/Example",
    ),
  ).toThrow("不完整");
});
