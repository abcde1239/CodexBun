import { expect, test, vi } from "vite-plus/test";
import { openExternalHttpsLink } from "@host/tools/browser/externalWebLink";

test.each([
  undefined,
  null,
  { url: "https://example.invalid/" },
  "http://example.invalid/",
  "file:///C:/Windows/",
  "data:text/plain,contents",
  "javascript:void(0)",
  "mailto:name@example.invalid",
  "//example.invalid/",
  "https:example.invalid",
  "https:///example.invalid",
  "https://good.invalid\\@other.invalid",
  "https://name:secret@example.invalid/",
  "https://@example.invalid/",
  "https://%40example.invalid/",
  "https://exa\nmple.invalid/",
  "https://exam\u202Eple.invalid/",
  "https://example.invalid:65536/",
])("rejects an unsupported host-open payload before the platform opener (%j)", (destination) => {
  const open = vi.fn(() => true);
  expect(() => openExternalHttpsLink(destination, open)).toThrow("Only HTTPS");
  expect(open).not.toHaveBeenCalled();
});

test("passes only canonical HTTPS to the platform and reports failure without retrying", () => {
  const open = vi.fn(() => false);
  expect(() =>
    openExternalHttpsLink("HTTPS://BÜCHER.example.invalid:8443/path?q=a@b#fragment", open),
  ).toThrow("could not be opened");
  expect(open).toHaveBeenCalledExactlyOnceWith(
    "https://xn--bcher-kva.example.invalid:8443/path?q=a@b#fragment",
  );
});
