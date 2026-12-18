import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useReplyPreview } from "./useReplyPreview";

const firstPage = {
  pdf: { kind: "pdf", page: 1 },
  docx: { kind: "docx", page: 1 },
  pptx: { kind: "pptx", page: 1 },
  xlsx: { kind: "xlsx", sheet: 1, rowCount: 5, columnCount: 6 },
} as const;

export function documentPreviewRange(path: string) {
  const extension = path.split(".").at(-1)?.toLowerCase();
  return extension && Object.hasOwn(firstPage, extension)
    ? firstPage[extension as keyof typeof firstPage]
    : undefined;
}

export function ReplyDocument({
  workspace,
  path,
  range,
}: {
  workspace: string;
  path: string;
  range: NonNullable<ReturnType<typeof documentPreviewRange>>;
}) {
  const { container, result } = useReplyPreview(workspace, path, range);
  if (result === undefined)
    return (
      <span ref={container}>
        <LoadingSkeleton scene="control" label="正在读取文档预览" />
      </span>
    );
  if (!result || !("documentText" in result) || !result.documentText.trim()) return null;
  const page = result.documentPage;
  if (page?.kind === "xlsx" && page.cells?.length) {
    const cells = new Map(page.cells.map((cell) => [`${cell.row}:${cell.column}`, cell.text]));
    const cols = Math.min(6, Math.max(...page.cells.map((cell) => cell.column)));
    const rows = Math.min(5, Math.max(...page.cells.map((cell) => cell.row)));
    return (
      <span className="reply-sheet" role="table" aria-label={page.sheetNames[page.sheet - 1]}>
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} role="row">
            {Array.from({ length: cols }, (_, j) => (
              <span role="cell" key={j}>
                {cells.get(`${i + 1}:${j + 1}`)}
              </span>
            ))}
          </span>
        ))}
      </span>
    );
  }
  const text = result.documentText.trim();
  return (
    <span className="reply-document" dir="auto">
      {text.slice(0, 420)}
      {text.length > 420 && "…"}
    </span>
  );
}
