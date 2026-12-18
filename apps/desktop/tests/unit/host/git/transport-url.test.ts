import { expect, test } from "vite-plus/test";
import { transportTarget, transportUrl } from "@host/tools/git/actions.ts";

test("pins reviewed transport identities and rejects helper, credentials and command-shaped URLs", () => {
  expect(transportUrl("git@github.com:owner/repo.git")).toBe("ssh://git@github.com/owner/repo.git");
  for (const url of [
    "ext::sh -c echo",
    "file:///tmp/repo",
    "https://user:secret@example.com/repo",
    "https://example.com/repo#other",
    "-upload-pack=bad",
    "ssh://host/repo\nother",
  ])
    expect(() => transportUrl(url)).toThrow();
});

test("keeps home-relative Git targets distinct from absolute SSH paths", () => {
  const relative = "git@example.invalid:team/project.git";
  const absolute = "ssh://git@example.invalid/team/project.git";
  expect(transportTarget(relative)).toBe(relative);
  expect(transportTarget(absolute)).toBe(absolute);
  expect(() => transportTarget("git@bad/host:team/project.git")).toThrow();
  expect(() => transportTarget("git@example.invalid:team/project.git#other")).toThrow();
});
