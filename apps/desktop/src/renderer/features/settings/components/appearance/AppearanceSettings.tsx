import type { useThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import {
  codeFontOptions,
  codeFontSizeOptions,
  conversationBodySizeOptions,
  uiFontOptions,
  type useTypographyPreferences,
} from "../../preferences/typographyPreference";
import { motionOptions, useMotionPreference } from "../../preferences/motionPreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { ThemeModePicker } from "./ThemeModePicker";
import { WorkbenchThemeSetting } from "./WorkbenchThemeSetting";
import { appearanceMessages } from "./appearanceLocale";
import "./appearance-settings.css";

const { display } = appearanceMessages;
const localizedMotionOptions = motionOptions.map((option) => ({
  ...option,
  label: display[option.value],
}));
const localizedUiFontOptions = uiFontOptions.map((option) => ({
  ...option,
  label:
    option.value === "system"
      ? display.systemUiFont
      : option.value === "default"
        ? display.appDefault
        : option.label,
}));
const localizedCodeFontOptions = codeFontOptions.map((option) => ({
  ...option,
  label:
    option.value === "system"
      ? display.systemCodeFont
      : option.value === "default"
        ? display.appDefault
        : option.label,
}));
const localizeSizeOptions = (options: typeof codeFontSizeOptions) =>
  options.map((option) => ({
    ...option,
    label: option.value === "default" ? display.appDefault : option.label,
  }));
const localizedBodySizeOptions = localizeSizeOptions(conversationBodySizeOptions);
const localizedCodeFontSizeOptions = localizeSizeOptions(codeFontSizeOptions);

export function AppearanceSettings({
  appearance,
  typography,
}: {
  appearance: ReturnType<typeof useThemePreference>;
  typography: ReturnType<typeof useTypographyPreferences>;
}) {
  const motion = useMotionPreference();
  const { ui, code, bodySize, codeSize, reduceTransparency } = typography;

  return (
    <div className="appearance-page">
      <section className="settings-center-section appearance-section">
        <h3>{appearanceMessages.display.title}</h3>
        <ThemeModePicker preference={appearance.preference} onChange={appearance.choose} />
        {appearance.saveError && (
          <p className="settings-center-error" role="status">
            {appearanceMessages.display.appearanceSaveError}
          </p>
        )}
        <SettingsSwitchRow
          title={appearanceMessages.display.reduceTransparency}
          description={appearanceMessages.display.reduceTransparencyDescription}
          checked={reduceTransparency.value === "on"}
          onChange={(checked) => reduceTransparency.choose(checked ? "on" : "off")}
        />
        <SettingsSelectRow
          title={appearanceMessages.display.motion}
          description={appearanceMessages.display.motionDescription}
          value={motion.value}
          options={localizedMotionOptions}
          onChange={motion.choose}
        />
        {(reduceTransparency.saveError || motion.saveError) && (
          <p className="settings-center-error" role="status">
            {appearanceMessages.display.displaySaveError}
          </p>
        )}
      </section>
      <section className="settings-center-section appearance-section">
        <h3>{appearanceMessages.display.fonts}</h3>
        <SettingsSelectRow
          title={appearanceMessages.display.uiFont}
          sample={
            <span className="appearance-font-ui" aria-hidden="true">
              {appearanceMessages.display.uiSample}
            </span>
          }
          value={ui.value}
          options={localizedUiFontOptions}
          onChange={ui.choose}
        />
        <SettingsSelectRow
          title={appearanceMessages.display.bodySize}
          description={appearanceMessages.display.bodySizeDescription}
          sample={
            <span className="appearance-font-body" aria-hidden="true">
              {appearanceMessages.display.bodySample}
            </span>
          }
          value={bodySize.value}
          options={localizedBodySizeOptions}
          onChange={bodySize.choose}
        />
        <SettingsSelectRow
          title={appearanceMessages.display.codeFont}
          sample={
            <span className="appearance-font-code" aria-hidden="true">
              const theme = "system";
            </span>
          }
          value={code.value}
          options={localizedCodeFontOptions}
          onChange={code.choose}
        />
        <SettingsSelectRow
          title={appearanceMessages.display.codeSize}
          sample={
            <span className="appearance-font-code" aria-hidden="true">
              0123456789 · Aa
            </span>
          }
          value={codeSize.value}
          options={localizedCodeFontSizeOptions}
          onChange={codeSize.choose}
        />
        {(ui.saveError || code.saveError || codeSize.saveError || bodySize.saveError) && (
          <p className="settings-center-error" role="status">
            {appearanceMessages.display.fontSaveError}
          </p>
        )}
      </section>
      <WorkbenchThemeSetting />
    </div>
  );
}
