import { useEffect, useRef, useState } from "react";
import type { ViewedImageRequest } from "@shared/conversation/conversation";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { ReplyImage } from "@renderer/features/messages/components/ReplyImage";
import type { ChatItem } from "@shared/conversation/timelineItems";
import { ToolCard, ToolOutput } from "./ToolCard";
import "./tool-detail.css";
const states = {
  pending: "未开始",
  inProgress: "进行中",
  completed: "已完成",
  failed: "失败",
  unknown: "结果未知",
};

const toolIcons = {
  reasoning: "reasoning",
  webSearch: "search",
  imageView: "image",
  dynamicToolCall: "dynamic",
  hook: "hook",
  review: "review",
  planProgress: "plan",
} as const;

type TurnOwner = Pick<ViewedImageRequest, "workspacePath" | "threadId" | "turnId">;

function ViewedImage({
  owner,
  itemId,
  path,
  receipt,
}: Pick<ViewedImageRequest, "itemId" | "path" | "receipt"> & { owner: TurnOwner }) {
  const container = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState<string | null>();
  useEffect(() => {
    let active = true;
    const load = () =>
      void getDesktopRpc()
        .then((rpc) => rpc.request.getViewedImage({ ...owner, itemId, path, receipt }))
        .then(
          ({ url }) => {
            if (active) setSource(url);
          },
          () => {
            if (active) setSource(null);
          },
        );
    // A restored turn may contain many images hidden inside a collapsed activity group.
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting || !active) return;
            observer?.disconnect();
            load();
          });
    if (observer && container.current) observer.observe(container.current);
    else load();
    return () => {
      observer?.disconnect();
      active = false;
    };
  }, [owner, itemId, path, receipt]);
  return (
    <div ref={container} className="viewed-image" title={path}>
      {source ? (
        <ReplyImage name={path.split(/[\\/]/).at(-1) || "图片"} src={source} />
      ) : source === null ? (
        <>
          <span role="status">图片已失效或无法预览。</span> <bdi>{path}</bdi>
        </>
      ) : (
        <span role="status">正在加载图片…</span>
      )}
    </div>
  );
}

export function ToolDetail({
  item,
  pending,
  owner,
  outcome,
}: {
  outcome?: { label: string; status: "failed" | "unknown" };
  owner?: TurnOwner | null;
  item: Extract<ChatItem, { kind: "toolDetail" }>;
  pending: boolean;
}) {
  const [open, setOpen] = useState(true);
  const status = !pending && item.status === "inProgress" ? "unknown" : item.status;
  if (item.toolType === "planProgress")
    return (
      <ToolCard
        kind="tool-activity"
        icon={toolIcons[item.toolType]}
        itemId={item.itemId}
        status={status}
        label={states[status]}
        initiallyOpen
        title={
          <>
            计划进度 · {item.steps?.filter((step) => step.status === "completed").length ?? 0}/
            {item.steps?.length ?? 0}
          </>
        }
      >
        {item.text && <p>{item.text}</p>}
        {item.restoredPlacement === "unknown" && (
          <p>旧版进度快照未记录时间线位置，此处显示最后已知进度。</p>
        )}
        <ol>
          {item.steps?.map((step, index) => (
            <li key={index}>
              <span>
                {states[step.status === "inProgress" && !pending ? "unknown" : step.status]}
              </span>{" "}
              {step.step}
            </li>
          ))}
        </ol>
      </ToolCard>
    );
  const preview =
    item.toolType === "imageView" &&
    status === "completed" &&
    item.text &&
    owner &&
    item.imageReceipt
      ? { owner, receipt: item.imageReceipt }
      : null;
  return (
    <ToolCard
      kind="tool-activity"
      icon={
        item.toolType === "dynamicToolCall" && item.computerTool
          ? "computer"
          : toolIcons[item.toolType]
      }
      itemId={item.itemId}
      title={item.title}
      initiallyOpen={preview ? true : undefined}
      onOpenChange={preview ? setOpen : undefined}
      status={outcome?.status ?? status}
      label={
        outcome?.label ??
        (status === "inProgress" &&
        ["webSearch", "imageView", "dynamicToolCall"].includes(item.toolType)
          ? "调用工具中"
          : states[status])
      }
    >
      {preview ? (
        open && (
          <ViewedImage key={preview.receipt} {...preview} itemId={item.itemId} path={item.text} />
        )
      ) : (
        <ToolOutput label="详情" text={item.text || "暂无可展示的内容。"} />
      )}
    </ToolCard>
  );
}
