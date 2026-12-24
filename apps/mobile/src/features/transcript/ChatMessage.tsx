import { accents, typeScale } from "../../shared/theme/cardStyles";
import { stableMarkdownEnd } from "./streamingMarkdown";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { Fragment, memo, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MessageActionSheet } from "./MessageActionSheet";
import { copyMessage } from "../../shared/clipboard";
import type { FootnoteDefinition, Image, ImageReference, Nodes, PhrasingContent } from "mdast";
import { parseMessageMarkdown } from "@codexbun/presentation/markdown";
import { projectMarkdownTarget } from "@codexbun/presentation/projectFileLink";
import type {
  MobileFileLink,
  MobileFilePreview,
  MobileMessageAttachment,
  ResourceLabel,
} from "@codexbun/mobile-protocol/chats";
import { resourceRuns } from "@codexbun/presentation/resources";
import { ResourceMention } from "../resources/ResourceMention";
import { ControlPressable, Icon, Header, usePalette } from "../../shared/ui/Controls";
import { LinkPopover, webTarget } from "../resources/LinkPopover";
import { FileBadge } from "../resources/FileBadge";
import { MessageAttachments } from "./MessageAttachments";
import { userBubbleStyles } from "./userBubbleStyles";
import { transcriptMessages } from "../../shared/messages/transcript";

type MarkdownPart = PhrasingContent[] | { name: string; preview: MobileFileLink };

// React Native cannot lay out an interactive image card inside Text. Preserve
// Markdown order by placing each card between the surrounding text runs.
function splitImages(
  nodes: PhrasingContent[],
  image: (node: Image | ImageReference) => Exclude<MarkdownPart, PhrasingContent[]> | undefined,
): MarkdownPart[] {
  const parts: MarkdownPart[] = [];
  let run: PhrasingContent[] = [];
  function add(part: MarkdownPart) {
    if (Array.isArray(part)) run.push(...part);
    else {
      if (run.length) parts.push(run);
      parts.push(part);
      run = [];
    }
  }
  for (const node of nodes) {
    if (node.type === "image" || node.type === "imageReference") add(image(node) ?? [node]);
    else if (node.type === "strong" || node.type === "emphasis" || node.type === "delete") {
      for (const part of splitImages(node.children, image))
        add(Array.isArray(part) ? [{ ...node, children: part }] : part);
    } else add([node]);
  }
  if (run.length) parts.push(run);
  return parts;
}

export const ChatMessage = memo(function ChatMessage({
  text,
  user = false,
  resourceLabels,
  plan,
  truncated,
  streaming = false,
  onEdit,
  fileLinks,
  onFile,
  loadFile,
  attachments,
  attachmentImages,
}: {
  text: string;
  plan?: boolean;
  truncated?: boolean;
  user?: boolean;
  resourceLabels?: ResourceLabel[];
  streaming?: boolean;
  onEdit?: () => void;
  fileLinks?: MobileFileLink[];
  onFile?: (link: MobileFileLink) => void;
  loadFile?: (link: MobileFileLink) => Promise<MobileFilePreview>;
  attachments?: MobileMessageAttachment[];
  attachmentImages?: (string | undefined)[];
}) {
  const c = usePalette();
  const attachmentRows = attachments?.length ? (
    <MessageAttachments
      items={attachments}
      images={attachmentImages}
      load={loadFile}
      openFile={onFile}
    />
  ) : null;
  const boundary =
    !user && streaming && !fileLinks?.some((link) => link.image)
      ? stableMarkdownEnd(text)
      : text.length;
  const prefix = user ? "" : text.slice(0, boundary);
  const tree = useMemo(() => {
    if (!prefix) return;
    try {
      return parseMessageMarkdown(prefix);
    } catch {
      return;
    }
  }, [prefix]);
  const tone = accents(c.dark);
  const base = { color: c.ink, ...typeScale.reading };
  const codeStyle = { fontFamily: "monospace", backgroundColor: c.fill };
  const copyLabel = truncated
    ? transcriptMessages.copyVisibleText
    : user
      ? transcriptMessages.copyMessage
      : transcriptMessages.copyReply;
  const runs = useMemo(
    () => (user && resourceLabels?.length ? resourceRuns(text, resourceLabels) : undefined),
    [user, text, resourceLabels],
  );
  const copyText =
    runs?.map((run) => (typeof run === "string" ? run : "@" + run.name)).join("") ?? text;
  const copy = () => copyMessage(copyText);
  const [pathHint, setPathHint] = useState<{ path: string; y: number; web?: boolean } | null>(null);
  const [selection, select] = useState<string | null>(null);
  const [footnote, setFootnote] = useState<string | null>(null);
  const { definitions, notes, numbers } = useMemo(() => {
    const definitions = new Map<string, string>();
    const notes = new Map<string, FootnoteDefinition>();
    const numbers = new Map<string, number>();
    function visit(node: Nodes) {
      if (node.type === "definition" && !definitions.has(node.identifier))
        definitions.set(node.identifier, node.url);
      if (node.type === "footnoteDefinition" && !notes.has(node.identifier))
        notes.set(node.identifier, node);
      if (node.type === "footnoteReference" && !numbers.has(node.identifier))
        numbers.set(node.identifier, numbers.size + 1);
      if ("children" in node) node.children.forEach(visit);
    }
    if (tree) visit(tree);
    return { definitions, notes, numbers };
  }, [tree]);
  const note = footnote === null ? undefined : notes.get(footnote);
  const [actions, setActions] = useState(false);
  function projectImageLink(node: Image | ImageReference) {
    const href = node.type === "image" ? node.url : definitions.get(node.identifier);
    if (!href) return;
    // The phone cannot resolve an absolute path against a desktop workspace.
    // Screen out URI schemes and network targets here; the host owns containment.
    if (
      /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(href) &&
      !/^(?:[a-z]:[\\/]|file:\/\/\/(?![/\\]))/i.test(href)
    )
      return;
    if (
      !projectMarkdownTarget(href).path &&
      !/^(?:\/?[a-z]:[\\/]|\/(?![/\\])|file:\/\/\/)/i.test(href)
    )
      return;
    return fileLinks?.find((link) => link.href === href);
  }
  // Display only: a local path never grants the phone permission to read it.
  function localFile(node: PhrasingContent) {
    if (node.type !== "link" && node.type !== "linkReference") return;
    const href = node.type === "link" ? node.url : definitions.get(node.identifier);
    if (!href || (onFile && fileLinks?.some((link) => link.href === href))) return;
    const target = projectMarkdownTarget(href);
    const path = target.outsidePath ?? target.path;
    if (!path) return;
    const name = path.split("/").pop();
    if (!name || !/\.[a-z0-9]{1,16}$/i.test(name)) return;
    const label = target.line
      ? `${name}:${target.line}${target.endLine ? `-${target.endLine}` : ""}`
      : name;
    return { name, label, path };
  }
  function webLink(href: string | undefined, label: ReactNode, key: number) {
    const target = webTarget(href);
    if (!target) return;
    return (
      <Text
        key={key}
        accessibilityRole="link"
        accessibilityHint={target.host}
        style={{ color: c.blue, textDecorationLine: "underline" }}
        onPress={(event) =>
          setPathHint({ path: target.href, y: event.nativeEvent.pageY, web: true })
        }
      >
        {label}
      </Text>
    );
  }
  function plainText(value: string) {
    if (!/https?:\/\//i.test(value)) return value;
    return value
      .split(/(https?:\/\/[^\s<>「」。，！？；、（）`]+[^\s<>「」。，！？；、（）`.,;!?])/gi)
      .map((piece, i) => (i % 2 ? (webLink(piece, piece, i) ?? piece) : piece));
  }
  function renderPhrasing(nodes: PhrasingContent[], style: StyleProp<TextStyle>, heading?: true) {
    let single = nodes.length === 1 ? nodes[0] : undefined;
    while (
      (single?.type === "strong" || single?.type === "emphasis") &&
      single.children.length === 1
    )
      single = single.children[0];
    if (single?.type === "link" || single?.type === "linkReference") {
      const href = single.type === "link" ? single.url : definitions.get(single.identifier);
      const target = webTarget(href);
      if (
        target &&
        !single.children.some((child) => child.type === "image" || child.type === "imageReference")
      ) {
        const title =
          single.children.length === 1 && single.children[0]?.type === "text"
            ? single.children[0].value
            : undefined;
        const bare = !title || title === href || /^https?:\/\//i.test(title);
        return (
          <ControlPressable
            accessibilityRole="link"
            accessibilityLabel={bare ? target.host : title}
            accessibilityHint={transcriptMessages.showUrl + " " + target.href}
            onPress={(event) =>
              setPathHint({ web: true, path: target.href, y: event.nativeEvent.pageY })
            }
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              minHeight: 54,
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 14,
              backgroundColor: pressed ? c.tint : c.fill,
            })}
          >
            <Icon name="globe" color={c.blue} size={22} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text
                numberOfLines={2}
                style={{ ...typeScale.body, fontWeight: "500", color: c.ink }}
              >
                {bare ? target.host : title}
              </Text>
              <Text numberOfLines={1} style={{ ...typeScale.caption, color: c.soft }}>
                {bare ? target.href : target.host}
              </Text>
            </View>
            <Icon name="chevron-forward" color={c.soft} size={14} />
          </ControlPressable>
        );
      }
    }
    const file = single && localFile(single);
    if (file)
      return (
        <ControlPressable
          accessibilityRole="button"
          accessibilityLabel={file.label}
          accessibilityHint={transcriptMessages.showPath}
          onPress={(event) => setPathHint({ path: file.path, y: event.nativeEvent.pageY })}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignSelf: "flex-start",
            maxWidth: "100%",
            alignItems: "center",
            gap: 10,
            minHeight: 44,
            paddingVertical: 9,
            paddingHorizontal: 12,
            backgroundColor: pressed ? c.tint : c.fill,
            borderRadius: 12,
          })}
        >
          <FileBadge name={file.name} size={26} />
          <Text
            style={{ flexShrink: 1, color: c.ink, fontSize: 15, lineHeight: 22, fontWeight: "500" }}
          >
            {file.label}
          </Text>
        </ControlPressable>
      );
    const parts = splitImages(nodes, (node) => {
      const preview = loadFile && projectImageLink(node);
      if (preview && preview.image) return { name: node.alt || transcriptMessages.image, preview };
    });
    return (parts.length ? parts : [[]]).map((part, index) =>
      Array.isArray(part) ? (
        <Text
          key={index}
          accessibilityRole={heading ? "header" : undefined}
          selectable
          style={style}
        >
          {part.map((node, i) =>
            node.type === "text" ? (
              <Fragment key={i}>{plainText(node.value)}</Fragment>
            ) : (
              inline(node, i)
            ),
          )}
        </Text>
      ) : (
        <MessageAttachments
          key={`${index}:${part.preview.ticket}`}
          items={[{ ...part, mimeType: "application/octet-stream" }]}
          load={loadFile}
          openFile={onFile}
        />
      ),
    );
  }
  function inline(node: PhrasingContent, key: number): ReactNode {
    switch (node.type) {
      case "text":
        return node.value;
      case "break":
        return "\n";
      case "inlineCode":
        return (
          <Text key={key} style={codeStyle}>
            {node.value}
          </Text>
        );
      case "html":
        return null;
      case "image":
      case "imageReference": {
        const name = node.alt || transcriptMessages.image;
        const link = onFile && projectImageLink(node);
        return link ? (
          <Text
            key={key}
            accessibilityRole="link"
            style={{ color: c.blue, textDecorationLine: "underline" }}
            onPress={() => {
              setFootnote(null);
              onFile?.(link);
            }}
          >
            {name}
          </Text>
        ) : (
          name
        );
      }
      case "footnoteReference":
        return (
          <Text
            key={key}
            accessibilityRole="link"
            style={{ color: c.blue }}
            onPress={() => setFootnote(node.identifier)}
          >
            [{numbers.get(node.identifier)}]
          </Text>
        );
      case "link":
      case "linkReference": {
        const href = node.type === "link" ? node.url : definitions.get(node.identifier);
        const web =
          href && /^https?:/i.test(href)
            ? webLink(href, node.children.map(inline), key)
            : undefined;
        if (web) return web;
        const file = fileLinks?.find((link) => link.href === href);
        if (file && onFile)
          return (
            <Text
              key={key}
              accessibilityRole="link"
              style={{ color: c.blue, textDecorationLine: "underline" }}
              onPress={() => {
                setFootnote(null);
                onFile(file);
              }}
            >
              {node.children.map(inline)}
            </Text>
          );
        const local = localFile(node);
        if (local)
          return (
            <Text
              key={key}
              accessibilityRole="button"
              accessibilityHint={transcriptMessages.showPath}
              onPress={(event) => setPathHint({ path: local.path, y: event.nativeEvent.pageY })}
              style={{ backgroundColor: c.fill, fontWeight: "500" }}
            >
              {local.label}
            </Text>
          );
        const same =
          node.children.length === 1 &&
          node.children[0].type === "text" &&
          [href, href?.replace(/^mailto:/i, "")].includes(node.children[0].value);
        return (
          <Text key={key}>
            {node.children.map(inline)}
            {href && !same ? "（" + href + "）" : ""}
          </Text>
        );
      }
      case "strong":
        return (
          <Text key={key} style={{ fontWeight: "600" }}>
            {node.children.map(inline)}
          </Text>
        );
      case "emphasis":
        return (
          <Text key={key} style={{ fontStyle: "italic" }}>
            {node.children.map(inline)}
          </Text>
        );
      case "delete":
        return (
          <Text key={key} style={{ textDecorationLine: "line-through" }}>
            {node.children.map(inline)}
          </Text>
        );
      default:
        return null;
    }
  }
  function block(node: Nodes, key: number): ReactNode {
    switch (node.type) {
      case "paragraph":
      case "heading": {
        // Keep the compact heading scale in step with desktop message Markdown.
        const depth = node.type === "heading" ? node.depth : 0;
        const size = base.fontSize * (depth === 1 ? 1.125 : depth === 2 ? 1.0625 : 1);
        return (
          <Fragment key={key}>
            {renderPhrasing(
              node.children,
              [
                base,
                node.type === "heading" && {
                  fontSize: size,
                  lineHeight: size * 1.5,
                  fontWeight: "600",
                },
              ],
              node.type === "heading" ? true : undefined,
            )}
          </Fragment>
        );
      }
      case "blockquote":
        return (
          <View
            key={key}
            style={{ borderLeftWidth: 3, borderColor: tone.purple.ink, paddingLeft: 12, gap: 8 }}
          >
            {node.children.map(block)}
          </View>
        );
      case "thematicBreak":
        return <View key={key} style={{ height: 1, backgroundColor: c.line }} />;
      case "code":
        return (
          <View
            key={key}
            style={{
              backgroundColor: c.fill,
              borderRadius: 14,
              paddingHorizontal: 12,
              paddingBottom: 12,
              minWidth: 0,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                numberOfLines={1}
                style={{ ...typeScale.caption, flexShrink: 1, color: tone.purple.ink }}
              >
                {node.lang}
              </Text>
              <ControlPressable
                accessibilityRole="button"
                accessibilityLabel={transcriptMessages.copyCode}
                onPress={() => void copyMessage(node.value)}
                style={{
                  minHeight: 48,
                  minWidth: 48,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon name="copy" size={18} color={c.soft} />
              </ControlPressable>
            </View>
            <ScrollView horizontal>
              <Text selectable style={[base, typeScale.code]}>
                {node.value}
              </Text>
            </ScrollView>
          </View>
        );
      case "list":
        return (
          <View key={key} style={{ gap: 5 }}>
            {node.children.map((row, i) => (
              <View key={i} style={{ flexDirection: "row", gap: 8 }}>
                <Text selectable style={base}>
                  {row.checked != null
                    ? row.checked
                      ? "☑"
                      : "☐"
                    : node.ordered
                      ? String((node.start ?? 1) + i) + "."
                      : "•"}
                </Text>
                <View style={{ flex: 1, gap: 5 }}>{row.children.map(block)}</View>
              </View>
            ))}
          </View>
        );
      case "table":
        return (
          <ScrollView key={key} horizontal contentContainerStyle={{ flexGrow: 1 }}>
            <View style={{ flexGrow: 1 }}>
              {node.children.map((row, i) => (
                <View
                  key={i}
                  style={{
                    flexDirection: "row",
                    backgroundColor: i === 0 ? tone.blue.fill : c.page,
                  }}
                >
                  {row.children.map((cell, j) => (
                    <View
                      key={j}
                      style={{
                        flexGrow: 1,
                        flexBasis: 132,
                        minWidth: 132,
                        padding: 8,
                        borderWidth: 0.5,
                        borderColor: c.line,
                      }}
                    >
                      {renderPhrasing(cell.children, [
                        base,
                        {
                          ...typeScale.detail,
                          color: i === 0 ? tone.blue.ink : c.ink,
                          fontWeight: i === 0 ? "600" : "400",
                          textAlign: node.align?.[j] ?? "left",
                        },
                      ])}
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        );
      default:
        return null;
    }
  }
  return (
    <View style={{ gap: 4, alignItems: user ? "flex-end" : "stretch" }}>
      {actions && (
        <MessageActionSheet
          copyLabel={copyLabel}
          copy={() => void copy()}
          select={() => select(copyText)}
          edit={user && !attachments?.length ? onEdit : undefined}
          close={() => setActions(false)}
        />
      )}
      {pathHint && <LinkPopover {...pathHint} close={() => setPathHint(null)} />}
      {note && (
        <MotionModal visible animationType="slide" onRequestClose={() => setFootnote(null)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: c.page }}>
            <Header
              title={transcriptMessages.footnote(numbers.get(note.identifier) ?? "").trim()}
              back={() => setFootnote(null)}
            />
            <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
              {note.children.map(block)}
            </ScrollView>
          </SafeAreaView>
        </MotionModal>
      )}
      {selection !== null && (
        <MotionModal visible onRequestClose={() => select(null)} animationType="slide">
          <SafeAreaView style={{ flex: 1, backgroundColor: c.page }}>
            <Header title={transcriptMessages.selectText} back={() => select(null)} />
            <ScrollView contentContainerStyle={{ padding: 18 }}>
              <Text selectable style={base}>
                {selection}
              </Text>
            </ScrollView>
          </SafeAreaView>
        </MotionModal>
      )}
      {user && attachmentRows}
      {(!!text || plan) && (
        <View
          style={
            user
              ? [userBubbleStyles.frame, userBubbleStyles.insets, { backgroundColor: c.bubble }]
              : { gap: 12 }
          }
        >
          {plan && (
            <Text accessibilityRole="header" selectable style={[base, { fontWeight: "600" }]}>
              {transcriptMessages.suggestedPlan}
            </Text>
          )}
          {tree ? (
            <>
              {tree.children.map(block)}
              {boundary < text.length && (
                <Text selectable style={base}>
                  {text.slice(boundary)}
                </Text>
              )}
            </>
          ) : (
            <Text selectable style={base}>
              {runs
                ? runs.map((run, i) =>
                    typeof run === "string" ? (
                      <Fragment key={i}>{plainText(run)}</Fragment>
                    ) : (
                      <ResourceMention key={i} item={run} size={base.fontSize} inline />
                    ),
                  )
                : plainText(text)}
            </Text>
          )}
        </View>
      )}
      {!user && attachmentRows}
      {truncated && (
        <Text style={{ color: c.soft, fontSize: 13 }}>{transcriptMessages.partialSync}</Text>
      )}
      {(user || !streaming) && !!text && (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {user && !attachments?.length && (
            <ControlPressable
              accessibilityRole="button"
              accessibilityLabel={transcriptMessages.editMessage}
              accessibilityState={{ disabled: !onEdit }}
              disabled={!onEdit}
              onPress={onEdit}
              style={({ pressed }) => [
                styles.action,
                { opacity: !onEdit ? 0.38 : pressed ? 0.7 : 1 },
              ]}
            >
              <Icon name="pencil" size={18} color={c.soft} />
            </ControlPressable>
          )}
          <ControlPressable
            accessibilityRole="button"
            accessibilityLabel={copyLabel}
            onPress={() => void copy()}
            style={({ pressed }) => [styles.action, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Icon name="copy" size={18} color={c.soft} />
          </ControlPressable>
          <ControlPressable
            accessibilityRole="button"
            accessibilityLabel={transcriptMessages.messageActions}
            onPress={() => setActions(true)}
            style={({ pressed }) => [
              styles.action,
              { backgroundColor: pressed ? c.fill : "transparent", borderRadius: 24 },
            ]}
          >
            <Icon name="more" size={18} color={c.soft} />
          </ControlPressable>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  action: { minHeight: 48, minWidth: 48, alignItems: "center", justifyContent: "center" },
});
