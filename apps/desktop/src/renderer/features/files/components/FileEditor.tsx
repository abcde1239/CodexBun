import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { Notification } from "@renderer/features/app/components/Notification";
import { messages } from "../locale";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { confirmViewAction } from "@renderer/services/platform/hostApprovals";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { FileIndexResult } from "@shared/workspace/fileManagement";
import "@renderer/features/git/components/repository-actions.css";
const drafts = new Map<string, { original: string; text: string }>();
export const hasFileDraft = (workspace: string, path: string) =>
  drafts.has(JSON.stringify([workspace, path]));
const savingFiles = new Set<string>();
const saveEvents = new EventTarget();
export function FileEditor({
  workspacePath,
  path,
  text,
}: {
  workspacePath: string;
  path: string;
  text: string;
}) {
  const key = JSON.stringify([workspacePath, path]);
  const saved = drafts.get(key);
  const [original, setOriginal] = useState(saved?.original ?? text),
    [value, setValue] = useState(saved?.text ?? text),
    [editing, setEditing] = useState(!!saved),
    [busy, setBusy] = useState(savingFiles.has(key)),
    [message, setMessage] = useState("");
  const dirty = value !== original;
  const discard = useRef<AbortController>(null);
  const reread = useRef<AbortController>(null);
  const [refreshing, setRefreshing] = useState(false);
  useLayoutEffect(
    () => () => {
      discard.current?.abort();
      discard.current = null;
      reread.current = null;
    },
    [key],
  );
  useLayoutEffect(() => () => discard.current?.abort(), [value, original]);
  useEffect(() => {
    const saved = (event: Event) => {
      const receipt = (event as CustomEvent<{ key: string; original: string; text?: string }>)
        .detail;
      if (receipt.key !== key) return;
      setBusy(false);
      if (receipt.text !== undefined)
        setOriginal((current) => (current === receipt.original ? receipt.text! : current));
    };
    saveEvents.addEventListener("saved", saved);
    return () => saveEvents.removeEventListener("saved", saved);
  }, [key]);
  useEffect(() => {
    if (!dirty && !busy && text !== original) {
      setOriginal(text);
      setValue(text);
    }
  }, [text]);
  useLayoutEffect(() => {
    // A revert to the old baseline is still an edit until the in-flight save settles.
    if (!dirty && !busy) {
      drafts.delete(key);
      return;
    }
    drafts.set(key, { original, text: value });
    const before = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [key, original, value, dirty, busy]);
  async function save() {
    if (!dirty || busy || reread.current || savingFiles.has(key)) return;
    savingFiles.add(key);
    setBusy(true);
    setMessage("");
    const submitted = value;
    try {
      await (
        await getDesktopRpc()
      ).request.saveProjectFile({ workspacePath, relativePath: path, original, text: submitted });
      invalidateWorktree(workspacePath);
      const draft = drafts.get(key);
      if (draft?.original === original) {
        if (draft.text === submitted) drafts.delete(key);
        else drafts.set(key, { original: submitted, text: draft.text });
      }
      setOriginal(submitted);
      saveEvents.dispatchEvent(
        new CustomEvent("saved", { detail: { key, original, text: submitted } }),
      );
      setMessage(messages.saved);
    } catch (e) {
      const draft = drafts.get(key);
      if (draft?.original === original && draft.text === original) drafts.delete(key);
      setMessage(e instanceof Error ? e.message : messages.saveFailed);
    } finally {
      savingFiles.delete(key);
      saveEvents.dispatchEvent(new CustomEvent("saved", { detail: { key, original } }));
      setBusy(false);
    }
  }
  return (
    <>
      <div>
        <button type="button" onClick={() => setEditing((v) => !v)}>
          {editing ? messages.previewAction : messages.edit}
        </button>
        <button type="button" disabled={!dirty || busy || refreshing} onClick={() => void save()}>
          {messages.save}
        </button>
        {dirty && (
          <button
            type="button"
            disabled={busy || refreshing}
            onClick={async () => {
              if (reread.current || savingFiles.has(key)) return;
              discard.current?.abort();
              const owner = new AbortController();
              discard.current = owner;
              if (!(await confirmViewAction(messages.confirmReload, path, owner.signal))) return;
              if (owner.signal.aborted || reread.current || savingFiles.has(key)) return;
              reread.current = owner;
              setRefreshing(true);
              const current = () => !owner.signal.aborted && reread.current === owner;
              try {
                const rpc = await getDesktopRpc();
                if (!current()) return;
                const file = await rpc.request.getProjectFile({
                  workspacePath,
                  relativePath: path,
                });
                if (!current()) return;
                if (!("text" in file)) throw new Error(messages.noLongerText);
                drafts.delete(key);
                setOriginal(file.text);
                setValue(file.text);
                setMessage(messages.reloaded);
              } catch (error) {
                if (current())
                  setMessage(error instanceof Error ? error.message : messages.reloadFailed);
              } finally {
                if (reread.current === owner) {
                  reread.current = null;
                  setRefreshing(false);
                }
              }
            }}
          >
            {messages.discardAndReload}
          </button>
        )}
        <button
          type="button"
          disabled={busy || refreshing}
          onClick={() =>
            void getDesktopRpc()
              .then((rpc) =>
                rpc.request.openProjectFileInEditor({ workspacePath, relativePath: path }),
              )
              .catch((e) => setMessage(e.message))
          }
        >
          {messages.openInEditor}
        </button>
      </div>
      {dirty && <p role="status">{messages.unsaved}</p>}
      {message && (
        <Notification
          type={message === messages.saved || message === messages.reloaded ? "success" : "error"}
          onClose={() => setMessage("")}
        >
          {message}
        </Notification>
      )}
      {editing ? (
        <textarea
          className="programming-editor"
          aria-label={messages.editPath(path)}
          value={value}
          onChange={(e) => {
            if (!drafts.has(key) && drafts.size >= 32) {
              setMessage(messages.draftLimit);
              return;
            }
            discard.current?.abort();
            setValue(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key.toLowerCase() === "s") {
              e.preventDefault();
              void save();
            }
          }}
        />
      ) : (
        <pre tabIndex={0} aria-label={messages.fileContent}>
          {value || messages.emptyFile}
        </pre>
      )}
    </>
  );
}
export function ProjectFileSearch({
  workspacePath,
  onOpen,
}: {
  workspacePath: string;
  onOpen: (path: string) => void;
}) {
  const [query, setQuery] = useState(""),
    [contents, setContents] = useState(false),
    [search, setSearch] = useState<{
      criteria: { query: string; contents: boolean };
      result: FileIndexResult;
    }>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const result = search?.result;
  return (
    <section className="project-file-search" aria-label={messages.searchFiles}>
      <h4>{messages.searchFiles}</h4>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            const criteria = { query, contents };
            const result = await (
              await getDesktopRpc()
            ).request.searchProjectIndex(
              { workspacePath, ...criteria, refresh: true },
              { maxRequestTime: 300000 },
            );
            setSearch({ criteria, result });
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : messages.searchFailed);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {messages.searchQuery}
          <input
            required
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={contents}
            onChange={(e) => setContents(e.target.checked)}
          />
          {messages.searchContents}
        </label>
        <button disabled={busy || !query.trim()}>{messages.search}</button>
      </form>
      {busy && <p role="status">{messages.searching}</p>}
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
      {search && result && (
        <>
          <p role="status">{messages.searchCounts(result.total, result.indexed)}</p>
          <ul>
            {result.matches.map((match, index) => (
              <li key={index}>
                <button type="button" onClick={() => onOpen(match.path)}>
                  {match.path}
                  {match.line ? `:${match.line}` : ""}
                </button>
                {match.preview && <p>{match.preview}</p>}
              </li>
            ))}
          </ul>
          {result.excludedContents > 0 && <p>{messages.nameOnlyCount(result.excludedContents)}</p>}
          {result.nextCursor !== undefined && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                setError("");
                try {
                  const next = await (
                    await getDesktopRpc()
                  ).request.searchProjectIndex(
                    { workspacePath, ...search.criteria, cursor: result.nextCursor },
                    { maxRequestTime: 300000 },
                  );
                  setSearch((current) =>
                    current === search
                      ? {
                          ...search,
                          result: { ...next, matches: [...result.matches, ...next.matches] },
                        }
                      : current,
                  );
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : messages.nextResultsFailed);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {messages.moreResults}
            </button>
          )}
        </>
      )}
    </section>
  );
}
