import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { DelayedSyncHint } from "@renderer/features/threads/components/messages/DelayedSyncHint";
import "./loading-skeleton.css";

type Scene =
  | "label"
  | "projects"
  | "threads"
  | "chat"
  | "tree"
  | "source"
  | "document"
  | "image"
  | "changes"
  | "repository"
  | "resource-list"
  | "settings-row"
  | "settings-pair"
  | "settings-list"
  | "storage"
  | "pet-preview"
  | "pet-library"
  | "usage"
  | "control"
  | "extension-list"
  | "diff";

function Rows({ scene }: { scene: Scene }) {
  if (scene === "label" || scene === "control") return <i />;
  if (scene === "chat")
    return (
      <span className="skeleton-chat-history">
        <i className="skeleton-chat-prompt" />
        <span className="skeleton-chat-reply">
          <i />
          <i />
          <i />
        </span>
      </span>
    );
  if (scene === "pet-preview")
    return (
      <>
        <i className="skeleton-pet-sprite" />
        <i className="skeleton-pet-caption" />
      </>
    );
  if (scene === "pet-library")
    return (
      <>
        {[0, 1, 2].map((index) => (
          <span className="skeleton-pet-card" key={index}>
            <i />
            <i />
          </span>
        ))}
      </>
    );
  if (scene === "usage")
    return (
      <>
        <span className="skeleton-usage-metrics">
          {[0, 1, 2, 3, 4, 5, 6].map((index) => (
            <span key={index}>
              <i />
              <i />
            </span>
          ))}
        </span>
        <span className="skeleton-usage-charts">
          <i />
          <i />
        </span>
      </>
    );
  if (scene === "image")
    return (
      <span className="skeleton-canvas">
        <ToolIcon name="image" />
      </span>
    );
  if (
    scene === "settings-row" ||
    scene === "settings-pair" ||
    scene === "settings-list" ||
    scene === "storage" ||
    scene === "extension-list"
  )
    return (
      <>
        {(scene === "settings-row"
          ? ["48%"]
          : scene === "settings-pair"
            ? ["48%", "62%"]
            : scene === "storage"
              ? ["38%", "48%", "62%", "37%", "42%", "54%"]
              : ["48%", "62%", "37%"]
        ).map((width) => (
          <span key={width} className="skeleton-settings-row">
            {scene === "extension-list" && <i className="skeleton-extension-icon" />}
            <span>
              <i style={{ inlineSize: width }} />
              <i />
            </span>
            <i />
          </span>
        ))}
      </>
    );
  const widths = scene === "repository" ? ["52%"] : ["68%", "46%", "57%"];
  return (
    <>
      {(scene === "changes" || scene === "diff") && <i className="skeleton-heading" />}
      {widths.map((width) => (
        <span key={width} className="skeleton-row">
          {scene === "projects" && <ToolIcon name="files" />}
          {scene === "tree" && <ToolIcon name="file" />}
          {scene === "resource-list" && <i className="skeleton-resource-icon" />}
          {scene === "repository" && <ToolIcon name="changes" />}
          {scene === "changes" && <i className="skeleton-status" />}
          {scene === "diff" && (
            <span className="skeleton-coordinates">
              <i />
              <i />
            </span>
          )}
          <i style={{ inlineSize: width }} />
          {scene === "repository" && <i className="skeleton-count" />}
        </span>
      ))}
    </>
  );
}

export function LoadingSkeleton({ scene, label }: { scene: Scene; label: string }) {
  return (
    <span className="loading-skeleton" data-scene={scene}>
      <DelayedSyncHint delay={200}>
        <span className="chat-sr-only skeleton-ready" role="status">
          {label}
        </span>
      </DelayedSyncHint>
      <span className="skeleton-art" aria-hidden="true">
        <Rows scene={scene} />
      </span>
    </span>
  );
}

export function ComposerSkeleton() {
  return (
    <span aria-hidden="true" className="chat-composer skeleton-chat-composer">
      <span className="composer-input composer-input-area composer-input-row">
        <span className="skeleton-chat-editor" />
        <span className="skeleton-chat-actions" />
      </span>
    </span>
  );
}

export function ChatRouteSkeleton({ label }: { label: string }) {
  return (
    <div className="turn-workbench" data-review-open={false}>
      <div className="chat-route-wait" data-established-thread>
        <div className="chat-transcript">
          <div className="chat-column">
            <LoadingSkeleton scene="chat" label={label} />
          </div>
        </div>
        <ComposerSkeleton />
      </div>
    </div>
  );
}
