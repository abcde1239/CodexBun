import { Notification } from "@renderer/features/app/components/Notification";
import { useState } from "react";
import { languageOptions, locale, saveLocale, savedLocale } from "@codexbun/presentation/locale";
import { generalSettings } from "../../locale";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

export function LanguageSetting() {
  const [value, setValue] = useState<string>(savedLocale);
  const [saveFailed, setSaveFailed] = useState(false);

  function choose(next: string) {
    const saved = saveLocale(next);
    setSaveFailed(!saved);
    if (!saved) return;
    setValue(next);
  }

  return (
    <>
      <SettingsSelectRow
        title={generalSettings.language}
        value={value}
        options={languageOptions}
        onChange={choose}
      />
      <div role="status">
        {saveFailed ? (
          <Notification type="error">{generalSettings.languageSaveError}</Notification>
        ) : value !== locale ? (
          <p className="settings-center-status">{generalSettings.languageNextLaunch}</p>
        ) : null}
      </div>
    </>
  );
}
