import { typeScale } from "../../shared/theme/cardStyles";
import { useState } from "react";
import { ActivityIndicator, Image, Text, View } from "react-native";
import { Action, SettingSwitch, usePalette } from "../../shared/ui/Controls";
import {
  changeAuto,
  mobilePlatform,
  mobileVersion,
  showReleases,
  updateMobile,
  useMobileUpdate,
} from "../../platform/updates/appUpdates";
import { settingsMessages as text } from "./settings";

export function AboutPage() {
  const c = usePalette();
  const update = useMobileUpdate();
  const [linkError, setLinkError] = useState(false);
  const phase = update.phase;
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  return (
    <>
      <View style={{ alignItems: "center", paddingVertical: 20, gap: 5 }}>
        <Image
          accessibilityIgnoresInvertColors
          source={require("../../../../../asset/CodexBun-mobile.png")}
          style={{ width: 64, height: 64, borderRadius: 15, marginBottom: 5 }}
        />
        <Text accessibilityRole="header" style={{ fontSize: 21, color: c.ink, fontWeight: "600" }}>
          CodexBun
        </Text>
        <Text style={{ ...typeScale.detail, color: c.soft }}>
          {mobileVersion}
          {mobilePlatform && ` · ${mobilePlatform}`}
        </Text>
      </View>
      {phase !== "unsupported" && (
        <View
          style={{
            backgroundColor: c.nav,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: c.line,
            padding: 16,
            gap: 14,
          }}
        >
          <SettingSwitch
            title={text.autoUpdate}
            description={text.autoUpdateHint}
            value={update.auto}
            disabled={busy || !!update.saving}
            onValueChange={(value) => void changeAuto(value)}
          />
          <View style={{ height: 1, backgroundColor: c.line }} />
          {phase !== "idle" && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {busy && <ActivityIndicator size="small" color={c.blue} />}
              <Text
                accessibilityLiveRegion="polite"
                style={{ flexShrink: 1, ...typeScale.body, color: c.soft }}
              >
                {text.updateStatus[phase]}
                {phase === "available" ? ` ${update.target?.version}` : ""}
              </Text>
            </View>
          )}
          <Action
            label={
              phase === "checking"
                ? text.checking
                : phase === "available"
                  ? text.download
                  : phase === "ready" || phase === "permission" || phase === "installing"
                    ? text.install
                    : phase === "downloading"
                      ? text.downloading
                      : text.check
            }
            primary={!!update.target}
            busy={busy}
            disabled={busy || !!update.saving}
            onPress={() => void updateMobile()}
          />
        </View>
      )}
      <Action
        icon="external"
        label={text.releases}
        onPress={() => {
          setLinkError(false);
          void showReleases().catch(() => setLinkError(true));
        }}
      />
      {linkError && <Text style={{ color: c.soft }}>{text.linkError}</Text>}
    </>
  );
}
