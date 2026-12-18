import { FileBadge } from "./FileBadge";
import { useContext, useEffect, useState, createContext, useSyncExternalStore } from "react";
import { Image } from "expo-image";
import { fromByteArray } from "base64-js";
import { Text, View } from "react-native";
import type {
  ResourceLabel,
  ResourcePresentation,
  ResourceReference,
} from "@codexbun/mobile-protocol/chats";
import {
  resourceDisplayName,
  resourceIconPaths,
  documentPlugin,
} from "@codexbun/presentation/resources";
import type { ChatCache } from "./chatCache";
import { usePalette } from "./Controls";
import { mentionPresentation } from "./resourceCatalog";

export type DraftReference = ResourceReference & { draftOffset?: number };
export const ResourceDirectory = createContext<{
  cache: ChatCache;
  thread: string;
  open?: (handle: string) => void;
} | null>(null);

const fallbackIcons = Object.fromEntries(
  Object.entries(resourceIconPaths).map(([kind, path]) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20"><path fill="none" stroke="black" stroke-width="1.5" stroke-linejoin="round" d="${path}"/></svg>`;
    return [
      kind,
      "data:image/svg+xml;base64," + fromByteArray(Uint8Array.from(svg, (ch) => ch.charCodeAt(0))),
    ];
  }),
);
const noDirectory = () => undefined;
const noSubscription = () => () => {};

export function ResourceMention({
  item,
  size = 16,
  inline = false,
}: {
  item: ResourceLabel;
  size?: number;
  inline?: boolean;
}) {
  const { blue, ink } = usePalette();
  const directory = useContext(ResourceDirectory);
  const { kind, name, presentation, browseHandle } = item;
  const epoch = useSyncExternalStore(
    directory?.cache.subscribeResourceInvalidation ?? noSubscription,
    directory?.cache.resourceEpoch ?? noDirectory,
  );
  const [saved, setSaved] = useState<{
    owner: typeof directory;
    epoch: typeof epoch;
    name: string;
    kind: typeof kind;
    browseHandle?: string;
    value: ResourcePresentation;
  }>();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (presentation || !directory) return;
    let active = true;
    const epoch = directory.cache.resourceEpoch();
    void directory.cache
      .resources(directory.thread, kind)
      .then((catalog) => {
        const value = mentionPresentation({ kind, name, browseHandle }, catalog);
        if (active && value) setSaved({ owner: directory, epoch, kind, name, browseHandle, value });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [directory, kind, name, presentation, browseHandle]);
  const face =
    presentation ??
    (saved &&
    saved.owner === directory &&
    saved.epoch === epoch &&
    saved.name === name &&
    saved.kind === kind &&
    saved.browseHandle === browseHandle
      ? saved.value
      : undefined);
  const icon = face?.icon;
  const src =
    icon && /^(?:https:\/\/|data:image\/(?:png|jpeg|webp|svg\+xml);base64,)/i.test(icon)
      ? icon
      : undefined;
  const branded = src && src !== failed;
  const uri = branded ? src : fallbackIcons[kind];
  const label = resourceDisplayName(name, face?.displayName);
  const open =
    inline && kind !== "apps" && browseHandle && directory?.open
      ? () => directory.open?.(browseHandle)
      : undefined;
  const document = !inline && !branded && kind === "plugins" && documentPlugin(name);
  const iconView = document ? (
    <FileBadge
      name={{ word: "a.docx", excel: "a.xlsx", slides: "a.pptx", pdf: "a.pdf" }[document]}
      size={size + 5}
    />
  ) : (
    <Image
      accessible={false}
      source={{ uri }}
      tintColor={
        branded ? undefined : kind === "skills" ? "#9665da" : kind === "apps" ? "#159a86" : blue
      }
      style={{ width: inline ? size : size + 5, height: inline ? size : size + 5 }}
      contentFit="contain"
      onError={() => {
        if (branded) setFailed(src);
      }}
    />
  );
  if (inline)
    return (
      <Text
        onPress={open}
        accessibilityRole={open ? "link" : undefined}
        style={{ color: blue, fontWeight: "600", ...(open && { textDecorationLine: "underline" }) }}
      >
        {iconView}
        {"\u00a0"}
        {label}
      </Text>
    );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
      {iconView}
      <Text
        numberOfLines={1}
        style={{ color: ink, fontSize: size, fontWeight: "500", flexShrink: 1 }}
      >
        {label}
      </Text>
    </View>
  );
}
