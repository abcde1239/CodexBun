import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import { Notification } from "@renderer/features/app/components/Notification";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useCallback, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { AttachmentPreparation } from "@shared/composer/attachmentInput";
import type { RestoredTurn } from "@shared/conversation/conversation";
import { AttachmentFileIcon } from "@renderer/features/messages/components/AttachmentFileIcon";
import { getHistoricalDocument } from "@renderer/services/projectTools/files";
import {
  DocumentReader,
  initialDocumentRange,
} from "@renderer/features/files/components/DocumentReader";
import type { DocumentRange, HistoricalDocumentRequest } from "@shared/workspace/projectFiles";
import {
  AttachmentPreviewDialog,
  ImagePreviewDialog,
} from "@renderer/features/messages/components/ImagePreviewDialog";
import "./user-attachments.css";
function preparationLabel(preparation: AttachmentPreparation) {
  switch (preparation.kind) {
    case "body":
      return "正文";
    case "excerpt": {
      const range = preparation.range;
      return range.kind === "xlsx"
        ? `部分摘录 · 工作表 ${range.sheet}`
        : `部分摘录 · 第 ${range.page} 页`;
    }
    case "reference":
      return "文件引用";
    case "unavailable":
      return "无法提取 · 已保留文件引用";
  }
}

type AttachmentDocument = Omit<HistoricalDocumentRequest, "documentRange"> & {
  name: string;
  range: DocumentRange;
};

function HistoricalDocumentPreview({
  attachment: { name, range, workspacePath, threadId, turnId, index },
  onClose,
}: {
  attachment: AttachmentDocument;
  onClose: () => void;
}) {
  const read = useCallback(
    (documentRange: DocumentRange) =>
      getHistoricalDocument({
        workspacePath,
        threadId,
        turnId,
        index,
        documentRange,
      }),
    [workspacePath, threadId, turnId, index],
  );
  return (
    <AttachmentPreviewDialog label={`文档预览：${name}`} onClose={onClose}>
      <div className="document-reader-filename">
        <bdi>{name}</bdi>
      </div>
      <DocumentReader initialRange={range} read={read} />
    </AttachmentPreviewDialog>
  );
}

type UserAttachmentsProps = {
  images?: RestoredTurn["imageAttachments"];
  files?: RestoredTurn["fileAttachments"];
  workspacePath?: string;
  threadId?: string;
  turnId?: string;
  layout?: "source";
};

export function UserAttachments(props: UserAttachmentsProps) {
  const { workspacePath, threadId, turnId } = props;
  return (
    <OwnedUserAttachments key={JSON.stringify([workspacePath, threadId, turnId])} {...props} />
  );
}

function OwnedUserAttachments({
  images = [],
  files = [],
  workspacePath,
  threadId,
  turnId,
  layout,
}: UserAttachmentsProps) {
  const isSource = layout === "source";
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number>();
  const [selected, select] = useState<{ url: string; name: string }>();
  const [document, setDocument] = useState<AttachmentDocument>();
  const activeDocument = files.some(
    (file) =>
      !file.historyIndexUnconfirmed &&
      document?.index === file.index &&
      document.name === file.name,
  )
    ? document
    : undefined;
  if (!images.length && !files.length) return null;
  return (
    <div className="user-attachments" data-layout={layout} role="group" aria-label="消息附件">
      {images.length > 0 && (
        <div className="user-attachment-images">
          {images.map((image) => {
            const url = image.url ?? urls[image.index];
            if (!url && (!workspacePath || !threadId || !turnId)) {
              return (
                <span className="user-file-attachment" key={image.index}>
                  <AttachmentFileIcon name={image.name} />
                  <bdi>{image.name}</bdi>
                </span>
              );
            }
            return (
              <ResourceButton
                openLabel={resourceLabels.preview}
                imageName={image.name}
                type="button"
                key={image.index}
                className="user-attachment-image"
                disabled={busy !== undefined}
                onClick={async () => {
                  setError("");
                  let source = url;
                  if (!source && workspacePath && threadId && turnId) {
                    setBusy(image.index);
                    try {
                      source = (
                        await (
                          await getDesktopRpc()
                        ).request.getHistoricalUserImage(
                          { workspacePath, threadId, turnId, index: image.index },
                          { maxRequestTime: 60000 },
                        )
                      ).url;
                      setUrls((value) => ({ ...value, [image.index]: source! }));
                    } catch (error) {
                      setError(error instanceof Error ? error.message : "附件无法读取。");
                    } finally {
                      setBusy(undefined);
                    }
                  }
                  if (source) select({ url: source, name: image.name });
                }}
                aria-label={`查看 ${image.name}`}
                aria-haspopup="dialog"
              >
                {isSource ? (
                  <>
                    <span className="user-source-image-mark">
                      {url ? (
                        <img
                          src={url}
                          alt=""
                          loading="lazy"
                          width={18}
                          height={18}
                          draggable={false}
                        />
                      ) : (
                        <ToolIcon name="image" />
                      )}
                    </span>
                    <bdi title={image.name}>{image.name}</bdi>
                  </>
                ) : url ? (
                  <img
                    src={url}
                    alt={image.name}
                    loading="lazy"
                    width={80}
                    height={80}
                    draggable={false}
                  />
                ) : busy === image.index ? (
                  <LoadingSkeleton scene="control" label="正在读取图片" />
                ) : (
                  <span>{image.name}</span>
                )}
              </ResourceButton>
            );
          })}
        </div>
      )}
      {files.length > 0 && (
        <div className="user-attachment-files">
          {files.map(({ name, index, preparation, historyIndexUnconfirmed }) => {
            const range = initialDocumentRange(name);
            const title = preparation && preparationLabel(preparation);
            const caption = (
              <>
                <AttachmentFileIcon name={name} />
                <bdi title={name}>{name}</bdi>
                {title && <small title="表示发送时准备的资料，不表示模型已读取。">{title}</small>}
              </>
            );
            return range && workspacePath && threadId && turnId && !historyIndexUnconfirmed ? (
              <button
                type="button"
                key={index}
                className="user-file-attachment"
                aria-haspopup="dialog"
                onClick={() => setDocument({ name, range, workspacePath, threadId, turnId, index })}
              >
                {caption}
              </button>
            ) : (
              <span className="user-file-attachment" key={index}>
                {caption}
              </span>
            );
          })}
        </div>
      )}
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
      {activeDocument && (
        <HistoricalDocumentPreview
          key={activeDocument.index}
          attachment={activeDocument}
          onClose={() => setDocument(undefined)}
        />
      )}
      {selected && (
        <ImagePreviewDialog
          src={selected.url}
          name={selected.name}
          onClose={() => select(undefined)}
        />
      )}
    </div>
  );
}
