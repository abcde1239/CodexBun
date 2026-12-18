import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./image-preview.css";

export function AttachmentPreviewDialog({
  label,
  onClose,
  children,
  imageName,
  tools,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  imageName?: string;
  tools?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className={imageName ? "user-image-dialog image-lightbox" : "user-image-dialog"}
      aria-label={label}
      onClose={onClose}
      onClick={(event) => {
        if (imageName && event.target === event.currentTarget) event.currentTarget.close();
      }}
      onPaste={(event) => event.stopPropagation()}
    >
      {imageName ? (
        <header className="image-lightbox-bar">
          <bdi className="image-lightbox-name" title={imageName}>
            {imageName}
          </bdi>
          <div className="image-lightbox-controls">
            {tools}
            <button
              type="button"
              aria-label="关闭预览"
              title="关闭预览"
              onClick={() => dialog.current?.close()}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
              >
                <path d="m4 4 8 8m0-8-8 8" />
              </svg>
            </button>
          </div>
        </header>
      ) : (
        <button type="button" onClick={() => dialog.current?.close()}>
          关闭预览
        </button>
      )}
      {children}
    </dialog>,
    document.body,
  );
}

export function ImagePreviewDialog({
  src,
  name,
  onClose,
}: {
  src: string;
  name: string;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState("fit");
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    viewport.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane) return;

    const center = () => {
      pane.scrollLeft = (pane.scrollWidth - pane.clientWidth) / 2;
      pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
    };
    center();
    const image = pane.querySelector("img");
    image?.addEventListener("load", center);
    return () => image?.removeEventListener("load", center);
  }, [zoom, src]);
  return (
    <AttachmentPreviewDialog
      label="附件图片预览"
      onClose={onClose}
      imageName={name || "图片"}
      tools={
        <select
          aria-label="预览缩放"
          title="预览缩放"
          value={zoom}
          onChange={(event) => setZoom(event.currentTarget.value)}
        >
          <option value="fit">适应窗口</option>
          {[25, 50, 75, 100, 125, 150, 200, 300, 400].map((value) => (
            <option key={value} value={value}>
              {value}%
            </option>
          ))}
        </select>
      }
    >
      <div
        className="image-lightbox-viewport"
        tabIndex={-1}
        ref={viewport}
        data-fit={zoom === "fit"}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.closest("dialog")?.close();
        }}
      >
        <img
          src={src}
          alt={name}
          draggable={false}
          style={zoom === "fit" ? undefined : { zoom: Number(zoom) / 100 }}
        />
      </div>
    </AttachmentPreviewDialog>
  );
}
