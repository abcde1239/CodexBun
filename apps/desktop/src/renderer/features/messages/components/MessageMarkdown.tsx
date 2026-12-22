import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import type { WebLinkRequest } from "./ExternalWebLinkDialog";
import {
  createContext,
  memo,
  useContext,
  useId,
  lazy,
  Suspense,
  useMemo,
  type ReactNode,
  type ReactElement,
  type ComponentProps,
} from "react";
import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";
import { MarkdownBlock } from "./MarkdownBlock";
import { localLocation } from "@shared/workspace/localLocation";
import { MarkdownFileReference } from "./MarkdownFileReference";
import { ReplyDocument, documentPreviewRange } from "./ReplyDocument";
import { ReplyImage } from "./ReplyImage";
import { inlinePreviewImage, previewImagePath } from "@shared/workspace/previewImage";
import { replyMarkdownPlugins } from "../replyMarkdownPlugins";

import { parseExternalWebLink, type ExternalWebLink } from "@shared/computer/externalWebLink";
import { projectMarkdownTarget } from "@codexbun/presentation/projectFileLink";
const SyntaxCode = lazy(async () => ({ default: (await import("./SyntaxCode")).SyntaxCode }));

// The custom link and image components decide which destinations can reach the DOM.
const textLinkUrl: UrlTransform = (url, key, node) =>
  (node.tagName === "a" && key === "href") || (node.tagName === "img" && key === "src")
    ? url
    : undefined;

export type MessageLinkActions = {
  previewOnly?: boolean;
  workspacePath?: string;
  onOpenProjectFile?: (path: string, line?: number, endLine?: number) => void;
  onConfirmWebLink?: (target: WebLinkRequest) => void;
  previewProjectImages?: boolean;
};
const MessageLinkContext = createContext<MessageLinkActions & { source?: string; scope?: string }>(
  {},
);
const LinkedImage = createContext(false);

function WebReference({
  target,
  confirm,
  children,
}: {
  target: ExternalWebLink;
  confirm: (link: WebLinkRequest) => void;
  children: ReactNode;
}) {
  return (
    <ResourceButton
      className="markdown-web-link"
      aria-haspopup="dialog"
      title="在浏览器中打开（需确认）"
      onClick={() => confirm(target)}
      copyText={target.url}
      copyLabel={resourceLabels.url}
      actions={[
        {
          action: "system",
          label: resourceLabels.system,
          run: () => confirm({ ...target, destination: "system" }),
        },
        {
          action: "builtin",
          label: resourceLabels.builtin,
          run: () => confirm({ ...target, destination: "builtin" }),
        },
      ]}
    >
      {children}
    </ResourceButton>
  );
}
const MessageImage: NonNullable<Components["img"]> = ({ src, alt }) => {
  const { workspacePath, onOpenProjectFile, onConfirmWebLink, previewOnly, previewProjectImages } =
    useContext(MessageLinkContext);
  const linked = useContext(LinkedImage);
  const name = alt || "图片";
  if (previewOnly || linked || !src) return <span>{name}</span>;
  if (src.startsWith("data:")) {
    const inlineSource = inlinePreviewImage(src);
    return inlineSource ? (
      <ReplyImage key={src} name={name} src={inlineSource} />
    ) : (
      <span>{name}（无法预览图片）</span>
    );
  }
  const web = parseExternalWebLink(src);
  if (web && onConfirmWebLink) {
    return (
      <WebReference key={web.url} target={web} confirm={onConfirmWebLink}>
        {name}（在浏览器中查看）
      </WebReference>
    );
  }
  const target = projectMarkdownTarget(src, workspacePath);
  const path = target.path;
  if (previewProjectImages && workspacePath && path && previewImagePath.test(path)) {
    return (
      <ReplyImage
        key={JSON.stringify([workspacePath, path])}
        name={name}
        project={{ workspacePath, path }}
      />
    );
  }
  if (path && onOpenProjectFile) {
    return (
      <MarkdownFileReference
        key={JSON.stringify([workspacePath, path, target.line, target.endLine])}
        path={path}
        workspacePath={workspacePath}
        line={target.line}
        endLine={target.endLine}
        onOpen={onOpenProjectFile}
      >
        {name}
      </MarkdownFileReference>
    );
  }
  return <span>{name}</span>;
};

const MessageLink: NonNullable<Components["a"]> = ({ href, children, node, id }) => {
  const {
    workspacePath,
    onOpenProjectFile,
    onConfirmWebLink,
    source,
    previewOnly,
    previewProjectImages,
    scope,
  } = useContext(MessageLinkContext);
  // The same visible label, without making stale text a link or growing the line with its URL.
  if (previewOnly) return <span className="markdown-link-text">{children}</span>;
  if (
    href?.startsWith("#user-content-fn") &&
    node &&
    ("dataFootnoteRef" in node.properties || "dataFootnoteBackref" in node.properties)
  ) {
    const ref = "dataFootnoteRef" in node.properties;
    const targetId = scope + href.slice(1);
    return (
      <a
        className="markdown-footnote"
        id={id ? scope + id : undefined}
        href={"#" + targetId}
        aria-label={
          ref
            ? `查看脚注 ${node.children[0]?.type === "text" ? node.children[0].value : ""}`.trim()
            : "返回脚注引用"
        }
        onClick={(event) => {
          event.preventDefault();
          event.currentTarget.closest("dialog")?.close();
          const target = document.getElementById(targetId);
          target?.focus({ preventScroll: true });
          target?.scrollIntoView?.({ block: "nearest" });
        }}
      >
        {children}
      </a>
    );
  }
  const offset = node?.position?.start.offset;
  const marker = offset === undefined ? undefined : source?.[offset];
  // Keep GFM's bare/autolink-literal URLs inert. Only authored link syntax opts in.
  const web = onConfirmWebLink && (marker === "[" || marker === "<") && parseExternalWebLink(href);
  if (web && onConfirmWebLink)
    return (
      <WebReference key={web.url} target={web} confirm={onConfirmWebLink}>
        <LinkedImage.Provider value>{children}</LinkedImage.Provider>
      </WebReference>
    );
  const target = href ? projectMarkdownTarget(href, workspacePath) : {};
  const outside = localLocation(target.outsidePath);
  if (outside) {
    const label = typeof children === "string" && children === href ? outside : children;
    return (
      <MarkdownFileReference
        key={outside}
        path={outside}
        line={target.line}
        endLine={target.endLine}
        external
      >
        <LinkedImage.Provider value>{label}</LinkedImage.Provider>
      </MarkdownFileReference>
    );
  }
  const path = target.path;
  const range = marker === "[" && path && !target.line && documentPreviewRange(path);
  const preview =
    previewProjectImages && workspacePath && path && !target.line && previewImagePath.test(path) ? (
      <ReplyImage
        key={JSON.stringify([workspacePath, path])}
        name={path.split("/").at(-1) || path}
        project={{ workspacePath, path }}
      />
    ) : null;
  if (path && onOpenProjectFile)
    return (
      <>
        <MarkdownFileReference
          key={JSON.stringify([workspacePath, path, target.line, target.endLine])}
          path={path}
          workspacePath={workspacePath}
          line={target.line}
          endLine={target.endLine}
          onOpen={onOpenProjectFile}
        >
          <LinkedImage.Provider value>{children}</LinkedImage.Provider>
        </MarkdownFileReference>
        {preview}
        {range && previewProjectImages && workspacePath && (
          <ReplyDocument
            range={range}
            key={JSON.stringify([workspacePath, path, "document"])}
            workspace={workspacePath}
            path={path}
          />
        )}
      </>
    );
  if (preview) return preview;
  return (
    <span className="markdown-link-text">
      {children}
      {offset !== undefined &&
        href &&
        children !== href &&
        children !== href.replace(/^mailto:/i, "") && (
          <>
            （<bdi>{href}</bdi>）
          </>
        )}
      {(onOpenProjectFile || previewProjectImages) && target.reason && (
        <small>〔{target.reason}〕</small>
      )}
    </span>
  );
};
function ReadingBlock(props: ComponentProps<typeof MarkdownBlock>) {
  return useContext(MessageLinkContext).previewOnly ? (
    <div className="markdown-block">
      <div>{props.children}</div>
    </div>
  ) : (
    <MarkdownBlock {...props} />
  );
}
const components: Components = {
  a: MessageLink,
  li: function ListItem({ node: _node, id, ...props }) {
    const { scope } = useContext(MessageLinkContext);
    return <li {...props} id={id ? scope + id : undefined} tabIndex={id ? -1 : undefined} />;
  },
  h2: function Heading({ node: _node, id, ...props }) {
    const { scope } = useContext(MessageLinkContext);
    return (
      <h2
        {...props}
        className={id === "footnote-label" ? "chat-sr-only" : props.className}
        id={id ? scope + id : undefined}
      />
    );
  },
  img: MessageImage,
  pre: ({ node, children }) => {
    const code = node?.children[0];
    const classes = code?.type === "element" && code.properties.className;
    const language = Array.isArray(classes)
      ? classes
          .find(
            (value): value is string => typeof value === "string" && value.startsWith("language-"),
          )
          ?.slice("language-".length)
      : undefined;
    return (
      <ReadingBlock kind="code">
        <div className="markdown-codeblock">
          {language && (
            <div className="markdown-codeblock-language" dir="auto">
              {language}
            </div>
          )}
          <pre role="region" aria-label="回复中的代码块" tabIndex={0}>
            {code?.type === "element" && code.children[0]?.type === "text" ? (
              <Suspense
                fallback={
                  <code className={language ? `language-${language}` : undefined}>
                    {code.children[0].value}
                  </code>
                }
              >
                <SyntaxCode language={language} text={code.children[0].value} sourceNode={code} />
              </Suspense>
            ) : (
              children
            )}
          </pre>
        </div>
      </ReadingBlock>
    );
  },
  table: ({ children }) => (
    <ReadingBlock kind="table">
      <div className="markdown-table-wrap" role="region" aria-label="回复中的表格" tabIndex={0}>
        <table>{children}</table>
      </div>
    </ReadingBlock>
  ),
};

const markdownOptions = {
  remarkPlugins: replyMarkdownPlugins,
  remarkRehypeOptions: { footnoteLabel: "脚注" },
  components,
  urlTransform: textLinkUrl,
  skipHtml: true,
};
// Editing a draft or streaming a later item need not parse unchanged replies again.
const Markdown = memo(ReactMarkdown);

// The cache stores only presentation elements for exact, settled source text.
// Link components resolve permissions, paths and callbacks from the mounted view's context.
const maxEntries = 192;
const maxSourceUnits = 512 * 1024;
const maxEntryUnits = 32 * 1024;
const rendered = new Map<string, ReactElement>();
let sourceUnits = 0;

function settledMarkdown(source: string) {
  const prior = rendered.get(source);
  if (prior) {
    rendered.delete(source);
    rendered.set(source, prior);
    return prior;
  }
  const tree = ReactMarkdown({ ...markdownOptions, children: source });
  rendered.set(source, tree);
  sourceUnits += source.length;
  while (rendered.size > maxEntries || sourceUnits > maxSourceUnits) {
    const oldest = rendered.keys().next().value;
    if (oldest === undefined) break;
    rendered.delete(oldest);
    sourceUnits -= oldest.length;
  }
  return tree;
}

export function MessageMarkdown({
  text,
  workspacePath,
  onOpenProjectFile,
  onConfirmWebLink,
  previewProjectImages,
  cacheSettled = false,
  previewOnly = false,
}: { text: string; cacheSettled?: boolean } & MessageLinkActions) {
  const scope = useId();
  const links = useMemo(
    () => ({
      workspacePath,
      onOpenProjectFile,
      onConfirmWebLink,
      previewProjectImages,
      previewOnly,
      scope,
      source: text,
    }),
    [
      workspacePath,
      onOpenProjectFile,
      onConfirmWebLink,
      previewProjectImages,
      previewOnly,
      scope,
      text,
    ],
  );
  return (
    <div className="message-markdown" dir="auto">
      <MessageLinkContext.Provider value={links}>
        {cacheSettled && text.length > 0 && text.length <= maxEntryUnits ? (
          settledMarkdown(text)
        ) : (
          <Markdown {...markdownOptions}>{text}</Markdown>
        )}
      </MessageLinkContext.Provider>
    </div>
  );
}
