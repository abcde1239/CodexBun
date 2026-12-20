import { messages } from "../locale";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WordBlock } from "@shared/workspace/projectFiles";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";

function pdfBytes(source: string) {
  const binary = atob(source);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function PdfPage({
  source,
  page,
  fallback,
}: {
  source: string;
  page: number;
  fallback: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let live = true;
    let dispose = () => {};
    async function paint(target: HTMLCanvasElement) {
      const { getDocument } = await import("unpdf/pdfjs");
      if (!live) return;
      const task = getDocument({
        data: pdfBytes(source),
        useWorkerFetch: false,
        useWasm: false,
        maxImageSize: 16777216,
      });
      let destroyed = false;
      function destroy() {
        if (destroyed) return;
        destroyed = true;
        void task.destroy().catch(() => {});
      }
      dispose = destroy;
      try {
        const doc = await task.promise;
        const sheet = await doc.getPage(page);
        if (!live) return;
        const { width, height } = sheet.getViewport({ scale: 1 });
        const scale = Math.min(
          2.5,
          4096 / Math.max(width, height),
          Math.sqrt(6000000 / (width * height)),
        );
        if (!Number.isFinite(scale) || scale <= 0) throw Error();
        const viewport = sheet.getViewport({ scale });
        target.width = Math.ceil(viewport.width);
        target.height = Math.ceil(viewport.height);
        const render = sheet.render({ canvas: target, viewport, background: "white" });
        dispose = () => {
          render.cancel();
          destroy();
        };
        await render.promise;
        if (live) setPhase("ready");
      } finally {
        dispose = () => {};
        destroy();
      }
    }
    const timeout = setTimeout(() => {
      live = false;
      dispose();
      setPhase("failed");
    }, 15000);
    void paint(canvas)
      .catch(() => {
        if (live) setPhase("failed");
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      live = false;
      dispose();
    };
  }, [source, page]);
  if (phase === "failed") return <pre>{fallback}</pre>;
  return (
    <>
      {phase === "loading" && <LoadingSkeleton scene="document" label={messages.renderingPdf} />}
      <canvas
        ref={ref}
        hidden={phase !== "ready"}
        className="document-paper"
        role="img"
        aria-label={messages.pdfPage(page)}
      >
        {fallback}
      </canvas>
    </>
  );
}

export function WordPage({ blocks, text }: { blocks: WordBlock[]; text: string }) {
  const content: ReactNode[] = [];
  for (let i = 0; i < blocks.length;) {
    const block = blocks[i]!;
    if (block.cells) {
      const rows = [];
      const first = i;
      while (blocks[i]?.cells) {
        const { cells, end } = blocks[i]!;
        rows.push(
          <tr key={i++}>
            {cells!.map((start, j) => (
              <td key={j}>
                {text.slice(start, cells![j + 1] === undefined ? end : cells![j + 1]! - 1)}
              </td>
            ))}
          </tr>,
        );
      }
      content.push(
        <table key={first}>
          <tbody>{rows}</tbody>
        </table>,
      );
      continue;
    }
    content.push(
      <p
        key={i++}
        role={block.heading ? "heading" : undefined}
        aria-level={block.heading}
        style={{ textAlign: block.align, fontWeight: block.bold ? 700 : undefined }}
      >
        {text.slice(block.start, block.end) || <br />}
      </p>,
    );
  }
  return <article className="document-paper word-page">{content}</article>;
}
