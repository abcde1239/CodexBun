import { Text, View } from "react-native";
import { fileIcon, fileTones, type FileKind } from "@codexbun/presentation/fileIcons";
import { Icon, usePalette } from "../../shared/ui/Controls";

const marks: Partial<Record<FileKind, string>> = {
  word: "W",
  excel: "X",
  slides: "P",
  pdf: "PDF",
  typescript: "TS",
  javascript: "JS",
  react: "JSX",
  python: "PY",
  terminal: ">_",
  markdown: "MD",
  json: "{ }",
  archive: "ZIP",
  table: "CSV",
  database: "SQL",
  audio: "♫",
  video: "▶",
  config: "CFG",
  text: "TXT",
  html: "</>",
};
export function FileBadge({ name, size }: { name: string; size: number }) {
  const c = usePalette();
  const kind = fileIcon(name);
  if (kind === "file") return <Icon name="file-outline" size={size} color={c.soft} />;
  if (kind === "word" || kind === "excel" || kind === "slides" || kind === "pdf") {
    const color = { word: "#185abd", excel: "#13804d", slides: "#ce4927", pdf: "#db323a" }[kind];
    return (
      <View accessible={false} style={{ width: size, height: size, justifyContent: "center" }}>
        <View
          style={{
            position: "absolute",
            right: 1,
            width: size * 0.76,
            height: size * 0.94,
            borderRadius: size * 0.1,
            backgroundColor: color,
            overflow: "hidden",
          }}
        >
          <View style={{ height: "30%", backgroundColor: "#ffffff47" }} />
          <View style={{ height: "38%", backgroundColor: "#ffffff17" }} />
        </View>
        <Text
          maxFontSizeMultiplier={1}
          style={{
            backgroundColor: color,
            color: "white",
            fontWeight: "800",
            fontSize: size * (kind === "pdf" ? 0.32 : 0.44),
            lineHeight: size * 0.62,
            width: size * (kind === "pdf" ? 0.84 : 0.63),
            includeFontPadding: false,
            textAlign: "center",
            borderRadius: size * 0.08,
            elevation: 2,
          }}
        >
          {marks[kind]}
        </Text>
      </View>
    );
  }
  const color = fileTones.get(kind)?.[c.dark ? 1 : 0] ?? c.soft;
  const mark = marks[kind] ?? kind.slice(0, 3).toUpperCase();
  return (
    <Text
      accessible={false}
      numberOfLines={1}
      maxFontSizeMultiplier={1}
      style={{
        color,
        backgroundColor: color + "18",
        borderRadius: 5,
        width: size,
        lineHeight: size,
        includeFontPadding: false,
        textAlign: "center",
        fontWeight: "600",
        fontSize: size * (mark.length > 2 ? 0.38 : 0.52),
      }}
    >
      {mark}
    </Text>
  );
}
