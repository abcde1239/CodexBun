import { locale, type Locale } from "@codexbun/presentation/locale";
import { isSupportedLocale, localeKey } from "@codexbun/presentation/localePreference";
import { useEffect, useState } from "react";
import { Appearance } from "react-native";
import * as Store from "expo-secure-store";
import { settingsMessages } from "../../features/settings/settings";
import type { Theme } from "../../features/settings/SettingsCenter";

export function useCompanionPreferences() {
  const [language, setLanguage] = useState<Locale>(locale);
  const [follow, setFollow] = useState(true);
  const [theme, setTheme] = useState<Theme>("auto");
  const [responseNotifications, setResponseNotifications] = useState(true);
  const [prefReady, setPrefReady] = useState(false);
  const [prefError, setPrefError] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all([
      // A cold start while locked may have fallen back before secure storage was ready.
      Store.getItemAsync(localeKey).catch(() => null),
      Store.getItemAsync("codexbun.followReplies"),
      Store.getItemAsync("codexbun.theme"),
      Store.getItemAsync("codexbun.responseNotifications"),
    ])
      .then(([savedLanguage, following, storedTheme, notifications]) => {
        if (!live) return;
        if (isSupportedLocale(savedLanguage)) setLanguage(savedLanguage);
        setFollow(following !== "false");
        const next = storedTheme === "dark" || storedTheme === "light" ? storedTheme : "auto";
        Appearance.setColorScheme(next);
        setTheme(next);
        setResponseNotifications(notifications !== "false");
      })
      .catch(() => {
        if (live) setPrefError(settingsMessages.preferencesUnavailable);
      })
      .finally(() => {
        if (live) setPrefReady(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const savePreference = async (key: string, value: string, apply: () => void) => {
    try {
      await Store.setItemAsync(key, value);
      apply();
      setPrefError("");
    } catch {
      setPrefError(settingsMessages.preferencesNotSaved);
    }
  };

  const saveLanguage = (value: Locale) =>
    savePreference(localeKey, value, () => setLanguage(value));
  const saveFollow = (value: boolean) =>
    savePreference("codexbun.followReplies", String(value), () => setFollow(value));
  const saveTheme = (value: Theme) =>
    savePreference("codexbun.theme", value, () => {
      Appearance.setColorScheme(value);
      setTheme(value);
    });
  const saveResponseNotifications = (value: boolean) =>
    savePreference("codexbun.responseNotifications", String(value), () =>
      setResponseNotifications(value),
    );

  return {
    language,
    saveLanguage,
    follow,
    theme,
    responseNotifications,
    prefReady,
    prefError,
    saveFollow,
    saveTheme,
    saveResponseNotifications,
  };
}
