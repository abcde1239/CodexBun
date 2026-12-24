import { typeScale } from "../../shared/theme/cardStyles";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Image } from "expo-image";
import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { MobileFileLink, MobileFilePreview } from "@codexbun/mobile-protocol/chats";
import { Header, usePalette } from "../../shared/ui/Controls";
import { isProjectImageDataUrl } from "../../shared/attachments/attachmentData";
import { resourcesMessages } from "./resources";

export function LinkedFilePreview({
  link,
  load,
  close,
}: {
  link: MobileFileLink;
  load: (link: MobileFileLink) => Promise<MobileFilePreview>;
  close: () => void;
}) {
  const c = usePalette();
  const [file, setFile] = useState<MobileFilePreview>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void load(link).then(
      (value) => {
        if (!active) return;
        if (
          !value ||
          typeof value !== "object" ||
          ("imageUrl" in value
            ? !isProjectImageDataUrl(value.imageUrl)
            : link.image || typeof value.text !== "string")
        )
          setFailed(true);
        else setFile(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [load, link]);
  return (
    <MotionModal
      visible
      transparent
      onRequestClose={close}
      animationType={link.image ? "fade" : "slide"}
    >
      <SafeAreaView
        style={{ flex: 1, backgroundColor: file && "imageUrl" in file ? c.viewer : c.page }}
      >
        <Header title={file?.relativePath ?? resourcesMessages.filePreview} back={close} />
        {failed ? (
          <Text accessibilityRole="alert" style={{ padding: 16, color: c.soft }}>
            {resourcesMessages.filePreviewUnavailable}
          </Text>
        ) : !file ? (
          <LoadingSkeleton
            page={
              /\.(?:png|jpe?g|gif|bmp|webp)(?:(?:#L|:)\d+(?:-L?\d+)?)?$/i.test(link.href)
                ? "image"
                : "text"
            }
            label={resourcesMessages.loadingFile}
          />
        ) : "imageUrl" in file ? (
          <Image
            source={{ uri: file.imageUrl }}
            accessibilityLabel={file.relativePath}
            contentFit="contain"
            cachePolicy="memory"
            style={{ flex: 1 }}
            onError={() => setFailed(true)}
          />
        ) : (
          <FilePreviewText file={file} />
        )}
      </SafeAreaView>
    </MotionModal>
  );
}

export function FilePreviewText({
  file,
}: {
  file: { text: string; line?: number; endLine?: number; document?: true };
}) {
  const c = usePalette();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const lines = file.text.split("\n");
  const start = Math.min((file?.line ?? 1) - 1, Math.max(0, lines.length - 1));
  const end = Math.min(file?.endLine ?? file?.line ?? lines.length, lines.length);
  const textStyle = { ...(file.document ? typeScale.reading : typeScale.code), color: c.ink };
  return (
    <ScrollView ref={scroll} contentContainerStyle={{ padding: 16 }}>
      {start > 0 && (
        <Text selectable style={textStyle}>
          {lines.slice(0, start).join("\n")}
        </Text>
      )}
      <View
        onLayout={(e) => {
          if (file.line)
            scroll.current?.scrollTo({
              y: Math.max(0, e.nativeEvent.layout.y - 32),
              animated: false,
            });
        }}
        style={file.line ? { backgroundColor: c.tint } : undefined}
      >
        <Text selectable style={textStyle}>
          {lines.slice(start, end).join("\n")}
        </Text>
      </View>
      {end < lines.length && (
        <Text selectable style={textStyle}>
          {lines.slice(end).join("\n")}
        </Text>
      )}
    </ScrollView>
  );
}
