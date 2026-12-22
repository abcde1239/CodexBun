import { Notification } from "@renderer/features/app/components/Notification";
import { pluginMessages } from "./pluginLocale";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ResourceBrowseResult } from "@codexbun/mobile-protocol/chats";
import type { ManagedResource } from "@shared/resources/resourceManagement";
import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import {
  managedPluginKey,
  peekManagedPlugin,
  readManagedPlugin,
  readManagedPluginSkill,
} from "@renderer/services/composer/managedResources";
import { usePluginRead } from "../../hooks/usePluginRead";
import "./plugin-details.css";

const { detail: copy, retry: retryLabel } = pluginMessages;

export type OpenPluginSkill = (
  skill: Extract<ResourceBrowseResult, { kind: "skill" }>,
  handle: string,
  opener: HTMLElement,
) => boolean;

export function PluginDetails({
  group,
  row,
  label,
  busy,
  workspacePath,
  onOpenSkill,
  onUsePrompt,
}: {
  group: "market" | "plugins";
  row: ManagedResource;
  label: string;
  busy: boolean;
  workspacePath?: string;
  onOpenSkill?: OpenPluginSkill;
  onUsePrompt?: (prompt: string, pluginId?: string) => void;
}) {
  const [refresh, retry] = useState(0);
  const {
    value,
    revision,
    error,
    loading: refreshing,
  } = usePluginRead(
    managedPluginKey(group, row.key, workspacePath),
    refresh,
    () => peekManagedPlugin(group, row.key, workspacePath),
    useCallback(
      (force: boolean) => readManagedPlugin(group, row.key, workspacePath, force),
      [group, row.key, workspacePath],
    ),
  );
  const [message, setMessage] = useState("");
  const [inlineSkill, setInlineSkill] =
    useState<Extract<ResourceBrowseResult, { kind: "skill" }>>();
  const [loadingSkill, setLoadingSkill] = useState<string>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    pending.current = null;
    setLoadingSkill(undefined);
    setMessage("");
    setInlineSkill(undefined);
    return () => pending.current?.abort();
  }, [group, row.key, workspacePath, revision]);

  async function open(id: string, opener: HTMLElement) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setLoadingSkill(id);
    setMessage("");
    try {
      const result = await readManagedPluginSkill(group, row.key, id);
      if (request.signal.aborted) return;
      if (result.kind !== "skill") throw new Error();
      if (!onOpenSkill?.(result, id, opener)) setInlineSkill(result);
    } catch {
      if (!request.signal.aborted) setMessage(copy.skillReadError);
    } finally {
      if (!request.signal.aborted) {
        pending.current = null;
        setLoadingSkill(undefined);
      }
    }
  }

  const description = value?.longDescription || value?.description || row.description;
  const pluginId = row.installed && row.state === "enabled" ? row.source : undefined;
  const promptAction = pluginId ? copy.useExample : copy.draftExample;

  return (
    <div className="plugin-detail-body">
      <span className="chat-sr-only" role="status">
        {refreshing && !value ? copy.loading : ""}
      </span>
      {error && (
        <div role="status" className="plugin-read-error">
          <Notification type="error">{value ? copy.refreshError : copy.readError}</Notification>
          <button type="button" onClick={() => retry((n) => n + 1)}>
            {retryLabel}
          </button>
        </div>
      )}
      {value ? (
        <>
          {value.examplePrompts?.length ? (
            <ul className="plugin-detail-examples" aria-label={copy.examples} role="list">
              {value.examplePrompts.map((prompt) => (
                <li key={prompt}>
                  {onUsePrompt ? (
                    <button
                      type="button"
                      title={promptAction}
                      aria-label={copy.exampleLabel(promptAction, prompt)}
                      disabled={busy || refreshing || error}
                      onClick={() => onUsePrompt(prompt, pluginId)}
                    >
                      <span aria-hidden="true" className="plugin-detail-example-brand">
                        <ResourceIcon
                          kind="plugins"
                          presentation={row.icon ? { icon: row.icon } : undefined}
                        />
                        <bdi>{label}</bdi>
                      </span>
                      <bdi>{prompt}</bdi>
                      <span aria-hidden="true" className="plugin-detail-example-arrow">
                        →
                      </span>
                    </button>
                  ) : (
                    <bdi className="plugin-detail-example-text">{prompt}</bdi>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {description && (
            <p className="plugin-detail-description" dir="auto">
              {description}
            </p>
          )}
          {value.skills.length > 0 && (
            <section className="plugin-detail-skills" aria-label={copy.skills}>
              <h2>{copy.skills}</h2>
              <ul role="list">
                {value.skills.map(({ id, name, description }) => (
                  <li key={id}>
                    <button
                      type="button"
                      disabled={busy || Boolean(loadingSkill) || refreshing || error}
                      aria-busy={loadingSkill === id}
                      onClick={(event) => void open(id, event.currentTarget)}
                    >
                      <bdi>{name}</bdi>
                      {loadingSkill === id && <LoadingIndicator />}
                    </button>
                    {description && <p dir="auto">{description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        refreshing && (
          <div className="plugin-detail-skeleton" aria-hidden="true">
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </div>
        )
      )}
      {inlineSkill && (
        <section className="plugin-inline-skill" aria-label={inlineSkill.name}>
          <h3>{inlineSkill.name}</h3>
          <pre>{inlineSkill.markdown}</pre>
        </section>
      )}
      {message && (
        <Notification type="error" onClose={() => setMessage("")}>
          {message}
        </Notification>
      )}
    </div>
  );
}
