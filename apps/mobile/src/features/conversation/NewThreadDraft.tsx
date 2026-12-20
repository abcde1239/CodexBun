import type { ChatOptions, MobileChatAttachment } from "@codexbun/mobile-protocol/chats";
import { type ChatCache } from "../../infrastructure/storage/chatCache";
import { Header, Icon, usePalette } from "../../shared/ui/Controls";
import { computerPrompt } from "../composer/composerEdit";
import { Composer, type ComposerAttachmentAccess, type RenderComposer } from "../composer/Composer";
import { type DraftReference } from "../resources/ResourceMention";
import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { projectsMessages } from "../../shared/messages/projects";
import { navigationStyles } from "./navigationStyles";
export function NewThreadDraft({
  computerAllowed,
  project,
  back,
  cache,
  active,
  creating,
  error,
  send,
  controls,
  attachmentAccess,
  retryAttachmentAccess,
}: {
  computerAllowed: boolean;
  project: string;
  back: () => void;
  cache: ChatCache;
  active: boolean;
  creating: boolean;
  error: string;
  send: (
    text: string,
    references: DraftReference[],
    options: ChatOptions,
    attachments: MobileChatAttachment[],
  ) => Promise<void>;
  attachmentAccess: ComposerAttachmentAccess;
  retryAttachmentAccess: () => void;
  controls: (
    options: ChatOptions,
    change: (next: ChatOptions) => void,
    render: RenderComposer,
  ) => ReactNode;
}) {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const [text, edit] = useState("");
  const [references, setReferences] = useState<DraftReference[]>([]);
  const [attachments, setAttachments] = useState<MobileChatAttachment[]>([]);
  const [options, setOptions] = useState<ChatOptions>({});
  const [hasWelcomeSpace, setHasWelcomeSpace] = useState(true);
  const [draftFocused, setDraftFocused] = useState(false);
  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior="padding"
      keyboardVerticalOffset={insets.top}
    >
      <Header title={projectsMessages.newThread} subtitle={project} back={back} />
      <View
        style={navigationStyles.newDraftBody}
        onLayout={({ nativeEvent }) => setHasWelcomeSpace(nativeEvent.layout.height >= 180)}
      >
        {hasWelcomeSpace && !draftFocused && (
          <View style={navigationStyles.newDraftWelcome}>
            <View
              accessible={false}
              style={[navigationStyles.newDraftIcon, { backgroundColor: c.fill }]}
            >
              <Icon name="chatbubble-outline" size={25} color={c.ink} />
              <View style={[navigationStyles.newDraftIconBadge, { backgroundColor: c.page }]}>
                <Icon name="add" size={15} color={c.ink} />
              </View>
            </View>
            <Text
              accessibilityRole="header"
              style={[navigationStyles.title, { color: c.ink, textAlign: "center" }]}
            >
              {projectsMessages.newThreadPrompt}
            </Text>
            <Text
              numberOfLines={2}
              style={[navigationStyles.count, { color: c.soft, textAlign: "center" }]}
            >
              {project}
            </Text>
          </View>
        )}
      </View>
      {!!error && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.danger, paddingHorizontal: 16 }}>
          {error}
        </Text>
      )}
      {controls(options, setOptions, (toolbar, commands) => (
        <Composer
          computerAllowed={computerAllowed}
          thread=""
          cache={cache}
          attachments={attachments}
          attachmentAccess={creating ? "waiting" : attachmentAccess}
          attachmentPickerPaused={!active}
          retryAttachmentAccess={retryAttachmentAccess}
          changeAttachments={setAttachments}
          references={references}
          changeReferences={(value) => {
            if (!creating) setReferences(value);
          }}
          controls={toolbar}
          commands={commands}
          draft={text}
          onFocusChange={setDraftFocused}
          onChange={(value) => {
            if (!creating) edit(value);
          }}
          onSend={() => void send(text.trim() ? text : "", references, options, attachments)}
          disabled={
            !active ||
            creating ||
            (!computerPrompt(text, references).trim() && !attachments.length) ||
            (!!attachments.length && attachmentAccess !== "available")
          }
          editable={!creating}
        />
      ))}
    </KeyboardAvoidingView>
  );
}
