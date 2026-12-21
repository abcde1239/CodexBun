import { Notification } from "@renderer/features/app/components/Notification";
import { type ReactNode, useEffect, useState } from "react";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import type { EnvironmentDefaults } from "@shared/settings/programming";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { useFileDestination } from "../../preferences/browserPreferences";
import { projectEditorOptions } from "./projectEditorOptions";
import { settingsNavigation } from "../../locale";
import { generalPageMessages } from "../general/generalPageLocale";

const shells = [
  { value: "powershell", label: "PowerShell" },
  { value: "cmd", label: generalPageMessages.commandPrompt },
  { value: "bash", label: "Bash" },
  { value: "wsl", label: "WSL" },
] as const;

const editorOptions = projectEditorOptions.map((option) => ({
  ...option,
  label: generalPageMessages.editorLabels[option.value],
}));

export function DefaultEnvironmentSettings({ children }: { children?: ReactNode }) {
  const fileDestination = useFileDestination();
  const [config, setConfig] = useState<EnvironmentDefaults>();
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getDefaultEnvironment())
      .then(
        (value) => {
          if (current) {
            setConfig(value);
            setBusy(false);
          }
        },
        () => {
          if (current) {
            setMessage(generalPageMessages.environmentReadError);
            setBusy(false);
          }
        },
      );
    return () => {
      current = false;
    };
  }, [attempt]);

  async function save(next: EnvironmentDefaults) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      setConfig(await (await getDesktopRpc()).request.saveDefaultEnvironment({ config: next }));
      setMessage(generalPageMessages.environmentSaved);
    } catch {
      setConfig(undefined);
      setMessage(generalPageMessages.environmentSaveError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>{settingsNavigation.sections.general}</h3>
        {busy && config && <LoadingIndicator label={generalPageMessages.savingEnvironment} />}
        <SettingsIconButton
          icon="refresh"
          label={generalPageMessages.reloadEnvironment}
          disabled={busy}
          onClick={() => {
            setConfig(undefined);
            setBusy(true);
            setMessage("");
            retry((n) => n + 1);
          }}
        />
      </div>
      {children}
      <SettingsSelectRow
        title={generalPageMessages.fileLinks}
        description={generalPageMessages.fileLinksDescription}
        value={fileDestination.value}
        options={[
          { value: "preview", label: generalPageMessages.filePreview },
          { value: "editor", label: generalPageMessages.projectEditor },
        ]}
        onChange={fileDestination.choose}
      />
      {fileDestination.saveError && (
        <Notification type="error">{generalPageMessages.fileDestinationSaveError}</Notification>
      )}
      {config && (
        <>
          <SettingsSelectRow
            title={generalPageMessages.defaultEditor}
            description={generalPageMessages.defaultEditorDescription}
            options={editorOptions}
            disabled={busy}
            value={config.editor}
            onChange={(value) => {
              const editor = projectEditorOptions.find((option) => option.value === value);
              if (editor) void save({ ...config, editor: editor.value });
            }}
          />
          <SettingsSelectRow
            title={generalPageMessages.terminalShell}
            description={generalPageMessages.terminalShellDescription}
            options={shells}
            disabled={busy}
            value={config.shell}
            onChange={(value) => {
              const shell = shells.find((option) => option.value === value);
              if (shell) void save({ ...config, shell: shell.value });
            }}
          />
        </>
      )}
      {busy && !config && (
        <div role="status" aria-label={generalPageMessages.loadingEnvironment}>
          <LoadingSkeleton scene="settings-pair" label={generalPageMessages.loadingEnvironment} />
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
