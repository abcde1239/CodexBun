import { Fragment, useEffect, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Icon, usePalette } from "./Controls";

type Page =
  | "projects"
  | "threads"
  | "history"
  | "resources"
  | "text"
  | "image"
  | "models"
  | "welcome"
  | "device"
  | "settings-row"
  | "control"
  | "label";

function Bar({ width, color }: { width: `${number}%` | number; color: string }) {
  return <View style={{ width, height: 8, borderRadius: 4, backgroundColor: color }} />;
}

function DirectoryRows({ project }: { project: boolean }) {
  const c = usePalette();
  return (
    <View style={{ backgroundColor: c.page, borderRadius: 16, paddingHorizontal: 4 }}>
      {(["58%", "74%", "46%"] as const).map((width, index) => (
        <Fragment key={width}>
          {index > 0 && (
            <View
              style={{ marginLeft: 46, height: StyleSheet.hairlineWidth, backgroundColor: c.line }}
            />
          )}
          <View style={[styles.row, { paddingHorizontal: 12, gap: 14 }]}>
            <Icon
              name={project ? "folder-open-outline" : "chatbubble-outline"}
              size={20}
              color={c.line}
            />
            <View style={{ flex: 1 }}>
              <Bar color={c.line} width={width} />
            </View>
            {project && <Icon name="chevron-forward" size={16} color={c.line} />}
          </View>
        </Fragment>
      ))}
    </View>
  );
}

function Contents({ page }: { page: Page }): ReactNode {
  const c = usePalette();
  switch (page) {
    case "welcome":
      return (
        <View style={{ width: 240, gap: 16, alignItems: "center" }}>
          <Bar color={c.line} width={148} />
          <Bar color={c.line} width="94%" />
          <Bar color={c.line} width="70%" />
          <View style={{ alignSelf: "stretch" }}>
            <Contents page="control" />
          </View>
        </View>
      );
    case "device":
      return (
        <View style={{ gap: 14, alignItems: "center" }}>
          <Bar color={c.line} width="48%" />
          <Bar color={c.line} width="72%" />
          <View style={{ alignSelf: "stretch" }}>
            <Contents page="control" />
          </View>
        </View>
      );
    case "label":
      return <Bar color={c.line} width="56%" />;
    case "control":
      return (
        <View
          style={{
            height: 48,
            borderRadius: 24,
            backgroundColor: c.fill,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <Bar color={c.line} width="42%" />
        </View>
      );
    case "settings-row":
      return (
        <View style={[styles.row, { minHeight: 68, paddingHorizontal: 16, gap: 16 }]}>
          <View style={{ flex: 1, gap: 8 }}>
            <Bar color={c.line} width="48%" />
            <Bar color={c.line} width="80%" />
          </View>
          <View style={{ width: 38, height: 20, borderRadius: 10, backgroundColor: c.line }} />
        </View>
      );
    case "projects":
    case "threads":
      return <DirectoryRows project={page === "projects"} />;
    case "models":
      return (["48%", "62%"] as const).map((width) => (
        <View
          key={width}
          style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 14 }}
        >
          <Bar color={c.line} width={width} />
        </View>
      ));
    case "resources":
      return (["58%", "72%"] as const).map((width) => (
        <View key={width} style={[styles.row, { gap: 6 }]}>
          <View style={{ width: 16, height: 16, borderRadius: 4, backgroundColor: c.line }} />
          <View style={{ flex: 1 }}>
            <Bar color={c.line} width={width} />
          </View>
          <Bar color={c.line} width={28} />
        </View>
      ));
    case "history":
      return (
        <>
          <View
            style={{
              alignSelf: "flex-end",
              width: "52%",
              minHeight: 45,
              justifyContent: "center",
              borderRadius: 18,
              paddingHorizontal: 14,
              backgroundColor: c.bubble,
            }}
          >
            <Bar color={c.line} width="78%" />
          </View>
          <View style={{ marginTop: 48 }}>
            {(["86%", "61%"] as const).map((width) => (
              <View key={width} style={{ height: 25, justifyContent: "center" }}>
                <Bar color={c.line} width={width} />
              </View>
            ))}
          </View>
        </>
      );
    case "image":
      return (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <View
            style={{
              width: "76%",
              maxWidth: 420,
              aspectRatio: 16 / 9,
              borderRadius: 6,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.line,
              backgroundColor: c.fill,
            }}
          />
        </View>
      );
    case "text":
      return (
        <View style={{ padding: 16, gap: 11 }}>
          {(["72%", "49%", "81%", "62%"] as const).map((width) => (
            <Bar key={width} color={c.line} width={width} />
          ))}
        </View>
      );
  }
}

export function LoadingSkeleton({ page, label }: { page: Page; label: string }) {
  const [visible, show] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => show(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View
      accessible={visible}
      accessibilityLabel={visible ? label : undefined}
      accessibilityLiveRegion={visible ? "polite" : "none"}
      importantForAccessibility={visible ? "yes" : "no-hide-descendants"}
      pointerEvents="none"
      style={[page === "image" && { flex: 1 }, { opacity: visible ? 1 : 0 }]}
    >
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={page === "image" && { flex: 1 }}
      >
        <Contents page={page} />
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: "row", minHeight: 48, alignItems: "center" },
});
