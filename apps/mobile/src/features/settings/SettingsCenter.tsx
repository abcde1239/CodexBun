import { languageOptions, locale, type Locale } from "@codexbun/presentation/locale";
import { AboutPage } from "./AboutPage";
import { mobileVersion, useMobileUpdate } from "../../platform/updates/appUpdates";
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import {
  ControlPressable,
  Header,
  Icon,
  SettingSwitch,
  usePalette,
} from "../../shared/ui/Controls";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { useReducedMotion } from "../../shared/ui/MotionPreferences";
import { settingsMessages } from "./settings";

const titles = {
  overview: settingsMessages.settingsCenter,
  about: settingsMessages.about,
  device: settingsMessages.deviceConnection,
  notifications: settingsMessages.notifications,
  appearance: settingsMessages.appearanceAndChat,
};
export type SettingsPage = keyof typeof titles;
const themes = {
  auto: settingsMessages.systemTheme,
  light: settingsMessages.lightTheme,
  dark: settingsMessages.darkTheme,
};
const icons = {
  device: "devices",
  about: "info",
  notifications: "bell-outline",
  appearance: "half-circle-outline",
} as const;
export type Theme = keyof typeof themes;

function PageTransition({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 175,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, reduced]);
  return (
    <Animated.View
      style={{
        gap: 12,
        opacity: progress,
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [7, 0] }) },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

function ThemePreview({ theme }: { theme: Theme }) {
  const samples = theme === "auto" ? (["light", "dark"] as const) : [theme];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={s.preview}
    >
      {samples.map((sample) => {
        const dark = sample === "dark";
        return (
          <View
            key={sample}
            style={[s.previewSurface, { backgroundColor: dark ? "#17181b" : "#fafafa" }]}
          >
            <View style={[s.previewSidebar, { backgroundColor: dark ? "#303137" : "#e4e5e8" }]} />
            <View style={s.previewContent}>
              <View style={[s.previewTitle, { backgroundColor: dark ? "#c6c7cd" : "#62646c" }]} />
              <View style={[s.previewLine, { backgroundColor: dark ? "#565961" : "#bec0c8" }]} />
              <View
                style={[
                  s.previewLine,
                  { width: "58%", backgroundColor: dark ? "#565961" : "#bec0c8" },
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function SettingsCenter(props: {
  page: SettingsPage;
  back: () => void;
  navigate: (page: SettingsPage) => void;
  deviceSummary?: string;
  notificationSummary?: string;
  device: ReactNode;
  notifications: ReactNode;
  ready: boolean;
  preferencesLoading: boolean;
  language: Locale;
  setLanguage: (value: Locale) => void;
  theme: Theme;
  follow: boolean;
  setTheme: (value: Theme) => void;
  setFollow: (value: boolean) => void;
  error: string;
}) {
  const c = usePalette();
  const update = useMobileUpdate();
  const { width, fontScale } = useWindowDimensions();
  const stackThemes =
    Math.min(width, pageWidth) - 2 * pageInset < 3 * 88 * Math.max(fontScale, 1) + 2 * themeGap;
  const card = [s.card, { borderColor: c.line, backgroundColor: c.nav }];
  const divider = <View style={[s.divider, { backgroundColor: c.line }]} />;
  const entry = (page: Exclude<SettingsPage, "overview">, summary?: string) => (
    <ControlPressable
      accessibilityRole="button"
      onPress={() => props.navigate(page)}
      style={({ pressed }) => [s.entry, { backgroundColor: pressed ? c.fill : "transparent" }]}
    >
      <View style={[s.entryIcon, { backgroundColor: c.fill }]}>
        <Icon name={icons[page]} size={18} color={c.ink} />
      </View>
      <View style={s.entryText}>
        <Text style={[s.title, { color: c.ink }]}>{titles[page]}</Text>
        {summary === undefined ? (
          <LoadingSkeleton
            page="label"
            label={settingsMessages.loadingSettingsPage(titles[page])}
          />
        ) : (
          <Text style={[s.caption, { color: c.soft }]}>{summary}</Text>
        )}
      </View>
      <Icon name="chevron-forward" size={18} color={c.soft} />
    </ControlPressable>
  );
  return (
    <View style={{ flex: 1 }}>
      <Header title={titles[props.page]} back={props.back} />
      <ScrollView
        key={props.page}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.page}
      >
        <PageTransition>
          {props.page === "overview" && (
            <>
              <Text accessibilityRole="header" style={[s.label, { color: c.soft }]}>
                {settingsMessages.crossDeviceSessions}
              </Text>
              <View style={card}>{entry("device", props.deviceSummary)}</View>
              <Text accessibilityRole="header" style={[s.label, { color: c.soft }]}>
                {settingsMessages.appPreferences}
              </Text>
              <View style={card}>
                {entry("notifications", props.notificationSummary)}
                {divider}
                {entry(
                  "appearance",
                  props.preferencesLoading
                    ? undefined
                    : themes[props.theme] +
                        " · " +
                        (props.follow
                          ? settingsMessages.autoFollowReplies
                          : settingsMessages.manualScroll),
                )}
                {divider}
                {entry(
                  "about",
                  update.target
                    ? `${settingsMessages.updateStatus.available} ${update.target.version}`
                    : mobileVersion,
                )}
              </View>
            </>
          )}
          {props.page === "about" && <AboutPage />}
          {props.page === "device" && props.device}
          {props.page === "notifications" && props.notifications}
          {props.page === "appearance" && props.preferencesLoading && (
            <View style={card}>
              <LoadingSkeleton page="settings-row" label={settingsMessages.loadingAppearance} />
            </View>
          )}
          {props.page === "appearance" && !props.preferencesLoading && (
            <>
              <Text accessibilityRole="header" style={[s.label, { color: c.soft }]}>
                {settingsMessages.appTheme}
              </Text>
              <View
                style={[s.themeGrid, !stackThemes && s.themeRow]}
                accessibilityRole="radiogroup"
                accessibilityLabel={settingsMessages.appTheme}
              >
                {(Object.keys(themes) as Theme[]).map((theme) => {
                  const selected = props.theme === theme;
                  return (
                    <ControlPressable
                      key={theme}
                      accessibilityRole="radio"
                      accessibilityLabel={themes[theme]}
                      accessibilityState={{ checked: selected, disabled: !props.ready }}
                      disabled={!props.ready}
                      onPress={() => props.setTheme(theme)}
                      style={({ pressed }) => [
                        s.themeCard,
                        !stackThemes && s.themeColumn,
                        {
                          borderColor: selected ? c.blue : c.line,
                          backgroundColor: pressed || selected ? c.tint : c.nav,
                        },
                      ]}
                    >
                      <ThemePreview theme={theme} />
                      <View style={s.themeCaption}>
                        <View style={[s.radio, { borderColor: selected ? c.blue : c.soft }]}>
                          {selected && <View style={[s.dot, { backgroundColor: c.blue }]} />}
                        </View>
                        <Text style={[s.themeLabel, { color: c.ink }]}>{themes[theme]}</Text>
                      </View>
                    </ControlPressable>
                  );
                })}
              </View>
              <Text accessibilityRole="header" style={[s.label, { color: c.soft }]}>
                {settingsMessages.language}
              </Text>
              <View
                style={card}
                accessibilityRole="radiogroup"
                accessibilityLabel={settingsMessages.language}
              >
                {languageOptions.map(({ value, label }) => {
                  const selected = props.language === value;
                  return (
                    <ControlPressable
                      key={value}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ checked: selected, disabled: !props.ready }}
                      disabled={!props.ready}
                      onPress={() => {
                        if (!selected) props.setLanguage(value);
                      }}
                      style={({ pressed }) => [
                        s.entry,
                        { backgroundColor: pressed ? c.fill : "transparent" },
                      ]}
                    >
                      <Text style={[s.title, s.entryText, { color: c.ink }]}>{label}</Text>
                      <View style={[s.radio, { borderColor: selected ? c.blue : c.soft }]}>
                        {selected && <View style={[s.dot, { backgroundColor: c.blue }]} />}
                      </View>
                    </ControlPressable>
                  );
                })}
              </View>
              {props.language !== locale && (
                <Text accessibilityLiveRegion="polite" style={[s.caption, { color: c.soft }]}>
                  {settingsMessages.languageNextLaunch}
                </Text>
              )}
              <Text accessibilityRole="header" style={[s.label, { color: c.soft }]}>
                {settingsMessages.chat}
              </Text>
              <View style={card}>
                <SettingSwitch
                  title={settingsMessages.autoFollowReplies}
                  description={settingsMessages.autoFollowHint}
                  value={props.follow}
                  disabled={!props.ready}
                  onValueChange={props.setFollow}
                />
              </View>
            </>
          )}
          {!!props.error && (
            <Text accessibilityLiveRegion="polite" style={{ color: c.danger }}>
              {props.error}
            </Text>
          )}
        </PageTransition>
      </ScrollView>
    </View>
  );
}

const pageWidth = 560;
const pageInset = 16;
const themeGap = 8;

const s = StyleSheet.create({
  page: {
    width: "100%",
    maxWidth: pageWidth,
    alignSelf: "center",
    paddingHorizontal: pageInset,
    paddingVertical: 20,
  },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: "hidden" },
  label: { fontSize: 14, fontWeight: "600", marginLeft: 4, marginTop: 6 },
  title: { fontSize: 16, fontWeight: "500" },
  caption: { fontSize: 14, lineHeight: 21 },
  entry: {
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  entryText: { flex: 1, gap: 4 },
  entryIcon: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  themeGrid: { gap: themeGap },
  themeRow: { flexDirection: "row" },
  themeCard: { minWidth: 0, borderWidth: 1, borderRadius: 12, padding: 7, gap: 8 },
  themeColumn: { flex: 1 },
  themeCaption: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 28 },
  themeLabel: { flexShrink: 1, fontSize: 14, fontWeight: "500" },
  preview: { flexDirection: "row", height: 54, borderRadius: 6, overflow: "hidden" },
  previewSurface: { flex: 1, flexDirection: "row", padding: 5, gap: 3 },
  previewSidebar: { width: "25%", borderRadius: 2 },
  previewContent: { flex: 1, alignSelf: "center", gap: 5 },
  previewTitle: { width: "68%", height: 4, borderRadius: 2 },
  previewLine: { height: 2, borderRadius: 1 },
  divider: { marginHorizontal: 16, height: StyleSheet.hairlineWidth },
  radio: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
