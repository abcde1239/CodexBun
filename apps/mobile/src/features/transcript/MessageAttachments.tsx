import { typeScale } from "../../shared/theme/cardStyles";
import { FileBadge } from "../resources/FileBadge";
import { useEffect, useState } from "react";
import { Image } from "expo-image";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  isMobileChatImageMimeType,
  type MobileFileLink,
  type MobileFilePreview,
  type MobileMessageAttachment,
} from "@codexbun/mobile-protocol/chats";
import {
  attachmentSizeLabel,
  isProjectImageDataUrl,
} from "../../shared/attachments/attachmentData";
import { ControlPressable, Header, Icon, usePalette } from "../../shared/ui/Controls";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { transcriptMessages } from "../../shared/messages/transcript";

type Load = (link: MobileFileLink) => Promise<MobileFilePreview>;

// ScrollView mounts a whole history page at once. Limit simultaneous image responses.
const queue: (() => void)[] = [];
let loading = 0;
function enqueue(load: () => Promise<void>) {
  const start = () => {
    loading++;
    void load().finally(() => {
      loading--;
      queue.shift()?.();
    });
  };
  if (loading < 2) start();
  else queue.push(start);
  return () => {
    const at = queue.indexOf(start);
    if (at !== -1) queue.splice(at, 1);
  };
}

export function MessageAttachments({
  items,
  images,
  load,
  openFile,
}: {
  items: MobileMessageAttachment[];
  images?: (string | undefined)[];
  load?: Load;
  openFile?: (link: MobileFileLink) => void;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {items.map((item, index) => (
        <MessageAttachment
          key={`${index}:${item.name}:${item.preview?.ticket ?? ""}`}
          item={item}
          localImage={images?.[index]}
          load={load}
          openFile={openFile}
        />
      ))}
    </View>
  );
}

function MessageAttachment({
  item,
  localImage,
  load,
  openFile,
}: {
  item: MobileMessageAttachment;
  localImage?: string;
  load?: Load;
  openFile?: (link: MobileFileLink) => void;
}) {
  const c = usePalette();
  const [uri, setUri] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  const { name, mimeType, preview, bytes, preparation } = item;
  const evidence = preparation && transcriptMessages.attachmentPreparation(preparation);
  const projectImage = preview?.image === true;
  const image = projectImage || isMobileChatImageMimeType(mimeType);
  const href = preview?.href;
  const ticket = preview?.ticket;
  useEffect(() => {
    if (!image || localImage || !href || !ticket || !load) return;
    let current = true;
    const cancel = enqueue(async () => {
      try {
        const value = await load({ href, ticket });
        if (
          current &&
          "imageUrl" in value &&
          isProjectImageDataUrl(value.imageUrl, projectImage ? undefined : mimeType)
        )
          setUri(value.imageUrl);
      } catch {
        // Leave the preview action available for a later retry.
      }
    });
    return () => {
      current = false;
      cancel();
    };
  }, [image, href, ticket, mimeType, load, localImage, projectImage]);

  const source = invalid ? undefined : localImage || uri;
  const label = (
    <>
      {image ? (
        <Icon name="image-outline" size={20} color={c.blue} />
      ) : (
        <FileBadge name={name} size={26} />
      )}
      <View style={{ flexShrink: 1 }}>
        <Text
          numberOfLines={2}
          ellipsizeMode="middle"
          style={{ color: c.ink, ...typeScale.detail }}
        >
          {name}
        </Text>
        {bytes !== undefined && (
          <Text style={{ color: c.soft, ...typeScale.caption }}>{attachmentSizeLabel(bytes)}</Text>
        )}
      </View>
    </>
  );
  const style = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
    borderRadius: 12,
    minHeight: 48,
    maxWidth: 190,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: c.fill,
  };
  if (!source && !(preview && openFile))
    return (
      <View
        style={style}
        accessible={evidence ? true : undefined}
        accessibilityLabel={
          evidence
            ? [name, bytes === undefined ? undefined : attachmentSizeLabel(bytes), evidence]
                .filter(Boolean)
                .join("，")
            : undefined
        }
      >
        {label}
      </View>
    );
  return (
    <>
      <ControlPressable
        focusIndicator="fill"
        accessibilityRole="button"
        accessibilityLabel={[transcriptMessages.openAttachment(image, name), evidence]
          .filter(Boolean)
          .join("，")}
        onPress={() => (source ? setOpen(true) : preview && openFile?.(preview))}
        style={({ pressed }) => [
          style,
          source && { paddingHorizontal: 0, paddingVertical: 0, overflow: "hidden" },
          pressed && { opacity: 0.75 },
        ]}
      >
        {source ? (
          <Image
            source={{ uri: source }}
            contentFit="contain"
            cachePolicy="memory"
            accessible={false}
            style={{ width: 144, height: 108 }}
            onError={() => setInvalid(true)}
          />
        ) : (
          label
        )}
      </ControlPressable>
      {open && source && (
        <MotionModal visible transparent onRequestClose={() => setOpen(false)} animationType="fade">
          <SafeAreaView style={{ flex: 1, backgroundColor: c.viewer }}>
            <Header title={name} back={() => setOpen(false)} />
            <Image
              source={{ uri: source }}
              contentFit="contain"
              cachePolicy="memory"
              accessibilityLabel={name}
              style={{ flex: 1 }}
            />
          </SafeAreaView>
        </MotionModal>
      )}
    </>
  );
}
