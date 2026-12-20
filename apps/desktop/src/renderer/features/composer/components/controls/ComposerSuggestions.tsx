import { AgentAvatar } from "../../../threads/components/activity/AgentAvatar";
import { ThemeIcon } from "./ThemeIcon";
import { useLayoutEffect, useRef } from "react";
import type { ComposerSuggestion } from "../../hooks/useComposerSuggestions";
import { resourceKindLabel } from "../resources/resourceDraftTypes";
import { ResourceIcon } from "../resources/ResourceMention";
import { ToolIcon, fileIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { ComputerIcon } from "./ComputerIcon";
import { composerSuggestionsMessages as messages } from "../../suggestionsLocale";
import "./composer-suggestions.css";

const paths: Record<string, string> = {
  mcp: "M4 12 12 4a4 4 0 015.6 5.6L10 17m-3-2 8-8m3 2a4 4 0 012 6l-6 6-3-3",
  pet: "M4 10 3 4l6 3a12 12 0 016 0l6-3-1 6a8 7 0 11-16 0ZM9 13v1m6-1v1m-4 3h2",
  usage: "M3 17a10 10 0 0118 0M12 16l5-6M6 14h1m5-6v1",
  review: "M4 4h16v12H9l-5 4zM8 10l3 3 5-6",
  model: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10",
  reasoning: "M9 18h6m-5 3h4M9 15a7 7 0 116 0l-1 1h-4z",
  files: "M9 14V6a4 4 0 0 1 8 0v10a6 6 0 0 1-12 0V8m8-2v10a2 2 0 0 1-4 0v-2",
  plan: "M9 5H5v16h14V5h-4M9 3h6v4H9zM8 11h8m-8 4h8m-8 3h5",
  sketch: "M2 17C8 8 18 1 20 5s-12 11-12 15 8-6 10-4-1 4 4 4",
  apps: "M9 4v5m6-5v5m-8 0h10v4a5 5 0 0 1-10 0V9Zm5 9v3",
  skills: "M4 7l4-4 4 4-4 4-4-4zm8 8 4-4 4 4-4 4-4-4zM4 17l3-3m3-3 3-3m3-3 2-2",
  side: "M3 4h18v16H3zM15 4v16m3-11v6",
  new: "M3 4h18v16H3zM8 12h8m-4-4v8",
  status: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10h.01",
  rename: "M13.5 6.5l4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20z",
  pin: "M16 9V4H8v5l-3 3v2h14v-2zM12 14v7",
  archive: "M3 4h18v5H3zM5 9v11h14V9m-9 4h4",
  command: "M4 4h16v16H4zM7 9l3 3-3 3m6 0h4",
  check: "m5 12 4 4L19 6",
};

function SuggestionIcon({ name }: { name: string }) {
  if (name === "theme-create") return <ThemeIcon />;
  if (name === "computer") return <ComputerIcon />;
  if (name === "plugins") return <ResourceIcon kind="plugins" />;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={Object.hasOwn(paths, name) ? paths[name] : paths.command} />
    </svg>
  );
}

function groupLabel(group: ComposerSuggestion["group"]) {
  if (group === "commands") return undefined;
  if (group === "agents") return messages.agents;
  if (group === "files") return messages.files;
  return group === "add" ? messages.add : resourceKindLabel(group);
}

export function ComposerSuggestions({
  id,
  trigger,
  items,
  status,
  quietStatus,
  activeIndex,
  highlightAt,
  choose,
}: {
  id: string;
  trigger: "@" | "$" | "/";
  items: readonly ComposerSuggestion[];
  status?: string;
  quietStatus?: string;
  activeIndex: number;
  highlightAt: (index: number) => void;
  choose: (id: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const activeOption = useRef<HTMLDivElement>(null);
  const activeId = items[activeIndex]?.id;
  const visible = items.length > 0 || Boolean(status);
  useLayoutEffect(() => {
    const node = panel.current;
    const anchor = node?.parentElement;
    if (!node || !anchor) return;
    const size = () => {
      const { top, bottom } = anchor.getBoundingClientRect();
      const below = window.innerHeight - bottom;
      const down = top < 320 && below > top;
      node.dataset.placement = down ? "below" : "above";
      node.style.setProperty("--suggestion-room", `${Math.max(0, (down ? below : top) - 16)}px`);
    };
    window.addEventListener("scroll", size, true);
    size();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(size) : null;
    observer?.observe(anchor);
    window.addEventListener("resize", size);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", size, true);
      window.removeEventListener("resize", size);
    };
  }, [visible]);
  useLayoutEffect(() => {
    const node = panel.current;
    const option = activeOption.current;
    if (!node || !option) return;
    const outer = node.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.bottom > outer.bottom) node.scrollTop += row.bottom - outer.bottom;
    else if (row.top < outer.top) node.scrollTop -= outer.top - row.top;
  }, [activeIndex, activeId]);
  const groups = new Map<
    ComposerSuggestion["group"],
    { item: ComposerSuggestion; index: number }[]
  >();
  items.forEach((item, index) => {
    const rows = groups.get(item.group);
    if (rows) rows.push({ item, index });
    else groups.set(item.group, [{ item, index }]);
  });

  if (!visible)
    return quietStatus ? (
      <p className="chat-sr-only" role="status">
        {quietStatus}
      </p>
    ) : null;

  return (
    <div className="composer-suggestions-panel" ref={panel}>
      {items.length > 0 && (
        <div
          id={id}
          role="listbox"
          aria-label={trigger === "/" ? messages.commands : messages.references}
        >
          {[...groups].map(([group, rows]) => {
            const label = groupLabel(group);
            const options = rows.map(({ item, index }) => (
              <div
                key={item.id}
                ref={index === activeIndex ? activeOption : undefined}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                aria-disabled={"disabled" in item && item.disabled ? true : undefined}
                className="composer-suggestion"
                title={"path" in item ? item.path : undefined}
                data-icon={"reference" in item ? item.group : item.icon}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => event.preventDefault()}
                onMouseEnter={() => highlightAt(index)}
                onClick={() => choose(item.id)}
              >
                {item.group === "agents" ? (
                  <AgentAvatar id={item.id.slice(4)} />
                ) : "reference" in item ? (
                  <ResourceIcon {...item.reference} />
                ) : "path" in item ? (
                  <ToolIcon file name={fileIcon(item.path)} />
                ) : (
                  <SuggestionIcon name={item.icon ?? "command"} />
                )}
                <bdi>{item.title}</bdi>
                {"description" in item && item.description && <small>{item.description}</small>}
                {"active" in item && item.active && (
                  <>
                    <SuggestionIcon name="check" />
                    <span className="chat-sr-only">{messages.active}</span>
                  </>
                )}
              </div>
            ));
            return label ? (
              <div key={group} role="group" aria-labelledby={`${id}-${group}`}>
                <p id={`${id}-${group}`} className="composer-suggestions-heading">
                  {label}
                </p>
                {options}
              </div>
            ) : (
              options
            );
          })}
        </div>
      )}
      {status && (
        <p className="composer-suggestions-status" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
