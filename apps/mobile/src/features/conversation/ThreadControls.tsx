import { MotionModal } from "../../shared/ui/MotionPreferences";
import { useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ChatCatalog, ChatOptions, ThreadTimeline } from "@codexbun/mobile-protocol/chats";
import { ControlPressable, Icon, IconButton, usePalette } from "../../shared/ui/Controls";
import type { PermissionPreference } from "../../infrastructure/storage/startupSnapshot";
import type { PermissionMode } from "@codexbun/mobile-protocol/chats";
import { modelSelection } from "../composer/modelSelection";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { threadControlsMessages } from "../../shared/messages/threadControls";
const effortLabels: Record<string, string> = {
  none: threadControlsMessages.noEffort,
  minimal: threadControlsMessages.minimalEffort,
  low: threadControlsMessages.lowEffort,
  medium: threadControlsMessages.mediumEffort,
  high: threadControlsMessages.highEffort,
  xhigh: threadControlsMessages.extraHighEffort,
  max: threadControlsMessages.maxEffort,
  ultra: threadControlsMessages.ultraEffort,
};
const effortLabel = (id: string) => (Object.hasOwn(effortLabels, id) ? effortLabels[id] : id);

const permissionLabels: Record<PermissionMode, string> = {
  "read-only": threadControlsMessages.readOnly,
  "request-approval": threadControlsMessages.requestApproval,
  "auto-review": threadControlsMessages.autoReview,
  "full-access": threadControlsMessages.fullAccess,
};
type OptionsPanel = "model" | "effort" | "permission";

function OptionRow({
  title,
  detail,
  selected,
  disabled = false,
  onPress,
}: {
  title: string;
  detail?: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = usePalette();
  return (
    <ControlPressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed || selected ? c.tint : "transparent",
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <View style={styles.optionText}>
        <Text style={{ color: c.ink, fontSize: 15, fontWeight: selected ? "600" : "400" }}>
          {title}
        </Text>
        {!!detail && <Text style={{ color: c.soft, fontSize: 13 }}>{detail}</Text>}
      </View>
      {selected && (
        <Text importantForAccessibility="no" style={[styles.check, { color: c.blue }]}>
          ✓
        </Text>
      )}
    </ControlPressable>
  );
}

export function ThreadOptions({
  value,
  inherited,
  grants,
  preference,
  permissionMode,
  permissionPending,
  permissionError,
  choosePermission,
  catalog,
  error,
  retry,
  change,
  disabled,
}: {
  value: Pick<ChatOptions, "model" | "effort">;
  grants?: Pick<ChatCatalog, "allowFull" | "otherModes">;
  preference: PermissionPreference;
  permissionMode: PermissionMode;
  permissionPending: boolean;
  permissionError: string;
  choosePermission: (mode: PermissionPreference) => void;
  inherited?: ThreadTimeline["model"];
  catalog?: ChatCatalog;
  error: string;
  retry: () => void;
  change: (next: Pick<ChatOptions, "model" | "effort">) => void;
  disabled: boolean;
}) {
  const c = usePalette();
  const [panel, setPanel] = useState<OptionsPanel | null>(null);
  const { model, modelName, automaticEffort, effort } = modelSelection(
    value,
    inherited,
    catalog?.models,
  );
  const permission = permissionLabels[permissionMode];
  const inheritedName =
    catalog?.models.find((entry) => entry.id === inherited?.model)?.label ?? inherited?.model;
  const effortName = effort ? effortLabel(effort) : threadControlsMessages.engineDefault;
  const effortSource =
    !value.effort && automaticEffort
      ? (value.model ?? inherited?.model) === inherited?.model && inherited?.effort
        ? threadControlsMessages.followThread
        : threadControlsMessages.modelDefault
      : "";
  const title =
    panel === "permission"
      ? threadControlsMessages.permission
      : panel === "effort"
        ? threadControlsMessages.reasoningEffort
        : threadControlsMessages.chooseModel;

  function open(next: OptionsPanel) {
    Keyboard.dismiss();
    setPanel(next);
  }
  function close() {
    setPanel(null);
  }

  return (
    <>
      <View style={styles.controls}>
        <ControlPressable
          focusIndicator="fill"
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={threadControlsMessages.modelAndEffort}
          accessibilityValue={{
            text: [modelName, effort && effortName].filter(Boolean).join("，"),
          }}
          accessibilityState={{ disabled, expanded: panel === "model" || panel === "effort" }}
          onPress={() => open("model")}
          style={styles.modelTarget}
        >
          {({ pressed }) => (
            <View
              style={[
                styles.chip,
                {
                  backgroundColor:
                    pressed || panel === "model" || panel === "effort" ? c.tint : c.fill,
                  opacity: disabled ? 0.5 : 1,
                },
              ]}
            >
              <Text numberOfLines={1} style={[styles.modelName, { color: c.ink }]}>
                {modelName}
              </Text>
              {!!effort && (
                <Text numberOfLines={1} style={{ color: c.soft, fontSize: 12 }}>
                  {effortName}
                </Text>
              )}
              <Icon name="chevron-down" size={12} color={c.soft} />
            </View>
          )}
        </ControlPressable>
        <ControlPressable
          focusIndicator="fill"
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={threadControlsMessages.permission}
          accessibilityValue={{ text: permission }}
          accessibilityState={{ disabled, expanded: panel === "permission" }}
          onPress={() => open("permission")}
          style={styles.permissionTarget}
        >
          {({ pressed }) => (
            <View
              style={[
                styles.chip,
                {
                  backgroundColor: pressed || panel === "permission" ? c.tint : c.fill,
                  opacity: disabled ? 0.5 : 1,
                },
              ]}
            >
              <Text numberOfLines={1} style={[styles.permissionName, { color: c.soft }]}>
                {permission}
              </Text>
              <Icon name="chevron-down" size={12} color={c.soft} />
            </View>
          )}
        </ControlPressable>
      </View>
      {panel && (
        <MotionModal
          visible
          transparent
          animationType="fade"
          onRequestClose={() => (panel === "effort" ? setPanel("model") : close())}
        >
          <View style={styles.overlay}>
            <Pressable
              accessible={false}
              importantForAccessibility="no"
              onPress={close}
              style={[StyleSheet.absoluteFill, styles.scrim]}
            />
            <SafeAreaView
              accessibilityViewIsModal
              edges={["bottom", "left", "right"]}
              style={[styles.sheet, { backgroundColor: c.nav }]}
            >
              <View accessible={false} style={[styles.handle, { backgroundColor: c.line }]} />
              <View style={styles.header}>
                {panel === "effort" && (
                  <IconButton
                    name="chevron-back"
                    label={threadControlsMessages.backToModels}
                    onPress={() => setPanel("model")}
                  />
                )}
                <Text accessibilityRole="header" style={[styles.heading, { color: c.ink }]}>
                  {title}
                </Text>
                <IconButton
                  name="close"
                  label={threadControlsMessages.closePicker}
                  onPress={close}
                />
              </View>
              <ScrollView
                key={panel}
                style={styles.scroll}
                contentContainerStyle={styles.content}
                keyboardShouldPersistTaps="handled"
              >
                {panel === "permission" ? (
                  <>
                    <View style={[styles.group, { backgroundColor: c.page }]}>
                      <OptionRow
                        title={threadControlsMessages.followDesktopThread}
                        detail={
                          preference === "follow"
                            ? threadControlsMessages.effectivePermission(permission)
                            : undefined
                        }
                        selected={preference === "follow"}
                        disabled={disabled || permissionPending}
                        onPress={() => choosePermission("follow")}
                      />
                      {(Object.keys(permissionLabels) as PermissionMode[]).map((mode) => (
                        <OptionRow
                          key={mode}
                          title={permissionLabels[mode]}
                          detail={
                            preference === mode && permissionMode !== mode
                              ? threadControlsMessages.effectivePermission(permission)
                              : undefined
                          }
                          selected={preference === mode}
                          disabled={
                            disabled ||
                            permissionPending ||
                            (mode === "full-access"
                              ? !grants?.allowFull
                              : mode !== "read-only" && !grants?.otherModes)
                          }
                          onPress={() => choosePermission(mode)}
                        />
                      ))}
                    </View>
                    {!!permissionError && (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[styles.help, { color: c.danger }]}
                      >
                        {permissionError}
                      </Text>
                    )}
                  </>
                ) : panel === "model" ? (
                  <>
                    {model && model.efforts.length > 0 && (
                      <ControlPressable
                        accessibilityRole="button"
                        accessibilityLabel={threadControlsMessages.reasoningEffort}
                        accessibilityValue={{ text: effortName }}
                        disabled={disabled}
                        onPress={() => setPanel("effort")}
                        style={({ pressed }) => [
                          styles.row,
                          { backgroundColor: pressed ? c.tint : c.page },
                        ]}
                      >
                        <Text style={[styles.optionText, { color: c.ink, fontSize: 15 }]}>
                          {threadControlsMessages.reasoningEffort}
                        </Text>
                        <Text style={{ color: c.soft, fontSize: 13 }}>{effortName}</Text>
                        <Icon name="chevron-forward" size={14} color={c.soft} />
                      </ControlPressable>
                    )}
                    <View style={[styles.group, { backgroundColor: c.page }]}>
                      <OptionRow
                        title={threadControlsMessages.followThread}
                        detail={inheritedName}
                        selected={!value.model && !value.effort}
                        disabled={disabled}
                        onPress={() => {
                          if (value.model || value.effort) change({});
                        }}
                      />
                      {catalog?.models.map((entry) => (
                        <OptionRow
                          key={entry.id}
                          title={entry.label}
                          selected={value.model === entry.id}
                          disabled={disabled}
                          onPress={() => {
                            if (value.model !== entry.id) change({ model: entry.id });
                          }}
                        />
                      ))}
                      {!catalog && !error && (
                        <LoadingSkeleton
                          page="models"
                          label={threadControlsMessages.loadingModels}
                        />
                      )}
                    </View>
                    {!!error && (
                      <ControlPressable
                        accessibilityRole="button"
                        onPress={retry}
                        style={({ pressed }) => [
                          styles.row,
                          { backgroundColor: pressed ? c.tint : c.page },
                        ]}
                      >
                        <Text style={[styles.optionText, { color: c.ink, fontSize: 14 }]}>
                          {threadControlsMessages.modelsNotUpdated}
                        </Text>
                        <Text style={{ color: c.blue, fontSize: 14 }}>
                          {threadControlsMessages.retry}
                        </Text>
                      </ControlPressable>
                    )}
                  </>
                ) : (
                  <>
                    <Text style={[styles.help, { color: c.soft }]}>
                      {[modelName, effortName, effortSource].filter(Boolean).join(" · ")}
                    </Text>
                    <View style={[styles.group, { backgroundColor: c.page }]}>
                      {model?.efforts.map((item) => (
                        <OptionRow
                          key={item}
                          title={effortLabel(item)}
                          selected={effort === item}
                          disabled={disabled}
                          onPress={() => change({ model: model.id, effort: item })}
                        />
                      ))}
                    </View>
                    {value.effort && (
                      <ControlPressable
                        focusIndicator="fill"
                        accessibilityRole="button"
                        disabled={disabled}
                        onPress={() => {
                          change({ model: value.model });
                          setPanel("model");
                        }}
                        style={({ pressed }) => [
                          styles.row,
                          { backgroundColor: pressed ? c.tint : c.fill },
                        ]}
                      >
                        <Text style={{ color: disabled ? c.soft : c.blue }}>
                          {threadControlsMessages.clearEffortOverride}
                        </Text>
                      </ControlPressable>
                    )}
                  </>
                )}
              </ScrollView>
            </SafeAreaView>
          </View>
        </MotionModal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  controls: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 6 },
  modelTarget: {
    minHeight: 48,
    minWidth: 48,
    flexShrink: 1,
    justifyContent: "center",
    borderRadius: 18,
  },
  permissionTarget: {
    minHeight: 48,
    minWidth: 48,
    maxWidth: "46%",
    justifyContent: "center",
    borderRadius: 18,
  },
  chip: {
    minHeight: 30,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 16,
  },
  modelName: { flexShrink: 1, fontSize: 13, fontWeight: "600" },
  permissionName: { flexShrink: 1, fontSize: 12 },
  overlay: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  scrim: { backgroundColor: "rgba(0,0,0,0.34)" },
  sheet: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "84%",
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingTop: 8,
  },
  handle: { width: 30, height: 4, borderRadius: 2, alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 2 },
  heading: { flex: 1, minWidth: 0, fontSize: 19, fontWeight: "700", paddingStart: 6 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: 14, paddingTop: 4, paddingBottom: 14, gap: 10 },
  group: { borderRadius: 16, padding: 4, gap: 2 },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    gap: 10,
  },
  optionText: { flex: 1, minWidth: 0, gap: 2 },
  check: { minWidth: 20, fontSize: 17, fontWeight: "700", textAlign: "center" },
  help: { fontSize: 13, lineHeight: 19, paddingHorizontal: 6 },
});
