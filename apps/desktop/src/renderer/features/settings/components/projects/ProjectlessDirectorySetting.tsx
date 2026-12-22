import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useRef, useState } from "react";
import type {
  ChooseProjectlessDirectory,
  ProjectlessDirectory,
} from "@shared/workspace/projectlessDirectory";
import { generalPageMessages } from "../general/generalPageLocale";

export function ProjectlessDirectorySetting({
  read,
  choose,
}: {
  read: () => Promise<ProjectlessDirectory>;
  choose: (request: ChooseProjectlessDirectory) => Promise<ProjectlessDirectory>;
}) {
  const [location, setLocation] = useState<ProjectlessDirectory>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const help = useId();
  useEffect(() => {
    const current = ++generation.current;
    setPending(true);
    void read()
      .then(
        (value) => {
          if (current === generation.current) {
            setLocation(value);
            setError("");
          }
        },
        () => {
          if (current === generation.current) setError(generalPageMessages.directoryReadError);
        },
      )
      .finally(() => {
        if (current === generation.current) setPending(false);
      });
    return () => {
      generation.current++;
    };
  }, [read, reload]);

  async function change(mode: ChooseProjectlessDirectory["mode"]) {
    if (pending || !location) return;
    const current = generation.current;
    setPending(true);
    setError("");
    try {
      const value = await choose({ mode, revision: location.revision });
      if (current === generation.current) setLocation(value);
    } catch (cause) {
      if (current === generation.current)
        setError(cause instanceof Error ? cause.message : generalPageMessages.directoryChangeError);
    } finally {
      if (current === generation.current) setPending(false);
    }
  }

  return (
    <>
      <div className="settings-center-form-row">
        <span>
          <strong>{generalPageMessages.directoryTitle}</strong>
          <span id={help}>{generalPageMessages.directoryDescription}</span>
        </span>
        {pending && !location ? (
          <LoadingSkeleton scene="label" label={generalPageMessages.readingDirectory} />
        ) : (
          <bdi>{location?.path ?? generalPageMessages.unknownDirectory}</bdi>
        )}
        <div className="worktree-settings-actions">
          <button
            className="settings-center-action"
            type="button"
            disabled={pending || !location}
            aria-label={generalPageMessages.changeDirectory}
            aria-describedby={help}
            onClick={() => void change("custom")}
          >
            {generalPageMessages.change}
          </button>
          {location?.mode === "custom" && (
            <button
              className="settings-center-action"
              type="button"
              disabled={pending}
              onClick={() => void change("default")}
            >
              {generalPageMessages.restoreDefault}
            </button>
          )}
        </div>
      </div>
      {error && (
        <div>
          <Notification type="error">{error}</Notification>
          <button
            className="settings-center-action"
            type="button"
            disabled={pending}
            onClick={() => setReload((value) => value + 1)}
          >
            {generalPageMessages.reloadDirectory}
          </button>
        </div>
      )}
    </>
  );
}
