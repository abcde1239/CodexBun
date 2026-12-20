// @vitest-environment jsdom
import { expect, it, vi } from "vite-plus/test";
import { useCompanionPreferences } from "../../src/app/hooks/useCompanionPreferences";
import { settingsMessages } from "../../src/features/settings/settings";
import { locale } from "@codexbun/presentation/locale";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
vi.mock("react-native", () => ({ Appearance: { setColorScheme() {} } }));
const write = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => {}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => (key === "codexbun.ui.locale" ? "ja-JP" : null),
  setItemAsync: write,
}));

it("keeps the current session and last saved selection when a language write fails", async () => {
  const { act } = desktop.react;
  const root = desktop.dom.createRoot(document.createElement("div"));
  let prefs!: ReturnType<typeof useCompanionPreferences>;
  function Probe() {
    prefs = useCompanionPreferences();
    return null;
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<Probe />));
    expect(prefs.language).toBe("ja-JP");
    expect(locale).toBe("zh-CN");
    await act(async () => prefs.saveLanguage("en-US"));
    expect(write).toHaveBeenCalledWith("codexbun.ui.locale", "en-US");
    expect(prefs.language).toBe("en-US");
    expect(locale).toBe("zh-CN");
    write.mockRejectedValueOnce(new Error("locked"));
    await act(async () => prefs.saveLanguage("ja-JP"));
    expect(prefs.language).toBe("en-US");
    expect(prefs.prefError).toBe(settingsMessages.preferencesNotSaved);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["en-US", "Settings"],
  ["unsupported", "设置"],
  [null, "设置"],
])(
  "reads %s before the first native catalog, falling back on unavailable storage",
  async (stored, expected) => {
    vi.resetModules();
    const { installNativeLocaleReader } = await import("@codexbun/presentation/localePreference");
    installNativeLocaleReader(() => {
      if (stored === null) throw new Error("locked");
      return stored;
    });
    const { navigationMessages } = await import("../../src/shared/ui/navigation");
    expect(navigationMessages.settings).toBe(expected);
  },
);
