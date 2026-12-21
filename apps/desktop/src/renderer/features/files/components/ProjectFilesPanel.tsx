import { messages } from "../locale";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { MessageMarkdown } from "@renderer/features/messages/components/MessageMarkdown";
import { fileIcon, ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { useProjectRead, type FileLocation as Location } from "../hooks/useProjectRead";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  projectFileErrors,
  type DocumentRange,
  type ProjectDirectory,
  type ProjectDirectoryEntry,
  type ProjectFilePreview as Preview,
} from "@shared/workspace/projectFiles";
import { getProjectDirectory, getProjectFile } from "@renderer/services/projectTools/files";
import { fileReadErrors } from "../readErrors";
import "./project-files.css";
import { FileEditor, ProjectFileSearch } from "./FileEditor";
import { FileOperations } from "./FileOperations";
import { DocumentReader, initialDocumentRange } from "./DocumentReader";

const SyntaxCode = lazy(async () => ({
  default: (await import("@renderer/features/messages/components/SyntaxCode")).SyntaxCode,
}));

type Workspace = { workspacePath: string };
type Selection = {
  generation: number;
  filter: string;
  selected: string | null;
  select: (path: string | null) => void;
};
function FilePreviewSurface({
  standalone,
  title,
  children,
}: {
  standalone?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      className="project-file-preview"
      data-standalone={standalone || undefined}
      aria-label={standalone ? messages.preview : messages.previewAndEdit}
    >
      <h3>
        <bdi>{title}</bdi>
      </h3>
      {children}
    </section>
  );
}

export const ProjectMarkdownFilePreview = memo(function ProjectMarkdownFilePreview({
  name,
  markdown,
}: {
  name: string;
  markdown: string;
}) {
  const title = `${name} · SKILL.md`;
  return (
    <FilePreviewSurface standalone title={title}>
      <div
        className="project-file-reader project-file-markdown"
        role="region"
        aria-label={title}
        tabIndex={0}
      >
        <MessageMarkdown text={markdown} previewOnly />
      </div>
    </FilePreviewSurface>
  );
});

type ProjectPreviewProps = Location & {
  standalone?: boolean;
  line?: number;
  endLine?: number;
  onRead?: (path: string, available: boolean) => void;
};

export const ProjectFilePreview = memo(function ProjectFilePreview(props: ProjectPreviewProps) {
  const key = JSON.stringify([props.workspacePath, props.relativePath]);
  const range = initialDocumentRange(props.relativePath);
  return range ? (
    <ProjectDocumentPreview key={key} {...props} range={range} />
  ) : (
    <ProjectSourcePreview key={key} {...props} />
  );
});

function ProjectDocumentPreview({
  workspacePath,
  relativePath,
  standalone,
  onRead,
  range,
}: ProjectPreviewProps & { range: DocumentRange }) {
  const read = useCallback(
    async (documentRange: DocumentRange) => {
      const value = await getProjectFile(workspacePath, relativePath, documentRange);
      if (!("documentText" in value)) throw new Error(projectFileErrors.unsupported);
      return { text: value.documentText, documentPage: value.documentPage };
    },
    [workspacePath, relativePath],
  );
  return (
    <FilePreviewSurface standalone={standalone} title={relativePath}>
      <DocumentReader
        initialRange={range}
        read={read}
        onInitialRead={(available) => onRead?.(relativePath, available)}
      />
    </FilePreviewSurface>
  );
}

function ProjectSourcePreview({
  standalone,
  line: requestedLine,
  endLine: requestedEndLine,
  onRead,
  ...location
}: ProjectPreviewProps) {
  const [cursor, setCursor] = useState(0);
  const load = useCallback(
    (workspace: string, path: string) =>
      cursor ? getProjectFile(workspace, path, undefined, cursor) : getProjectFile(workspace, path),
    [cursor],
  );
  const result = useProjectRead<Preview>(location, load);
  const page = result.phase === "ready" && "pageText" in result.value ? result.value : undefined;
  const pagination = messages.pagination.pdf;
  const busy = page?.page !== cursor + 1;
  useLayoutEffect(() => {
    if (result.phase !== "loading") onRead?.(location.relativePath, result.phase === "ready");
  }, [result, location.relativePath, onRead]);
  const code = useRef<HTMLPreElement>(null);
  const [brokenImage, setBrokenImage] = useState(false);
  const source = result.phase === "ready" && "text" in result.value ? result.value.text : undefined;
  const lastLine = useMemo(() => source?.split("\n").length, [source]);
  const line = requestedLine && lastLine && Math.min(requestedLine, lastLine);
  const endLine = requestedEndLine && lastLine && Math.min(requestedEndLine, lastLine);
  useLayoutEffect(() => {
    if (!code.current || !line || result.phase !== "ready") return;
    const height = parseFloat(getComputedStyle(code.current).lineHeight);
    code.current.scrollTop = Math.max(0, (line - 1) * height - code.current.clientHeight / 3);
  }, [line, result]);
  return (
    <FilePreviewSurface standalone={standalone} title={location.relativePath}>
      {result.phase === "loading" && (
        <div role="status">
          <LoadingSkeleton
            scene={fileIcon(location.relativePath) === "image" ? "image" : "source"}
            label={messages.loadingFile}
          />
        </div>
      )}
      {result.phase === "error" && <p role="alert">{result.message}</p>}
      {result.phase === "ready" &&
        ("imageUrl" in result.value ? (
          brokenImage ? (
            <p role="alert">{messages.imageDecodeFailed}</p>
          ) : (
            <img
              className="project-preview-image"
              src={result.value.imageUrl}
              alt={location.relativePath}
              onError={() => setBrokenImage(true)}
            />
          )
        ) : "pageText" in result.value ? (
          <>
            <div
              className="document-reader-controls"
              role="group"
              aria-label={messages.documentPagination}
            >
              <button
                type="button"
                disabled={busy || cursor === 0}
                aria-disabled={busy || cursor === 0}
                onClick={() => setCursor(cursor - 1)}
              >
                {pagination.previous}
              </button>
              <span role="status">
                {pagination.status(result.value.page, result.value.pageCount)}
              </span>
              <button
                type="button"
                disabled={busy || cursor + 1 >= result.value.pageCount}
                aria-disabled={busy || cursor + 1 >= result.value.pageCount}
                onClick={() => setCursor(cursor + 1)}
              >
                {pagination.next}
              </button>
            </div>
            <pre key={result.value.page} aria-busy={busy} tabIndex={0}>
              <code>{result.value.pageText}</code>
            </pre>
          </>
        ) : !("text" in result.value) ? (
          <p role="alert">{fileReadErrors.unsupported}</p>
        ) : standalone ? (
          <pre
            ref={code}
            tabIndex={0}
            aria-label={line ? messages.lineContent(line, endLine) : messages.fileContent}
            style={
              line
                ? ({
                    "--range-top": `${line - 1}lh`,
                    "--range-height": `${(endLine ?? line) - line + 1}lh`,
                  } as CSSProperties)
                : undefined
            }
            data-line={line}
          >
            <Suspense fallback={<code>{result.value.text}</code>}>
              <SyntaxCode
                text={result.value.text}
                language={location.relativePath.split(".").at(-1)}
              />
            </Suspense>
          </pre>
        ) : (
          <FileEditor
            key={location.relativePath}
            workspacePath={location.workspacePath}
            path={location.relativePath}
            text={result.value.text}
          />
        ))}
    </FilePreviewSurface>
  );
}

function Entry({
  workspacePath,
  generation,
  entry,
  selected,
  select,
  filter,
}: Workspace & Selection & { entry: ProjectDirectoryEntry }) {
  const [open, setOpen] = useState(false);
  const path = entry.relativePath;
  if (entry.kind === "directory")
    return (
      <li>
        <details
          onToggle={(event) => {
            if (event.target !== event.currentTarget) return;
            const next = event.currentTarget.open;
            setOpen(next);
            if (!next && selected?.startsWith(`${path}/`)) select(null);
          }}
        >
          <summary title={path}>
            <bdi>{entry.name}</bdi>
          </summary>
          {open && (
            <Directory
              generation={generation}
              workspacePath={workspacePath}
              relativePath={path}
              filter={filter}
              selected={selected}
              select={select}
            />
          )}
        </details>
      </li>
    );
  return (
    <li>
      <button
        className="project-file-row"
        type="button"
        title={path}
        aria-expanded={selected === path}
        onClick={() => select(selected === path ? null : path)}
      >
        <ToolIcon file name={fileIcon(path)} />
        <bdi>{entry.name}</bdi>
      </button>
    </li>
  );
}
function Directory(props: Location & Selection) {
  return <DirectoryPage key={`${props.relativePath}:${props.generation}`} {...props} cursor={0} />;
}
function DirectoryPage(props: Location & Selection & { cursor: number }) {
  const [more, setMore] = useState(false);
  const load = useCallback(
    (workspace: string, path: string) =>
      getProjectDirectory(workspace, path, props.cursor, props.generation > 0),
    [props.cursor, props.generation],
  );
  const result = useProjectRead<ProjectDirectory>(props, load, props.generation);
  if (result.phase === "loading")
    return (
      <div role="status">
        <LoadingSkeleton scene="tree" label={messages.loadingDirectory} />
      </div>
    );
  if (result.phase === "error") return <p role="alert">{result.message}</p>;
  const { nextCursor } = result.value;
  const entries = result.value.entries.filter(
    (entry) =>
      !props.filter ||
      entry.kind === "directory" ||
      entry.name.toLowerCase().includes(props.filter.trim().toLowerCase()),
  );
  return (
    <>
      {entries.length ? (
        <ul>
          {entries.map((entry) => (
            <Entry key={entry.relativePath} {...props} entry={entry} />
          ))}
        </ul>
      ) : (
        nextCursor === undefined && props.cursor === 0 && <p>{messages.noEntries}</p>
      )}
      {nextCursor !== undefined &&
        (more ? (
          <DirectoryPage key={nextCursor} {...props} cursor={nextCursor} />
        ) : (
          <button type="button" onClick={() => setMore(true)}>
            {messages.moreEntries}
          </button>
        ))}
    </>
  );
}

// CodexMonitor dd61b9a: features/files/components/{FileTreePanel,FilePreviewPopover}
// and layout/hooks/layoutNodes/buildGitNodes. Keep the folder-first, indented list;
// load directories on demand and share the scoped reader with standalone file tabs.
type PanelProps = Workspace & {
  initialPath?: string;

  name?: string;
  onChanges?: () => void;
  onFileRead?: (relativePath: string, available: boolean) => void;
};
export const ProjectFilesPanel = memo(function ProjectFilesPanel(props: PanelProps) {
  return <WorkspaceFiles key={props.workspacePath} {...props} />;
});
function WorkspaceFiles({ workspacePath, onFileRead, initialPath, name, onChanges }: PanelProps) {
  const [generation, refresh] = useState(0);
  const [selection, setSelection] = useState({ path: initialPath ?? null, revision: 0, token: {} });
  const selected = selection.path;
  const panel = useRef<HTMLElement>(null);
  function select(path: string | null) {
    if (path && panel.current && panel.current.clientWidth > 0 && panel.current.clientWidth <= 315)
      setTree(false);
    setSelection((current) =>
      current.path === path ? current : { path, revision: current.revision + 1, token: {} },
    );
  }
  const [filter, setFilter] = useState("");
  const [tree, setTree] = useState(true);
  const [search, setSearch] = useState(false);
  const [all, setAll] = useState(true);
  const [changes, setChanges] = useState(false);
  const rootName = name ?? workspacePath.split(/[\\/]/).filter(Boolean).pop() ?? workspacePath;
  return (
    <section ref={panel} className="project-files-panel" aria-label={messages.projectFiles}>
      <header>
        <span className="file-breadcrumb" title={selected ?? workspacePath}>
          <bdi>{/^[a-z]:/i.exec(workspacePath)?.[0] ?? rootName}</bdi>
          {selected && (
            <>
              {" "}
              / <bdi>{selected}</bdi>
            </>
          )}
        </span>
        <FileOperations
          workspacePath={workspacePath}
          selected={selected}
          changed={(path) => {
            if (path !== undefined) {
              setSelection((current) =>
                current.token === selection.token
                  ? { path, revision: current.revision + 1, token: {} }
                  : current,
              );
            }
            refresh((value) => value + 1);
          }}
        />
        <button
          type="button"
          aria-label={messages.searchFiles}
          title={messages.searchFiles}
          aria-expanded={tree && search}
          onClick={() => {
            setSearch(!tree || !search);
            setTree(true);
          }}
        >
          <ToolIcon name="fileSearch" />
        </button>
        <button
          type="button"
          aria-label={messages.fileTree}
          data-hover-tag={messages.fileTree}
          aria-expanded={tree}
          onClick={() => setTree(!tree)}
        >
          <ToolIcon name="files" />
        </button>
      </header>
      <div className="project-file-columns" data-tree={tree}>
        <div className="project-file-reader">
          {!selected && (
            <div className="file-empty">
              <ToolIcon name="folders" />
              <strong>{messages.openFile}</strong>
              <span>{messages.pickFile}</span>
            </div>
          )}
          {selected && (
            <ProjectFilePreview
              key={`${selected}:${selection.revision}`}
              workspacePath={workspacePath}
              relativePath={selected}
              onRead={onFileRead}
            />
          )}
        </div>
        <div className="project-files-list" hidden={!tree}>
          {search && <ProjectFileSearch workspacePath={workspacePath} onOpen={select} />}
          <div className="file-tree-heading">
            <ToolIcon name="files" />
            <bdi>{rootName}</bdi>
          </div>
          <div className="file-filter">
            <ToolIcon name="search" />
            <input
              type="search"
              placeholder={messages.filterFiles}
              aria-label={messages.filterExpanded}
              value={filter}
              onChange={(e) => setFilter(e.currentTarget.value)}
            />
            <button
              type="button"
              aria-label={messages.refreshDirectory}
              data-hover-tag={messages.refreshDirectory}
              onClick={() => {
                refresh((g) => g + 1);
                setSelection((current) => ({ ...current, revision: current.revision + 1 }));
              }}
            >
              <ToolIcon name="reload" />
            </button>
          </div>
          <button
            type="button"
            className="file-group"
            aria-expanded={changes}
            onClick={() => setChanges(!changes)}
          >
            {messages.changedFiles}
          </button>
          {changes && (
            <ChangedFiles
              key={generation}
              workspacePath={workspacePath}
              filter={filter}
              selected={selected}
              select={select}
              onChanges={onChanges}
            />
          )}
          <button
            type="button"
            className="file-group"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {messages.allFiles}
          </button>
          <div hidden={!all}>
            {" "}
            <Directory
              generation={generation}
              workspacePath={workspacePath}
              relativePath=""
              selected={selected}
              filter={filter}
              select={select}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function ChangedFiles({
  workspacePath,
  filter,
  selected,
  select,
  onChanges,
}: Workspace & Omit<Selection, "generation"> & Pick<PanelProps, "onChanges">) {
  const result = useProjectRead({ workspacePath, relativePath: "" }, getGitWorktreeStatus);
  if (result.phase === "loading")
    return <LoadingSkeleton scene="tree" label={messages.loadingChanges} />;
  if (result.phase === "error") return <p role="alert">{messages.gitStatusFailed}</p>;
  const paths = [...new Set(result.value.entries.map((entry) => entry.path))].filter((path) =>
    path.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <div className="file-changes">
      {paths.map((path) => (
        <button
          type="button"
          className="project-file-row"
          key={path}
          aria-expanded={path === selected}
          onClick={() => select(path)}
        >
          <ToolIcon file name={fileIcon(path)} />
          <bdi>{path}</bdi>
        </button>
      ))}
      {!paths.length && (
        <p>
          {!result.value.isRepository
            ? messages.notGitRepo
            : filter
              ? messages.noMatchingFiles
              : messages.noChanges}
        </p>
      )}
      {result.value.truncated && <p>{messages.partialChanges}</p>}
      {onChanges && result.value.isRepository && (
        <button type="button" onClick={onChanges}>
          {messages.viewDiff}
        </button>
      )}
    </div>
  );
}
