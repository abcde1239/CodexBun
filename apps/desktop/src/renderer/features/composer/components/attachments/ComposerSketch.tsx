import { Notification } from "@renderer/features/app/components/Notification";
import { useId, useLayoutEffect, useRef, useState } from "react";
import "./composer-sketch.css";

type Point = [number, number];
const width = 640,
  height = 360;
function mark(ctx: CanvasRenderingContext2D, a: Point, b?: Point) {
  ctx.fillStyle = ctx.strokeStyle = "#202020";
  ctx.beginPath();
  if (!b) {
    ctx.arc(...a, 2, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.stroke();
}
export function ComposerSketch({
  onAttach,
  onClose,
}: {
  onAttach: (file: File) => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const pointer = useRef<number | null>(null);
  const keyboardPen = useRef(false);
  const [cursor, setCursor] = useState<Point>([width / 2, height / 2]);
  const [penDown, setPenDown] = useState(false);
  const [count, setCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  function redraw() {
    const ctx = surface.current?.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    for (const line of strokes.current) {
      line.forEach((pt, i) => (i === 0 ? mark(ctx, pt) : mark(ctx, line[i - 1]!, pt)));
    }
  }
  useLayoutEffect(() => {
    dialog.current?.showModal();
    redraw();
  }, []);
  function begin(p: Point) {
    const ctx = surface.current?.getContext("2d");
    if (!ctx) return;
    strokes.current.push([p]);
    mark(ctx, p);
    setCount(strokes.current.length);
  }
  function extend(p: Point) {
    const line = strokes.current.at(-1);
    const ctx = surface.current?.getContext("2d");
    if (!line || !ctx) return;
    const prev = line.at(-1)!;
    if (prev[0] === p[0] && prev[1] === p[1]) return;
    mark(ctx, prev, p);
    line.push(p);
  }
  function point(x: number, y: number): Point {
    const box = surface.current!.getBoundingClientRect();
    return [
      Math.max(0, Math.min(width, ((x - box.left) * width) / box.width)),
      Math.max(0, Math.min(height, ((y - box.top) * height) / box.height)),
    ];
  }
  function stopKeyboard() {
    keyboardPen.current = false;
    setPenDown(false);
  }
  function attach() {
    const canvas = surface.current;
    if (!canvas || exporting || !count) return;
    setExporting(true);
    setError("");
    canvas.toBlob((blob) => {
      if (!dialog.current?.open) return;
      if (!blob?.size) {
        setExporting(false);
        setError("无法添加此图，试试撤销部分笔画。");
        return;
      }
      onAttach(new File([blob], "草图.png", { type: "image/png" }));
      dialog.current?.close();
    }, "image/png");
  }
  return (
    <dialog
      ref={dialog}
      className="composer-sketch"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
    >
      <h2 id={`${id}-title`}>绘制草图</h2>
      <p id={`${id}-hint`}>拖动绘制，或用方向键移动光标、空格切换落笔。草图只会加入草稿。</p>
      <div className="sketch-surface">
        <canvas
          ref={surface}
          width={width}
          height={height}
          tabIndex={0}
          aria-label="草图画布"
          aria-describedby={`${id}-hint`}
          onBlur={stopKeyboard}
          onKeyDown={(e) => {
            if (
              exporting ||
              pointer.current !== null ||
              e.nativeEvent.isComposing ||
              e.altKey ||
              e.metaKey ||
              e.ctrlKey
            )
              return;
            if (e.key === " ") {
              e.preventDefault();
              if (e.repeat) return;
              if (keyboardPen.current) stopKeyboard();
              else {
                keyboardPen.current = true;
                setPenDown(true);
                begin(cursor);
              }
              return;
            }
            const offsets: Record<string, Point> = {
              ArrowUp: [0, -1],
              ArrowDown: [0, 1],
              ArrowLeft: [-1, 0],
              ArrowRight: [1, 0],
            };
            const d = offsets[e.key];
            if (!d) return;
            e.preventDefault();
            const step = e.shiftKey ? 16 : 4;
            const next: Point = [
              Math.max(0, Math.min(width, cursor[0] + d[0] * step)),
              Math.max(0, Math.min(height, cursor[1] + d[1] * step)),
            ];
            if (keyboardPen.current) extend(next);
            setCursor(next);
          }}
          onPointerDown={(e) => {
            if (exporting || e.button !== 0 || pointer.current !== null) return;
            stopKeyboard();
            pointer.current = e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
            begin(point(e.clientX, e.clientY));
          }}
          onPointerMove={(e) => {
            if (pointer.current === e.pointerId && !exporting) extend(point(e.clientX, e.clientY));
          }}
          onPointerUp={(e) => {
            if (pointer.current === e.pointerId) {
              extend(point(e.clientX, e.clientY));
              pointer.current = null;
            }
          }}
          onLostPointerCapture={() => {
            pointer.current = null;
          }}
        />
        <i
          aria-hidden="true"
          className="sketch-cursor"
          data-down={penDown}
          style={{ left: `${(100 * cursor[0]) / width}%`, top: `${(100 * cursor[1]) / height}%` }}
        />
      </div>
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
      <div className="sketch-actions">
        <button
          type="button"
          disabled={!count || exporting}
          onClick={() => {
            stopKeyboard();
            strokes.current.pop();
            redraw();
            setCount(strokes.current.length);
          }}
        >
          撤销一笔
        </button>
        <button type="button" onClick={() => dialog.current?.close()}>
          取消
        </button>
        <button type="button" disabled={!count || exporting} onClick={attach}>
          添加到草稿
        </button>
      </div>
    </dialog>
  );
}
