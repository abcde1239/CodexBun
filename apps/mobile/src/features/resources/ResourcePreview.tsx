import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ResourceBrowseRequest, ResourceBrowseResult } from "@codexbun/mobile-protocol/chats";
import { Action, Header, usePalette } from "../../shared/ui/Controls";
import { FilePreviewText } from "./LinkedFilePreview";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { resourceDisplayName } from "@codexbun/presentation/resources";
import { resourcesMessages } from "./resources";

export function ResourcePreview({
  handle,
  load,
  close,
}: {
  handle: string;
  load: (target: ResourceBrowseRequest) => Promise<ResourceBrowseResult>;
  close: () => void;
}) {
  const [skill, select] = useState<string>();
  return (
    <ResourceScreen
      key={skill ?? handle}
      handle={handle}
      skill={skill}
      load={load}
      back={skill ? () => select(undefined) : close}
      select={select}
    />
  );
}

function ResourceScreen({
  handle,
  skill,
  load,
  back,
  select,
}: {
  handle: string;
  skill?: string;
  load: (target: ResourceBrowseRequest) => Promise<ResourceBrowseResult>;
  back: () => void;
  select: (id: string) => void;
}) {
  const c = usePalette();
  const [result, setResult] = useState<ResourceBrowseResult | null>();
  useEffect(() => {
    let active = true;
    void load({ handle, ...(skill && { skill }) }).then(
      (value) => {
        if (active) setResult(value);
      },
      () => {
        if (active) setResult(null);
      },
    );
    return () => {
      active = false;
    };
  }, [handle, skill, load]);
  const title = result
    ? resourceDisplayName(result.name) + (result.kind === "skill" ? " · SKILL.md" : "")
    : resourcesMessages.resourceDetails;
  return (
    <MotionModal visible onRequestClose={back} animationType="slide">
      <SafeAreaView style={{ flex: 1, backgroundColor: c.page }}>
        <Header title={title} back={back} />
        {result?.kind === "skill" ? (
          <FilePreviewText file={{ text: result.markdown }} />
        ) : (
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
            {result === undefined ? (
              <LoadingSkeleton
                page={skill ? "text" : "resources"}
                label={resourcesMessages.loadingResource}
              />
            ) : result === null ? (
              <Text accessibilityRole="alert" style={{ color: c.soft }}>
                {resourcesMessages.resourceReadFailed}
              </Text>
            ) : (
              <>
                {!!result.description && <Text style={{ color: c.ink }}>{result.description}</Text>}
                {result.skills.length ? (
                  result.skills.map(({ id, name, description }) => (
                    <View key={id}>
                      <Action label={resourceDisplayName(name)} onPress={() => select(id)} />
                      {!!description && <Text style={{ color: c.soft }}>{description}</Text>}
                    </View>
                  ))
                ) : (
                  <Text style={{ color: c.soft }}>{resourcesMessages.noPluginSkills}</Text>
                )}
              </>
            )}
          </ScrollView>
        )}
      </SafeAreaView>
    </MotionModal>
  );
}
