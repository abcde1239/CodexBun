export const languageOptions = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en-US", label: "English" },
  { value: "ja-JP", label: "日本語" },
] as const;
export type Locale = (typeof languageOptions)[number]["value"];
export const localeKey = "codexbun.ui.locale";

export function isSupportedLocale(value: unknown): value is Locale {
  return languageOptions.some((option) => option.value === value);
}

// Native startup runs before any catalog is imported. Never load Expo in the browser or host.
let nativeReader: ((key: string) => string | null) | undefined;
export function installNativeLocaleReader(read: (key: string) => string | null) {
  nativeReader = read;
}

export function savedLocale(): Locale {
  try {
    const value = nativeReader
      ? nativeReader(localeKey)
      : typeof document !== "undefined"
        ? globalThis.localStorage.getItem(localeKey)
        : null;
    if (isSupportedLocale(value)) return value;
  } catch {
    // Locked devices and restricted webviews can deny storage access.
  }
  return "zh-CN";
}

export function saveLocale(value: string): boolean {
  if (!isSupportedLocale(value) || typeof document === "undefined") return false;
  try {
    globalThis.localStorage.setItem(localeKey, value);
    return true;
  } catch {
    return false;
  }
}
