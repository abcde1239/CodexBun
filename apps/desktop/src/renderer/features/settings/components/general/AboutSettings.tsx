import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import { locale } from "@codexbun/presentation/locale";
import { version } from "../../../../../../package.json";
import { releases } from "../../../../../../../../packages/update-protocol/index";
import type { UpdateAction, UpdateState } from "@shared/app/appUpdates";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { AgentDiagnosticsSettings } from "./AgentDiagnosticsSettings";
import { aboutMessages } from "./aboutLocale";
import "./about-settings.css";

const modes = [
  { label: aboutMessages.modeDownload, value: "download" },
  { label: aboutMessages.modeNotify, value: "notify" },
  { label: aboutMessages.modeManual, value: "manual" },
] as const;
function status(state: UpdateState) {
  switch (state.phase) {
    case "disabled":
      return aboutMessages.updatesUnsupported;
    case "latest":
      return aboutMessages.latest;
    case "available":
      return aboutMessages.available(state.version);
    case "installing":
      return aboutMessages.installing(state.version);
    case "ready":
      return aboutMessages.ready(state.version);
    case "downloading":
      return aboutMessages.downloading(state.version, state.progress);
    case "error":
      return aboutMessages.updateError;
    case "checking":
      return aboutMessages.checking;
    case "idle":
      return aboutMessages.updates;
  }
}
export function AboutSettings() {
  const [state, setState] = useState<UpdateState | undefined>(
    isDesktop ? undefined : { phase: "disabled", mode: "manual" },
  );
  const [notesError, setNotesError] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState<UpdateAction["action"]>();
  const ticket = useRef(0);
  async function send(command: UpdateAction) {
    const id = ++ticket.current;
    if (command.action !== "read") setPending(command.action);
    try {
      const result = await (await getDesktopRpc()).request.appUpdate(command);
      if (ticket.current === id) {
        setState(result);
        setError(false);
      }
    } catch {
      if (ticket.current === id) setError(true);
    } finally {
      if (ticket.current === id) setPending(undefined);
    }
  }
  useEffect(() => {
    if (!isDesktop) return;
    void send({ action: "read" });
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      refresh ??= setTimeout(() => {
        refresh = undefined;
        void send({ action: "read" });
      }, 200);
    };
    window.addEventListener("codexbun-app-update", changed);
    return () => {
      clearTimeout(refresh);
      window.removeEventListener("codexbun-app-update", changed);
      ticket.current++;
    };
  }, []);
  const downloading = state?.phase === "downloading";
  const checking = pending === "check" || (!error && state?.phase === "checking");
  const installing = pending === "install" || (!error && state?.phase === "installing");
  const driver = state?.driver;
  const busy = checking || installing || !!driver?.updating;
  async function notes() {
    setNotesError(false);
    const url = `${releases}/latest`;
    if (!isDesktop) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await (await getDesktopRpc()).request.openExternalHttpsLink({ url, destination: "system" });
    } catch {
      setNotesError(true);
    }
  }
  const available = state?.phase === "available",
    ready = state?.phase === "ready";
  return (
    <section className="settings-center-section about-settings">
      <header>
        <img alt="" width="56" height="56" src="./app.ico" />
        <div>
          <strong>CodexBun</strong>
          <span>{aboutMessages.versionLine(version)}</span>
        </div>
      </header>
      <div className="settings-center-form-row">
        <span aria-live="polite">
          {!state && !error ? (
            <LoadingSkeleton scene="label" label={aboutMessages.checking} />
          ) : (
            <strong>
              {checking
                ? aboutMessages.checking
                : error
                  ? aboutMessages.statusError
                  : state && status(state)}
            </strong>
          )}
          {state?.phase === "downloading" ? (
            <progress aria-label={aboutMessages.progress} max={100} value={state.progress} />
          ) : state?.checkedAt ? (
            <span>
              {aboutMessages.lastChecked(
                new Date(state.checkedAt).toLocaleString(locale, {
                  dateStyle: "short",
                  timeStyle: "short",
                }),
              )}
            </span>
          ) : null}
        </span>
        {state?.phase !== "disabled" && (
          <button
            className="settings-center-action"
            type="button"
            aria-busy={busy}
            disabled={!!pending || busy || (!error && !state)}
            onClick={() =>
              void send({
                action: error
                  ? "read"
                  : downloading
                    ? "cancel"
                    : ready
                      ? "install"
                      : available
                        ? "download"
                        : "check",
              })
            }
          >
            {(checking || installing) && (
              <span className="about-update-spinner" aria-hidden="true" />
            )}
            {checking
              ? aboutMessages.checkingAction
              : installing
                ? aboutMessages.installingAction
                : error
                  ? aboutMessages.retry
                  : downloading
                    ? aboutMessages.cancelDownload
                    : ready
                      ? aboutMessages.restartAndUpdate
                      : available
                        ? aboutMessages.downloadUpdate
                        : aboutMessages.checkAction}
          </button>
        )}
      </div>
      {state && state.phase !== "disabled" && (
        <SettingsSelectRow
          title={aboutMessages.updateMode}
          options={modes}
          value={state.mode}
          disabled={!!pending || busy || downloading}
          onChange={(value) => {
            const mode = modes.find((entry) => entry.value === value);
            if (mode) void send({ action: "mode", mode: mode.value });
          }}
        />
      )}
      {driver && (
        <div className="settings-center-form-row">
          <span>
            <strong>cua-driver</strong>
            <span>{driver.installed}</span>
          </span>
          {driver.target && (
            <button
              type="button"
              className="settings-center-action"
              disabled={!!pending || busy || downloading || error}
              aria-busy={!!driver.updating}
              onClick={() =>
                driver.target && void send({ action: "updateDriver", target: driver.target })
              }
            >
              {driver.updating ? (
                <>
                  <span className="about-update-spinner" aria-hidden="true" />
                  {aboutMessages.driverUpdating}
                </>
              ) : (
                `${aboutMessages.driverUpdate} ${driver.target}`
              )}
            </button>
          )}
          {driver.error && (
            <Notification type="error">
              {driver.error === "busy" ? aboutMessages.driverBusy : aboutMessages.driverFailed}
            </Notification>
          )}
        </div>
      )}
      {ready && !error && (
        <button
          type="button"
          className="about-release-link"
          disabled={!!pending || busy}
          onClick={() => void send({ action: "reveal" })}
        >
          {aboutMessages.showInstaller}
        </button>
      )}
      <button type="button" className="about-release-link" onClick={() => void notes()}>
        {aboutMessages.releaseNotes}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 18 18 6M7 6h11v11" />
        </svg>
      </button>
      {notesError && <Notification type="error">{aboutMessages.releaseNotesError}</Notification>}
      {isDesktop && <AgentDiagnosticsSettings />}
    </section>
  );
}
