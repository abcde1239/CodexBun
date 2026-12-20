import { messages } from "../locale";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useRememberSites } from "@renderer/features/settings/preferences/browserPreferences";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { browserAddressInput } from "@shared/computer/browserTab";
import type { FileIndexResult } from "@shared/workspace/fileManagement";
import { launcherTools, tools, type Tool } from "./TabStrip";
import { fileIcon, ToolIcon } from "./ToolIcon";

type Props = {
  workspacePath?: string;
  pending?: boolean;
  visible: boolean;
  focusSearch: boolean;
  suggested: readonly string[];
  onOpenTool: (tool: Tool) => void;
  onOpenFile: (path: string) => void;
  onOpenBrowser: (url: string, remember: boolean) => void;
};

export function ToolLauncher({
  workspacePath,
  pending,
  visible,
  focusSearch,
  suggested,
  onOpenTool,
  onOpenFile,
  onOpenBrowser,
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [value, setValue] = useState("");
  const [result, setResult] = useState<FileIndexResult | null>(null);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const remember = useRememberSites().value === "on";
  const scoped = Boolean(workspacePath && !pending);
  const query = value.trim();
  const urlInput = /^(?:[a-z][a-z\d+.-]*:|\/\/|www\.)/i.test(query);
  const url = browserAddressInput(query);
  const label = workspacePath ? messages.searchOrUrl : messages.enterUrl;

  useLayoutEffect(() => {
    if (visible && focusSearch) input.current?.focus({ preventScroll: true });
  }, [visible, focusSearch]);

  useLayoutEffect(() => {
    if (visible && scoped) return;
    request.current++;
    setSearching(false);
  }, [scoped, visible]);

  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );

  function update(value: string) {
    request.current++;
    setSearching(false);
    setResult(null);
    setError("");
    setValue(value);
  }

  async function submit(cursor?: number) {
    if (!visible || !query || searching) return;
    setError("");
    if (url) {
      onOpenBrowser(url.url, remember);
      return;
    }
    if (urlInput) {
      setError(messages.httpsOrLocal);
      return;
    }
    if (!scoped || !workspacePath) {
      setError(workspacePath ? messages.waitForProject : messages.httpsOnly);
      return;
    }
    if (query.length > 200) {
      setError(messages.queryLimit);
      return;
    }
    const id = ++request.current;
    setSearching(true);
    if (cursor === undefined) setResult(null);
    try {
      const rpc = await getDesktopRpc();
      if (id !== request.current) return;
      const found = await rpc.request.searchProjectIndex(
        { workspacePath, query, contents: false, cursor },
        { maxRequestTime: 300000 },
      );
      if (id === request.current) {
        setResult((previous) => {
          if (cursor === undefined || !previous) return found;
          const paths = new Set(previous.matches.map(({ path }) => path));
          return {
            ...found,
            matches: [...previous.matches, ...found.matches.filter(({ path }) => !paths.has(path))],
          };
        });
      }
    } catch {
      if (id === request.current) setError(messages.searchFailed);
    } finally {
      if (id === request.current) setSearching(false);
    }
  }

  function fileRows(paths: readonly string[], showLocation: boolean) {
    return paths.map((path) => {
      const detail = showLocation ? path : suggestedFileDetail(path);
      return (
        <li key={path}>
          <button type="button" title={path} onClick={() => scoped && onOpenFile(path)}>
            <ToolIcon file name={fileIcon(path)} />
            <span>
              <bdi>{path.split("/").at(-1)}</bdi>
              {detail && (
                <small>
                  <bdi>{detail}</bdi>
                </small>
              )}
            </span>
          </button>
        </li>
      );
    });
  }

  return (
    <section className="tools-start" aria-label={messages.toolLauncher}>
      <div className="tools-launcher-body">
        <form
          className="tools-search"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={`${id}-search`}>
            <ToolIcon name="search" />
          </label>
          <input
            id={`${id}-search`}
            ref={input}
            type="search"
            placeholder={label}
            aria-label={label}
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            value={value}
            onChange={(event) => update(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" && value) {
                event.preventDefault();
                update("");
              }
            }}
          />
          {query && (
            <button type="submit" aria-label={messages.submitSearchOrUrl} disabled={searching}>
              <ToolIcon name="return-key" />
            </button>
          )}
        </form>
        {(searching || error || (scoped && result && !result.matches.length)) && (
          <p className="tools-search-status" role="status">
            {searching ? messages.searching : error || messages.noMatches}
          </p>
        )}
        {scoped && result && result.matches.length > 0 && (
          <nav aria-label={messages.searchResults}>
            <h3>{messages.searchResults}</h3>
            <ul>
              {fileRows(
                result.matches.map(({ path }) => path),
                true,
              )}
            </ul>
            {result.nextCursor !== undefined && (
              <button
                type="button"
                disabled={searching}
                onClick={() => void submit(result.nextCursor)}
              >
                {messages.loadMoreFiles}
              </button>
            )}
          </nav>
        )}
        {workspacePath && (
          <>
            <h3>{messages.open}</h3>
            <div className="tools-cards">
              {launcherTools.map((tool) => (
                <button
                  type="button"
                  key={tool}
                  disabled={pending}
                  aria-keyshortcuts={tool === "terminal" ? "Control+`" : undefined}
                  onClick={() => onOpenTool(tool)}
                >
                  <ToolIcon name={tool === "changes" ? "turn-review" : tool} />
                  {tools[tool]}
                </button>
              ))}
            </div>
            {scoped && !query && suggested.length > 0 && (
              <nav aria-label={messages.suggestions}>
                <h3>{messages.suggestions}</h3>
                <ul>{fileRows(suggested, false)}</ul>
              </nav>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function suggestedFileDetail(path: string) {
  if (/\.xlsx$/i.test(path)) return messages.spreadsheet;
  if (/\.docx$/i.test(path)) return messages.document;
  if (/\.pptx$/i.test(path)) return messages.presentation;
  return path.includes("/") ? path : undefined;
}
