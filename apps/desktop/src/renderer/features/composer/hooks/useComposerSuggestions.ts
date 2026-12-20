import { composerSuggestionsMessages as copy } from "../suggestionsLocale";
import { compareComposerCommands, findComposerToken } from "@codexbun/presentation/composer";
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
import { useComposerProjectPaths } from "./useComposerProjectPaths";

type Selection = { start: number; end: number };
type Token = NonNullable<ReturnType<typeof findComposerToken>>;
type Trigger = Token["trigger"];
type DirectoryTrigger = Exclude<Trigger, "/">;
type DirectoryResult = { references: ComposerResourceReference[]; incomplete: boolean };
type Catalog = {
  path: string;
  trigger: DirectoryTrigger;
  revision: number;
  results: Partial<Record<ComposerResourceReference["kind"], DirectoryResult>>;
};

export type ComposerSlashAction = {
  id: string;
  command: string;
  title: string;
  description?: string;
  active?: boolean;
  executeOnSubmit?: boolean;
  standalone?: boolean;
  insert?: "@" | "$";
  /** A standalone handler may return false to leave the draft and menu intact. */
  onSelect: () => boolean | void;
};

type Action = Pick<
  ComposerSlashAction,
  "id" | "title" | "description" | "active" | "standalone" | "insert" | "onSelect"
> & { disabled?: boolean };

export type ComposerSuggestion =
  | {
      id: string;
      title: string;
      group: "add";
      description?: string;
      icon: string;
      insert: string;
    }
  | (Action & { group: "add" | "commands" | "agents"; icon?: string })
  | { id: string; title: string; description: string; group: "files"; icon: "file"; path: string }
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

function keyFor(workspacePath: string, token: Token) {
  return JSON.stringify([workspacePath, token.start, token.trigger, token.query]);
}

export function useComposerSuggestions({
  workspacePath,
  editing,
  enabled,
  referencesEnabled,
  external,
  onComputerMention,
  onThemeMention,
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
  onThemeMention?: (text: string) => void;
  external?: {
    profiles: { id: string; name: string }[];
    select: (id: string, text: string) => void;
  };
  onComputerMention?: (text: string) => void;
  draft: string;
  selected: readonly ComposerResourceReference[];
  files?: { onBrowse?: () => void; onReference: (path: string, selection: Selection) => void };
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
  const candidate = enabled && selection ? findComposerToken(draft, selection, editing) : null;
  const query = candidate?.query.toLocaleLowerCase() ?? "";
  const remainder = candidate
    ? draft.slice(0, candidate.start) + draft.slice(candidate.end)
    : draft;
  const hasRemainder = Boolean(remainder.trim());
  const revision = useResourceRevision();
  const [themeCatalog, setThemeCatalog] = useState<{ revision: number; enabled: boolean }>();
  const themeCandidate =
    themeToolEnabled &&
    onThemeMention &&
    candidate?.trigger === "@" &&
    !/@theme-create\b/iu.test(draft.slice(0, candidate.start) + draft.slice(candidate.end)) &&
    ("theme-create".startsWith(query) || "主题".startsWith(query) || "テーマ".startsWith(query));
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
  const potentialCommands: ComposerSlashAction[] =
    candidate?.trigger === "/"
      ? [
          ...commands,
          ...(sketch && !sketch.disabled && allowNewChat
            ? [
                {
                  id: "sketch",
                  command: "sketch",
                  title: copy.sketch,
                  description: copy.draw,
                  onSelect: sketch.onOpen,
                },
              ]
            : []),
          ...(plan
            ? [{ id: "plan", command: "plan", title: copy.plan, onSelect: plan.onToggle }]
            : []),
        ].filter(
          ({ command, title }) =>
            command.toLocaleLowerCase().startsWith(query) ||
            title.toLocaleLowerCase().startsWith(query),
        )
      : [];
  const matchingCommands = potentialCommands
    .sort((a, b) => compareComposerCommands(a.command, b.command, query))
    .filter(
      ({ id, standalone }) =>
        (id !== "new" || (allowNewChat && !hasRemainder)) &&
        (id !== "plan" || !hasRemainder) &&
        (!standalone || !hasRemainder),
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
  const fileSearch = useComposerProjectPaths(
    workspacePath,
    trigger === "@" && files ? tokenKey : undefined,
    token?.query ?? "",
  );
  const computerCandidate = Boolean(
    onComputerMention &&
    trigger === "@" &&
    !/@computer\b/iu.test(draft.slice(0, token?.start) + draft.slice(token?.end)) &&
    ("computer".startsWith(query) ||
      "电脑".startsWith(query) ||
      copy.computer.toLocaleLowerCase().startsWith(query)),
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
      ((trigger === "/" && matchingCommands.some(({ id }) => id === "plan")) ||
        draft.trim().toLowerCase() === "/plan"),
    ),
  );
  const planDescription = plan?.selected
    ? copy.selected
    : planAvailable === undefined
      ? copy.checking
      : planAvailable
        ? copy.next
        : copy.unavailable;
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
        icon: action.command.toLowerCase(),
      })),
    );
  } else if (trigger) {
    if (trigger === "@") {
      const add = (action: Action, alias: string) => {
        if (action.title.toLocaleLowerCase().includes(query) || alias.includes(query)) {
          matches.push({ ...action, group: "add", icon: action.id });
        }
      };
      if (files?.onBrowse)
        add(
          {
            id: "files",
            title: copy.paths,
            description: copy.pathHint,
            onSelect: files.onBrowse,
          },
          "files folders",
        );
      if (computerCandidate)
        matches.push({
          id: "computer",
          title: copy.computer,
          description: copy.control,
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
          description: copy.theme,
          insert: token?.end === draft.length ? "@theme-create " : "@theme-create",
        });
      if (external && token)
        for (const p of external.profiles) {
          if (p.name.toLocaleLowerCase().includes(query) || "a2a".includes(query))
            matches.push({
              id: `a2a:${p.id}`,
              title: p.name,
              description: copy.delegate,
              group: "agents",
              onSelect: () =>
                external.select(p.id, draft.slice(0, token.start) + draft.slice(token.end)),
            });
        }
      for (const path of fileSearch.paths) {
        matches.push({
          id: `file:${path}`,
          title: path.slice(path.lastIndexOf("/") + 1),
          description: path,
          group: "files",
          icon: "file",
          path,
        });
      }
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
    if (
      !open ||
      !tokenKey ||
      (!loading && !fileSearch.pending) ||
      !activeId ||
      highlighted !== undefined
    )
      return;
    // Capture the option already presented to the user before a slower group can prepend rows.
    setHighlight({ token: tokenKey, id: activeId });
  }, [activeId, fileSearch.pending, highlighted, loading, open, tokenKey]);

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
      const nextToken = findComposerToken(field.value, next, editing);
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
    if ("path" in item) {
      files?.onReference(item.path, token);
      setDismissed(tokenKey);
      return;
    }
    if (item.group === "agents") {
      setDismissed(tokenKey);
      item.onSelect();
      return;
    }
    // A standalone handler can refuse after rechecking the current session.
    const runBeforeEdit = "onSelect" in item && item.standalone === true;
    if (runBeforeEdit && item.onSelect() === false) return;
    const insertion = "insert" in item ? (item.insert ?? "") : "";
    const nextText = draft.slice(0, token.start) + insertion + draft.slice(token.end);
    if (item.id === "computer" && onComputerMention) onComputerMention(nextText);
    else if (item.id === "theme-create" && onThemeMention) onThemeMention(nextText);
    else onEdit(nextText);
    setDismissed(tokenKey);
    if (!runBeforeEdit && "onSelect" in item) item.onSelect();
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
        : copy.noCommands
      : loading
        ? settled.length
          ? copy.partial
          : copy.loading
        : incomplete
          ? copy.failed
          : !matches.length && !fileSearch.pending && !fileSearch.failed
            ? copy.empty
            : undefined;
  const quietStatus =
    !status && !matches.length
      ? fileSearch.pending
        ? copy.searching
        : fileSearch.failed
          ? copy.searchFailed
          : undefined
      : undefined;
  return {
    trigger,
    matches,
    status,
    quietStatus,
    activeIndex,
    highlightAt,
    choose,
    onKeyDown,
    trackSelection,
    planAvailable,
  };
}
