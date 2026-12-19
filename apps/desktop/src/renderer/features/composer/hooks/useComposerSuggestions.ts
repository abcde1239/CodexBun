import { resourceOrder, resourceReferenceAppearance } from "@codexbun/presentation/resources";
import { useEffect, useLayoutEffect, useState, type KeyboardEvent } from "react";
import {
  listComposerResources,
  type ComposerResourceList,
  type ComposerResourceReference,
} from "@renderer/services/composer/composerResources";
import { composerPluginCatalog } from "@renderer/services/composer/pluginCatalogCopy";
import { peekComposerResources } from "@renderer/services/composer/composerSnapshots";
import { useComposerPlanAvailability } from "./useComposerPlanAvailability";
import { listManagedResources } from "@renderer/services/composer/managedResources";
import { useResourceRevision } from "./useResourceRevision";

type Selection = { start: number; end: number };
type Trigger = "@" | "$" | "/";
type DirectoryTrigger = Exclude<Trigger, "/">;
type DirectoryResult = { references: ComposerResourceReference[]; incomplete: boolean };
type Catalog = {
  path: string;
  trigger: DirectoryTrigger;
  revision: number;
  results: Partial<Record<ComposerResourceReference["kind"], DirectoryResult>>;
};
type Token = Selection & { trigger: Trigger; query: string };

export type ComposerSlashAction = {
  id: string;
  command: string;
  title: string;
  description?: string;
  active?: boolean;
  executeOnSubmit?: boolean;
  insert?: "@" | "$";
  onSelect: () => void;
};

type Action = {
  id: string;
  title: string;
  description?: string;
  active?: boolean;
  insert?: "@" | "$";
  disabled?: boolean;
  onSelect: () => void;
};

export type ComposerSuggestion =
  | {
      id: string;
      title: string;
      group: "add";
      description?: string;
      icon: string;
      insert: string;
    }
  | (Action & { group: "add" | "commands"; icon?: string })
  | {
      id: string;
      title: string;
      group: ComposerResourceReference["kind"];
      description?: string;
      reference: ComposerResourceReference;
    };

const kindsByTrigger = { "@": ["plugins", "apps", "skills"], $: ["skills", "apps"] } as const;

function directoryResult(
  kind: ComposerResourceReference["kind"],
  { references, partial }: ComposerResourceList,
): DirectoryResult {
  return {
    references: (references ?? []).filter((reference) => reference.kind === kind),
    incomplete: partial,
  };
}

function findToken(text: string, { start, end }: Selection, editing = false): Token | null {
  if (start !== end || (!editing && text[end] && !/\s/u.test(text[end]))) return null;
  const before = text.slice(0, end);
  const slash =
    (editing ? /(?:^|[\s\p{Script=Han}])\/([\p{L}\p{N}-]{0,96})$/u.exec(before) : null) ??
    /(?:^|\n)[\t ]*\/([\p{L}\p{N}-]{0,96})$/u.exec(before);
  const match =
    slash ?? /(?:^|[\s\p{Script=Han}，。！？：([{"'`])[@＠$]([^\s@＠$]{0,96})$/u.exec(before);
  if (!match) return null;
  const query = match[1];
  const triggerStart = end - query.length - 1;
  return {
    start: triggerStart,
    end,
    query,
    trigger: text[triggerStart] === "＠" ? "@" : (text[triggerStart] as Trigger),
  };
}

function keyFor(workspacePath: string, token: Token) {
  return JSON.stringify([workspacePath, token.start, token.trigger, token.query]);
}

export function useComposerSuggestions({
  workspacePath,
  editing,
  enabled,
  referencesEnabled,
  onComputerMention,
  draft,
  selected,
  files,
  plan,
  sketch,
  commands,
  themeToolEnabled,
  allowNewChat,
  onAdd,
  onEdit,
}: {
  workspacePath: string;
  editing?: boolean;
  enabled: boolean;
  referencesEnabled: boolean;
  onComputerMention?: (text: string) => void;
  draft: string;
  selected: readonly ComposerResourceReference[];
  files?: () => void;
  plan?: { selected: boolean; onToggle: () => void };
  sketch?: { disabled: boolean; onOpen: () => void };
  commands: readonly ComposerSlashAction[];
  themeToolEnabled?: boolean;
  allowNewChat: boolean;
  onAdd: (reference: ComposerResourceReference, selection: Selection) => boolean;
  onEdit: (text: string) => void;
}) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dismissed, setDismissed] = useState<string>();
  const [highlight, setHighlight] = useState<{ token: string; id: string }>();
  const [catalog, setCatalog] = useState<Catalog>();
  const candidate = enabled && selection ? findToken(draft, selection, editing) : null;
  const query = candidate?.query.toLocaleLowerCase() ?? "";
  const remainder = candidate
    ? draft.slice(0, candidate.start) + draft.slice(candidate.end)
    : draft;
  const revision = useResourceRevision();
  const [themeCatalog, setThemeCatalog] = useState<{ revision: number; enabled: boolean }>();
  const themeCandidate =
    themeToolEnabled &&
    candidate?.trigger === "@" &&
    ("theme-create".startsWith(query) || "主题".startsWith(query));
  useEffect(() => {
    if (!themeCandidate || themeCatalog?.revision === revision) return;
    let active = true;
    void listManagedResources("tools").then(
      ({ entries }) => {
        if (active)
          setThemeCatalog({
            revision,
            enabled: entries.some(
              (row) => row.description === "theme_create" && row.state === "enabled",
            ),
          });
      },
      () => {
        if (active) setThemeCatalog({ revision, enabled: false });
      },
    );
    return () => {
      active = false;
    };
  }, [revision, themeCandidate, themeCatalog]);
  const suggestTheme =
    themeCandidate && themeCatalog?.revision === revision && themeCatalog.enabled;
  const potentialCommands =
    candidate?.trigger === "/"
      ? [
          ...commands,
          ...(sketch && !sketch.disabled && allowNewChat
            ? [
                {
                  id: "sketch",
                  command: "sketch",
                  title: "绘图",
                  description: "绘制草图",
                  onSelect: sketch.onOpen,
                },
              ]
            : []),
          ...(plan
            ? [{ id: "plan", command: "plan", title: "计划模式", onSelect: plan.onToggle }]
            : []),
        ].filter(
          ({ command, title }) =>
            command.toLocaleLowerCase().startsWith(query) ||
            title.toLocaleLowerCase().startsWith(query),
        )
      : [];
  const priority = [
    "mcp",
    "side",
    "pet",
    "usage",
    "sketch",
    "plan",
    "review",
    "model",
    "reasoning",
    "new",
  ];
  const order = (id: string) => (priority.includes(id) ? priority.indexOf(id) : priority.length);
  const matchingCommands = potentialCommands
    .sort((a, b) => order(a.id) - order(b.id))
    .filter(
      ({ id }) =>
        (id !== "new" || (allowNewChat && !remainder.trim())) &&
        (id !== "plan" || !remainder.trim()),
    );
  // Reserve a bare slash for the menu even when actions are unavailable.
  // Unrecognized nonempty tokens can be literal paths; do not intercept those.
  // A complete built-in mention is already a sendable prompt, including when pasted with an image.
  const token =
    candidate &&
    !(suggestTheme && query === "theme-create") &&
    (candidate.trigger === "/"
      ? !query || potentialCommands.length > 0
      : candidate.trigger === "@" || referencesEnabled)
      ? candidate
      : null;
  const tokenKey = token ? keyFor(workspacePath, token) : undefined;
  const open = Boolean(token && tokenKey !== dismissed);
  const trigger = open ? token?.trigger : undefined;
  const computerCandidate = Boolean(
    onComputerMention &&
    trigger === "@" &&
    !/@computer\b/iu.test(draft.slice(0, token?.start) + draft.slice(token?.end)) &&
    ("computer".startsWith(query) || "电脑".startsWith(query)),
  );
  // Shorter Latin prefixes also match connectors such as Calendar and Canva.
  const computerOnly = computerCandidate && (query.length >= 3 || query.startsWith("电"));
  const directory =
    referencesEnabled && !computerOnly && (trigger === "@" || trigger === "$")
      ? trigger
      : undefined;

  useEffect(() => {
    if (!directory) {
      setCatalog(undefined);
      return;
    }
    let live = true;
    const results: Catalog["results"] = {};
    for (const kind of kindsByTrigger[directory]) {
      const saved = peekComposerResources(workspacePath, kind);
      if (saved) results[kind] = directoryResult(kind, saved);
    }
    setCatalog({ path: workspacePath, trigger: directory, revision, results });
    for (const kind of kindsByTrigger[directory]) {
      if (results[kind]) continue;
      const settle = (result: DirectoryResult) => {
        if (!live) return;
        setCatalog((current) =>
          current?.path === workspacePath &&
          current.trigger === directory &&
          current.revision === revision
            ? { ...current, results: { ...current.results, [kind]: result } }
            : current,
        );
      };
      void listComposerResources(workspacePath, kind).then(
        (list) => settle(directoryResult(kind, list)),
        () => settle({ references: [], incomplete: true }),
      );
    }
    return () => {
      live = false;
    };
  }, [directory, workspacePath, revision]);

  const planAvailable = useComposerPlanAvailability(
    workspacePath,
    Boolean(
      plan &&
      (trigger === "@" ||
        matchingCommands.some(({ id }) => id === "plan") ||
        draft.trim().toLowerCase() === "/plan"),
    ),
  );
  const planDescription = plan?.selected
    ? "已选下条消息"
    : planAvailable === undefined
      ? "正在确认引擎支持…"
      : planAvailable
        ? "用于下一条消息"
        : "当前引擎不可用";
  const liveCatalog =
    directory &&
    catalog?.path === workspacePath &&
    catalog.trigger === directory &&
    catalog.revision === revision
      ? catalog
      : undefined;
  const kinds = directory ? kindsByTrigger[directory] : [];
  const results: Catalog["results"] = { ...liveCatalog?.results };
  for (const kind of kinds) {
    if (results[kind]) continue;
    const saved = peekComposerResources(workspacePath, kind);
    if (saved) results[kind] = directoryResult(kind, saved);
  }
  const settled = kinds.filter((kind) => results[kind] !== undefined);
  const loading =
    settled.length < kinds.length || (themeCandidate && themeCatalog?.revision !== revision);
  const incomplete = settled.some((kind) => results[kind]?.incomplete);
  const matches: ComposerSuggestion[] = [];
  if (trigger === "/") {
    matches.push(
      ...matchingCommands.map((action): ComposerSuggestion => ({
        ...action,
        ...(action.id === "plan"
          ? {
              description: planDescription,
              active: plan?.selected,
              disabled: !plan?.selected && planAvailable !== true,
            }
          : {}),
        id: `command:${action.id}`,
        group: "commands",
        icon: action.id,
      })),
    );
  } else if (trigger) {
    if (trigger === "@") {
      const add = (action: Action, alias: string) => {
        if (action.title.toLocaleLowerCase().includes(query) || alias.includes(query)) {
          matches.push({ ...action, group: "add", icon: action.id });
        }
      };
      if (files)
        add(
          { id: "files", title: "文件和文件夹", description: "引用项目路径", onSelect: files },
          "files folders",
        );
      if (computerCandidate)
        matches.push({
          id: "computer",
          title: "电脑",
          description: "操控桌面应用和网页",
          group: "add",
          icon: "computer",
          insert: "@Computer ",
        });
      if (suggestTheme)
        matches.push({
          id: "theme-create",
          title: "@theme-create",
          group: "add",
          icon: "theme-create",
          description: "从图片创建主题，或调整配色和透明度",
          insert: token?.end === draft.length ? "@theme-create " : "@theme-create",
        });
      if (plan)
        add(
          {
            id: "plan",
            title: "计划模式",
            description: planDescription,
            active: plan.selected,
            disabled: !plan.selected && planAvailable !== true,
            onSelect: plan.onToggle,
          },
          "plan",
        );
      if (sketch)
        add(
          {
            id: "sketch",
            title: "绘图",
            description: "绘制草图",
            disabled: sketch.disabled,
            onSelect: sketch.onOpen,
          },
          "sketch draw",
        );
    }
    if (directory) {
      const compare = resourceOrder(query);
      for (const kind of directory === "@" ? (["plugins", "skills", "apps"] as const) : kinds) {
        const references = (results[kind]?.references ?? [])
          .map((reference) => {
            const builtin =
              reference.builtinPluginId &&
              composerPluginCatalog.find((plugin) =>
                plugin.ids.some((id) => id === reference.builtinPluginId),
              );
            return { reference, label: builtin?.title, detail: builtin?.detail };
          })
          .filter(
            ({ reference, label }) =>
              (reference.name.toLocaleLowerCase().includes(query) ||
                reference.presentation?.displayName?.toLocaleLowerCase().includes(query) ||
                label?.toLocaleLowerCase().includes(query)) &&
              !selected.some(({ handle }) => reference.handle === handle),
          )
          .sort((a, b) => compare(a.reference, b.reference))
          .slice(0, query ? 12 : 80);
        matches.push(
          ...references.map(({ reference, label, detail }): ComposerSuggestion => {
            const face = resourceReferenceAppearance(reference, { label, description: detail });
            return {
              id: `reference:${reference.handle}`,
              title: face.label,
              description: face.description,
              group: kind,
              reference,
            };
          }),
        );
      }
    }
  }
  const selectable = matches.flatMap((item, index) =>
    "disabled" in item && item.disabled ? [] : [index],
  );
  const highlighted = selectable.find(
    (index) => highlight?.token === tokenKey && highlight?.id === matches[index].id,
  );
  const activeIndex = highlighted ?? selectable[0] ?? -1;
  const activeId = matches[activeIndex]?.id;
  useLayoutEffect(() => {
    if (!open || !tokenKey || !loading || !activeId || highlighted !== undefined) return;
    // Capture the option already presented to the user before a slower group can prepend rows.
    setHighlight({ token: tokenKey, id: activeId });
  }, [activeId, highlighted, loading, open, tokenKey]);

  function trackSelection(field: HTMLTextAreaElement | null) {
    if (
      !field ||
      field.ownerDocument.activeElement !== field ||
      field.closest("[hidden], [inert]")
    ) {
      setSelection(null);
      setDismissed(undefined);
      return;
    }
    const next = { start: field.selectionStart, end: field.selectionEnd };
    setSelection((current) =>
      current?.start === next.start && current?.end === next.end ? current : next,
    );
    if (dismissed) {
      const nextToken = findToken(field.value, next, editing);
      if (!nextToken || keyFor(workspacePath, nextToken) !== dismissed) setDismissed(undefined);
    }
  }

  function choose(id: string, field: HTMLTextAreaElement | null) {
    const item = matches.find((match) => match.id === id);
    if (
      !item ||
      ("disabled" in item && item.disabled) ||
      !open ||
      !token ||
      !field ||
      field.value !== draft ||
      field.disabled ||
      field.readOnly ||
      field.closest("[hidden], [inert]") ||
      field.ownerDocument.activeElement !== field ||
      field.ownerDocument.querySelector("dialog[open]") ||
      field.selectionStart !== token.end ||
      field.selectionEnd !== token.end ||
      ("reference" in item && !onAdd(item.reference, token))
    )
      return;
    if ("reference" in item) {
      setDismissed(tokenKey);
      return;
    }
    const insertion = "insert" in item ? (item.insert ?? "") : "";
    const nextText = draft.slice(0, token.start) + insertion + draft.slice(token.end);
    if (item.id === "computer" && onComputerMention) onComputerMention(nextText);
    else onEdit(nextText);
    setDismissed(tokenKey);
    if ("onSelect" in item) item.onSelect();
    requestAnimationFrame(() => {
      if (
        field.isConnected &&
        (field.ownerDocument.activeElement === field ||
          item.id === "files" ||
          token.trigger === "/") &&
        field.value === nextText &&
        !field.closest("[hidden], [inert]")
      ) {
        field.setSelectionRange(token.start + insertion.length, token.start + insertion.length);
        trackSelection(field);
      }
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(tokenKey);
    } else if (event.key === "Enter") {
      // A loading or empty menu must never turn an attempted selection into a send.
      event.preventDefault();
      if (!event.repeat && activeIndex !== -1) choose(matches[activeIndex].id, event.currentTarget);
    } else if (selectable.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      const at = selectable.indexOf(activeIndex);
      highlightAt(selectable[(at + offset + selectable.length) % selectable.length]);
    }
  }

  function highlightAt(index: number) {
    if (tokenKey && selectable.includes(index))
      setHighlight({ token: tokenKey, id: matches[index].id });
  }

  const status = !trigger
    ? undefined
    : trigger === "/"
      ? matches.length
        ? undefined
        : "当前没有可用的会话命令。按 Esc 返回普通输入。"
      : loading
        ? settled.length
          ? "正在读取引用建议…部分目录尚未加载。"
          : "正在读取引用建议…"
        : incomplete
          ? "未能读取完整目录。按 Esc 返回普通输入。"
          : !matches.length
            ? "没有匹配的引用。按 Esc 返回普通输入。"
            : undefined;
  return {
    trigger,
    matches,
    status,
    activeIndex,
    highlightAt,
    choose,
    onKeyDown,
    trackSelection,
    planAvailable,
  };
}
