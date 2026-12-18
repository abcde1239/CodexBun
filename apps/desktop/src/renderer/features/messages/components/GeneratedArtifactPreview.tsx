import { useState } from "react";
import type { GeneratedArtifactEvent } from "@shared/conversation/conversation.ts";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import "./generated-artifact.css";

type Preview = Pick<GeneratedArtifactEvent, "filename" | "base64" | "width" | "height">;

export function GeneratedArtifactPreview({ artifact }: { artifact: Preview }) {
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState(false);
  const src = `data:image/png;base64,${artifact.base64}`;
  return (
    <figure className="generated-artifact">
      {failed ? (
        <p role="status">无法预览生成的图片。</p>
      ) : (
        <button
          type="button"
          className="reply-image-preview"
          aria-label="查看生成的图片"
          aria-haspopup="dialog"
          onClick={() => setPreview(true)}
        >
          <img
            alt="生成的图片"
            src={src}
            width={artifact.width}
            height={artifact.height}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            draggable={false}
          />
        </button>
      )}
      {preview && (
        <ImagePreviewDialog src={src} name={artifact.filename} onClose={() => setPreview(false)} />
      )}
      <figcaption>
        <bdi>{artifact.filename}</bdi>
      </figcaption>
    </figure>
  );
}
