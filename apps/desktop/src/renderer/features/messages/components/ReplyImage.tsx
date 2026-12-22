import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import { useEffect, useRef, useState } from "react";
import { useReplyPreview } from "./useReplyPreview";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { ImagePreviewDialog } from "./ImagePreviewDialog";

export function ReplyImage({
  name,
  src: inlineSource,
  project,
}: {
  name: string;
  src?: string;
  project?: { workspacePath: string; path: string };
}) {
  const [preview, setPreview] = useState(false);
  const [failed, setFailed] = useState(false);
  const { container, result, retry } = useReplyPreview(project?.workspacePath, project?.path);
  const src =
    inlineSource ??
    (result &&
    "imageUrl" in result &&
    /^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|avif);base64,/u.test(result.imageUrl)
      ? result.imageUrl
      : undefined);
  const button = useRef<HTMLButtonElement>(null);
  const [reserved, setReserved] = useState<{ width: number; height: number }>();
  const large = !inlineSource && !!project && (src?.length ?? 0) >= 512 * 1024;
  useEffect(() => {
    const node = button.current;
    if (!large || !node || preview || failed || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const release = () => {
      if (!active) return;
      if (
        node.contains(document.activeElement) ||
        window.getSelection()?.containsNode(node, true)
      ) {
        timer = setTimeout(release, 15000);
        return;
      }
      const { width, height } = node.getBoundingClientRect();
      if (!width || !height) return;
      // Keep the scroll extent until the replacement image decodes, not its data URL.
      setReserved({ width, height });
      retry();
    };
    const observer = new IntersectionObserver(
      (entries) => {
        clearTimeout(timer);
        if (active && !entries.at(-1)?.isIntersecting) timer = setTimeout(release, 15000);
      },
      { rootMargin: "320px" },
    );
    observer.observe(node);
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [large, preview, failed, retry, project?.workspacePath, project?.path]);
  return (
    <span ref={container} className="reply-image">
      {(src || (reserved && result === undefined)) && !failed ? (
        <ResourceButton
          openLabel={resourceLabels.preview}
          imageName={name}
          type="button"
          ref={button}
          style={reserved}
          className="reply-image-preview"
          aria-label={`查看 ${name}`}
          aria-haspopup="dialog"
          onClick={() => setPreview(true)}
        >
          {src && (
            <img
              onLoad={() => setReserved(undefined)}
              src={src}
              alt={name}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setFailed(true)}
            />
          )}
        </ResourceButton>
      ) : project && !failed && result === undefined ? (
        <LoadingSkeleton scene="control" label={`正在读取 ${name}`} />
      ) : project ? (
        <button
          type="button"
          className="markdown-project-file"
          onClick={() => {
            setFailed(false);
            retry();
          }}
        >
          重试预览：{name}
        </button>
      ) : (
        <span>{name}（无法预览图片）</span>
      )}
      {preview && src && (
        <ImagePreviewDialog src={src} name={name} onClose={() => setPreview(false)} />
      )}
    </span>
  );
}
