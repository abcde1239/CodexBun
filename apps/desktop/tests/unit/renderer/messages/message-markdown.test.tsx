// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantReply } from "@renderer/features/messages/components/AssistantReply";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { MessageMarkdown } from "@renderer/features/messages/components/MessageMarkdown";
import { fileIcon } from "@renderer/features/projectTools/components/ToolIcon";
import ReactMarkdown from "react-markdown";
import { getProjectFile } from "@renderer/services/projectTools/files";

vi.mock("@renderer/services/projectTools/files", () => ({ getProjectFile: vi.fn() }));

vi.mock("react-markdown", async (actual) => {
  const markdown = await actual<typeof import("react-markdown")>();
  return { ...markdown, default: vi.fn(markdown.default) };
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(text: string) {
  return act(async () => root.render(<MessageMarkdown text={text} />));
}

test("renders a GFM table with header and body cells, including inline code", async () => {
  await render("| Name | Value |\n| --- | --- |\n| SDK | `A<B>` |\n| Mode | local |");
  const table = container.querySelector("table");
  expect(
    Array.from(table?.rows ?? [], (row) => Array.from(row.cells, (cell) => cell.textContent)),
  ).toEqual([
    ["Name", "Value"],
    ["SDK", "A<B>"],
    ["Mode", "local"],
  ]);
  expect(table?.querySelectorAll("th")).toHaveLength(2);
  expect(table?.querySelector("td code")?.textContent).toBe("A<B>");
});

test("block actions copy only the selected table or code, without adjacent prose or controls", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await render(
    "Intro\n\n| Key | Value |\n| --- | --- |\n| x | `y` |\n\n```ts\n  foo();\n```\n\nEnd",
  );
  for (const label of ["复制表格", "复制代码"])
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  expect(writeText.mock.calls).toEqual([["Key\tValue\nx\ty"], ["  foo();\n"]]);
});

test("preserves code text and language while a streamed fence is open and after it closes", async () => {
  const first = '\tconst label = "<项目> & 🌿";  \n';
  const rest = "\n  print(label);\n";
  const message = "```ts\n" + first;
  function expectCode(text: string) {
    const blocks = container.querySelectorAll("pre code");
    expect(blocks).toHaveLength(1);
    const code = blocks[0]!;
    expect(code.textContent).toBe(text);
    expect(code.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(code.querySelector(".hljs-string")?.textContent).toBe('"<项目> & 🌿"');
    expect(code.closest('.language-ts, [data-language="ts"]')).not.toBeNull();
  }
  await render(message);
  await act(() => vi.dynamicImportSettled());
  expectCode(first);
  await render(message + rest + "```\n\nDone.");
  expectCode(first + rest);
  expect(container.querySelector("p")?.textContent).toBe("Done.");
});

test("raw HTML in assistant text does not create executable or embedded DOM elements", async () => {
  await render(
    [
      "Before.",
      '<script type="application/json">{}</script>',
      '<iframe title="sample"></iframe>',
      '<object type="text/plain"></object>',
      '<embed type="text/plain">',
      "After.",
    ].join("\n\n"),
  );
  expect(container.textContent).toContain("Before.");
  expect(container.textContent).toContain("After.");
  expect(container.querySelector("script, iframe, object, embed")).toBeNull();
});

test("does not request remote images or expose navigable links, including script URLs", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await render(
    [
      "![remote diagram](https://assets.example.invalid/diagram.png)",
      "[script label](javascript:void(0)) and [ordinary label](https://docs.example.invalid/)",
    ].join("\n\n"),
  );
  // Native image loading bypasses fetch; jsdom not loading the resource is not proof of safety.
  expect(
    container.querySelector(
      '[src*="assets.example.invalid"], [srcset*="assets.example.invalid"], link[href*="assets.example.invalid"], link[imagesrcset*="assets.example.invalid"]',
    ),
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(container.textContent).toContain("script label");
  expect(container.textContent).toContain("ordinary label");
  expect(container.querySelector("a[href], area[href], [role=link]")).toBeNull();
});

test("opens the file reference menu without opening a file, preserves line ranges, and copies its path", async () => {
  const open = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () =>
    root.render(
      <MessageMarkdown
        text="[Reference](docs/sample.ts#L12-L18)"
        workspacePath="D:/repo"
        onOpenProjectFile={open}
      />,
    ),
  );
  const link = container.querySelector<HTMLButtonElement>(".markdown-project-file")!;
  const menu = () => document.querySelector('[aria-label="文件引用操作"]');
  await act(async () => {
    link.dispatchEvent(
      new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
    );
  });
  expect(open).not.toHaveBeenCalled();
  expect(link.getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    menu()!.querySelector<HTMLButtonElement>('[aria-label="打开文件"]')!.click();
  });
  expect(open).toHaveBeenCalledExactlyOnceWith("docs/sample.ts", 12, 18);
  expect(document.activeElement).toBe(link);
  await act(async () => {
    link.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  });
  await act(async () => {
    menu()!.querySelector<HTMLButtonElement>('[aria-label="复制路径"]')!.click();
  });
  expect(writeText).toHaveBeenCalledExactlyOnceWith("D:\\repo\\docs\\sample.ts");
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(link);
});

test("resolves project links, code paths and line anchors in the scoped preview", async () => {
  const open = vi.fn();
  const message = [
    "[说明](./docs/%E8%AF%B4%E6%98%8E.md) · [源码](/D:/repo/src/main.ts)",
    "`docs/plain.md` [外部](https://example.invalid) ![图](https://example.invalid/no.png)",
    "[越界](../private.md) [相似目录](D:/repo-old/test.ts) [跨目录](docs/%2E%2E/private.md) [网络](//server/a.md) [位置](readme.md#L3)",
  ].join("\n\n");
  await act(async () =>
    root.render(
      <MessageMarkdown text={message} workspacePath={"D:\\repo"} onOpenProjectFile={open} />,
    ),
  );
  const buttons = Array.from(container.querySelectorAll("button"));
  expect(buttons.map((b) => b.textContent)).toEqual(["说明", "源码", "docs/plain.md", "位置"]);
  expect(open).not.toHaveBeenCalled();
  buttons.forEach((b) => b.click());
  expect(open.mock.calls).toEqual([
    ["docs/说明.md"],
    ["src/main.ts"],
    ["docs/plain.md"],
    ["readme.md", 3],
  ]);
  expect(buttons.map((b) => b.dataset.hoverTag)).toEqual([
    "D:\\repo\\docs\\说明.md",
    "D:\\repo\\src\\main.ts",
    "D:\\repo\\docs\\plain.md",
    "D:\\repo\\readme.md:3",
  ]);
  expect(buttons.every((b) => !b.title)).toBe(true);
  expect(container.textContent).toContain("D:\\repo-old\\test.ts");
  expect(container.textContent).not.toContain("文件不在当前项目内");
  expect(container.querySelector("a[href],img[src]")).toBeNull();
  await render(message);
  expect(container.querySelector("button")).toBeNull();
});

test("decodes local Chinese paths outside projects without fetching them", async () => {
  const read = vi.mocked(getProjectFile);
  read.mockClear();
  const message = "[打开西瓜文件夹](file:///C:/Users/demo/Desktop/%E8%A5%BF%E7%93%9C)";
  await render(message);
  expect(container.textContent).toContain("C:\\Users\\demo\\Desktop\\西瓜");
  await act(async () =>
    root.render(<MessageMarkdown workspacePath="D:/repo" text={message} previewProjectImages />),
  );
  expect(container.textContent).toContain("Desktop\\西瓜");
  expect(container.textContent).not.toContain("%E8");
  expect(read).not.toHaveBeenCalled();
});
test("source badges follow the resolved suffix while preserving link labels and line targets", async () => {
  const open = vi.fn();
  const text = "[审批卡片](src/ApprovalCard.TSX#L20) · [Git 确认框](src/nativeConsent.ts:12)";
  await act(async () =>
    root.render(<MessageMarkdown text={text} workspacePath="D:/repo" onOpenProjectFile={open} />),
  );
  const [react, ts] = container.querySelectorAll<HTMLButtonElement>(".markdown-project-file");
  expect([react.textContent, ts.textContent]).toEqual(["审批卡片", "Git 确认框"]);
  const glyph = (button: HTMLButtonElement) =>
    button.querySelector("svg[aria-hidden=true] path")!.getAttribute("d");
  expect(glyph(react)).not.toBe(glyph(ts));
  react.click();
  ts.click();
  expect(open.mock.calls).toEqual([
    ["src/ApprovalCard.TSX", 20],
    ["src/nativeConsent.ts", 12],
  ]);
  expect(
    [
      "ui.jsx",
      "main.TSX",
      "globals.d.ts",
      "build.mjs",
      "tools/script.py",
      "start.ps1",
      "photo.PNG",
      "LICENSE",
      "src.ts/config",
    ].map(fileIcon),
  ).toEqual([
    "react",
    "react",
    "typescript",
    "javascript",
    "python",
    "terminal",
    "image",
    "license",
    "file",
  ]);
});

test("file badges prefer recognized basenames and compound suffixes over parent folders", () => {
  expect(
    [
      String.raw`D:\repo\PACKAGE.JSON`,
      ".gitignore",
      ".env.local",
      "docs/README.md",
      "src/page.test.tsx",
      "dockerfile.dev",
      "pnpm-lock.yaml",
      "report.XLSX",
      "data.sqlite3",
      "art.svg",
      "song.flac",
      "clip.webm",
      "source.tar.gz",
      "src.ts/no-extension",
      "unknown.xyz",
      "constructor",
    ].map(fileIcon),
  ).toEqual([
    "package",
    "git",
    "env",
    "readme",
    "test",
    "docker",
    "pnpm",
    "excel",
    "database",
    "vector",
    "audio",
    "video",
    "archive",
    "file",
    "file",
    "file",
  ]);
});

test("handles native Windows paths, local image syntax and literal code without linking fenced examples", async () => {
  const open = vi.fn();
  const text = [
    String.raw`D:\repo\src\main.ts:12`,
    "![实际效果](<artifacts/有 空格.png>)",
    "![无扩展名图集](file:///D:/repo/artifacts/thumbnail)",
    "[图片](file:///D:/repo/artifacts/dark.png)",
    "```unknown\nsrc/example.ts\n```",
  ].join("\n\n");
  await act(async () =>
    root.render(<MessageMarkdown text={text} workspacePath="D:/repo" onOpenProjectFile={open} />),
  );
  for (const link of container.querySelectorAll<HTMLButtonElement>(".markdown-project-file"))
    link.click();
  expect(open.mock.calls).toEqual([
    ["src/main.ts", 12],
    ["artifacts/有 空格.png"],
    ["artifacts/thumbnail"],
    ["artifacts/dark.png"],
  ]);
  expect(container.querySelector("pre")?.textContent).toBe("src/example.ts\n");
  expect(container.querySelector("pre button, img")).toBeNull();
});

test("only explicit HTTPS destinations in a reply with a confirmation action become buttons", async () => {
  const requestConfirmation = vi.fn();
  const text = [
    "[Trusted title](HTTPS://BÜCHER.example.invalid:8443/path#part)",
    "[Reference][docs] <https://angle.example.invalid/>",
    "[docs]: https://ref.example.invalid/path",
    "https://bare.example.invalid/ and **https://bold.example.invalid/**",
    "[HTTP](http://plain.example.invalid/) [Credentials](https://name:secret@real.example.invalid/) [Empty userinfo](https://@real.example.invalid/)",
    "[Script](javascript:void(0)) [Relative scheme](//real.example.invalid/) ![Remote image](https://img.example.invalid/)",
  ].join("\n\n");
  await act(async () =>
    root.render(<MessageMarkdown text={text} onConfirmWebLink={requestConfirmation} />),
  );
  expect(container.querySelector("a[href], img[src], link[href]")).toBeNull();
  expect(requestConfirmation).not.toHaveBeenCalled();
  const buttons = [
    ...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
  ];
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Trusted title",
    "Reference",
    "https://angle.example.invalid/",
    "Remote image（在浏览器中查看）",
  ]);
  buttons[0]!.click();
  expect(requestConfirmation).toHaveBeenCalledExactlyOnceWith({
    url: "https://xn--bcher-kva.example.invalid:8443/path#part",
    host: "xn--bcher-kva.example.invalid:8443",
  });
  buttons[3]!.click();
  expect(requestConfirmation).toHaveBeenLastCalledWith({
    url: "https://img.example.invalid/",
    host: "img.example.invalid",
  });
  await render(text);
  expect(container.querySelector("button, a[href]")).toBeNull();
});

test("automatically previews only scoped project images and validated inline images", async () => {
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const read = vi.mocked(getProjectFile);
  read.mockReset().mockResolvedValue({ relativePath: "docs/figure.png", imageUrl: png });
  const text = [
    "![项目图](docs/figure.png)",
    "![上级文件](../outside.png)",
    "![其他项目](file:///D:/other/figure.png)",
    "![远程图](https://images.example.invalid/figure.png)",
    "![内联图](" + png + ")",
    "![无效](data:image/svg+xml;base64,AA==)",
  ].join("\n\n");
  await act(async () =>
    root.render(<MessageMarkdown text={text} workspacePath="D:/repo" previewProjectImages />),
  );
  expect(read).toHaveBeenCalledExactlyOnceWith("D:/repo", "docs/figure.png");
  expect([...container.querySelectorAll("img")].map(({ alt, src }) => [alt, src])).toEqual([
    ["项目图", png],
    ["内联图", png],
  ]);
  await act(async () =>
    root.render(
      <MessageMarkdown text={text} workspacePath="D:/repo" previewProjectImages previewOnly />,
    ),
  );
  expect(container.querySelector("button, img")).toBeNull();
});

test("previews GIF links, inline GIF and WebP without widening send permissions", async () => {
  const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const webp = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  const read = vi.mocked(getProjectFile);
  read.mockReset().mockResolvedValue({ relativePath: "demo.gif", imageUrl: gif });
  const text = `[动图](demo.gif)\n\n![内联](${gif})\n\n![预览](${webp})\n\n![伪造](${gif.replace("gif", "webp")})`;
  const open = vi.fn();
  await act(async () =>
    root.render(
      <MessageMarkdown
        text={text}
        workspacePath="D:/repo"
        previewProjectImages
        onOpenProjectFile={open}
      />,
    ),
  );
  expect(read).toHaveBeenCalledExactlyOnceWith("D:/repo", "demo.gif");
  expect([...container.querySelectorAll("img")].map((img) => img.src)).toEqual([gif, gif, webp]);
  expect(open).not.toHaveBeenCalled();
  expect(container.textContent).toContain("伪造（无法预览图片）");
});

test("reuses settled Markdown across mounts without retaining link actions", async () => {
  const text = "**old transcript** [Notes](<./notes.md>)";
  const first = vi.fn();
  const second = vi.fn();
  const calls = vi.mocked(ReactMarkdown);
  const count = calls.mock.calls.length;
  const markdown = (path: string, open: (file: string) => void) => (
    <MessageMarkdown text={text} workspacePath={path} onOpenProjectFile={open} cacheSettled />
  );
  await act(async () => root.render(markdown("D:\\first", first)));
  expect(container.querySelector("strong")?.textContent).toBe("old transcript");
  expect(container.querySelector("button")?.textContent).toBe("Notes");
  expect(calls.mock.calls.length).toBe(count + 1);
  await act(async () => root.render(null));
  await act(async () => root.render(markdown("D:\\second", second)));
  expect(calls.mock.calls.length).toBe(count + 1);
  await act(async () => container.querySelector("button")!.click());
  expect(second).toHaveBeenCalledWith("notes.md");
  expect(first).not.toHaveBeenCalled();
  await act(async () => root.render(<MessageMarkdown text={text} cacheSettled />));
  expect(container.querySelector("button, a[href]")).toBeNull();
});

test("renders uncached history as Markdown on first render and retains disclosure text", () => {
  const html = renderToStaticMarkup(
    <AssistantReply
      cacheSettled
      text={"**历史内容**\n\n<details>\n<summary>结果</summary>\n明细内容\n</details>"}
    />,
  );
  expect(html).toContain("<strong>历史内容</strong>");
  expect(html).toContain("明细内容");
  expect(html).not.toContain("<details");
  expect(html).not.toContain("**历史内容**");
});

test("separates a path from adjacent prose and opens range links and referenced project images", async () => {
  const open = vi.fn();
  const text =
    "请查看src/main.ts。 `README.md` [行](src/main.ts#L8-L12) [逆序](src/main.ts#L9-L2) ![截图][p]\n\n[p]: <assets/示例 内容.png>";
  await act(async () =>
    root.render(<MessageMarkdown text={text} workspacePath="D:/repo" onOpenProjectFile={open} />),
  );
  for (const el of container.querySelectorAll<HTMLButtonElement>(".markdown-project-file"))
    el.click();
  expect(open.mock.calls).toEqual([
    ["src/main.ts"],
    ["README.md"],
    ["src/main.ts", 8, 12],
    ["assets/示例 内容.png"],
  ]);
  expect(container.textContent).toContain("请查看src/main.ts。");
});

test("footnote references and repeat backlinks stay inside their own reply", async () => {
  const text = "结论[^a]，再次引用[^a]。\n\n[^a]: 说明";
  await act(async () =>
    root.render(
      <>
        <MessageMarkdown text={text} cacheSettled />
        <MessageMarkdown text={text} cacheSettled />
      </>,
    ),
  );
  const replies = container.querySelectorAll(".message-markdown");
  const refs = replies[1].querySelectorAll<HTMLAnchorElement>("sup a");
  refs[1].click();
  const note = replies[1].querySelector(".footnotes li");
  expect(document.activeElement).toBe(note);
  note!.querySelectorAll<HTMLAnchorElement>("a")[1].click();
  expect(document.activeElement).toBe(refs[1]);
  expect(container.textContent).not.toContain("#user-content");
});

test("renders an Office citation through the workspace link handler and leaves code examples literal", async () => {
  const open = vi.fn();
  const directive = ':codex-file-citation{path="C:/work/西瓜 资料.docx" purpose="output"}';
  await act(async () =>
    root.render(
      <MessageMarkdown
        text={`报告 ${directive}。示例：\`${directive}\``}
        workspacePath="C:/work"
        onOpenProjectFile={open}
      />,
    ),
  );
  const link = container.querySelector<HTMLButtonElement>(".markdown-project-file")!;
  expect(link.textContent).toBe("西瓜 资料.docx");
  link.click();
  expect(open).toHaveBeenCalledWith("西瓜 资料.docx");
  expect(container.querySelector("code")?.textContent).toBe(directive);
  expect(container.textContent?.match(/codex-file-citation/g)).toHaveLength(1);
});

test("reads only a nearby linked document excerpt and leaves the original link on failure", async () => {
  const read = vi.mocked(getProjectFile);
  read
    .mockReset()
    .mockResolvedValueOnce({ relativePath: "report.pdf", documentText: "First page" })
    .mockRejectedValueOnce(new Error("unavailable"));
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: IntersectionObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  const open = vi.fn();
  try {
    await act(async () =>
      root.render(
        <MessageMarkdown
          text="[Report](report.pdf) [Sheet](expenses.xlsx) [External](../other.docx)"
          workspacePath="D:/repo"
          previewProjectImages
          onOpenProjectFile={open}
        />,
      ),
    );
    expect(read).not.toHaveBeenCalled();
    expect(callbacks).toHaveLength(2);
    await act(async () => {
      for (const cb of callbacks)
        cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(read).toHaveBeenCalledWith("D:/repo", "report.pdf", { kind: "pdf", page: 1 });
    expect(read).toHaveBeenCalledWith("D:/repo", "expenses.xlsx", {
      kind: "xlsx",
      sheet: 1,
      rowCount: 5,
      columnCount: 6,
    });
    expect(container.querySelector(".reply-document")?.textContent).toBe("First page");
    const link = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Sheet"),
    );
    await act(async () => link!.click());
    expect(open).toHaveBeenCalledWith("expenses.xlsx");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("drops queued previews that leave the viewport and reads them once on return", async () => {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: IntersectionObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  const gate = Promise.withResolvers<void>();
  const read = vi
    .mocked(getProjectFile)
    .mockReset()
    .mockImplementation(async (_, path) => {
      await gate.promise;
      return { relativePath: path, documentText: "preview" };
    });
  const visible = (index: number, isIntersecting: boolean) =>
    callbacks[index]([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  try {
    await act(async () =>
      root.render(
        <MessageMarkdown
          workspacePath="D:/repo"
          previewProjectImages
          onOpenProjectFile={vi.fn()}
          text="[A](a.pdf) [B](b.pdf) [C](c.pdf) [D](d.pdf)"
        />,
      ),
    );
    expect(callbacks).toHaveLength(4);
    await act(async () => {
      callbacks.forEach((_, index) => visible(index, true));
      visible(3, false);
      gate.resolve();
    });
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => {
      visible(3, true);
      visible(3, true);
    });
    expect(read).toHaveBeenCalledTimes(4);
    expect(container.querySelectorAll(".reply-document")).toHaveLength(4);
  } finally {
    gate.resolve();
    read.mockReset();
  }
});

test("reclaims large project images only after sustained absence and restores their slot", async () => {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: IntersectionObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  const visible = (isIntersecting: boolean) =>
    callbacks.at(-1)!(
      [{ isIntersecting } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  const read = vi
    .mocked(getProjectFile)
    .mockReset()
    .mockResolvedValue({
      relativePath: "demo.png",
      imageUrl: "data:image/png;base64," + "A".repeat(600000),
    });
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        <MessageMarkdown text="![demo](demo.png)" workspacePath="D:/repo" previewProjectImages />,
      ),
    );
    await act(async () => visible(true));
    const button = container.querySelector("button")!;
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 160, 120));
    visible(false);
    vi.advanceTimersByTime(10000);
    visible(true);
    vi.advanceTimersByTime(20000);
    expect(button.querySelector("img")).not.toBeNull();
    button.focus();
    visible(false);
    vi.advanceTimersByTime(16000);
    expect(button.querySelector("img")).not.toBeNull();
    button.blur();
    const show = vi.fn();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: show,
    });
    await act(async () => button.click());
    vi.advanceTimersByTime(30000);
    expect(button.querySelector("img")).not.toBeNull();
    await act(async () => {
      document.querySelector("dialog")!.dispatchEvent(new Event("close"));
    });
    visible(false);
    await act(async () => {
      vi.advanceTimersByTime(16000);
    });
    expect(container.querySelector("img")).toBeNull();
    expect(button.style.height).toBe("120px");
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => visible(true));
    expect(read).toHaveBeenCalledTimes(2);
    expect(button.querySelector("img")).not.toBeNull();
  } finally {
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.useRealTimers();
    read.mockReset();
  }
});

test("resource menus copy the addressed link or relative path and route browser choices through confirmation", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined),
    confirm = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () =>
    root.render(
      <MessageMarkdown
        workspacePath="D:/sample"
        onOpenProjectFile={vi.fn()}
        onConfirmWebLink={confirm}
        text="[example](https://example.org/a?q=1) [note](docs/note.md#L5)"
      />,
    ),
  );
  async function choose(selector: string, label: string) {
    await act(async () => {
      container
        .querySelector(selector)!
        .dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, button: 2, cancelable: true }),
        );
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>(`[role=menuitem][aria-label="${label}"]`)!.click(),
    );
  }
  await choose(".markdown-project-file", "复制相对路径");
  expect(writeText).toHaveBeenLastCalledWith("docs/note.md");
  await choose(".markdown-web-link", "复制链接地址");
  expect(writeText).toHaveBeenLastCalledWith("https://example.org/a?q=1");
  expect(confirm).not.toHaveBeenCalled();
  await choose(".markdown-web-link", "在侧边栏中打开");
  expect(confirm).toHaveBeenLastCalledWith({
    url: "https://example.org/a?q=1",
    host: "example.org",
    destination: "builtin",
  });
  await act(async () => container.querySelector<HTMLButtonElement>(".markdown-web-link")!.click());
  expect(confirm).toHaveBeenLastCalledWith({
    url: "https://example.org/a?q=1",
    host: "example.org",
  });
});
