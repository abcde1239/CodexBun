// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ProjectFilePreview } from "@renderer/features/files/components/ProjectFilesPanel";
import { UserAttachments } from "@renderer/features/threads/components/messages/UserAttachments";
import { projectFileErrors, type HistoricalDocument } from "@shared/workspace/projectFiles";

const rpc = vi.hoisted(() => ({ getProjectFile: vi.fn(), getHistoricalDocument: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function button(text: string, scope: ParentNode = container) {
  return [...scope.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text,
  )!;
}
function body(scope: ParentNode = container) {
  return scope.querySelector('[aria-label="文档内容"]');
}

const pdf = (page: number, text: string): HistoricalDocument => ({
  text,
  documentPage: { kind: "pdf", page, pageCount: 2, truncated: false },
});
const projectPdf = (page: number, text: string) => ({
  relativePath: "手册.PDF",
  documentText: text,
  documentPage: pdf(page, text).documentPage,
});

test("opens only the first PDF page, then requests the next page while retaining keyboard focus", async () => {
  const next = Promise.withResolvers<ReturnType<typeof projectPdf>>();
  rpc.getProjectFile.mockResolvedValueOnce(projectPdf(1, "第一页"));
  rpc.getProjectFile.mockReturnValueOnce(next.promise);
  await act(async () =>
    root.render(<ProjectFilePreview standalone workspacePath="项目" relativePath="手册.PDF" />),
  );
  expect(rpc.getProjectFile.mock.calls).toEqual([
    [
      {
        workspacePath: "项目",
        relativePath: "手册.PDF",
        documentRange: { kind: "pdf", page: 1, visual: true },
      },
    ],
  ]);
  expect(body()?.textContent).toBe("第一页");
  const forward = button("下一页");
  forward.focus();
  await act(async () => forward.click());
  expect(forward.getAttribute("aria-disabled")).toBe("true");
  expect(body()?.textContent).toBe("第一页");
  expect(rpc.getProjectFile).toHaveBeenLastCalledWith({
    workspacePath: "项目",
    relativePath: "手册.PDF",
    documentRange: { kind: "pdf", page: 2, visual: true },
  });
  await act(async () => next.resolve(projectPdf(2, "第二页")));
  expect(body()?.textContent).toBe("第二页");
  expect(document.activeElement).toBe(forward);
  expect(forward.getAttribute("aria-disabled")).toBe("true");
  expect(button("上一页").getAttribute("aria-disabled")).toBe("false");
});

function sheet(sheet: number, firstRow = 1, firstColumn = 1) {
  return {
    relativePath: "表格.xlsx",
    documentText: "单元格内容",
    documentPage: {
      kind: "xlsx",
      sheet,
      sheetNames: ["上个月", "这个月"],
      cells: [{ row: firstRow, column: firstColumn, text: `工作表 ${sheet} 的单元格` }],
      firstRow,
      firstColumn,
      rowCount: 40,
      columnCount: 16,
      hasMoreRows: true,
      hasMoreColumns: true,
      truncated: false,
    },
  };
}

test("scopes Excel requests to the selected sheet and jumps directly to a distant cell range", async () => {
  rpc.getProjectFile
    .mockResolvedValueOnce(sheet(1))
    .mockResolvedValueOnce(sheet(2))
    .mockResolvedValueOnce(sheet(2, 900, 27));
  await act(async () =>
    root.render(<ProjectFilePreview workspacePath="项目" relativePath="表格.xlsx" />),
  );
  const file = { workspacePath: "项目", relativePath: "表格.xlsx" };
  const range = { kind: "xlsx", firstRow: 1, firstColumn: 1, rowCount: 40, columnCount: 16 };
  expect(rpc.getProjectFile.mock.calls).toEqual([
    [{ ...file, documentRange: { ...range, sheet: 1 } }],
  ]);
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "2";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(rpc.getProjectFile).toHaveBeenLastCalledWith({
    ...file,
    documentRange: { ...range, sheet: 2 },
  });
  const cell = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(cell, "aa900");
    cell.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("跳转").click());
  expect(rpc.getProjectFile).toHaveBeenLastCalledWith({
    ...file,
    documentRange: { ...range, sheet: 2, firstRow: 900, firstColumn: 27 },
  });
  expect(container.querySelector('[aria-label="单元格范围"]')?.textContent).toBe("AA900:AP939");
  expect(container.querySelector("th[scope=col]:nth-child(2)")?.textContent).toBe("AA");
  expect(container.querySelector("th[scope=row]")?.textContent).toBe("900");
  expect(container.querySelector("td")?.textContent).toBe("工作表 2 的单元格");
});

test("keeps historical requests tied to the owning workspace, thread, turn, and attachment after switching messages", async () => {
  const late = Promise.withResolvers<HistoricalDocument>();
  const proto = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "showModal");
  if (!proto.showModal)
    Object.defineProperty(proto, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
  try {
    const files = [{ name: "附件.pdf", index: 7 }];
    const render = (workspacePath: string, threadId: string, turnId: string) =>
      act(async () =>
        root.render(<UserAttachments {...{ files, workspacePath, threadId, turnId }} />),
      );
    rpc.getHistoricalDocument
      .mockResolvedValueOnce(pdf(1, "旧会话第一页"))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(pdf(1, "新会话第一页"))
      .mockRejectedValueOnce(new Error(`RPC: ${projectFileErrors.encryptedPdf}`));
    await render("旧项目", "旧会话", "旧回合");
    await act(async () => button("附件.pdf").click());
    expect(body(document.body)?.textContent).toBe("旧会话第一页");
    await act(async () => button("下一页", document.body).click());
    await render("新项目", "新会话", "新回合");
    expect(document.querySelector("dialog")).toBeNull();
    await act(async () => button("附件.pdf").click());
    await act(async () => late.resolve(pdf(2, "迟到的旧会话正文")));
    expect(body(document.body)?.textContent).toBe("新会话第一页");
    await act(async () => button("下一页", document.body).click());
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toBe(
      projectFileErrors.encryptedPdf,
    );
    expect(body(document.body)?.textContent).toBe("新会话第一页");
    const first = { kind: "pdf", page: 1, visual: true };
    const second = { kind: "pdf", page: 2, visual: true };
    const old = { workspacePath: "旧项目", threadId: "旧会话", turnId: "旧回合", index: 7 };
    const current = { workspacePath: "新项目", threadId: "新会话", turnId: "新回合", index: 7 };
    expect(rpc.getHistoricalDocument.mock.calls).toEqual([
      [{ ...old, documentRange: first }],
      [{ ...old, documentRange: second }],
      [{ ...current, documentRange: first }],
      [{ ...current, documentRange: second }],
    ]);
  } finally {
    if (!original) Reflect.deleteProperty(proto, "showModal");
  }
});

test("renders Word headings and table cells instead of raw delimiters", async () => {
  rpc.getProjectFile.mockResolvedValue({
    relativePath: "报告.docx",
    documentText: "标题\n甲\t乙",
    documentPage: {
      kind: "docx",
      page: 1,
      pageCount: 1,
      truncated: false,
      blocks: [
        { start: 0, end: 2, heading: 1 },
        { start: 3, end: 6, cells: [3, 5] },
      ],
    },
  });
  await act(async () =>
    root.render(<ProjectFilePreview standalone workspacePath="项目" relativePath="报告.docx" />),
  );
  expect(container.querySelector('article [role="heading"]')?.textContent).toBe("标题");
  expect([...container.querySelectorAll("article td")].map((td) => td.textContent)).toEqual([
    "甲",
    "乙",
  ]);
});
