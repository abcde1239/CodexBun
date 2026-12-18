import { JSDOM } from "jsdom";
import { test, expect, onTestFinished, vi } from "vite-plus/test";
import { sharedDocument } from "../../../../chromium-extension/document.mjs";

const url = "https://example.test/fixture";

function fixture(body) {
  const { window } = new JSDOM(body, { url, runScripts: "outside-only" });
  onTestFinished(() => window.close());
  const document = window.document;
  window.Element.prototype.getClientRects = () => [{ width: 10, height: 10 }];
  window.Range.prototype.getClientRects = () => [{ width: 10, height: 10 }];
  window.PointerEvent = window.MouseEvent;
  const run = window.eval(`(${sharedDocument.toString()})`);
  return {
    window,
    document,
    run: (op, args = {}) =>
      run(
        op,
        args.url ?? url,
        args.selector,
        args.label,
        args.role,
        args.text,
        args.key,
        args.offset,
      ),
  };
}

const by = (selector, label, role, extra = {}) => ({ selector, label, role, ...extra });

test("lists selectable and file controls without option values and selects by unique enabled label", () => {
  const { document, run } = fixture(`
    <label for="color">Color</label><select id="color">
      <option value="private1">Default</option>
      <option value="private2" disabled>Disabled choice</option>
      <option value="private3">Green</option>
      <option value="private4">Duplicate</option><option value="private5">Duplicate</option>
    </select><label for="file">Attachment</label><input id="file" type="file">`);
  const color = document.querySelector("#color");
  const input = vi.fn();
  const change = vi.fn();
  color.addEventListener("input", input);
  color.addEventListener("change", change);
  expect(run("controls")).toEqual({
    ok: true,
    value: {
      controls: [by("#color", "Color", "combobox"), by("#file", "Attachment", "file")],
      next_offset: null,
    },
  });
  const select = (text) => run("select_option", by("#color", "Color", "combobox", { text }));
  expect(select("Duplicate")).toEqual({ ok: false, error: "ambiguous_control" });
  expect(select("Disabled choice")).toEqual({ ok: false, error: "control_not_found" });
  expect(select("private3")).toEqual({ ok: false, error: "control_not_found" });
  expect(select("Green")).toEqual({ ok: true, value: { dispatched: true, matched: true } });
  expect(color.selectedIndex).toBe(2);
  expect(input).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledTimes(1);
});

test("file selection requires the observed file control and only requests the native picker", () => {
  const { window, document, run } = fixture(
    `<input id="file" type="file" aria-label="Attachment">`,
  );
  const file = document.querySelector("#file");
  const picker = vi.fn();
  file.showPicker = picker;
  const target = by("#file", "Attachment", "file");
  expect(run("choose_file", { ...target, label: "Old label" }).ok).toBe(false);
  expect(run("click", target).ok).toBe(false);
  expect(run("press_key", { ...target, key: "Enter" }).ok).toBe(false);
  expect(run("choose_file", { ...target, text: "C:/private-file.txt" }).ok).toBe(false);
  expect(run("choose_file", target)).toEqual({ ok: true, value: { dispatched: true } });
  expect(picker).toHaveBeenCalledExactlyOnceWith();
  expect(file.files).toHaveLength(0);
  const scroll = vi.fn();
  file.scrollIntoView = scroll;
  picker.mockImplementationOnce(() => {
    throw new window.DOMException("Read only", "InvalidStateError");
  });
  expect(run("choose_file", target)).toEqual({ ok: false, error: "control_not_actionable" });
  expect(scroll).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(file);
  picker.mockImplementationOnce(() => {
    throw new window.DOMException("No activation", "NotAllowedError");
  });
  expect(run("choose_file", target)).toEqual({ ok: false, error: "file_picker_requires_user" });
  expect(scroll).toHaveBeenCalledExactlyOnceWith({
    block: "center",
    inline: "nearest",
    behavior: "instant",
  });
  expect(document.activeElement).toBe(file);
  expect(file.files).toHaveLength(0);
});

test("scroll, hover and an immediate element check preserve stale, hidden and ambiguous boundaries", () => {
  const { window, document, run } = fixture(
    `<button id="visible">Menu</button><button id="hidden" hidden>Other</button>`,
  );
  const hovered = vi.fn();
  document.querySelector("#visible").addEventListener("mouseover", hovered);
  window.scrollBy = vi.fn();
  const wait = (selector) => run("wait_for_element", { selector });
  expect(wait("#visible")).toEqual({ ok: true, value: { found: true } });
  expect(wait("#hidden")).toEqual({ ok: true, value: { found: false } });
  expect(wait("#future")).toEqual({ ok: true, value: { found: false } });
  expect(wait("button")).toEqual({ ok: false, error: "ambiguous_control" });
  expect(wait("[")).toEqual({ ok: false, error: "invalid_selector" });
  const menu = by("#visible", "Menu", "button");
  expect(run("hover", { ...menu, url: `${url}?stale=1` })).toEqual({
    ok: false,
    error: "stale_share",
  });
  expect(run("hover", { ...menu, label: "Old label" }).ok).toBe(false);
  expect(run("hover", menu).ok).toBe(true);
  expect(hovered).toHaveBeenCalledTimes(1);
  expect(run("scroll", { text: "down" }).ok).toBe(true);
  expect(run("scroll", { text: "up" }).ok).toBe(true);
  expect(run("scroll", { text: "sideways" }).ok).toBe(false);
  expect(window.scrollBy.mock.calls.map(([delta]) => delta.top)).toEqual([
    window.innerHeight,
    -window.innerHeight,
  ]);
});

test("resource diagnostics return bounded aggregates without resource identifiers", async () => {
  const { window, run } = fixture(`<main>Local fixture</main>`);
  window.performance.getEntriesByType = vi.fn(() => [
    { duration: 18.9, responseStatus: 200, name: "https://private.test/?secret=random" },
    { duration: 5.1, responseStatus: 404 },
    ...Array.from({ length: 253 }, () => ({ duration: 0, responseStatus: 0 })),
  ]);
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const report = run("diagnostics");
  window.dispatchEvent(new window.ErrorEvent("error", { message: "private text" }));
  expect(await report).toEqual({
    ok: true,
    value: {
      resourceCount: 250,
      durationMs: { total: 24, max: 19 },
      statusCounts: { success: 1, redirect: 0, clientError: 1, serverError: 0, unavailable: 248 },
      observedErrors: { windowErrors: 0, resourceErrors: 0, unhandledRejections: 0 },
    },
  });
  expect(window.performance.getEntriesByType).toHaveBeenCalledExactlyOnceWith("resource");
  expect(remove.mock.calls).toEqual(add.mock.calls);
});

test("permits the observed submit for a large ordinary same-origin GET search", () => {
  const { document, run } = fixture(`
    ${"<div>".repeat(18)}<form id="advanced-search" method="get" action="/search">
      <input type="search" name="search"><input type="hidden" name="title" value="Special:Search">
      <fieldset>${Array.from({ length: 27 }, (_, i) => `<input type="checkbox" name="ns${i}">`).join("")}</fieldset>
      <select name="language"><option value="en">English</option></select>
      <div><button>Search</button></div>
    </form>${"</div>".repeat(18)}`);
  const submit = by(
    "#advanced-search > div:nth-of-type(1) > button:nth-of-type(1)",
    "Search",
    "button",
  );
  expect(run("controls").value.controls).toContainEqual(submit);
  const submitted = vi.fn((event) => event.preventDefault());
  document.querySelector("form").addEventListener("submit", submitted);
  expect(run("click", submit)).toEqual({ ok: true, value: { dispatched: true } });
  expect(submitted).toHaveBeenCalledTimes(1);
});

test.each([
  ['<form action="https://outside.test/search">', ""],
  ['<form method="post">', ""],
  ['<form target="_blank">', ""],
  ["<form>", '<input type="hidden" name="csrf_token" value="secret">'],
  ["<form>", '<select name="email"><option>Personal contact</option></select>'],
  ["<form>", '<input type="checkbox" name="phone">'],
  ["<form>", '<input type="file" name="attachment">'],
  ["<form>", '<button formaction="https://outside.test/search">Alternate</button>'],
  ["<form>", '<input type="submit" formmethod="post">'],
])("hides and rejects unsafe GET submitters: %s %s", (form, extra) => {
  const { run } = fixture(
    `${form}<input name="query">${extra}<button id="submit">Search</button></form>`,
  );
  const submit = by("#submit", "Search", "button");
  expect(run("controls").value.controls).not.toContainEqual(submit);
  expect(run("click", submit)).toEqual({ ok: false, error: "control_not_actionable" });
});

test("continues control discovery through a dense page and across an empty scan slice", () => {
  const { run } = fixture(`
    ${Array.from({ length: 42 }, (_, i) => `<button id="control${i}">Action ${i}</button>`).join("")}
    ${"<button hidden>Hidden</button>".repeat(300)}
    <button id="last">Last</button>`);
  const first = run("controls").value;
  expect(first.controls).toHaveLength(40);
  expect(first.next_offset).toBe(40);
  const second = run("controls", { offset: first.next_offset }).value;
  expect(second.controls.map((c) => c.selector)).toEqual(["#control40", "#control41"]);
  expect(second.next_offset).toBe(340);
  expect(run("controls", { offset: second.next_offset }).value).toEqual({
    controls: [by("#last", "Last", "button")],
    next_offset: null,
  });
});

test("the page notice is inert, private, and removed before extraction or click", () => {
  const { document, run } = fixture(`<button id="press">Run fixture</button>`);
  const button = document.querySelector("#press");
  const root = () => document.querySelector('html > [aria-hidden="true"]');
  const add = () => run("usage", { role: "owner", selector: { text: "Private notice label" } });
  const initial = run("controls");
  add();
  expect(root().inert).toBe(true);
  expect(root().shadowRoot).toBeNull();
  expect(root().style.pointerEvents).toBe("none");
  expect(document.documentElement.textContent).not.toContain("Private notice label");
  run("usage", { role: "older share" });
  expect(root()).not.toBeNull();
  expect(run("controls")).toEqual(initial);
  expect(root()).toBeNull();
  add();
  const click = vi.fn(() => expect(root()).toBeNull());
  button.addEventListener("click", click);
  expect(run("click", by("#press", "Run fixture", "button"))).toMatchObject({ ok: true });
  expect(click).toHaveBeenCalledOnce();
});

test("style inspection accepts a listed positional selector and checks its label and role", () => {
  const { run } = fixture(
    `<section><button style="position:absolute;opacity:.5;color:red">Reorder</button><button>Cancel</button></section>`,
  );
  const control = run("controls").value.controls[0];
  expect(control.selector).toContain("button:nth-of-type(1)");
  expect(run("inspect_styles", control)).toMatchObject({
    ok: true,
    value: { styles: { position: "absolute", opacity: "0.5" } },
  });
  expect(run("inspect_styles", control).value.styles).not.toHaveProperty("color");
  expect(run("inspect_styles", { ...control, role: "link" })).toMatchObject({
    error: "control_not_actionable",
  });
  expect(run("inspect_styles", { ...control, label: "Old label" })).toMatchObject({
    error: "control_not_actionable",
  });
  expect(run("inspect_styles", { ...control, selector: "button" })).toMatchObject({
    error: "ambiguous_control",
  });
  expect(run("inspect_styles", { ...control, selector: "button[style]" })).toMatchObject({
    error: "invalid_selector",
  });
});

test("trusted hits and Enter preserve sensitive field and form submit restrictions", () => {
  const { run, document } = fixture(
    `<label for="pin">PIN</label><input id="pin"><form method="post"><input id="entry" aria-label="Query"><button><span>Submit</span></button></form><canvas></canvas>`,
  );
  const hit = (selector) => {
    document.elementFromPoint = () => document.querySelector(selector);
    return run("debug_hit", { selector: { x: 10, y: 12 } });
  };
  expect(hit("label")).toMatchObject({ error: "control_not_actionable" });
  expect(hit("button span")).toMatchObject({ error: "control_not_actionable" });
  expect(hit("canvas")).toMatchObject({ ok: true });
  document.querySelector("#entry").focus();
  const target = by("#entry", "Query", "textbox");
  expect(run("debug_key_target", { ...target, key: "Enter" })).toMatchObject({
    error: "control_not_actionable",
  });
  expect(run("debug_key_target", { ...target, key: "Home" })).toMatchObject({ ok: true });
});
